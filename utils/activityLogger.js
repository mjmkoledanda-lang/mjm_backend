const jwt = require("jsonwebtoken");
const ActivityLog = require("../models/ActivityLog");
const User = require("../models/User");

/**
 * Resolves the acting user from explicit `user`, `req.user`, or Bearer token.
 */
async function resolveActor(req, user) {
    if (user) return user;
    if (req && req.user) return req.user;

    try {
        const authHeader = req?.headers?.authorization;
        if (authHeader && authHeader.startsWith("Bearer ")) {
            const token = authHeader.split(" ")[1];
            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            if (decoded?.id) {
                return await User.findById(decoded.id).select("name email role").lean();
            }
        }
    } catch {
        // Ignore invalid/expired tokens when logging
    }
    return null;
}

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
        const actor = await resolveActor(req, user);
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

function normalizeValue(val) {
    if (val === undefined || val === null || val === "") return "";
    if (val instanceof Date) {
        return Number.isNaN(val.getTime()) ? "" : val.toISOString().slice(0, 10);
    }
    if (typeof val === "object" && val._bsontype === "ObjectId") {
        return String(val);
    }
    if (typeof val === "string") {
        const trimmed = val.trim();
        // Normalize ISO date strings so "1990-01-01T00:00:00.000Z" matches Date
        if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
            const d = new Date(trimmed);
            if (!Number.isNaN(d.getTime())) {
                return d.toISOString().slice(0, 10);
            }
        }
        return trimmed;
    }
    return val;
}

/**
 * Computes field-level diffs between an existing document and an update payload.
 * Returns an array of `{ field, label, from, to }`.
 */
exports.computeChanges = (oldDoc, updatePayload, fieldLabels = {}, ignoredFields = []) => {
    if (!oldDoc || !updatePayload) return [];

    const ignoreSet = new Set([
        "_id", "__v", "createdAt", "updatedAt", "qrId", "qrCode",
        ...ignoredFields
    ]);

    const changes = [];
    for (const key of Object.keys(updatePayload)) {
        if (ignoreSet.has(key)) continue;

        const oldVal = normalizeValue(oldDoc[key]);
        const newVal = normalizeValue(updatePayload[key]);

        if (oldVal === newVal) continue;
        // Handle numeric vs numeric-string equality (e.g. 500 vs "500")
        if (
            oldVal !== "" &&
            newVal !== "" &&
            !Number.isNaN(Number(oldVal)) &&
            !Number.isNaN(Number(newVal)) &&
            Number(oldVal) === Number(newVal)
        ) {
            continue;
        }

        changes.push({
            field: key,
            label: fieldLabels[key] || key,
            from: oldVal === "" ? "(empty)" : oldVal,
            to: newVal === "" ? "(empty)" : newVal
        });
    }

    return changes;
};
