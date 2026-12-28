const MedicalFundSettings = require("../models/MedicalFundSettings");

const ALL_MEDICAL_PERMISSIONS = [
    "VIEW_MEDICAL_FUND",
    "MANAGE_PATIENTS",
    "ADD_INCOME",
    "EDIT_INCOME",
    "ADD_PATIENT_EXPENSE",
    "EDIT_PATIENT_EXPENSE",
    "ADD_SPECIAL_DEDUCTION",
    "EDIT_SPECIAL_DEDUCTION",
    "MANAGE_SETTINGS",
    "APPROVE_OVERDRAFT_AND_ADJUSTMENT",
    "VIEW_REPORTS",
    "EXPORT_REPORTS",
];

const DEFAULT_ROLE_PERMISSIONS =
    MedicalFundSettings.DEFAULT_ROLE_PERMISSIONS || {
        ultrasuperadmin: [...ALL_MEDICAL_PERMISSIONS],
        superadmin: [...ALL_MEDICAL_PERMISSIONS],
        admin: [
            "VIEW_MEDICAL_FUND",
            "MANAGE_PATIENTS",
            "ADD_INCOME",
            "EDIT_INCOME",
            "ADD_PATIENT_EXPENSE",
            "EDIT_PATIENT_EXPENSE",
            "ADD_SPECIAL_DEDUCTION",
            "EDIT_SPECIAL_DEDUCTION",
            "VIEW_REPORTS",
            "EXPORT_REPORTS",
        ],
        cashier: [],
    };

function resolvePermissionsForRole(role, settings = null) {
    if (!role) return [];
    if (role === "ultrasuperadmin") {
        return [...ALL_MEDICAL_PERMISSIONS];
    }

    const configured = settings?.rolePermissions?.[role];
    const base = Array.isArray(configured)
        ? configured
        : DEFAULT_ROLE_PERMISSIONS[role] || [];

    const permSet = new Set(
        base.filter((p) => ALL_MEDICAL_PERMISSIONS.includes(p))
    );

    // Superadmin always retains governance and settings fail-safe permissions
    if (role === "superadmin") {
        permSet.add("VIEW_MEDICAL_FUND");
        permSet.add("MANAGE_SETTINGS");
        permSet.add("APPROVE_OVERDRAFT_AND_ADJUSTMENT");
    }

    return Array.from(permSet);
}

function hasMedicalPermission(user, permission, settings = null) {
    if (!user || !user.role) return false;
    const perms = resolvePermissionsForRole(user.role, settings);
    return perms.includes(permission);
}

function authorizeMedicalPermission(...requiredPermissions) {
    return async (req, res, next) => {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required",
                });
            }

            const settings = await MedicalFundSettings.findOne({
                settingsKey: "default",
            }).lean();

            const userPerms = resolvePermissionsForRole(req.user.role, settings);
            req.medicalPermissions = userPerms;

            const allowed = requiredPermissions.every((p) =>
                userPerms.includes(p)
            );

            if (!allowed) {
                return res.status(403).json({
                    success: false,
                    message:
                        "You do not have permission to perform this Medical Fund operation",
                    requiredPermissions,
                });
            }

            return next();
        } catch (err) {
            return res.status(500).json({
                success: false,
                message: "Failed to verify Medical Fund permissions",
            });
        }
    };
}

function authorizeAnyMedicalPermission(...candidatePermissions) {
    return async (req, res, next) => {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required",
                });
            }

            const settings = await MedicalFundSettings.findOne({
                settingsKey: "default",
            }).lean();

            const userPerms = resolvePermissionsForRole(req.user.role, settings);
            req.medicalPermissions = userPerms;

            const allowed = candidatePermissions.some((p) =>
                userPerms.includes(p)
            );

            if (!allowed) {
                return res.status(403).json({
                    success: false,
                    message:
                        "You do not have permission to access this Medical Fund resource",
                    requiredAnyPermission: candidatePermissions,
                });
            }

            return next();
        } catch (err) {
            return res.status(500).json({
                success: false,
                message: "Failed to verify Medical Fund permissions",
            });
        }
    };
}

module.exports = {
    ALL_MEDICAL_PERMISSIONS,
    DEFAULT_ROLE_PERMISSIONS,
    resolvePermissionsForRole,
    hasMedicalPermission,
    authorizeMedicalPermission,
    authorizeAnyMedicalPermission,
};
