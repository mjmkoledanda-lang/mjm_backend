const mongoose = require("mongoose");

const prayerAuditLogSchema = new mongoose.Schema(
    {
        actionType: {
            type: String,
            enum: [
                "ASR_METHOD_CHANGED",
                "IQAMAH_UPDATED",
                "RAMADAN_IQAMAH_UPDATED",
                "MANUAL_TIME_ADJUSTMENT",
                "MANUAL_ADJUSTMENT_REMOVED",
                "HIJRI_CONFIG_UPDATED",
                "PDF_FALLBACK_IMPORTED",
            ],
            required: true,
            index: true,
        },
        targetDateKey: { type: String, default: "" },
        field: { type: String, default: "" },
        originalValue: { type: mongoose.Schema.Types.Mixed, default: null },
        updatedValue: { type: mongoose.Schema.Types.Mixed, default: null },
        reason: { type: String, default: "" },
        performedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        performedByName: { type: String, default: "Admin" },
        performedByEmail: { type: String, default: "" },
    },
    { timestamps: true }
);

prayerAuditLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model("PrayerAuditLog", prayerAuditLogSchema);
