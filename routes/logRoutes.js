const express = require("express");
const router = express.Router();
const ActivityLog = require("../models/ActivityLog");
const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");

router.get(
    "/",
    protect,
    authorizeRoles("ultrasuperadmin"),
    async (req, res) => {
        try {
            const { category, search, limit = 300 } = req.query;

            const query = {};
            if (category && category !== "ALL") {
                query.category = category;
            }
            if (search && search.trim()) {
                const regex = new RegExp(search.trim(), "i");
                query.$or = [
                    { message: regex },
                    { performedByName: regex },
                    { performedByEmail: regex },
                    { targetFamilyId: regex },
                    { targetFamilyName: regex },
                    { targetUserEmail: regex }
                ];
            }

            const maxLimit = Math.min(Math.max(Number(limit) || 300, 1), 1000);
            const logs = await ActivityLog.find(query)
                .sort({ createdAt: -1 })
                .limit(maxLimit)
                .lean();

            res.json({ logs, total: logs.length });
        } catch (error) {
            console.error("Fetch activity logs error:", error);
            res.status(500).json({ message: "Failed to fetch activity logs" });
        }
    }
);

module.exports = router;
