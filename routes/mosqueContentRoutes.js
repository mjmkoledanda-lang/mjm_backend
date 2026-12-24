const express = require("express");
const router = express.Router();

const MosqueContent = require("../models/MosqueContent");
const upload = require("../config/multerCloudinary");
const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");
const { logActivity } = require("../utils/activityLogger");

// ======================================================
// PUBLIC ENDPOINTS
// ======================================================

// GET /api/mosque-content/public?category=jummah_bayan
router.get("/public", async (req, res) => {
    try {
        const filter = { isPublished: true };
        if (req.query.category) {
            filter.category = req.query.category;
        }
        const limit = Math.min(Number(req.query.limit) || 100, 200);
        const items = await MosqueContent.find(filter)
            .sort({ isFeatured: -1, eventDate: -1, sortOrder: 1, createdAt: -1 })
            .limit(limit)
            .lean();

        res.set("Cache-Control", "public, max-age=120, stale-while-revalidate=300");
        res.status(200).json({ success: true, items });
    } catch (err) {
        console.error("GET /mosque-content/public error:", err);
        res.status(500).json({ success: false, message: "Failed to load mosque content" });
    }
});

// ======================================================
// ADMIN ENDPOINTS
// ======================================================

// GET /api/mosque-content/admin
router.get(
    "/admin",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const filter = {};
            if (req.query.category && req.query.category !== "all") {
                filter.category = req.query.category;
            }
            const items = await MosqueContent.find(filter)
                .sort({ createdAt: -1 })
                .lean();
            res.status(200).json({ success: true, items });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// POST /api/mosque-content/admin
router.post(
    "/admin",
    protect,
    authorizeRoles("superadmin", "admin"),
    upload.single("image"),
    async (req, res) => {
        try {
            const body = req.body || {};
            if (!body.title || !body.category) {
                return res.status(400).json({
                    success: false,
                    message: "Category and title are required",
                });
            }

            let imageUrl = body.imageUrl || "";
            if (req.file && (req.file.path || req.file.secure_url)) {
                imageUrl = req.file.path || req.file.secure_url;
            }

            let tags = [];
            if (Array.isArray(body.tags)) tags = body.tags;
            else if (typeof body.tags === "string" && body.tags.trim()) {
                tags = body.tags.split(",").map((t) => t.trim()).filter(Boolean);
            }

            let metadata = {};
            if (body.metadata && typeof body.metadata === "string") {
                try { metadata = JSON.parse(body.metadata); } catch {}
            } else if (body.metadata && typeof body.metadata === "object") {
                metadata = body.metadata;
            }

            const item = await MosqueContent.create({
                category: body.category,
                title: body.title.trim(),
                subtitle: (body.subtitle || "").trim(),
                description: body.description || "",
                speaker: (body.speaker || "").trim(),
                speakerRole: (body.speakerRole || "").trim(),
                eventDate: (body.eventDate || "").trim(),
                eventTime: (body.eventTime || "").trim(),
                hijriDateLabel: (body.hijriDateLabel || "").trim(),
                location: (body.location || "Muhiyaddeen Jumma Mosque, Koledanda").trim(),
                imageUrl,
                tags,
                isFeatured: body.isFeatured === true || body.isFeatured === "true",
                isPublished: body.isPublished === undefined ? true : body.isPublished === true || body.isPublished === "true",
                sortOrder: Number(body.sortOrder) || 0,
                metadata,
            });

            await logActivity({
                req,
                action: "MOSQUE_CONTENT_CREATED",
                category: "POST",
                message: `${req.user?.name || "Admin"} created ${item.category}: "${item.title}"`,
            });

            res.status(201).json({ success: true, item });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// PUT /api/mosque-content/admin/:id
router.put(
    "/admin/:id",
    protect,
    authorizeRoles("superadmin", "admin"),
    upload.single("image"),
    async (req, res) => {
        try {
            const existing = await MosqueContent.findById(req.params.id);
            if (!existing) {
                return res.status(404).json({ success: false, message: "Content item not found" });
            }

            const body = req.body || {};
            if (body.category) existing.category = body.category;
            if (body.title !== undefined) existing.title = body.title.trim();
            if (body.subtitle !== undefined) existing.subtitle = body.subtitle.trim();
            if (body.description !== undefined) existing.description = body.description;
            if (body.speaker !== undefined) existing.speaker = body.speaker.trim();
            if (body.speakerRole !== undefined) existing.speakerRole = body.speakerRole.trim();
            if (body.eventDate !== undefined) existing.eventDate = body.eventDate.trim();
            if (body.eventTime !== undefined) existing.eventTime = body.eventTime.trim();
            if (body.hijriDateLabel !== undefined) existing.hijriDateLabel = body.hijriDateLabel.trim();
            if (body.location !== undefined) existing.location = body.location.trim();
            if (body.isFeatured !== undefined) {
                existing.isFeatured = body.isFeatured === true || body.isFeatured === "true";
            }
            if (body.isPublished !== undefined) {
                existing.isPublished = body.isPublished === true || body.isPublished === "true";
            }
            if (body.sortOrder !== undefined) existing.sortOrder = Number(body.sortOrder) || 0;

            if (req.file && (req.file.path || req.file.secure_url)) {
                existing.imageUrl = req.file.path || req.file.secure_url;
            } else if (body.imageUrl !== undefined) {
                existing.imageUrl = body.imageUrl;
            }

            await existing.save();

            await logActivity({
                req,
                action: "MOSQUE_CONTENT_UPDATED",
                category: "POST",
                message: `${req.user?.name || "Admin"} updated ${existing.category}: "${existing.title}"`,
            });

            res.status(200).json({ success: true, item: existing });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// DELETE /api/mosque-content/admin/:id
router.delete(
    "/admin/:id",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const deleted = await MosqueContent.findByIdAndDelete(req.params.id);
            if (!deleted) {
                return res.status(404).json({ success: false, message: "Content item not found" });
            }
            await logActivity({
                req,
                action: "MOSQUE_CONTENT_DELETED",
                category: "POST",
                message: `${req.user?.name || "Admin"} deleted ${deleted.category}: "${deleted.title}"`,
            });
            res.status(200).json({ success: true, message: "Deleted successfully" });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

module.exports = router;
