const Payment = require("../models/Payment");
const Income = require("../models/Income");
const Expense = require("../models/Expense");
const AccountAdjustment = require("../models/AccountAdjustment");
const { logActivity } = require("../utils/activityLogger");
const { toUtcDateKey } = require("../utils/cashbookSync");

exports.getAccounts = async (req, res) => {
    try {
        const { year, month } = req.params;

        const start = new Date(Date.UTC(year, month - 1, 1));
        const end = new Date(Date.UTC(year, month, 1));

        const startDateStr = `${year}-${String(month).padStart(2, "0")}-01`;
        const endDateStr = `${year}-${String(month).padStart(2, "0")}-31`;

        // =============================
        // PARALLEL OPENING BALANCE + CURRENT MONTH QUERIES
        // =============================
        const [
            previousPayments,
            previousIncomes,
            previousExpenses,
            pastAdjustments,
            payments,
            incomes,
            expenses,
            currentAdjustments
        ] = await Promise.all([
            Payment.aggregate([
                { $match: { paidDate: { $lt: start } } },
                { $group: { _id: null, total: { $sum: "$amount" } } }
            ]),
            Income.aggregate([
                { $match: { date: { $lt: start } } },
                { $group: { _id: null, total: { $sum: "$amount" } } }
            ]),
            Expense.aggregate([
                { $match: { date: { $lt: start } } },
                { $group: { _id: null, total: { $sum: "$amount" } } }
            ]),
            AccountAdjustment.find({ date: { $lt: startDateStr } }).lean(),
            Payment.find({ paidDate: { $gte: start, $lt: end } })
                .select("paidDate amount")
                .lean(),
            Income.find({ date: { $gte: start, $lt: end } })
                .select("date description amount")
                .lean(),
            Expense.find({ date: { $gte: start, $lt: end } })
                .select("date description amount")
                .lean(),
            AccountAdjustment.find({
                date: { $gte: startDateStr, $lte: endDateStr }
            }).lean()
        ]);

        const totalPrevPayments = previousPayments[0]?.total || 0;
        const totalPrevIncomes = previousIncomes[0]?.total || 0;
        const totalPrevExpenses = previousExpenses[0]?.total || 0;

        // Apply any manual cashbook adjustments before this month in a single batch query
        let pastAdjDifference = 0;
        if (pastAdjustments.length > 0) {
            const pastDateRanges = pastAdjustments.map((adj) => ({
                paidDate: {
                    $gte: new Date(`${adj.date}T00:00:00.000Z`),
                    $lte: new Date(`${adj.date}T23:59:59.999Z`)
                }
            }));
            const rawPastPayments = await Payment.find({ $or: pastDateRanges })
                .select("paidDate amount")
                .lean();
            const rawTotalByDate = new Map();
            for (const p of rawPastPayments) {
                const key = toUtcDateKey(p.paidDate);
                if (key) {
                    rawTotalByDate.set(key, (rawTotalByDate.get(key) || 0) + Number(p.amount || 0));
                }
            }
            for (const adj of pastAdjustments) {
                const rawTotal = rawTotalByDate.get(adj.date) || 0;
                const effectiveAmount = adj.isDeleted ? 0 : adj.amount;
                pastAdjDifference += (effectiveAmount - rawTotal);
            }
        }

        const openingBalance =
            totalPrevPayments +
            totalPrevIncomes -
            totalPrevExpenses +
            pastAdjDifference;

        const adjMap = {};
        currentAdjustments.forEach(a => {
            adjMap[a.date] = a;
        });

        // =============================
        // FAST DATE FORMAT FUNCTION
        // =============================

        const formatDate = (d) => toUtcDateKey(d);

        const transactions = [];

        // =============================
        // GROUP PAYMENTS BY DATE
        // =============================

        const paymentMap = {};

        payments.forEach(p => {
            const date = formatDate(p.paidDate);

            if (!paymentMap[date]) {
                paymentMap[date] = {
                    total: 0,
                    originalDate: p.paidDate
                };
            }

            paymentMap[date].total += Number(p.amount || 0);
        });

        Object.keys(paymentMap).forEach(date => {
            const adj = adjMap[date];
            if (adj && adj.isDeleted) {
                return; // Skipped / deleted from cashbook
            }

            const description = adj ? adj.description : "Monthly Payment";
            const amount = adj ? adj.amount : paymentMap[date].total;
            const _id = adj ? adj._id : date;

            transactions.push({
                _id,
                date,
                originalDate: paymentMap[date].originalDate,
                type: "payment",
                description,
                remarks: "",
                amount
            });
        });

        // Add any adjustments for dates with 0 raw payments
        currentAdjustments.forEach(adj => {
            if (!paymentMap[adj.date] && !adj.isDeleted && adj.amount > 0) {
                transactions.push({
                    _id: adj._id,
                    date: adj.date,
                    originalDate: new Date(`${adj.date}T12:00:00.000Z`),
                    type: "payment",
                    description: adj.description,
                    remarks: "",
                    amount: adj.amount
                });
            }
        });

        // =============================
        // ADD INCOMES
        // =============================

        incomes.forEach(i => {
            transactions.push({
                _id: i._id,
                date: formatDate(i.date),
                originalDate: i.date,
                type: "income",
                description: i.description,
                remarks: "",
                amount: Number(i.amount || 0)
            });
        });

        // =============================
        // ADD EXPENSES
        // =============================

        expenses.forEach(e => {
            transactions.push({
                _id: e._id,
                date: formatDate(e.date),
                originalDate: e.date,
                type: "expense",
                description: e.description,
                remarks: "",
                amount: Number(e.amount || 0)
            });
        });

        // =============================
        // SORT TRANSACTIONS BY DATE
        // =============================

        transactions.sort((a, b) => {
            return new Date(a.originalDate) - new Date(b.originalDate);
        });

        // =============================
        // RESPONSE
        // =============================

        res.json({
            openingBalance,
            transactions
        });

    } catch (error) {
        console.error("GET ACCOUNTS ERROR:", error);
        res.status(500).json({
            message: "Failed to load accounts"
        });
    }
};

// =============================
// UPDATE MONTHLY PAYMENT IN CASHBOOK
// =============================
exports.updatePaymentAccount = async (req, res) => {
    try {
        const { date } = req.params;
        const { description, amount } = req.body;

        if (!date) {
            return res.status(400).json({ message: "Date is required" });
        }

        const existing = await AccountAdjustment.findOne({ date }).lean();

        const adj = await AccountAdjustment.findOneAndUpdate(
            { date },
            {
                date,
                description: description || "Monthly Payment",
                amount: Number(amount) || 0,
                isDeleted: false
            },
            { upsert: true, new: true }
        );

        await logActivity({
            req,
            action: "ACCOUNT_PAYMENT_UPDATED",
            category: "ACCOUNTS",
            amount: adj.amount,
            message: `${req.user?.name || "Admin"} edited cashbook monthly payment for ${date} (${adj.description}: Rs. ${adj.amount.toLocaleString()})`,
            details: {
                date,
                changes: [
                    ...(existing && existing.description !== adj.description
                        ? [{ field: "description", label: "Description", from: existing.description || "(empty)", to: adj.description }]
                        : !existing
                            ? [{ field: "description", label: "Description", from: "(raw)", to: adj.description }]
                            : []),
                    {
                        field: "amount",
                        label: "Amount",
                        from: existing ? existing.amount : "(raw)",
                        to: adj.amount
                    }
                ]
            }
        });

        res.json({
            success: true,
            message: "Monthly payment updated in cash book",
            adjustment: adj
        });
    } catch (error) {
        console.error("Update payment in accounts error:", error);
        res.status(500).json({
            message: error.message || "Failed to update payment in accounts"
        });
    }
};

// =============================
// DELETE MONTHLY PAYMENT FROM CASHBOOK
// =============================
exports.deletePaymentAccount = async (req, res) => {
    try {
        const { date } = req.params;

        if (!date) {
            return res.status(400).json({ message: "Date is required" });
        }

        const existing = await AccountAdjustment.findOne({ date }).lean();

        const adj = await AccountAdjustment.findOneAndUpdate(
            { date },
            {
                date,
                description: "Monthly Payment (Removed)",
                amount: 0,
                isDeleted: true
            },
            { upsert: true, new: true }
        );

        await logActivity({
            req,
            action: "ACCOUNT_PAYMENT_DELETED",
            category: "ACCOUNTS",
            amount: existing?.amount,
            message: `${req.user?.name || "Admin"} removed cashbook monthly payment for ${date}`,
            details: {
                date,
                previousDescription: existing?.description || "Monthly Payment",
                previousAmount: existing?.amount ?? 0
            }
        });

        res.json({
            success: true,
            message: "Monthly payment removed from cash book",
            adjustment: adj
        });
    } catch (error) {
        console.error("Delete payment in accounts error:", error);
        res.status(500).json({
            message: error.message || "Failed to delete payment from accounts"
        });
    }
};
