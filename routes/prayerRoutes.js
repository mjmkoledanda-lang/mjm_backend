const express = require("express");
const multer = require("multer");
const router = express.Router();

const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");
const { logActivity } = require("../utils/activityLogger");

const PrayerSchedule = require("../models/PrayerSchedule");
const PrayerSyncLog = require("../models/PrayerSyncLog");
const PrayerAuditLog = require("../models/PrayerAuditLog");

const {
    getOrCreateConfig,
    invalidatePrayerCache,
    syncACJUZone12,
    importUploadedACJUPdf,
    getTodayPrayerResponse,
    getMonthlyPrayerResponse,
    getRamadanPrayerResponse,
    applyManualAdjustment,
    buildManualAdjMap,
} = require("../services/acjuPrayerService");
const {
    getColomboParts,
    parseTimeTo24h,
    getHijriDateInfo,
} = require("../services/prayerTimeUtils");

const pdfUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 8 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (
            file.mimetype === "application/pdf" ||
            file.originalname.toLowerCase().endsWith(".pdf")
        ) {
            cb(null, true);
        } else {
            cb(new Error("Only PDF files are permitted for official ACJU timetable upload"));
        }
    },
});

// ======================================================
// PUBLIC ENDPOINTS (Cached, Fast, Official ACJU Data)
// ======================================================

// GET /api/prayer-times/today
router.get("/today", async (req, res) => {
    try {
        const data = await getTodayPrayerResponse();
        res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
        res.status(200).json({ success: true, ...data });
    } catch (err) {
        console.error("GET /prayer-times/today error:", err);
        res.status(500).json({ success: false, message: "Unable to load today's prayer schedule" });
    }
});

// GET /api/prayer-times/month?year=2026&month=12
router.get("/month", async (req, res) => {
    try {
        const colombo = getColomboParts(new Date());
        const year = Number(req.query.year) || colombo.year;
        const month = Number(req.query.month) || colombo.month;
        if (month < 1 || month > 12 || year < 2020 || year > 2050) {
            return res.status(400).json({ success: false, message: "Invalid year or month" });
        }
        const data = await getMonthlyPrayerResponse(year, month);
        res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
        res.status(200).json({ success: true, ...data });
    } catch (err) {
        console.error("GET /prayer-times/month error:", err);
        res.status(500).json({ success: false, message: "Unable to load monthly prayer timetable" });
    }
});

// GET /api/prayer-times/ramadan
router.get("/ramadan", async (req, res) => {
    try {
        const data = await getRamadanPrayerResponse();
        res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
        res.status(200).json({ success: true, ...data });
    } catch (err) {
        console.error("GET /prayer-times/ramadan error:", err);
        res.status(500).json({ success: false, message: "Unable to load Ramadan prayer schedule" });
    }
});

// GET /api/prayer-times/calendar?year=2026&month=12
router.get("/calendar", async (req, res) => {
    try {
        const config = await getOrCreateConfig();
        const colombo = getColomboParts(new Date());
        const hijriToday = getHijriDateInfo(
            colombo.dateKey,
            config.hijriOffsetDays,
            config.hilaalAnnouncement
        );
        res.set("Cache-Control", "public, max-age=120");
        res.status(200).json({
            success: true,
            colomboDateKey: colombo.dateKey,
            weekday: colombo.weekday,
            hijriToday,
            hijriOffsetDays: config.hijriOffsetDays,
            hilaalAnnouncement: config.hilaalAnnouncement,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ======================================================
// ADMIN MANAGEMENT ENDPOINTS (Protected)
// ======================================================

// GET /api/prayer-times/admin/overview
router.get(
    "/admin/overview",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const config = await getOrCreateConfig();
            const [schedules, syncLogs, auditLogs] = await Promise.all([
                PrayerSchedule.find({ zone: "12" })
                    .select("-days")
                    .sort({ scheduleType: 1, year: -1, month: 1 })
                    .lean(),
                PrayerSyncLog.find().sort({ createdAt: -1 }).limit(25).lean(),
                PrayerAuditLog.find().sort({ createdAt: -1 }).limit(40).lean(),
            ]);

            const colombo = getColomboParts(new Date());
            const hijriToday = getHijriDateInfo(
                colombo.dateKey,
                config.hijriOffsetDays,
                config.hilaalAnnouncement
            );

            res.status(200).json({
                success: true,
                config,
                colomboDateKey: colombo.dateKey,
                hijriToday,
                schedules,
                syncLogs,
                auditLogs,
            });
        } catch (err) {
            console.error("GET /prayer-times/admin/overview error:", err);
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// GET /api/prayer-times/admin/schedule?year=2026&month=12&type=monthly
router.get(
    "/admin/schedule",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const config = await getOrCreateConfig();
            const colombo = getColomboParts(new Date());
            const year = Number(req.query.year) || colombo.year;
            const month = Number(req.query.month) || colombo.month;
            const type = req.query.type === "ramadan" ? "ramadan" : "monthly";

            const query =
                type === "ramadan"
                    ? { zone: "12", scheduleType: "ramadan" }
                    : { zone: "12", scheduleType: "monthly", year, month };

            const schedule = await PrayerSchedule.findOne(query)
                .sort({ year: -1 })
                .lean();

            const adjMap = buildManualAdjMap(config);
            const days = (schedule?.days || []).map((d) =>
                applyManualAdjustment(d, adjMap)
            );

            res.status(200).json({
                success: true,
                schedule: schedule ? { ...schedule, days } : null,
                asrMethod: config.asrMethod,
            });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// POST /api/prayer-times/admin/sync
router.post(
    "/admin/sync",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const force = Boolean(req.body?.force);
            const years = Array.isArray(req.body?.years) ? req.body.years : null;
            const result = await syncACJUZone12({
                trigger: "manual",
                force,
                years,
                performedByName: req.user?.name || "Admin",
            });

            await logActivity({
                req,
                action: "ACJU_PRAYER_SYNC",
                category: "OTHER",
                message: `${req.user?.name || "Admin"} ran manual ACJU Zone 12 sync (${result.status || "skipped"}, updated ${result.monthsUpdated || 0})`,
                details: { status: result.status, monthsUpdated: result.monthsUpdated },
            });

            res.status(result.success ? 200 : 502).json(result);
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// POST /api/prayer-times/admin/upload-pdf
router.post(
    "/admin/upload-pdf",
    protect,
    authorizeRoles("superadmin", "admin"),
    pdfUpload.single("pdf"),
    async (req, res) => {
        try {
            if (!req.file?.buffer) {
                return res.status(400).json({
                    success: false,
                    message: "Please attach an official ACJU Zone 12 PDF document",
                });
            }
            const schedule = await importUploadedACJUPdf({
                buffer: req.file.buffer,
                targetYear: req.body.year,
                targetMonth: req.body.month,
                scheduleType: req.body.scheduleType || "monthly",
                user: req.user,
                req,
            });
            res.status(200).json({
                success: true,
                message: `Official ACJU Zone 12 PDF verified and imported (${schedule.days.length} days).`,
                schedule,
            });
        } catch (err) {
            res.status(400).json({
                success: false,
                message: err.message || "Failed to parse uploaded ACJU PDF",
            });
        }
    }
);

// PUT /api/prayer-times/admin/config
router.put(
    "/admin/config",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const config = await getOrCreateConfig();
            const {
                asrMethod,
                autoSyncEnabled,
                hijriOffsetDays,
                hilaalAnnouncement,
                reason = "Admin configuration update",
            } = req.body || {};

            if (asrMethod && ["shafi", "hanafi"].includes(asrMethod) && asrMethod !== config.asrMethod) {
                const prev = config.asrMethod;
                config.asrMethod = asrMethod;
                await PrayerAuditLog.create({
                    actionType: "ASR_METHOD_CHANGED",
                    field: "asrMethod",
                    originalValue: prev,
                    updatedValue: asrMethod,
                    reason,
                    performedBy: req.user?._id,
                    performedByName: req.user?.name || "Admin",
                    performedByEmail: req.user?.email || "",
                });
            }

            if (typeof autoSyncEnabled === "boolean") {
                config.autoSyncEnabled = autoSyncEnabled;
            }

            if (hijriOffsetDays !== undefined) {
                const offsetNum = Number(hijriOffsetDays);
                if (Number.isNaN(offsetNum) || offsetNum < -2 || offsetNum > 2) {
                    return res.status(400).json({
                        success: false,
                        message: "Hijri offset must be between -2 and +2 days",
                    });
                }
                if (offsetNum !== config.hijriOffsetDays) {
                    const prev = config.hijriOffsetDays;
                    config.hijriOffsetDays = offsetNum;
                    await PrayerAuditLog.create({
                        actionType: "HIJRI_CONFIG_UPDATED",
                        field: "hijriOffsetDays",
                        originalValue: prev,
                        updatedValue: offsetNum,
                        reason,
                        performedBy: req.user?._id,
                        performedByName: req.user?.name || "Admin",
                        performedByEmail: req.user?.email || "",
                    });
                }
            }

            if (hilaalAnnouncement && typeof hilaalAnnouncement === "object") {
                const prev = config.hilaalAnnouncement ? { ...config.hilaalAnnouncement } : null;
                config.hilaalAnnouncement = {
                    hijriMonth: String(hilaalAnnouncement.hijriMonth || "").trim(),
                    hijriYear: hilaalAnnouncement.hijriYear ? Number(hilaalAnnouncement.hijriYear) : null,
                    status:
                        hilaalAnnouncement.status === "official-acju"
                            ? "official-acju"
                            : "astronomical-estimate",
                    note: String(hilaalAnnouncement.note || "").trim(),
                    sourceUrl: String(hilaalAnnouncement.sourceUrl || "").trim(),
                    updatedAt: new Date(),
                };
                await PrayerAuditLog.create({
                    actionType: "HIJRI_CONFIG_UPDATED",
                    field: "hilaalAnnouncement",
                    originalValue: prev,
                    updatedValue: config.hilaalAnnouncement,
                    reason,
                    performedBy: req.user?._id,
                    performedByName: req.user?.name || "Admin",
                    performedByEmail: req.user?.email || "",
                });
            }

            await config.save();
            invalidatePrayerCache();
            res.status(200).json({ success: true, config });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// PUT /api/prayer-times/admin/iqamah
router.put(
    "/admin/iqamah",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const config = await getOrCreateConfig();
            const isRamadan = req.body?.target === "ramadan";
            const incoming = req.body?.schedule || {};
            const reason = String(req.body?.reason || "Updated congregation Iqamah schedule").trim();

            const timeFields = [
                "fajr",
                "dhuhr",
                "asr",
                "maghrib",
                "isha",
                "jummahAdhan",
                "jummahKhutbah",
                "jummahIqamah",
                "taraweeh",
                "qiyam",
            ];
            const sanitized = {
                enabled: Boolean(incoming.enabled),
                notes: String(incoming.notes || "").trim(),
                updatedAt: new Date(),
                updatedByName: req.user?.name || "Admin",
            };

            for (const f of timeFields) {
                const rawVal = (incoming[f] || "").trim();
                if (!rawVal) {
                    sanitized[f] = "";
                } else {
                    const parsed = parseTimeTo24h(rawVal);
                    if (!parsed) {
                        return res.status(400).json({
                            success: false,
                            message: `Invalid time format for ${f}: "${rawVal}"`,
                        });
                    }
                    sanitized[f] = parsed;
                }
            }

            const prev = isRamadan
                ? { ...(config.ramadanIqamahSchedule?.toObject?.() || config.ramadanIqamahSchedule) }
                : { ...(config.iqamahSchedule?.toObject?.() || config.iqamahSchedule) };

            if (isRamadan) {
                config.ramadanIqamahSchedule = sanitized;
            } else {
                config.iqamahSchedule = sanitized;
            }

            await config.save();
            await PrayerAuditLog.create({
                actionType: isRamadan ? "RAMADAN_IQAMAH_UPDATED" : "IQAMAH_UPDATED",
                field: isRamadan ? "ramadanIqamahSchedule" : "iqamahSchedule",
                originalValue: prev,
                updatedValue: sanitized,
                reason,
                performedBy: req.user?._id,
                performedByName: req.user?.name || "Admin",
                performedByEmail: req.user?.email || "",
            });

            await logActivity({
                req,
                action: isRamadan ? "RAMADAN_IQAMAH_UPDATED" : "IQAMAH_UPDATED",
                category: "OTHER",
                message: `${req.user?.name || "Admin"} updated ${isRamadan ? "Ramadan " : ""}Iqamah congregation schedule`,
            });

            invalidatePrayerCache();
            res.status(200).json({ success: true, config });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// PUT /api/prayer-times/admin/day/:dateKey (Manual override stored separately from ACJU raw record)
router.put(
    "/admin/day/:dateKey",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const { dateKey } = req.params;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
                return res.status(400).json({ success: false, message: "Invalid dateKey format (expected YYYY-MM-DD)" });
            }
            const reason = String(req.body?.reason || "").trim();
            if (!reason) {
                return res.status(400).json({
                    success: false,
                    message: "A reason is required for any manual prayer timetable correction",
                });
            }

            const [yr, mo] = dateKey.split("-").map(Number);
            const schedule = await PrayerSchedule.findOne({
                zone: "12",
                scheduleType: "monthly",
                year: yr,
                month: mo,
            }).lean();
            const originalAcju = schedule?.days?.find((d) => d.dateKey === dateKey) || null;

            const config = await getOrCreateConfig();
            const fields = ["sahrEnd", "fajr", "sunrise", "dhuhr", "asrShafi", "asrHanafi", "maghrib", "isha"];
            const adjObj = {
                dateKey,
                reason,
                updatedByName: req.user?.name || "Admin",
                updatedByEmail: req.user?.email || "",
                updatedAt: new Date(),
            };

            let anySet = false;
            for (const f of fields) {
                const raw = (req.body?.[f] || "").trim();
                if (raw) {
                    const t24 = parseTimeTo24h(raw);
                    if (!t24) {
                        return res.status(400).json({
                            success: false,
                            message: `Invalid time format for ${f}: "${raw}"`,
                        });
                    }
                    adjObj[f] = t24;
                    anySet = true;
                } else {
                    adjObj[f] = null;
                }
            }

            if (!anySet) {
                return res.status(400).json({
                    success: false,
                    message: "Provide at least one adjusted prayer time",
                });
            }

            const idx = config.manualAdjustments.findIndex((a) => a.dateKey === dateKey);
            const prevAdj = idx >= 0 ? config.manualAdjustments[idx].toObject() : originalAcju;

            if (idx >= 0) config.manualAdjustments[idx] = adjObj;
            else config.manualAdjustments.push(adjObj);

            await config.save();
            await PrayerAuditLog.create({
                actionType: "MANUAL_TIME_ADJUSTMENT",
                targetDateKey: dateKey,
                field: "dayOverride",
                originalValue: prevAdj,
                updatedValue: adjObj,
                reason,
                performedBy: req.user?._id,
                performedByName: req.user?.name || "Admin",
                performedByEmail: req.user?.email || "",
            });

            invalidatePrayerCache();
            res.status(200).json({ success: true, adjustment: adjObj });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// DELETE /api/prayer-times/admin/day/:dateKey (Revert manual adjustment back to pure ACJU)
router.delete(
    "/admin/day/:dateKey",
    protect,
    authorizeRoles("superadmin", "admin"),
    async (req, res) => {
        try {
            const { dateKey } = req.params;
            const config = await getOrCreateConfig();
            const existing = config.manualAdjustments.find((a) => a.dateKey === dateKey);
            if (!existing) {
                return res.status(404).json({ success: false, message: "No manual adjustment found for this date" });
            }

            config.manualAdjustments = config.manualAdjustments.filter((a) => a.dateKey !== dateKey);
            await config.save();

            await PrayerAuditLog.create({
                actionType: "MANUAL_ADJUSTMENT_REMOVED",
                targetDateKey: dateKey,
                field: "dayOverride",
                originalValue: existing.toObject(),
                updatedValue: null,
                reason: String(req.body?.reason || "Reverted to official ACJU timetable"),
                performedBy: req.user?._id,
                performedByName: req.user?.name || "Admin",
                performedByEmail: req.user?.email || "",
            });

            invalidatePrayerCache();
            res.status(200).json({ success: true, message: "Reverted to official ACJU Zone 12 times" });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

module.exports = router;
