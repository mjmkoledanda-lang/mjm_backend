const express = require("express");
const router = express.Router();
const CustomPayment = require("../models/CustomPayment");
const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");
const { logActivity, computeChanges } = require("../utils/activityLogger");

router.use(protect);
router.use(authorizeRoles("superadmin", "admin", "cashier"));

// ==============================
// ADD CUSTOM PAYMENT
// ==============================

router.post("/", async (req, res) => {
    try {

        const lastPayment = await CustomPayment
            .findOne()
            .sort({ receiptNo: -1 });

        let receiptNo = 1001;

        if (lastPayment && lastPayment.receiptNo) {
            receiptNo = lastPayment.receiptNo + 1;
        }

        const payment = new CustomPayment({
            receiptNo,

            // for family payments
            familyId: req.body.familyId || null,
            headTitle: req.body.headTitle || "",
            headName: req.body.headName || "",

            // for walk-in donors
            name: req.body.name || "",

            // payment type
            type: req.body.type || req.body.description || "Other",

            amount: Number(req.body.amount),
            date: req.body.date || new Date()

        });

        await payment.save();

        await logActivity({
            req,
            action: "CUSTOM_PAYMENT_ADDED",
            category: "PAYMENT",
            amount: payment.amount,
            message: `${req.user?.name || "Admin"} recorded ${payment.type} payment (Receipt #${payment.receiptNo}) for ${payment.familyId ? `Family ${payment.familyId} (${payment.headName})` : payment.name || "Walk-in Donor"} — Rs. ${Number(payment.amount || 0).toLocaleString()}`,
            details: {
                receiptNo: payment.receiptNo,
                type: payment.type,
                familyId: payment.familyId || undefined,
                donorName: payment.headName || payment.name || undefined
            }
        });

        res.json(payment);

    } catch (err) {

        console.error("CUSTOM PAYMENT ERROR:", err);

        res.status(500).json({
            message: err.message
        });

    }
});


// ==============================
// GET ALL CUSTOM PAYMENTS
// ==============================

router.get("/", async (req, res) => {

    try {

        const payments = await CustomPayment
            .find()
            .sort({ date: -1 });

        res.json(payments);

    } catch (err) {

        res.status(500).json({
            message: "Failed to fetch payments"
        });

    }

});


// ==============================
// GET PAYMENTS BY FAMILY
// ==============================

router.get("/family/:familyId", async (req, res) => {

    try {

        const payments = await CustomPayment.find({
            familyId: req.params.familyId
        }).sort({ date: -1 });

        res.json(payments);

    } catch (err) {

        res.status(500).json({
            message: "Failed to fetch payments"
        });

    }

});


// ==============================
// UPDATE CUSTOM PAYMENT
// ==============================

router.put("/:id", async (req, res) => {

    try {

        const existing = await CustomPayment.findById(req.params.id).lean();
        const updatedPayment = await CustomPayment.findByIdAndUpdate(
            req.params.id,
            {
                type: req.body.type,
                amount: req.body.amount
            },
            { new: true }
        );

        if (updatedPayment) {
            const changes = computeChanges(
                existing,
                { type: req.body.type, amount: req.body.amount },
                { type: "Payment Type", amount: "Amount" }
            );
            await logActivity({
                req,
                action: "CUSTOM_PAYMENT_UPDATED",
                category: "PAYMENT",
                amount: Number(updatedPayment.amount) || 0,
                message: `${req.user?.name || "Admin"} edited custom payment #${updatedPayment.receiptNo} (${updatedPayment.type})`,
                details: { receiptNo: updatedPayment.receiptNo, changes }
            });
        }

        res.json(updatedPayment);

    } catch (err) {

        res.status(500).json({
            message: "Failed to update payment"
        });

    }

});


// ==============================
// DELETE CUSTOM PAYMENT
// ==============================

router.delete("/:id", async (req, res) => {

    try {

        const deleted = await CustomPayment.findByIdAndDelete(req.params.id);

        if (deleted) {
            await logActivity({
                req,
                action: "CUSTOM_PAYMENT_DELETED",
                category: "PAYMENT",
                amount: Number(deleted.amount) || 0,
                message: `${req.user?.name || "Admin"} deleted custom payment #${deleted.receiptNo} (${deleted.type}, Rs. ${Number(deleted.amount || 0).toLocaleString()})`,
                details: { receiptNo: deleted.receiptNo, type: deleted.type }
            });
        }

        res.json({
            message: "Payment deleted successfully"
        });

    } catch (err) {

        res.status(500).json({
            message: "Failed to delete payment"
        });

    }

});


module.exports = router;