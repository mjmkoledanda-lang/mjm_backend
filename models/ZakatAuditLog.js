const mongoose = require("mongoose");

const zakatAuditLogSchema = new mongoose.Schema(
    {
        actionType: {
            type: String,
            enum: [
                "DRAFT_UPDATED",
                "PRICES_UPDATED",
                "METHODOLOGY_APPROVED_PUBLISHED",
                "DRAFT_REJECTED",
            ],
            required: true,
            index: true,
        },
        versionBefore: { type: Number, default: 1 },
        versionAfter: { type: Number, default: 1 },
        changes: { type: [mongoose.Schema.Types.Mixed], default: [] },
        reason: { type: String, default: "" },
        scholarName: { type: String, default: "" },
        scholarQualification: { type: String, default: "" },
        performedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        performedByName: { type: String, default: "Admin" },
        performedByEmail: { type: String, default: "" },
        performedByRole: { type: String, default: "" },
    },
    { timestamps: true }
);

zakatAuditLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model("ZakatAuditLog", zakatAuditLogSchema);
