const ZakatConfig = require("../models/ZakatConfig");
const ZakatAuditLog = require("../models/ZakatAuditLog");

const VALID_MADHHAB = ["shafi", "hanafi"];
const VALID_NISAB_BASIS = ["gold", "silver", "lower_of_gold_silver"];
const VALID_JEWELLERY = ["shafii_customary_exempt_excess_zakatable", "include_all_gold"];
const VALID_INVENTORY = ["current_market_value", "wholesale_exit_price"];
const VALID_INVESTMENT = ["trading_full_longterm_ratio", "full_market_value"];
const VALID_RECEIVABLE = ["shafii_collectible_included_doubtful_excluded", "exclude_all_until_received"];
const VALID_DEBT = ["immediate_short_term_only", "shafii_strict_no_deduction"];
const VALID_PRICE_STATUS = ["manual", "admin_verified"];

const DEFAULT_METHODOLOGY = {
    defaultMethodology: "shafii_standard",
    approvedMadhhab: "shafi",
    nisabBasis: "gold",
    goldNisabGrams: "87.48",
    silverNisabGrams: "612.36",
    zakatRate: "0.025",
    jewelleryTreatment: "shafii_customary_exempt_excess_zakatable",
    customaryGoldThresholdGrams: "0",
    businessInventoryMethodology: "current_market_value",
    investmentTreatment: "trading_full_longterm_ratio",
    defaultLongTermZakatableRatio: "0.25",
    receivableTreatment: "shafii_collectible_included_doubtful_excluded",
    debtDeductionRule: "immediate_short_term_only",
    hawlRuleMode: "shafii_category_hawl_lunar",
    educationalOverrides: {},
    translationOverrides: {},
    methodologyReviewDate: "",
    scholarApproval: {
        status: "pending_scholar_review",
        scholarName: "",
        scholarQualification: "",
        scholarNotes:
            "Default Shafi'i rules configured awaiting formal verification and approval by the mosque's qualified Islamic scholars.",
        approvedAt: null,
        approvedByUserId: null,
    },
};

const METHODOLOGY_EDITABLE_FIELDS = [
    "defaultMethodology",
    "approvedMadhhab",
    "nisabBasis",
    "goldNisabGrams",
    "silverNisabGrams",
    "zakatRate",
    "jewelleryTreatment",
    "customaryGoldThresholdGrams",
    "businessInventoryMethodology",
    "investmentTreatment",
    "defaultLongTermZakatableRatio",
    "receivableTreatment",
    "debtDeductionRule",
    "hawlRuleMode",
    "educationalOverrides",
    "translationOverrides",
    "methodologyReviewDate",
];

function clonePlain(obj) {
    if (!obj) return {};
    const plain = typeof obj.toObject === "function" ? obj.toObject() : obj;
    return JSON.parse(JSON.stringify(plain));
}

function validatePositiveNumericString(val, label, min = 0.0001, max = 1000000) {
    const num = Number(val);
    if (val === undefined || val === null || String(val).trim() === "" || Number.isNaN(num)) {
        return `${label} must be a valid number`;
    }
    if (num < min || num > max) {
        return `${label} must be between ${min} and ${max}`;
    }
    return null;
}

function validateMethodologyPayload(payload = {}) {
    if (payload.approvedMadhhab !== undefined && !VALID_MADHHAB.includes(payload.approvedMadhhab)) {
        return "Invalid approvedMadhhab selection";
    }
    if (payload.nisabBasis !== undefined && !VALID_NISAB_BASIS.includes(payload.nisabBasis)) {
        return "Invalid nisabBasis selection";
    }
    if (payload.jewelleryTreatment !== undefined && !VALID_JEWELLERY.includes(payload.jewelleryTreatment)) {
        return "Invalid jewelleryTreatment selection";
    }
    if (
        payload.businessInventoryMethodology !== undefined &&
        !VALID_INVENTORY.includes(payload.businessInventoryMethodology)
    ) {
        return "Invalid businessInventoryMethodology selection";
    }
    if (payload.investmentTreatment !== undefined && !VALID_INVESTMENT.includes(payload.investmentTreatment)) {
        return "Invalid investmentTreatment selection";
    }
    if (payload.receivableTreatment !== undefined && !VALID_RECEIVABLE.includes(payload.receivableTreatment)) {
        return "Invalid receivableTreatment selection";
    }
    if (payload.debtDeductionRule !== undefined && !VALID_DEBT.includes(payload.debtDeductionRule)) {
        return "Invalid debtDeductionRule selection";
    }
    if (payload.goldNisabGrams !== undefined) {
        const err = validatePositiveNumericString(payload.goldNisabGrams, "goldNisabGrams", 1, 1000);
        if (err) return err;
    }
    if (payload.silverNisabGrams !== undefined) {
        const err = validatePositiveNumericString(payload.silverNisabGrams, "silverNisabGrams", 1, 5000);
        if (err) return err;
    }
    if (payload.zakatRate !== undefined) {
        const err = validatePositiveNumericString(payload.zakatRate, "zakatRate", 0.001, 0.5);
        if (err) return err;
    }
    if (payload.defaultLongTermZakatableRatio !== undefined) {
        const err = validatePositiveNumericString(
            payload.defaultLongTermZakatableRatio,
            "defaultLongTermZakatableRatio",
            0,
            1
        );
        if (err) return err;
    }
    if (payload.customaryGoldThresholdGrams !== undefined) {
        const err = validatePositiveNumericString(
            payload.customaryGoldThresholdGrams,
            "customaryGoldThresholdGrams",
            0,
            5000
        );
        if (err) return err;
    }
    return null;
}

function validatePricesPayload(payload = {}) {
    const gold = Number(payload.goldPricePerGramLkr);
    const silver = Number(payload.silverPricePerGramLkr);
    if (!Number.isFinite(gold) || gold <= 0) {
        return "Gold price per gram in LKR must be greater than zero";
    }
    if (!Number.isFinite(silver) || silver <= 0) {
        return "Silver price per gram in LKR must be greater than zero";
    }
    if (!String(payload.priceUpdatedAt || "").trim()) {
        return "Price update date is required";
    }
    if (!String(payload.priceSource || "").trim()) {
        return "Price source description is required";
    }
    if (payload.priceStatus && !VALID_PRICE_STATUS.includes(payload.priceStatus)) {
        return "Invalid price status";
    }
    return null;
}

async function getOrCreateZakatConfig() {
    let doc = await ZakatConfig.findOne({ configKey: "default" });
    if (!doc) {
        doc = await ZakatConfig.create({
            configKey: "default",
            publishedVersion: 1,
            hasPendingDraft: false,
            goldPricePerGramLkr: 43500,
            silverPricePerGramLkr: 455,
            priceUpdatedAt: "2026-12-26",
            priceSource: "Manual Sri Lanka Reference Baseline (Verify current local bullion rate)",
            priceStatus: "manual",
            published: clonePlain(DEFAULT_METHODOLOGY),
            draft: clonePlain(DEFAULT_METHODOLOGY),
        });
    }
    return doc;
}

async function getPublicZakatConfig() {
    const doc = await getOrCreateZakatConfig();
    const published = clonePlain(doc.published);
    return {
        version: doc.publishedVersion,
        goldPricePerGramLkr: String(doc.goldPricePerGramLkr),
        silverPricePerGramLkr: String(doc.silverPricePerGramLkr),
        priceUpdatedAt: doc.priceUpdatedAt,
        priceSource: doc.priceSource,
        priceStatus: doc.priceStatus,
        ...published,
    };
}

async function getAdminZakatOverview() {
    const doc = await getOrCreateZakatConfig();
    const auditLogs = await ZakatAuditLog.find().sort({ createdAt: -1 }).limit(50).lean();
    return {
        publishedVersion: doc.publishedVersion,
        hasPendingDraft: doc.hasPendingDraft,
        prices: {
            goldPricePerGramLkr: doc.goldPricePerGramLkr,
            silverPricePerGramLkr: doc.silverPricePerGramLkr,
            priceUpdatedAt: doc.priceUpdatedAt,
            priceSource: doc.priceSource,
            priceStatus: doc.priceStatus,
            priceUpdatedByName: doc.priceUpdatedByName,
        },
        published: clonePlain(doc.published),
        draft: clonePlain(doc.draft),
        auditLogs,
    };
}

function diffMethodology(beforeObj, afterObj) {
    const changes = [];
    for (const key of METHODOLOGY_EDITABLE_FIELDS) {
        const beforeStr = JSON.stringify(beforeObj?.[key] ?? "");
        const afterStr = JSON.stringify(afterObj?.[key] ?? "");
        if (beforeStr !== afterStr) {
            changes.push({
                field: key,
                from: beforeObj?.[key] ?? "",
                to: afterObj?.[key] ?? "",
            });
        }
    }
    return changes;
}

async function saveZakatDraft({ payload = {}, user = null, reason = "Updated Zakat methodology draft" }) {
    const validationErr = validateMethodologyPayload(payload);
    if (validationErr) {
        const err = new Error(validationErr);
        err.statusCode = 400;
        throw err;
    }

    const doc = await getOrCreateZakatConfig();
    const prevDraft = clonePlain(doc.draft);
    const nextDraft = clonePlain(doc.draft);

    for (const key of METHODOLOGY_EDITABLE_FIELDS) {
        if (payload[key] !== undefined) {
            nextDraft[key] =
                typeof payload[key] === "object" && payload[key] !== null
                    ? clonePlain(payload[key])
                    : String(payload[key]).trim();
        }
    }

    // Any draft edit requires fresh qualified scholar approval before publishing
    nextDraft.scholarApproval = {
        status: "pending_scholar_review",
        scholarName: "",
        scholarQualification: "",
        scholarNotes: String(payload.draftNote || "Pending qualified Islamic scholar approval before publishing.").trim(),
        approvedAt: null,
        approvedByUserId: null,
    };

    const changes = diffMethodology(prevDraft, nextDraft);
    doc.draft = nextDraft;
    doc.hasPendingDraft = true;
    await doc.save();

    await ZakatAuditLog.create({
        actionType: "DRAFT_UPDATED",
        versionBefore: doc.publishedVersion,
        versionAfter: doc.publishedVersion,
        changes,
        reason: String(reason || "Updated Zakat methodology draft").trim(),
        performedBy: user?._id || null,
        performedByName: user?.name || "Admin",
        performedByEmail: user?.email || "",
        performedByRole: user?.role || "",
    });

    return {
        publishedVersion: doc.publishedVersion,
        hasPendingDraft: doc.hasPendingDraft,
        draft: clonePlain(doc.draft),
        published: clonePlain(doc.published),
    };
}

async function approveAndPublishDraft({ payload = {}, user = null }) {
    if (!user || !["ultrasuperadmin", "superadmin"].includes(user.role)) {
        const err = new Error("Only an authorised senior administrator / scholar authority may approve and publish Zakat methodology");
        err.statusCode = 403;
        throw err;
    }

    const scholarName = String(payload.scholarName || "").trim();
    const scholarQualification = String(payload.scholarQualification || "").trim();
    const scholarNotes = String(payload.scholarNotes || "").trim();
    const methodologyReviewDate = String(payload.methodologyReviewDate || "").trim();
    const scholarConfirmed = payload.scholarConfirmed === true;

    if (!scholarConfirmed || !scholarName || !scholarQualification || !methodologyReviewDate) {
        const err = new Error(
            "Scholar approval confirmation, scholar name, qualification, and methodology review date are all required before publishing"
        );
        err.statusCode = 400;
        throw err;
    }

    const doc = await getOrCreateZakatConfig();
    const prevPublished = clonePlain(doc.published);
    const nextPublished = clonePlain(doc.draft);
    const approvalObj = {
        status: "approved",
        scholarName,
        scholarQualification,
        scholarNotes,
        approvedAt: new Date(),
        approvedByUserId: user._id || null,
    };

    nextPublished.methodologyReviewDate = methodologyReviewDate;
    nextPublished.scholarApproval = approvalObj;

    const versionBefore = doc.publishedVersion;
    const versionAfter = versionBefore + 1;
    const changes = diffMethodology(prevPublished, nextPublished);

    doc.published = nextPublished;
    doc.draft = clonePlain(nextPublished);
    doc.publishedVersion = versionAfter;
    doc.hasPendingDraft = false;
    await doc.save();

    await ZakatAuditLog.create({
        actionType: "METHODOLOGY_APPROVED_PUBLISHED",
        versionBefore,
        versionAfter,
        changes,
        reason: String(payload.reason || "Qualified scholar reviewed and approved Zakat methodology").trim(),
        scholarName,
        scholarQualification,
        performedBy: user._id || null,
        performedByName: user.name || "Superadmin",
        performedByEmail: user.email || "",
        performedByRole: user.role || "",
    });

    return {
        publishedVersion: doc.publishedVersion,
        hasPendingDraft: doc.hasPendingDraft,
        published: clonePlain(doc.published),
        draft: clonePlain(doc.draft),
    };
}

async function rejectZakatDraft({ reason = "", scholarName = "", user = null }) {
    if (!user || !["ultrasuperadmin", "superadmin"].includes(user.role)) {
        const err = new Error("Only an authorised senior administrator may reject a methodology draft");
        err.statusCode = 403;
        throw err;
    }
    if (!String(reason || "").trim()) {
        const err = new Error("A rejection reason is required");
        err.statusCode = 400;
        throw err;
    }

    const doc = await getOrCreateZakatConfig();
    doc.draft.scholarApproval = {
        status: "rejected",
        scholarName: String(scholarName || "").trim(),
        scholarQualification: "",
        scholarNotes: String(reason).trim(),
        approvedAt: null,
        approvedByUserId: null,
    };
    await doc.save();

    await ZakatAuditLog.create({
        actionType: "DRAFT_REJECTED",
        versionBefore: doc.publishedVersion,
        versionAfter: doc.publishedVersion,
        changes: [],
        reason: String(reason).trim(),
        scholarName: String(scholarName || "").trim(),
        performedBy: user._id || null,
        performedByName: user.name || "Superadmin",
        performedByEmail: user.email || "",
        performedByRole: user.role || "",
    });

    return {
        publishedVersion: doc.publishedVersion,
        hasPendingDraft: doc.hasPendingDraft,
        draft: clonePlain(doc.draft),
        published: clonePlain(doc.published),
    };
}

async function updateMetalPrices({ payload = {}, user = null }) {
    const validationErr = validatePricesPayload(payload);
    if (validationErr) {
        const err = new Error(validationErr);
        err.statusCode = 400;
        throw err;
    }

    const doc = await getOrCreateZakatConfig();
    const prevPrices = {
        goldPricePerGramLkr: doc.goldPricePerGramLkr,
        silverPricePerGramLkr: doc.silverPricePerGramLkr,
        priceUpdatedAt: doc.priceUpdatedAt,
        priceSource: doc.priceSource,
        priceStatus: doc.priceStatus,
    };

    doc.goldPricePerGramLkr = Number(payload.goldPricePerGramLkr);
    doc.silverPricePerGramLkr = Number(payload.silverPricePerGramLkr);
    doc.priceUpdatedAt = String(payload.priceUpdatedAt).trim();
    doc.priceSource = String(payload.priceSource).trim();
    doc.priceStatus = payload.priceStatus || "admin_verified";
    doc.priceUpdatedByName = user?.name || "Admin";
    await doc.save();

    const changes = Object.keys(prevPrices)
        .filter((k) => prevPrices[k] !== doc[k])
        .map((k) => ({ field: k, from: prevPrices[k], to: doc[k] }));

    await ZakatAuditLog.create({
        actionType: "PRICES_UPDATED",
        versionBefore: doc.publishedVersion,
        versionAfter: doc.publishedVersion,
        changes,
        reason: String(payload.reason || "Updated Sri Lanka Gold & Silver reference prices").trim(),
        performedBy: user?._id || null,
        performedByName: user?.name || "Admin",
        performedByEmail: user?.email || "",
        performedByRole: user?.role || "",
    });

    return {
        goldPricePerGramLkr: doc.goldPricePerGramLkr,
        silverPricePerGramLkr: doc.silverPricePerGramLkr,
        priceUpdatedAt: doc.priceUpdatedAt,
        priceSource: doc.priceSource,
        priceStatus: doc.priceStatus,
        priceUpdatedByName: doc.priceUpdatedByName,
    };
}

module.exports = {
    DEFAULT_METHODOLOGY,
    validateMethodologyPayload,
    validatePricesPayload,
    getOrCreateZakatConfig,
    getPublicZakatConfig,
    getAdminZakatOverview,
    saveZakatDraft,
    approveAndPublishDraft,
    rejectZakatDraft,
    updateMetalPrices,
};
