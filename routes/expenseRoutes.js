const express = require("express");
const router = express.Router();
const Expense = require("../models/Expense");
const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");
const { logActivity, computeChanges } = require("../utils/activityLogger");

// All expense operations require an authorized admin session
router.use(protect);
router.use(authorizeRoles("superadmin", "admin"));

// =============================
// ADD EXPENSE
// =============================

router.post("/", async (req, res) => {

    try {

        const expense = new Expense({
            description: req.body.description,
            amount: req.body.amount
        });

        await expense.save();

        await logActivity({
            req,
            action: "EXPENSE_ADDED",
            category: "ACCOUNTS",
            amount: Number(expense.amount) || 0,
            message: `${req.user?.name || "Admin"} added expense "${expense.description}" (Rs. ${Number(expense.amount || 0).toLocaleString()})`,
            details: { description: expense.description, amount: expense.amount }
        });

        res.json(expense);

    } catch (error) {

        res.status(500).json({
            message: "Failed to add expense"
        });

    }

});


// =============================
// UPDATE EXPENSE
// =============================

router.put("/:id", async (req, res) => {

    try {

        const existing = await Expense.findById(req.params.id).lean();
        const expense = await Expense.findByIdAndUpdate(
            req.params.id,
            {
                description: req.body.description,
                amount: req.body.amount
            },
            { new: true }
        );

        if (expense) {
            const changes = computeChanges(
                existing,
                { description: req.body.description, amount: req.body.amount },
                { description: "Description", amount: "Amount" }
            );
            await logActivity({
                req,
                action: "EXPENSE_UPDATED",
                category: "ACCOUNTS",
                amount: Number(expense.amount) || 0,
                message: `${req.user?.name || "Admin"} edited expense "${expense.description}" (Rs. ${Number(expense.amount || 0).toLocaleString()})`,
                details: { changes }
            });
        }

        res.json(expense);

    } catch (error) {

        res.status(500).json({
            message: "Failed to update expense"
        });

    }

});


// =============================
// DELETE EXPENSE
// =============================

router.delete("/:id", async (req, res) => {

    try {

        const deleted = await Expense.findByIdAndDelete(req.params.id);

        if (deleted) {
            await logActivity({
                req,
                action: "EXPENSE_DELETED",
                category: "ACCOUNTS",
                amount: Number(deleted.amount) || 0,
                message: `${req.user?.name || "Admin"} deleted expense "${deleted.description}" (Rs. ${Number(deleted.amount || 0).toLocaleString()})`,
                details: { description: deleted.description, amount: deleted.amount }
            });
        }

        res.json({
            message: "Expense deleted successfully"
        });

    } catch (error) {

        res.status(500).json({
            message: "Failed to delete expense"
        });

    }

});


// =============================
// GET ALL EXPENSES (optional)
// =============================

router.get("/", async (req, res) => {

    try {

        const expenses = await Expense.find().sort({ date: -1 });

        res.json(expenses);

    } catch (error) {

        res.status(500).json({
            message: "Failed to fetch expenses"
        });

    }

});


module.exports = router;