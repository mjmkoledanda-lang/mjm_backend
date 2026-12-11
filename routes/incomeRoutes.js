const express = require("express");
const router = express.Router();
const Income = require("../models/Income");
const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");
const { logActivity, computeChanges } = require("../utils/activityLogger");

// All income operations require an authorized admin session
router.use(protect);
router.use(authorizeRoles("superadmin", "admin"));

// =============================
// ADD INCOME
// =============================

router.post("/", async (req, res) => {

    try {

        const income = new Income({
            description: req.body.description,
            amount: req.body.amount
        });

        await income.save();

        await logActivity({
            req,
            action: "INCOME_ADDED",
            category: "ACCOUNTS",
            amount: Number(income.amount) || 0,
            message: `${req.user?.name || "Admin"} added income "${income.description}" (Rs. ${Number(income.amount || 0).toLocaleString()})`,
            details: { description: income.description, amount: income.amount }
        });

        res.json(income);

    } catch (error) {

        res.status(500).json({
            message: "Failed to add income"
        });

    }

});


// =============================
// UPDATE INCOME
// =============================

router.put("/:id", async (req, res) => {

    try {

        const existing = await Income.findById(req.params.id).lean();
        const income = await Income.findByIdAndUpdate(
            req.params.id,
            {
                description: req.body.description,
                amount: req.body.amount
            },
            { new: true }
        );

        if (income) {
            const changes = computeChanges(
                existing,
                { description: req.body.description, amount: req.body.amount },
                { description: "Description", amount: "Amount" }
            );
            await logActivity({
                req,
                action: "INCOME_UPDATED",
                category: "ACCOUNTS",
                amount: Number(income.amount) || 0,
                message: `${req.user?.name || "Admin"} edited income "${income.description}" (Rs. ${Number(income.amount || 0).toLocaleString()})`,
                details: { changes }
            });
        }

        res.json(income);

    } catch (error) {

        res.status(500).json({
            message: "Failed to update income"
        });

    }

});


// =============================
// DELETE INCOME
// =============================

router.delete("/:id", async (req, res) => {

    try {

        const deleted = await Income.findByIdAndDelete(req.params.id);

        if (deleted) {
            await logActivity({
                req,
                action: "INCOME_DELETED",
                category: "ACCOUNTS",
                amount: Number(deleted.amount) || 0,
                message: `${req.user?.name || "Admin"} deleted income "${deleted.description}" (Rs. ${Number(deleted.amount || 0).toLocaleString()})`,
                details: { description: deleted.description, amount: deleted.amount }
            });
        }

        res.json({
            message: "Income deleted successfully"
        });

    } catch (error) {

        res.status(500).json({
            message: "Failed to delete income"
        });

    }

});


// =============================
// GET ALL INCOME (optional)
// =============================

router.get("/", async (req, res) => {

    try {

        const incomes = await Income.find().sort({ date: -1 });

        res.json(incomes);

    } catch (error) {

        res.status(500).json({
            message: "Failed to fetch income"
        });

    }

});


module.exports = router;