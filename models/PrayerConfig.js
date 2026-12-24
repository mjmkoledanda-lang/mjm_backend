const mongoose = require("mongoose");

const manualAdjustmentSchema = new mongoose.Schema(
    {
        dateKey: { type: String, required: true }, // YYYY-MM-DD
        sahrEnd: { type: String, default: null },
        fajr: { type: String, default: null },
        sunrise: { type: String, default: null },
        dhuhr: { type: String, default: null },
        asrShafi: { type: String, default: null },
        asrHanafi: { type: String, default: null },
        maghrib: { type: String, default: null },
        isha: { type: String, default: null },
        reason: { type: String, required: true },
        updatedByName: { type: String, default: "Admin" },
        updatedByEmail: { type: String, default: "" },
        updatedAt: { type: Date, default: Date.now },
    },
    { _id: false }
);

const iqamahSchema = new mongoose.Schema(
    {
        enabled: { type: Boolean, default: false },
        fajr: { type: String, default: "" },
        dhuhr: { type: String, default: "" },
        asr: { type: String, default: "" },
        maghrib: { type: String, default: "" },
        isha: { type: String, default: "" },
        jummahAdhan: { type: String, default: "" },
        jummahKhutbah: { type: String, default: "" },
        jummahIqamah: { type: String, default: "" },
        taraweeh: { type: String, default: "" },
        qiyam: { type: String, default: "" },
        notes: { type: String, default: "" },
        updatedAt: { type: Date, default: null },
        updatedByName: { type: String, default: "" },
    },
    { _id: false }
);

const prayerConfigSchema = new mongoose.Schema(
    {
        configKey: { type: String, default: "default", unique: true },
        zone: { type: String, default: "12" },
        regionName: {
            type: String,
            default: "Galle District, Matara District",
        },
        mosqueName: {
            type: String,
            default: "Muhiyaddeen Jumma Mosque",
        },
        location: {
            type: String,
            default: "Koledanda, Weligama, Sri Lanka",
        },
        timezone: { type: String, default: "Asia/Colombo" },
        asrMethod: {
            type: String,
            enum: ["shafi", "hanafi"],
            default: "shafi",
        },
        autoSyncEnabled: { type: Boolean, default: true },
        syncIntervalHours: { type: Number, default: 6 },
        hijriOffsetDays: { type: Number, default: 0, min: -2, max: 2 },
        hilaalAnnouncement: {
            hijriMonth: { type: String, default: "" },
            hijriYear: { type: Number, default: null },
            status: {
                type: String,
                enum: ["astronomical-estimate", "official-acju"],
                default: "astronomical-estimate",
            },
            note: { type: String, default: "" },
            sourceUrl: { type: String, default: "" },
            updatedAt: { type: Date, default: null },
        },
        lastSyncAttemptAt: { type: Date, default: null },
        lastSyncSuccessAt: { type: Date, default: null },
        lastSyncStatus: {
            type: String,
            enum: ["never", "success", "partial", "failed"],
            default: "never",
        },
        lastSyncError: { type: String, default: "" },
        lastDiscoveredUrlCount: { type: Number, default: 0 },
        iqamahSchedule: { type: iqamahSchema, default: () => ({}) },
        ramadanIqamahSchedule: { type: iqamahSchema, default: () => ({}) },
        manualAdjustments: { type: [manualAdjustmentSchema], default: [] },
    },
    { timestamps: true }
);

module.exports = mongoose.model("PrayerConfig", prayerConfigSchema);
