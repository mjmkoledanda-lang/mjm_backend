const Payment = require("../models/Payment");
const Family = require("../models/Family");
const sendSMS = require("../utils/sendSMS");
const { calculateFamilyArrears } = require("../utils/arrearsHelper");
const { logActivity } = require("../utils/activityLogger");

const MONTH_NAMES = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
];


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

        let familyData;

        if (nic) {
            const cleanNIC = nic.trim().toUpperCase();

            familyData = await Family.findOne({
                nic: { $regex: `^${cleanNIC}$`, $options: "i" }
            });
        }

        if (!familyData && family) {
            familyData = await Family.findById(family);
        }

        if (!familyData) {
            return res.status(404).json({ message: "Family not found" });
        }

        const yearNum = Number(year);
        const monthNum = Number(month);
        const amountNum = Number(familyData.monthlyAmount || 0);

        let payment = await Payment.findOne({
            family: familyData._id,
            year: yearNum,
            month: monthNum
        });

        if (payment) {
            payment.paidDate = new Date();
            // Preserve historical payment amount if already recorded
            if (!payment.amount || payment.amount <= 0) {
                payment.amount = amountNum;
            }

            // 🔥 TRACK WHO UPDATED
            payment.collectedBy = req.user._id;

            await payment.save();
        } else {
            payment = await Payment.create({
                family: familyData._id,
                year: yearNum,
                month: monthNum,
                amount: amountNum,
                paidDate: new Date(),
                receiptPrinted: false,

                // 🔥 TRACK WHO CREATED
                collectedBy: req.user._id
            });
        }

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
        const { nic, family, months } = req.body;

        if ((!nic && !family) || !Array.isArray(months) || months.length === 0) {
            return res.status(400).json({
                message: "NIC or Family, and a non-empty months array are required"
            });
        }

        let familyData;
        if (nic) {
            const cleanNIC = nic.trim().toUpperCase();
            familyData = await Family.findOne({
                nic: { $regex: `^${cleanNIC}$`, $options: "i" }
            });
        }
        if (!familyData && family) {
            familyData = await Family.findById(family);
        }
        if (!familyData) {
            return res.status(404).json({ message: "Family not found" });
        }

        const amountNum = Number(familyData.monthlyAmount || 0);

        // Deduplicate & sort chronologically
        const seen = new Set();
        const sortedItems = [];
        for (const item of months) {
            const y = Number(item.year);
            const m = Number(item.month);
            if (!y || !m || m < 1 || m > 12) continue;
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

        const results = [];
        const now = new Date();

        for (const { year: yearNum, month: monthNum } of sortedItems) {
            let payment = await Payment.findOne({
                family: familyData._id,
                year: yearNum,
                month: monthNum
            });

            if (payment) {
                payment.paidDate = now;
                if (!payment.amount || payment.amount <= 0) {
                    payment.amount = amountNum;
                }
                payment.collectedBy = req.user._id;
                await payment.save();
            } else {
                payment = await Payment.create({
                    family: familyData._id,
                    year: yearNum,
                    month: monthNum,
                    amount: amountNum,
                    paidDate: now,
                    receiptPrinted: false,
                    collectedBy: req.user._id
                });
            }
            results.push(payment);
        }

        const totalAmount = results.reduce((sum, p) => sum + Number(p.amount || 0), 0);
        const paidMonths = sortedItems.map(
            ({ year, month }) => `${MONTH_NAMES[month - 1] || month} ${year}`
        );

        res.status(200).json(results);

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
        const { paymentIds } = req.body;
        if (!Array.isArray(paymentIds) || paymentIds.length === 0) {
            return res.status(400).json({ message: "paymentIds array is required" });
        }

        const payments = await Payment.find({ _id: { $in: paymentIds } })
            .populate("family")
            .sort({ year: 1, month: 1 });

        if (payments.length === 0) {
            return res.json({ message: "Payments removed", deletedCount: 0 });
        }

        await Payment.deleteMany({ _id: { $in: paymentIds } });

        const fam = payments[0].family;
        const totalAmount = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
        const removedMonths = payments.map(
            p => `${MONTH_NAMES[p.month - 1] || p.month} ${p.year}`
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

        res.json({ message: "Payments removed", deletedCount: payments.length });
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
        }).sort({ month: 1 });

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
        const payment = await Payment.findById(req.params.id);

        if (!payment) {
            return res.status(404).json({
                message: "Payment not found"
            });
        }

        payment.receiptPrinted = true;
        await payment.save();

        const family = await Family.findById(payment.family);

        if (family && family.phone) {
            const phone = "94" + family.phone.replace(/^0/, "");

            const { months, year } = req.body;

            const monthNames = [
                "Jan","Feb","Mar","Apr","May","Jun",
                "Jul","Aug","Sep","Oct","Nov","Dec"
            ];

            let paidFor = "N/A";

            if (months && months.length > 0) {
                const uniqueMonths = [...new Set(months)].sort((a, b) => a - b);

                paidFor = uniqueMonths
                    .map(m => `${monthNames[m - 1]} ${year}`)
                    .join(", ");
            }

            const payments = await Payment.find({
                family: family._id
            });

            const { totalArrears } = calculateFamilyArrears(family, payments);

            const amount =
                (months?.length || 1) * Number(family.monthlyAmount || 0);

            const message = `Payment Receipt

Family ID: ${family.familyId}
Name: ${family.headTitle ? family.headTitle + " " : ""}${family.headName}

Paid For: ${paidFor}

Amount: Rs.${amount.toLocaleString()}
Total Arrears: Rs.${totalArrears.toLocaleString()}

Jazakallah Khair.`;

            await sendSMS(phone, message);

            await logActivity({
                req,
                action: "SMS_PAYMENT_RECEIPT",
                category: "SMS",
                targetFamily: family,
                amount,
                message: `${req.user?.name || "Admin"} printed receipt & sent SMS to Family ${family.familyId} (${family.headName}) for ${paidFor}`,
                details: { phone, paidFor, months, year }
            });
        }

        res.json({
            message: "Receipt printed & SMS sent",
            payment
        });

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

        // 🔥 Treat param as NIC
        const value = familyId.trim().toUpperCase();

        const family = await Family.findOne({
            $or: [
                { familyId: value }, // supports old Family ID
                { nic: { $regex: `^${value}$`, $options: "i" } } // supports NIC
            ]
        });

        if (!family) {
            return res.status(404).json({ message: "Family not found" });
        }

        const payments = await Payment.find({
            family: family._id
        }).sort({ year: -1, month: -1 });

        const arrearsInfo = calculateFamilyArrears(family, payments);

        const lastPayment = payments.length > 0 ? payments[0] : null;

        return res.json({
            lastPaymentDate: lastPayment ? lastPayment.paidDate : null,
            lastPaidMonth: lastPayment
                ? `${lastPayment.month}/${lastPayment.year}`
                : null,
            totalArrears: arrearsInfo.totalArrears,
            arrearsAfter2020: arrearsInfo.arrearsAfter2020,
            manualArrears: arrearsInfo.manualArrears,
            unpaidMonths: arrearsInfo.unpaidMonths,
            paidMonthsCount: arrearsInfo.paidMonthsCount
        });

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
        const payment = await Payment.findById(req.params.id);

        if (!payment) {
            return res.status(404).json({ message: "Payment not found" });
        }

        const family = await Family.findById(payment.family);

        if (!family || !family.phone) {
            return res.status(400).json({ message: "Family phone not found" });
        }

        const phone = "94" + family.phone.replace(/^0/, "");

        const { months, year } = req.body;

        const monthNames = [
            "Jan","Feb","Mar","Apr","May","Jun",
            "Jul","Aug","Sep","Oct","Nov","Dec"
        ];

        let paidFor = "N/A";

        if (months && months.length > 0) {
            const uniqueMonths = [...new Set(months)].sort((a, b) => a - b);

            paidFor = uniqueMonths
                .map(m => `${monthNames[m - 1]} ${year}`)
                .join(", ");
        }

        const payments = await Payment.find({
            family: family._id
        });

        const { totalArrears } = calculateFamilyArrears(family, payments);

        const amount =
            (months?.length || 1) * Number(family.monthlyAmount || 0);

        const message = `Payment Receipt

Family ID: ${family.familyId}
Name: ${family.headTitle ? family.headTitle + " " : ""}${family.headName}

Paid For: ${paidFor}

Amount: Rs.${amount.toLocaleString()}
Total Arrears: Rs.${totalArrears.toLocaleString()}

Jazakallah Khair.`;

        await sendSMS(phone, message);

        await logActivity({
            req,
            action: "SMS_PAYMENT",
            category: "SMS",
            targetFamily: family,
            amount,
            message: `${req.user?.name || "Admin"} sent payment SMS to Family ${family.familyId} (${family.headName}) for ${paidFor}`,
            details: { phone, paidFor, months, year }
        });

        res.json({
            success: true,
            message: "SMS sent successfully"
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
        const payment = await Payment.findById(req.params.id).populate("family");
        await Payment.findByIdAndDelete(req.params.id);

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

        res.json({ message: "Payment removed" });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};


// ================================
// TOTAL ARREARS OF ALL FAMILIES
// ================================
exports.getTotalArrearsAllFamilies = async (req, res) => {
    try {
        const START_YEAR = 2020;
        const START_MONTH = 1;

        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1;

        const totalMonths =
            (currentYear - START_YEAR) * 12 +
            (currentMonth - START_MONTH + 1);

        const result = await Family.aggregate([
            {
                $lookup: {
                    from: "payments",
                    localField: "_id",
                    foreignField: "family",
                    as: "payments"
                }
            },
            {
                $addFields: {
                    paidMonthsCount: {
                        $size: {
                            $setUnion: {
                                $map: {
                                    input: {
                                        $filter: {
                                            input: "$payments",
                                            as: "p",
                                            cond: {
                                                $and: [
                                                    { $gte: ["$$p.year", 2020] },
                                                    { $gt: ["$$p.amount", 0] }
                                                ]
                                            }
                                        }
                                    },
                                    as: "p",
                                    in: {
                                        $concat: [
                                            { $toString: "$$p.year" },
                                            "_",
                                            { $toString: "$$p.month" }
                                        ]
                                    }
                                }
                            }
                        }
                    }
                }
            },
            {
                $addFields: {
                    unpaidMonths: {
                        $max: [
                            { $subtract: [totalMonths, "$paidMonthsCount"] },
                            0
                        ]
                    }
                }
            },
            {
                $addFields: {
                    arrearsAfter2020: {
                        $multiply: [
                            "$unpaidMonths",
                            {
                                $convert: {
                                    input: { $ifNull: ["$monthlyAmount", 0] },
                                    to: "double",
                                    onError: 0,
                                    onNull: 0
                                }
                            }
                        ]
                    }
                }
            },
            {
                $addFields: {
                    totalFamilyArrears: {
                        $add: [
                            "$arrearsAfter2020",
                            {
                                $convert: {
                                    input: { $ifNull: ["$manualArrears", 0] },
                                    to: "double",
                                    onError: 0,
                                    onNull: 0
                                }
                            }
                        ]
                    }
                }
            },
            {
                $group: {
                    _id: null,
                    totalArrears: { $sum: "$totalFamilyArrears" }
                }
            }
        ]);

        const totalArrears = result.length ? result[0].totalArrears : 0;

        res.json({ totalArrears });

    } catch (error) {
        console.error("TOTAL ARREARS ERROR:", error);
        res.status(500).json({ message: error.message });
    }
};


exports.sendAllArrearsSMS = async (req, res) => {
    try {

        const START_YEAR = 2020;
        const START_MONTH = 1;

        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1;

        const totalMonths =
            (currentYear - START_YEAR) * 12 +
            (currentMonth - START_MONTH + 1);

        const families = await Family.find();

        let totalFamilies = 0;
        let sent = 0;
        let skipped = 0;
        let failed = 0;

        for (const family of families) {

            totalFamilies++;

            try {

                const payments = await Payment.find({
                    family: family._id
                });

                const { totalArrears } = calculateFamilyArrears(family, payments, now);

                if (totalArrears <= 0) {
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
                    details: { phone, totalArrears }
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
            message: `${req.user?.name || "Admin"} sent bulk arrears SMS (${sent} sent, ${skipped} skipped, ${failed} failed)`,
            details: { totalFamilies, sent, skipped, failed }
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

