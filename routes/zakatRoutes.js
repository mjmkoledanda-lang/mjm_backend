const express = require("express");
const router = express.Router();

const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");
const { logActivity } = require("../utils/activityLogger");

const {
    getPublicZakatConfig,
    getAdminZakatOverview,
    saveZakatDraft,
    approveAndPublishDraft,
    rejectZakatDraft,
    updateMetalPrices,
} = require("../services/zakatConfigService");

// ======================================================
// PUBLIC READ-ONLY ENDPOINT (Published Config Only)
// Never receives or logs visitor financial inputs.
// ======================================================

// GET /api/zakat/config/public
router.get("/config/public", async (req, res) => {
    try {
        const config = await getPublicZakatConfig();
        res.set("Cache-Control", "public, max-age=120, stale-while-revalidate=300");
        res.status(200).json({ success: true, config });
    } catch (err) {
        console.error("GET /zakat/config/public error:", err);
        res.status(500).json({
            success: false,
            message: "Unable to load mosque Zakat methodology configuration",
        });
    }
});

// ======================================================
// ADMIN GOVERNANCE & SCHOLAR APPROVAL ENDPOINTS
// ======================================================

// GET /api/zakat/admin/overview
router.get(
    "/admin/overview",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const overview = await getAdminZakatOverview();
            res.status(200).json({ success: true, ...overview });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// PUT /api/zakat/admin/draft (Saves draft only; never publishes without scholar approval)
router.put(
    "/admin/draft",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const result = await saveZakatDraft({
                payload: req.body || {},
                user: req.user,
                reason: req.body?.reason,
            });

            await logActivity({
                req,
                action: "ZAKAT_DRAFT_UPDATED",
                category: "OTHER",
                message: `${req.user?.name || "Admin"} updated Zakat methodology draft (pending scholar approval)`,
            });

            res.status(200).json({
                success: true,
                message: "Methodology draft saved. Scholar approval is required before publishing.",
                ...result,
            });
        } catch (err) {
            res.status(err.statusCode || 500).json({ success: false, message: err.message });
        }
    }
);

// PUT /api/zakat/admin/prices (Updates Sri Lankan Gold & Silver reference prices)
router.put(
    "/admin/prices",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const prices = await updateMetalPrices({
                payload: req.body || {},
                user: req.user,
            });

            await logActivity({
                req,
                action: "ZAKAT_PRICES_UPDATED",
                category: "OTHER",
                message: `${req.user?.name || "Admin"} updated Zakat Gold (${prices.goldPricePerGramLkr} LKR/g) & Silver (${prices.silverPricePerGramLkr} LKR/g) reference prices`,
            });

            res.status(200).json({
                success: true,
                message: "Reference metal prices updated successfully",
                prices,
            });
        } catch (err) {
            res.status(err.statusCode || 500).json({ success: false, message: err.message });
        }
    }
);

// POST /api/zakat/admin/approve-publish (Requires senior authority + explicit scholar sign-off)
router.post(
    "/admin/approve-publish",
    protect,
    authorizeRoles("superadmin"),
    async (req, res) => {
        try {
            const result = await approveAndPublishDraft({
                payload: req.body || {},
                user: req.user,
            });

            await logActivity({
                req,
                action: "ZAKAT_METHODOLOGY_PUBLISHED",
                category: "ADMIN",
                message: `${req.user?.name || "Superadmin"} published scholar-approved Zakat methodology v${result.publishedVersion} (Scholar: ${result.published.scholarApproval?.scholarName})`,
            });

            res.status(200).json({
                success: true,
                message: `Scholar-approved methodology v${result.publishedVersion} is now published`,
                ...result,
            });
        } catch (err) {
            res.status(err.statusCode || 500).json({ success: false, message: err.message });
        }
    }
);

// POST /api/zakat/admin/reject-draft
router.post(
    "/admin/reject-draft",
    protect,
    authorizeRoles("superadmin"),
    async (req, res) => {
        try {
            const result = await rejectZakatDraft({
                reason: req.body?.reason,
                scholarName: req.body?.scholarName,
                user: req.user,
            });

            await logActivity({
                req,
                action: "ZAKAT_DRAFT_REJECTED",
                category: "ADMIN",
                message: `${req.user?.name || "Superadmin"} returned Zakat draft for revision`,
            });

            res.status(200).json({
                success: true,
                message: "Methodology draft marked as needing revision",
                ...result,
            });
        } catch (err) {
            res.status(err.statusCode || 500).json({ success: false, message: err.message });
        }
    }
);

module.exports = router;
