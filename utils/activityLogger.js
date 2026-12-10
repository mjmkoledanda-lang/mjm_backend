const ActivityLog = require("../models/ActivityLog");

/**
 * Safely records an activity log entry without throwing to callers.
 */
exports.logActivity = async ({
    req = null,
    user = null,
    action,
    category = "OTHER",
    targetFamily = null,
    targetUser = null,
    amount = undefined,
    message,
    details = {}
}) => {
    try {
        const actor = user || (req && req.user) || null;
        await ActivityLog.create({
            action,
            category,
            performedBy: actor?._id || undefined,
            performedByName: actor?.name || "System",
            performedByEmail: actor?.email || "",
            performedByRole: actor?.role || "",
            targetFamily: targetFamily?._id || undefined,
            targetFamilyId: targetFamily?.familyId || "",
            targetFamilyName: targetFamily?.headName || "",
            targetUser: targetUser?._id || undefined,
            targetUserEmail: targetUser?.email || "",
            amount,
            message,
            details
        });
    } catch (err) {
        console.error("ActivityLog write failed:", err.message);
    }
};
