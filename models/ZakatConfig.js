const mongoose = require("mongoose");

const scholarApprovalSchema = new mongoose.Schema(
    {
        status: {
            type: String,
            enum: ["pending_scholar_review", "approved", "rejected"],
            default: "pending_scholar_review",
        },
        scholarName: { type: String, default: "", trim: true },
        scholarQualification: { type: String, default: "", trim: true },
        scholarNotes: { type: String, default: "", trim: true },
        approvedAt: { type: Date, default: null },
        approvedByUserId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
    },
    { _id: false }
);

const methodologyFieldsSchema = new mongoose.Schema(
    {
        defaultMethodology: { type: String, default: "shafii_standard" },
        approvedMadhhab: {
            type: String,
            enum: ["shafi", "hanafi"],
            default: "shafi",
        },
        nisabBasis: {
            type: String,
            enum: ["gold", "silver", "lower_of_gold_silver"],
            default: "gold",
        },
        goldNisabGrams: { type: String, default: "87.48" },
        silverNisabGrams: { type: String, default: "612.36" },
        zakatRate: { type: String, default: "0.025" },
        jewelleryTreatment: {
            type: String,
            enum: ["shafii_customary_exempt_excess_zakatable", "include_all_gold"],
            default: "shafii_customary_exempt_excess_zakatable",
        },
        customaryGoldThresholdGrams: { type: String, default: "0" },
        businessInventoryMethodology: {
            type: String,
            enum: ["current_market_value", "wholesale_exit_price"],
            default: "current_market_value",
        },
        investmentTreatment: {
            type: String,
            enum: ["trading_full_longterm_ratio", "full_market_value"],
            default: "trading_full_longterm_ratio",
        },
        defaultLongTermZakatableRatio: { type: String, default: "0.25" },
        receivableTreatment: {
            type: String,
            enum: ["shafii_collectible_included_doubtful_excluded", "exclude_all_until_received"],
            default: "shafii_collectible_included_doubtful_excluded",
        },
        debtDeductionRule: {
            type: String,
            enum: ["immediate_short_term_only", "shafii_strict_no_deduction"],
            default: "immediate_short_term_only",
        },
        hawlRuleMode: {
            type: String,
            default: "shafii_category_hawl_lunar",
        },
        educationalOverrides: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        translationOverrides: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        methodologyReviewDate: { type: String, default: "" },
        scholarApproval: {
            type: scholarApprovalSchema,
            default: () => ({}),
        },
    },
    { _id: false }
);

const zakatConfigSchema = new mongoose.Schema(
    {
        configKey: { type: String, default: "default", unique: true },
        publishedVersion: { type: Number, default: 1 },
        hasPendingDraft: { type: Boolean, default: false },
        goldPricePerGramLkr: { type: Number, default: 43500 },
        silverPricePerGramLkr: { type: Number, default: 455 },
        priceUpdatedAt: { type: String, default: "2026-12-26" },
        priceSource: {
            type: String,
            default: "Manual Sri Lanka Reference Baseline (Verify current local bullion rate)",
        },
        priceStatus: {
            type: String,
            enum: ["manual", "admin_verified"],
            default: "manual",
        },
        priceUpdatedByName: { type: String, default: "" },
        published: {
            type: methodologyFieldsSchema,
            default: () => ({}),
        },
        draft: {
            type: methodologyFieldsSchema,
            default: () => ({}),
        },
    },
    { timestamps: true }
);

module.exports = mongoose.model("ZakatConfig", zakatConfigSchema);
