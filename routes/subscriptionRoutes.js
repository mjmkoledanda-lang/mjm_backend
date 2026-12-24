const crypto = require("crypto");
const express = require("express");
const router = express.Router();

const NotificationSubscription = require("../models/NotificationSubscription");
const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");

const ALLOWED_TOPICS = new Set([
    "announcements",
    "jummah",
    "ramadan",
    "prayer_updates",
    "funeral_notices",
]);

// POST /api/subscriptions/subscribe
router.post("/subscribe", async (req, res) => {
    try {
        const email = String(req.body?.email || "").trim().toLowerCase();
        const name = String(req.body?.name || "").trim();
        const consentGiven = Boolean(req.body?.consentGiven);
        const rawTopics = Array.isArray(req.body?.topics)
            ? req.body.topics
            : ["announcements", "jummah", "ramadan"];

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid email address",
            });
        }

        if (!consentGiven) {
            return res.status(400).json({
                success: false,
                message: "Explicit consent is required to subscribe to mosque updates",
            });
        }

        const topics = rawTopics.filter((t) => ALLOWED_TOPICS.has(t));
        const finalTopics = topics.length > 0 ? topics : ["announcements"];

        const existing = await NotificationSubscription.findOne({ email });
        if (existing) {
            existing.name = name || existing.name;
            existing.topics = finalTopics;
            existing.consentGiven = true;
            existing.consentAt = new Date();
            existing.active = true;
            await existing.save();
            return res.status(200).json({
                success: true,
                message: "Your notification preferences have been updated.",
                unsubscribeToken: existing.unsubscribeToken,
            });
        }

        const unsubscribeToken = crypto.randomBytes(24).toString("hex");
        await NotificationSubscription.create({
            email,
            name,
            topics: finalTopics,
            consentGiven: true,
            consentAt: new Date(),
            unsubscribeToken,
            active: true,
        });

        res.status(201).json({
            success: true,
            message: "Subscribed to Muhiyaddeen Jumma Mosque notifications.",
            unsubscribeToken,
        });
    } catch (err) {
        console.error("Subscribe error:", err);
        res.status(500).json({ success: false, message: "Subscription failed" });
    }
});

// POST /api/subscriptions/unsubscribe
router.post("/unsubscribe", async (req, res) => {
    try {
        const token = String(req.body?.token || "").trim();
        const email = String(req.body?.email || "").trim().toLowerCase();

        if (!token && !email) {
            return res.status(400).json({
                success: false,
                message: "Email or unsubscribe token is required",
            });
        }

        const query = token ? { unsubscribeToken: token } : { email };
        const sub = await NotificationSubscription.findOneAndUpdate(
            query,
            { active: false },
            { new: true }
        );

        if (!sub) {
            return res.status(404).json({
                success: false,
                message: "Subscription record not found",
            });
        }

        res.status(200).json({
            success: true,
            message: "You have been unsubscribed from mosque notifications.",
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// GET /api/subscriptions/admin
router.get(
    "/admin",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const subs = await NotificationSubscription.find()
                .select("-unsubscribeToken")
                .sort({ createdAt: -1 })
                .lean();
            const activeCount = subs.filter((s) => s.active).length;
            res.status(200).json({
                success: true,
                total: subs.length,
                activeCount,
                subscriptions: subs,
            });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

module.exports = router;
