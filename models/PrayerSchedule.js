const mongoose = require("mongoose");

const prayerDaySchema = new mongoose.Schema(
    {
        dateKey: { type: String, required: true }, // YYYY-MM-DD (Asia/Colombo)
        day: { type: Number, required: true, min: 1, max: 31 },
        month: { type: Number, required: true, min: 1, max: 12 },
        year: { type: Number, required: true },
        label: { type: String, default: "" }, // e.g., "24-Dec"
        sahrEnd: { type: String, default: null }, // HH:MM (24h), official if present on Ramadan timetable
        fajr: { type: String, required: true }, // HH:MM (24h)
        sunrise: { type: String, required: true },
        dhuhr: { type: String, required: true },
        asrShafi: { type: String, required: true },
        asrHanafi: { type: String, required: true },
        maghrib: { type: String, required: true },
        isha: { type: String, required: true },
    },
    { _id: false }
);

const prayerScheduleSchema = new mongoose.Schema(
    {
        zone: { type: String, default: "12", required: true, index: true },
        regionName: {
            type: String,
            default: "Galle District, Matara District",
        },
        scheduleType: {
            type: String,
            enum: ["monthly", "ramadan"],
            default: "monthly",
            index: true,
        },
        year: { type: Number, required: true, index: true },
        month: { type: Number, required: true, min: 1, max: 12, index: true },
        hijriYear: { type: Number, default: null },
        hijriMonthLabel: { type: String, default: "" },
        title: { type: String, default: "" },
        sourceType: {
            type: String,
            enum: ["acju-auto", "acju-pdf-upload", "admin-manual"],
            default: "acju-auto",
        },
        sourceUrl: { type: String, default: "" },
        sourcePageUrl: {
            type: String,
            default: "https://www.acju.lk/prayer-times/",
        },
        sourceChecksum: { type: String, default: "" },
        lastSyncedAt: { type: Date, default: Date.now },
        validation: {
            valid: { type: Boolean, default: true },
            rowCount: { type: Number, default: 0 },
            warnings: { type: [String], default: [] },
            detectedColumns: { type: [String], default: [] },
        },
        days: { type: [prayerDaySchema], default: [] },
    },
    { timestamps: true }
);

prayerScheduleSchema.index(
    { zone: 1, scheduleType: 1, year: 1, month: 1 },
    { unique: true }
);
prayerScheduleSchema.index({ "days.dateKey": 1 });

module.exports = mongoose.model("PrayerSchedule", prayerScheduleSchema);
