const mongoose = require("mongoose");
const Payment = require("../models/Payment");
const Family = require("../models/Family");
const sendSMS = require("../utils/sendSMS");
const {
    START_YEAR,
    getMonthlyAmountForYear,
    calculateFamilyArrears,
    calculateArrearsFromPaidCounts
} = require("../utils/arrearsHelper");
const { logActivity } = require("../utils/activityLogger");
const {
    accumulateDateDelta,
    applyCashbookPaymentDeltas
} = require("../utils/cashbookSync");

const MONTH_NAMES = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
];

const escapeRegex = (str) => String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const TOTAL_ARREARS_CACHE_TTL_MS = 15 * 1000;
let totalArrearsCache = { value: null, expiresAt: 0 };

function invalidateTotalArrearsCache() {
    totalArrearsCache = { value: null, expiresAt: 0 };
}

exports.invalidateTotalArrearsCache = invalidateTotalArrearsCache;

function formatSriLankanPhone(rawPhone) {
    let clean = String(rawPhone || "").replace(/\D/g, "");
    if (clean.startsWith("0")) {
        clean = "94" + clean.slice(1);
    }
    return clean;
}

async function dispatchPaymentSMSAndLog({
    actorUser,
    reqHeaders,
    payment,
    family,
    months,
    year,
    sessionItems,
    action,
    logVerb
}) {
    if (!family || !family.phone) return;

    const phone = formatSriLankanPhone(family.phone);
    if (!phone.startsWith("94") || phone.length !== 11) {
        console.warn("Skipping SMS for invalid phone format:", family.familyId, family.phone);
        return;
    }

    let paidFor = "N/A";
    let amount = 0;

    if (Array.isArray(sessionItems) && sessionItems.length > 0) {
        const sortedItems = [...sessionItems].sort(
            (a, b) => (Number(a.year) - Number(b.year)) || (Number(a.month) - Number(b.month))
        );
        paidFor = sortedItems
            .map((item) => `${MONTH_NAMES[Number(item.month) - 1] || item.month} ${item.year}`)
            .join(", ");
        amount = sortedItems.reduce(
            (sum, item) =>
                sum +
                (Number(item.amount) > 0
                    ? Number(item.amount)
                    : getMonthlyAmountForYear(family, Number(item.year))),
            0
        );
    } else if (Array.isArray(months) && months.length > 0) {
        const uniqueMonths = [...new Set(months)].sort((a, b) => a - b);
        const effYear = Number(year) || Number(payment?.year) || new Date().getFullYear();
        paidFor = uniqueMonths
            .map((m) => `${MONTH_NAMES[Number(m) - 1] || m} ${effYear}`)
            .join(", ");
        amount = uniqueMonths.length * getMonthlyAmountForYear(family, effYear);
    } else {
        const effYear = Number(year) || Number(payment?.year) || new Date().getFullYear();
        amount = getMonthlyAmountForYear(family, effYear);
    }

    const payments = await Payment.find({ family: family._id })
        .select("year month amount")
        .lean();

    const { totalArrears } = calculateFamilyArrears(family, payments);

    const message = `Payment Receipt

Family ID: ${family.familyId}
Name: ${family.headTitle ? family.headTitle + " " : ""}${family.headName}

Paid For: ${paidFor}

Amount: Rs.${amount.toLocaleString()}
Total Arrears: Rs.${totalArrears.toLocaleString()}

Jazakallah Khair.`;

    await sendSMS(phone, message);

    await logActivity({
        req: { user: actorUser, headers: reqHeaders },
        user: actorUser,
        action,
        category: "SMS",
        targetFamily: family,
        amount,
        message: `${actorUser?.name || "Admin"} ${logVerb} Family ${family.familyId} (${family.headName}) for ${paidFor}`,
        details: { phone, paidFor, months, year }
    });
}

function buildFamilySummary(familyDoc, payments = []) {
    const sorted = [...payments].sort(
        (a, b) => (Number(b.year) - Number(a.year)) || (Number(b.month) - Number(a.month))
    );
    const arrearsInfo = calculateFamilyArrears(familyDoc, sorted);
    const lastPayment = sorted.length > 0 ? sorted[0] : null;

    return {
        lastPaymentDate: lastPayment ? lastPayment.paidDate : null,
        lastPaidMonth: lastPayment
            ? `${lastPayment.month}/${lastPayment.year}`
            : null,
        lastPaidYear: lastPayment ? Number(lastPayment.year) : null,
        payments: sorted.map((p) => ({
            _id: p._id,
            year: Number(p.year),
            month: Number(p.month),
            amount: Number(p.amount || 0),
            paidDate: p.paidDate,
            receiptPrinted: Boolean(p.receiptPrinted)
        })),
        totalArrears: arrearsInfo.totalArrears,
        arrearsAfter2020: arrearsInfo.arrearsAfter2020,
        manualArrears: arrearsInfo.manualArrears,
        unpaidMonths: arrearsInfo.unpaidMonths,
        paidMonthsCount: arrearsInfo.paidMonthsCount,
        monthlyAmount: arrearsInfo.monthlyAmount
    };
}


// ================================
// CREATE OR MARK PAYMENT
// ================================
exports.markPayment = async (req, res) => {
    try {
        const { nic, family, year, month } = req.body;

        if ((!nic && !family) || !year || !month) {
            return res.status(400).json({
                message: "NIC or Family, year and month are required"
            });
        }

        let familyData = null;
        let existingPayment = null;
        const yearNum = Number(year);
        const monthNum = Number(month);

        if (!nic && family) {
            if (!mongoose.Types.ObjectId.isValid(family)) {
                return res.status(404).json({ message: "Family not found" });
            }
            const [fam, existing] = await Promise.all([
                Family.findById(family).lean(),
                Payment.findOne({ family, year: yearNum, month: monthNum }).lean()
            ]);
            familyData = fam;
            existingPayment = existing;
        } else {
            if (nic) {
                const cleanNIC = nic.trim().toUpperCase();
                familyData = await Family.findOne({
                    nic: { $regex: `^${escapeRegex(cleanNIC)}$`, $options: "i" }
                }).lean();
            }
            if (!familyData && family && mongoose.Types.ObjectId.isValid(family)) {
                familyData = await Family.findById(family).lean();
            }
            if (familyData) {
                existingPayment = await Payment.findOne({
                    family: familyData._id,
                    year: yearNum,
                    month: monthNum
                }).lean();
            }
        }

        if (!familyData) {
            return res.status(404).json({ message: "Family not found" });
        }

        const amountNum = getMonthlyAmountForYear(familyData, yearNum);
        const finalAmount =
            existingPayment?.amount && existingPayment.amount > 0
                ? existingPayment.amount
                : amountNum;

        const payment = await Payment.findOneAndUpdate(
            {
                family: familyData._id,
                year: yearNum,
                month: monthNum
            },
            {
                $set: {
                    paidDate: new Date(),
                    amount: finalAmount,
                    collectedBy: req.user._id
                },
                $setOnInsert: {
                    family: familyData._id,
                    year: yearNum,
                    month: monthNum,
                    receiptPrinted: false
                }
            },
            { upsert: true, new: true }
        ).lean();

        const cashbookDeltas = new Map();
        if (existingPayment) {
            accumulateDateDelta(cashbookDeltas, existingPayment.paidDate, -Number(existingPayment.amount || 0));
        }
        accumulateDateDelta(cashbookDeltas, payment.paidDate, Number(payment.amount || 0));
        await applyCashbookPaymentDeltas(cashbookDeltas);

        invalidateTotalArrearsCache();
        res.status(200).json(payment);

        await logActivity({
            req,
            action: "PAYMENT_MARKED",
            category: "PAYMENT",
            targetFamily: familyData,
            amount: payment.amount,
            message: `${req.user?.name || "Admin"} marked ${MONTH_NAMES[monthNum - 1] || monthNum} ${yearNum} as paid for Family ${familyData.familyId} (${familyData.headName})`,
            details: { year: yearNum, month: monthNum, paymentId: payment._id }
        });

    } catch (error) {
        console.error("MARK PAYMENT ERROR:", error);
        res.status(500).json({ message: error.message });
    }
};


// ================================
// BULK MARK PAYMENTS (SINGLE LOG)
// ================================
exports.markBulkPayments = async (req, res) => {
    try {
        const {
            nic,
            family,
            months,
            upToYear,
            upToMonth,
            startYear,
            includeSummary = false
        } = req.body;

        const hasMonthsArray = Array.isArray(months) && months.length > 0;
        const hasRange = upToYear !== undefined && upToMonth !== undefined;

        if ((!nic && !family) || (!hasMonthsArray && !hasRange)) {
            return res.status(400).json({
                message: "NIC or Family, and either months array or upToYear/upToMonth are required"
            });
        }

        const familySelect = "_id familyId headName monthlyAmount previousMonthlyAmount monthlyAmountEffectiveYear manualArrears";
        const paymentSelect = "_id family year month amount paidDate receiptPrinted collectedBy";

        let familyData = null;
        let existingPayments = null;

        if (!nic && family) {
            if (!mongoose.Types.ObjectId.isValid(family)) {
                return res.status(404).json({ message: "Family not found" });
            }
            const [fam, existing] = await Promise.all([
                Family.findById(family).select(familySelect).lean(),
                Payment.find({ family }).select(paymentSelect).lean()
            ]);
            familyData = fam;
            existingPayments = existing;
        } else {
            if (nic) {
                const cleanNIC = nic.trim().toUpperCase();
                familyData = await Family.findOne({
                    nic: { $regex: `^${escapeRegex(cleanNIC)}$`, $options: "i" }
                })
                    .select(familySelect)
                    .lean();
            }
            if (!familyData && family && mongoose.Types.ObjectId.isValid(family)) {
                familyData = await Family.findById(family).select(familySelect).lean();
            }
        }

        if (!familyData) {
            return res.status(404).json({ message: "Family not found" });
        }

        if (!existingPayments) {
            existingPayments = await Payment.find({ family: familyData._id })
                .select(paymentSelect)
                .lean();
        }

        const existingMap = new Map();
        for (const p of existingPayments) {
            existingMap.set(`${Number(p.year)}_${Number(p.month)}`, p);
        }

        let sortedItems = [];

        if (hasMonthsArray) {
            const seen = new Set();
            for (const item of months) {
                const y = Number(item.year);
                const m = Number(item.month);
                if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) continue;
                const key = `${y}_${m}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    sortedItems.push({ year: y, month: m });
                }
            }
            sortedItems.sort((a, b) => (a.year - b.year) || (a.month - b.month));

            if (sortedItems.length === 0) {
                return res.status(400).json({ message: "No valid months provided" });
            }
        } else {
            const targetYear = Number(upToYear);
            const targetMonth = Number(upToMonth);
            if (
                !Number.isInteger(targetYear) ||
                !Number.isInteger(targetMonth) ||
                targetYear < 2000 ||
                targetYear > 2100 ||
                targetMonth < 1 ||
                targetMonth > 12
            ) {
                return res.status(400).json({ message: "Valid upToYear and upToMonth are required" });
            }

            const effStartYear = Math.min(Number(startYear) || 2020, targetYear);
            for (let y = effStartYear; y <= targetYear; y++) {
                const maxMonth = y === targetYear ? targetMonth : 12;
                for (let m = 1; m <= maxMonth; m++) {
                    if (!existingMap.has(`${y}_${m}`)) {
                        sortedItems.push({ year: y, month: m });
                    }
                }
            }

            if (sortedItems.length === 0) {
                if (includeSummary) {
                    return res.status(200).json({
                        payments: [],
                        summary: buildFamilySummary(familyData, existingPayments)
                    });
                }
                return res.status(200).json([]);
            }
        }

        const now = new Date();
        const collectorId = req.user?._id;

        const toInsertDocs = [];
        const toUpdateOps = [];
        const updatedResults = [];
        const updateTransitions = [];

        for (const { year: yearNum, month: monthNum } of sortedItems) {
            const itemAmountNum = getMonthlyAmountForYear(familyData, yearNum);
            const existing = existingMap.get(`${yearNum}_${monthNum}`);
            if (existing) {
                const updatedAmount = (!existing.amount || existing.amount <= 0) ? itemAmountNum : existing.amount;
                toUpdateOps.push({
                    updateOne: {
                        filter: { _id: existing._id },
                        update: {
                            $set: {
                                paidDate: now,
                                amount: updatedAmount,
                                collectedBy: collectorId
                            }
                        }
                    }
                });
                updatedResults.push({
                    ...existing,
                    paidDate: now,
                    amount: updatedAmount,
                    collectedBy: collectorId
                });
                updateTransitions.push({
                    oldPaidDate: existing.paidDate,
                    oldAmount: Number(existing.amount || 0),
                    newPaidDate: now,
                    newAmount: Number(updatedAmount || 0)
                });
            } else {
                toInsertDocs.push({
                    family: familyData._id,
                    year: yearNum,
                    month: monthNum,
                    amount: itemAmountNum,
                    paidDate: now,
                    receiptPrinted: false,
                    collectedBy: collectorId
                });
            }
        }

        let insertedResults = [];
        let dupFallback = false;
        const dbOps = [];

        if (toInsertDocs.length > 0) {
            dbOps.push(
                Payment.insertMany(toInsertDocs, { ordered: false })
                    .then((docs) => {
                        insertedResults = docs.map((d) =>
                            typeof d.toObject === "function" ? d.toObject() : d
                        );
                    })
                    .catch(async (err) => {
                        const isDupOnly =
                            err?.code === 11000 ||
                            (err?.name === "MongoBulkWriteError" &&
                                Array.isArray(err.writeErrors) &&
                                err.writeErrors.every((we) => we.code === 11000));
                        if (!isDupOnly) throw err;
                        dupFallback = true;
                        insertedResults = await Payment.find({
                            family: familyData._id,
                            $or: toInsertDocs.map((d) => ({ year: d.year, month: d.month }))
                        })
                            .select(paymentSelect)
                            .lean();
                    })
            );
        }

        if (toUpdateOps.length > 0) {
            dbOps.push(Payment.bulkWrite(toUpdateOps, { ordered: false }));
        }

        await Promise.all(dbOps);

        const cashbookDeltas = new Map();
        for (const t of updateTransitions) {
            accumulateDateDelta(cashbookDeltas, t.oldPaidDate, -t.oldAmount);
            accumulateDateDelta(cashbookDeltas, t.newPaidDate, t.newAmount);
        }
        for (const inserted of insertedResults) {
            if (dupFallback && existingMap.has(`${Number(inserted.year)}_${Number(inserted.month)}`)) {
                continue;
            }
            accumulateDateDelta(cashbookDeltas, inserted.paidDate, Number(inserted.amount || 0));
        }
        await applyCashbookPaymentDeltas(cashbookDeltas);

        invalidateTotalArrearsCache();

        const results = [...updatedResults, ...insertedResults].sort(
            (a, b) => (Number(a.year) - Number(b.year)) || (Number(a.month) - Number(b.month))
        );

        const totalAmount = results.reduce((sum, p) => sum + Number(p.amount || 0), 0);
        const paidMonths = results.map(
            (p) => `${MONTH_NAMES[Number(p.month) - 1] || p.month} ${p.year}`
        );

        if (includeSummary) {
            const mergedMap = new Map(existingMap);
            for (const p of results) {
                mergedMap.set(`${Number(p.year)}_${Number(p.month)}`, p);
            }
            const summary = buildFamilySummary(familyData, Array.from(mergedMap.values()));
            res.status(200).json({ payments: results, summary });
        } else {
            res.status(200).json(results);
        }

        if (results.length > 0) {
            const isBulk = results.length > 1;
            const rangeLabel = isBulk
                ? `${paidMonths[0]} - ${paidMonths[paidMonths.length - 1]}`
                : paidMonths[0];

            await logActivity({
                req,
                action: isBulk ? "PAYMENT_BULK_MARKED" : "PAYMENT_MARKED",
                category: "PAYMENT",
                targetFamily: familyData,
                amount: totalAmount,
                message: isBulk
                    ? `${req.user?.name || "Admin"} marked ${results.length} months paid (${rangeLabel}) for Family ${familyData.familyId} (${familyData.headName}) — Rs. ${totalAmount.toLocaleString()}`
                    : `${req.user?.name || "Admin"} marked ${paidMonths[0]} as paid for Family ${familyData.familyId} (${familyData.headName})`,
                details: {
                    monthsCount: results.length,
                    paidMonths,
                    totalAmount
                }
            });
        }

    } catch (error) {
        console.error("BULK MARK PAYMENT ERROR:", error);
        res.status(500).json({ message: error.message });
    }
};


// ================================
// BULK DELETE PAYMENTS (SINGLE LOG)
// ================================
exports.deleteBulkPayments = async (req, res) => {
    try {
        const { paymentIds, includeSummary = false } = req.body;
        if (!Array.isArray(paymentIds) || paymentIds.length === 0) {
            return res.status(400).json({ message: "paymentIds array is required" });
        }

        const payments = await Payment.find({ _id: { $in: paymentIds } })
            .populate("family")
            .sort({ year: 1, month: 1 })
            .lean();

        if (payments.length === 0) {
            return res.json({ message: "Payments removed", deletedCount: 0 });
        }

        const deleteRes = await Payment.deleteMany({ _id: { $in: paymentIds } });
        if (!deleteRes || deleteRes.deletedCount !== 0) {
            const cashbookDeltas = new Map();
            for (const p of payments) {
                accumulateDateDelta(cashbookDeltas, p.paidDate, -Number(p.amount || 0));
            }
            await applyCashbookPaymentDeltas(cashbookDeltas);
        }
        invalidateTotalArrearsCache();

        const fam = payments[0].family;
        const totalAmount = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
        const removedMonths = payments.map(
            p => `${MONTH_NAMES[p.month - 1] || p.month} ${p.year}`
        );

        let summary;
        if (includeSummary && fam?._id) {
            const remaining = await Payment.find({ family: fam._id })
                .select("_id year month amount paidDate receiptPrinted")
                .lean();
            summary = buildFamilySummary(fam, remaining);
        }

        res.json(
            includeSummary
                ? { message: "Payments removed", deletedCount: payments.length, summary }
                : { message: "Payments removed", deletedCount: payments.length }
        );

        await logActivity({
            req,
            action: payments.length > 1 ? "PAYMENT_BULK_DELETED" : "PAYMENT_DELETED",
            category: "PAYMENT",
            targetFamily: fam || null,
            amount: totalAmount,
            message: payments.length > 1
                ? `${req.user?.name || "Admin"} removed ${payments.length} payments (${removedMonths[0]} - ${removedMonths[removedMonths.length - 1]}) for Family ${fam?.familyId || "N/A"} (${fam?.headName || "N/A"})`
                : `${req.user?.name || "Admin"} removed payment ${removedMonths[0]} for Family ${fam?.familyId || "N/A"} (${fam?.headName || "N/A"})`,
            details: {
                monthsCount: payments.length,
                paidMonths: removedMonths,
                totalAmount
            }
        });
    } catch (error) {
        console.error("BULK DELETE PAYMENT ERROR:", error);
        res.status(500).json({ message: error.message });
    }
};


// ================================
// TOGGLE PAYMENT STATUS
// ================================
exports.togglePaymentStatus = async (req, res) => {
    try {
        const payment = await Payment.findById(req.params.id);

        if (!payment) {
            return res.status(404).json({ message: "Payment not found" });
        }

        payment.paid = !payment.paid;
        await payment.save();

        res.json(payment);

    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};


// ================================
// GET PAYMENTS BY FAMILY + YEAR
// ================================
exports.getPayments = async (req, res) => {
    try {
        const familyId = req.params.familyId;
        const year = Number(req.params.year);

        if (!familyId || !year) {
            return res.status(400).json({
                message: "Family and year required"
            });
        }

        const payments = await Payment.find({
            family: familyId,
            year
        })
            .sort({ month: 1 })
            .lean();

        res.json(payments);

    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};


// ================================
// MARK RECEIPT AS PRINTED + SEND SMS
// ================================
exports.markReceiptPrinted = async (req, res) => {
    try {
        const payment = await Payment.findByIdAndUpdate(
            req.params.id,
            { $set: { receiptPrinted: true } },
            { new: true }
        )
            .populate("family")
            .lean();

        if (!payment) {
            return res.status(404).json({
                message: "Payment not found"
            });
        }

        const { months, year, sessionItems } = req.body;
        const actorUser = req.user;
        const reqHeaders = req.headers;

        res.json({
            message: "Receipt printed & SMS queued",
            payment
        });

        if (payment.family && payment.family.phone) {
            dispatchPaymentSMSAndLog({
                actorUser,
                reqHeaders,
                payment,
                family: payment.family,
                months,
                year,
                sessionItems,
                action: "SMS_PAYMENT_RECEIPT",
                logVerb: "printed receipt & sent SMS to"
            }).catch((err) => {
                console.error("BACKGROUND PRINT SMS ERROR:", err.message);
            });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};


// ================================
// PAYMENT SUMMARY
// ================================
exports.getPaymentSummary = async (req, res) => {
    try {
        const { familyId } = req.params;

        const rawValue = String(familyId || "").trim();
        const value = rawValue.toUpperCase();

        const family = await Family.findOne({
            $or: [
                { familyId: rawValue },
                { familyId: value },
                { nic: { $regex: `^${escapeRegex(value)}$`, $options: "i" } }
            ]
        }).lean();

        if (!family) {
            return res.status(404).json({ message: "Family not found" });
        }

        const payments = await Payment.find({
            family: family._id
        })
            .select("_id year month amount paidDate receiptPrinted")
            .sort({ year: -1, month: -1 })
            .lean();

        return res.json(buildFamilySummary(family, payments));

    } catch (err) {
        console.error("Summary Error:", err);
        res.status(500).json({ message: err.message });
    }
};


// ================================
// MANUAL SMS SEND
// ================================
exports.sendPaymentSMS = async (req, res) => {
    try {
        const payment = await Payment.findById(req.params.id)
            .populate("family")
            .lean();

        if (!payment) {
            return res.status(404).json({ message: "Payment not found" });
        }

        const family = payment.family;
        if (!family || !family.phone) {
            return res.status(400).json({ message: "Family phone not found" });
        }

        const cleanPhone = formatSriLankanPhone(family.phone);
        if (!cleanPhone.startsWith("94") || cleanPhone.length !== 11) {
            return res.status(400).json({ message: "Invalid family phone number format" });
        }

        const { months, year, sessionItems } = req.body;
        const actorUser = req.user;
        const reqHeaders = req.headers;

        res.json({
            success: true,
            message: "SMS receipt sent successfully"
        });

        dispatchPaymentSMSAndLog({
            actorUser,
            reqHeaders,
            payment,
            family,
            months,
            year,
            sessionItems,
            action: "SMS_PAYMENT",
            logVerb: "sent payment SMS to"
        }).catch((err) => {
            console.error("BACKGROUND SEND PAYMENT SMS ERROR:", err.message);
        });
    } catch (error) {
        console.error("SEND PAYMENT SMS ERROR:", error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};


// ================================
// DELETE PAYMENT
// ================================
exports.deletePayment = async (req, res) => {
    try {
        const includeSummary = req.query?.includeSummary === "true";
        const payment = await Payment.findByIdAndDelete(req.params.id)
            .populate("family")
            .lean();

        if (payment) {
            const cashbookDeltas = new Map();
            accumulateDateDelta(cashbookDeltas, payment.paidDate, -Number(payment.amount || 0));
            await applyCashbookPaymentDeltas(cashbookDeltas);
        }
        invalidateTotalArrearsCache();

        let summary;
        if (includeSummary && payment?.family?._id) {
            const remaining = await Payment.find({ family: payment.family._id })
                .select("_id year month amount paidDate receiptPrinted")
                .lean();
            summary = buildFamilySummary(payment.family, remaining);
        }

        res.json(
            includeSummary
                ? { message: "Payment removed", summary }
                : { message: "Payment removed" }
        );

        if (payment) {
            const fam = payment.family;
            await logActivity({
                req,
                action: "PAYMENT_DELETED",
                category: "PAYMENT",
                targetFamily: fam || null,
                amount: payment.amount,
                message: `${req.user?.name || "Admin"} removed payment ${MONTH_NAMES[payment.month - 1] || payment.month} ${payment.year} for Family ${fam?.familyId || "N/A"} (${fam?.headName || "N/A"})`,
                details: { year: payment.year, month: payment.month }
            });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};


const MIN_UNPAID_MONTHS_FOR_ARREARS_SMS = 3;

async function fetchPaidStatsByFamily() {
    const paidAgg = await Payment.aggregate([
        { $match: { year: { $gte: START_YEAR }, amount: { $gt: 0 } } },
        { $group: { _id: { family: "$family", year: "$year", month: "$month" } } },
        { $group: { _id: { family: "$_id.family", year: "$_id.year" }, count: { $sum: 1 } } }
    ]);

    const statsByFamily = new Map();
    for (const row of paidAgg) {
        const famKey = String(row._id.family);
        const yearNum = Number(row._id.year);
        const cnt = Number(row.count || 0);
        if (!statsByFamily.has(famKey)) {
            statsByFamily.set(famKey, { paidMonthsCount: 0, paidCountByYear: new Map() });
        }
        const entry = statsByFamily.get(famKey);
        entry.paidMonthsCount += cnt;
        entry.paidCountByYear.set(yearNum, (entry.paidCountByYear.get(yearNum) || 0) + cnt);
    }

    return statsByFamily;
}


// ================================
// TOTAL ARREARS OF ALL FAMILIES
// ================================
exports.getTotalArrearsAllFamilies = async (req, res) => {
    try {
        const now = new Date();
        if (totalArrearsCache.value !== null && totalArrearsCache.expiresAt > now.getTime()) {
            return res.json({ totalArrears: totalArrearsCache.value });
        }

        const [families, statsByFamily] = await Promise.all([
            Family.find()
                .select("_id monthlyAmount previousMonthlyAmount monthlyAmountEffectiveYear manualArrears")
                .lean(),
            fetchPaidStatsByFamily()
        ]);

        let totalArrears = 0;
        for (const fam of families) {
            const stats = statsByFamily.get(String(fam._id));
            totalArrears += calculateArrearsFromPaidCounts(fam, stats, now).totalArrears;
        }

        totalArrearsCache = {
            value: totalArrears,
            expiresAt: now.getTime() + TOTAL_ARREARS_CACHE_TTL_MS
        };

        res.json({ totalArrears });

    } catch (error) {
        console.error("TOTAL ARREARS ERROR:", error);
        res.status(500).json({ message: error.message });
    }
};


exports.sendAllArrearsSMS = async (req, res) => {
    try {
        const now = new Date();

        const [families, statsByFamily] = await Promise.all([
            Family.find()
                .select("_id familyId headName phone monthlyAmount previousMonthlyAmount monthlyAmountEffectiveYear manualArrears")
                .lean(),
            fetchPaidStatsByFamily()
        ]);

        let totalFamilies = 0;
        let sent = 0;
        let skipped = 0;
        let failed = 0;

        for (const family of families) {
            totalFamilies++;

            try {
                const stats = statsByFamily.get(String(family._id));
                const { totalArrears, unpaidMonths } = calculateArrearsFromPaidCounts(
                    family,
                    stats,
                    now
                );

                // Only send arrears reminders when a family has strictly more than 3 unpaid months
                if (unpaidMonths <= MIN_UNPAID_MONTHS_FOR_ARREARS_SMS || totalArrears <= 0) {
                    skipped++;
                    continue;
                }

                if (!family.phone) {
                    failed++;
                    continue;
                }

                const phone =
                    "94" + family.phone.replace(/^0/, "");

                const message =
                    `Muhiyaddeen Jummah Masjid, Koledanda

Dear ${family.headName},

Our records show an outstanding arrears amount of Rs.${totalArrears.toLocaleString()}.

Kindly make the payment at your earliest convenience.

If payment has already been made, please ignore this reminder.

Jazakallah Khair.`;

                await sendSMS(phone, message);

                await logActivity({
                    req,
                    action: "SMS_ARREARS_REMINDER",
                    category: "SMS",
                    targetFamily: family,
                    amount: totalArrears,
                    message: `${req.user?.name || "Admin"} sent arrears SMS to Family ${family.familyId} (${family.headName}) — Rs. ${totalArrears.toLocaleString()}`,
                    details: { phone, totalArrears, unpaidMonths }
                });

                sent++;

            } catch (err) {

                console.error(
                    "SMS Error:",
                    family.familyId,
                    err.message
                );

                failed++;
            }
        }

        await logActivity({
            req,
            action: "SMS_BULK_ARREARS",
            category: "SMS",
            message: `${req.user?.name || "Admin"} sent bulk arrears SMS (>3 unpaid months: ${sent} sent, ${skipped} skipped, ${failed} failed)`,
            details: {
                totalFamilies,
                sent,
                skipped,
                failed,
                minUnpaidMonthsExclusive: MIN_UNPAID_MONTHS_FOR_ARREARS_SMS
            }
        });

        res.json({
            success: true,
            totalFamilies,
            sent,
            skipped,
            failed
        });

    } catch (err) {

        console.error(err);

        res.status(500).json({
            success: false,
            message: err.message
        });
    }
};

