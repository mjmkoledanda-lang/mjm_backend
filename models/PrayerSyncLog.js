const mongoose = require("mongoose");

const prayerSyncLogSchema = new mongoose.Schema(
    {
        trigger: {
            type: String,
            enum: ["startup", "scheduled", "manual", "pdf-upload"],
            default: "manual",
            index: true,
        },
        status: {
            type: String,
            enum: ["success", "partial", "failed", "skipped-unchanged"],
            required: true,
            index: true,
        },
        zone: { type: String, default: "12" },
        monthsChecked: { type: Number, default: 0 },
        monthsUpdated: { type: Number, default: 0 },
        sourceUrls: { type: [String], default: [] },
        validationErrors: { type: [String], default: [] },
        errorMessage: { type: String, default: "" },
        durationMs: { type: Number, default: 0 },
        performedByName: { type: String, default: "System Scheduler" },
    },
    { timestamps: true }
);

prayerSyncLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model("PrayerSyncLog", prayerSyncLogSchema);
