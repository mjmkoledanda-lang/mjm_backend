const crypto = require("crypto");
const axios = require("axios");
const pdfParse = require("pdf-parse");

const PrayerSchedule = require("../models/PrayerSchedule");
const PrayerConfig = require("../models/PrayerConfig");
const PrayerSyncLog = require("../models/PrayerSyncLog");
const PrayerAuditLog = require("../models/PrayerAuditLog");
const MealSchedulerLock = require("../models/MealSchedulerLock");
const { logActivity } = require("../utils/activityLogger");

const {
    TIMEZONE,
    MONTH_NAMES,
    formatDateKey,
    addDaysToDateKey,
    getColomboParts,
    format24hTo12h,
    parseTimeTo24h,
    getHijriDateInfo,
    computePrayerStatus,
} = require("./prayerTimeUtils");
const {
    extractZone12LinksFromACJUHtml,
    parseACJUTimetableText,
} = require("./acjuPrayerParser");

const ACJU_PRAYER_PAGE_URL = "https://www.acju.lk/prayer-times/";
const ACJU_WP_PAGE_API = "https://www.acju.lk/wp-json/wp/v2/pages/17131";
const ZONE = "12";
const REGION_NAME = "Galle District, Matara District";
const LOCK_TTL_MS = 3 * 60 * 1000;

// In-memory short TTL cache for fast public reads (invalidated immediately on sync/admin change)
const responseCache = {
    today: { data: null, expiresAt: 0, dateKey: "" },
    months: new Map(), // key -> { data, expiresAt }
    ramadan: { data: null, expiresAt: 0 },
};

function invalidatePrayerCache() {
    responseCache.today = { data: null, expiresAt: 0, dateKey: "" };
    responseCache.months.clear();
    responseCache.ramadan = { data: null, expiresAt: 0 };
}

async function getOrCreateConfig() {
    let config = await PrayerConfig.findOne({ configKey: "default" });
    if (!config) {
        config = await PrayerConfig.create({
            configKey: "default",
            zone: ZONE,
            regionName: REGION_NAME,
            mosqueName: "Muhiyaddeen Jummah Masjid",
            location: "Koledanda, Weligama, Sri Lanka",
            timezone: TIMEZONE,
            asrMethod: "shafi",
        });
    }
    return config;
}

async function fetchWithRetry(url, responseType = "text", retries = 2) {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const res = await axios.get(url, {
                responseType,
                timeout: 25000,
                headers: {
                    "User-Agent": "MuhiyaddeenJummahMasjid-OfficialSync/1.0 (+https://mjmk.lk)",
                    Accept: responseType === "arraybuffer" ? "application/pdf,*/*" : "text/html,application/json",
                },
            });
            return res.data;
        } catch (err) {
            lastError = err;
            if (attempt < retries) {
                await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
            }
        }
    }
    throw lastError;
}

async function discoverOfficialACJUZone12Links() {
    let html = "";
    try {
        html = await fetchWithRetry(ACJU_PRAYER_PAGE_URL, "text", 2);
    } catch (err) {
        // Fallback to WordPress page REST JSON if primary HTML request fails
        const wpJson = await fetchWithRetry(ACJU_WP_PAGE_API, "json", 1);
        html = wpJson?.content?.rendered || "";
        if (!html) throw err;
    }

    const discovered = extractZone12LinksFromACJUHtml(html);
    if (!discovered.monthly || discovered.monthly.length === 0) {
        throw new Error(
            "ACJU format change detected: unable to locate GALLE DISTRICT, MATARA DISTRICT (Zone 12) PDF links on acju.lk/prayer-times/"
        );
    }
    return discovered;
}

/**
 * Applies any admin manual adjustment for a date without ever altering the stored ACJU record.
 */
function applyManualAdjustment(acjuDay, manualAdjMap) {
    if (!acjuDay) return null;
    const adj = manualAdjMap?.get(acjuDay.dateKey);
    const base = {
        dateKey: acjuDay.dateKey,
        day: acjuDay.day,
        month: acjuDay.month,
        year: acjuDay.year,
        label: acjuDay.label,
        sahrEnd: acjuDay.sahrEnd || null,
        fajr: acjuDay.fajr,
        sunrise: acjuDay.sunrise,
        dhuhr: acjuDay.dhuhr,
        asrShafi: acjuDay.asrShafi,
        asrHanafi: acjuDay.asrHanafi,
        maghrib: acjuDay.maghrib,
        isha: acjuDay.isha,
    };

    if (!adj) {
        return {
            ...base,
            hasManualAdjustment: false,
            manualAdjustmentMeta: null,
            acjuOriginal: base,
        };
    }

    return {
        ...base,
        sahrEnd: adj.sahrEnd || base.sahrEnd,
        fajr: adj.fajr || base.fajr,
        sunrise: adj.sunrise || base.sunrise,
        dhuhr: adj.dhuhr || base.dhuhr,
        asrShafi: adj.asrShafi || base.asrShafi,
        asrHanafi: adj.asrHanafi || base.asrHanafi,
        maghrib: adj.maghrib || base.maghrib,
        isha: adj.isha || base.isha,
        hasManualAdjustment: true,
        manualAdjustmentMeta: {
            reason: adj.reason,
            updatedByName: adj.updatedByName,
            updatedAt: adj.updatedAt,
        },
        acjuOriginal: base,
    };
}

function buildManualAdjMap(config) {
    const map = new Map();
    for (const item of config?.manualAdjustments || []) {
        if (item?.dateKey) map.set(item.dateKey, item);
    }
    return map;
}

function serializeDayForPublic(dayObj, asrMethod) {
    if (!dayObj) return null;
    const asr24 = asrMethod === "hanafi" ? dayObj.asrHanafi : dayObj.asrShafi;
    return {
        dateKey: dayObj.dateKey,
        day: dayObj.day,
        month: dayObj.month,
        year: dayObj.year,
        label: dayObj.label,
        sahrEnd24: dayObj.sahrEnd || null,
        sahrEnd: dayObj.sahrEnd ? format24hTo12h(dayObj.sahrEnd) : null,
        fajr24: dayObj.fajr,
        fajr: format24hTo12h(dayObj.fajr),
        sunrise24: dayObj.sunrise,
        sunrise: format24hTo12h(dayObj.sunrise),
        dhuhr24: dayObj.dhuhr,
        dhuhr: format24hTo12h(dayObj.dhuhr),
        asr24,
        asr: format24hTo12h(asr24),
        asrShafi24: dayObj.asrShafi,
        asrShafi: format24hTo12h(dayObj.asrShafi),
        asrHanafi24: dayObj.asrHanafi,
        asrHanafi: format24hTo12h(dayObj.asrHanafi),
        maghrib24: dayObj.maghrib,
        maghrib: format24hTo12h(dayObj.maghrib),
        isha24: dayObj.isha,
        isha: format24hTo12h(dayObj.isha),
        hasManualAdjustment: Boolean(dayObj.hasManualAdjustment),
        manualAdjustmentMeta: dayObj.manualAdjustmentMeta || null,
    };
}

function sanitizeIqamah(iqamahDoc) {
    if (!iqamahDoc || !iqamahDoc.enabled) return null;
    const formatField = (val) => {
        if (!val) return null;
        const t24 = parseTimeTo24h(val);
        return t24 ? { time24: t24, time12: format24hTo12h(t24) } : null;
    };
    return {
        enabled: true,
        fajr: formatField(iqamahDoc.fajr),
        dhuhr: formatField(iqamahDoc.dhuhr),
        asr: formatField(iqamahDoc.asr),
        maghrib: formatField(iqamahDoc.maghrib),
        isha: formatField(iqamahDoc.isha),
        jummahAdhan: formatField(iqamahDoc.jummahAdhan),
        jummahKhutbah: formatField(iqamahDoc.jummahKhutbah),
        jummahIqamah: formatField(iqamahDoc.jummahIqamah),
        taraweeh: formatField(iqamahDoc.taraweeh),
        qiyam: formatField(iqamahDoc.qiyam),
        notes: iqamahDoc.notes || "",
        updatedAt: iqamahDoc.updatedAt || null,
    };
}

async function acquireSyncLock(lockKey = "acju-zone12-sync") {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + LOCK_TTL_MS);
    const existing = await MealSchedulerLock.findOne({ lockKey });
    if (existing) {
        if (existing.status === "running" && existing.expiresAt > now) {
            return { acquired: false, reason: "already_running" };
        }
        const taken = await MealSchedulerLock.findOneAndUpdate(
            {
                _id: existing._id,
                $or: [
                    { status: { $ne: "running" } },
                    { status: "running", expiresAt: { $lte: now } },
                ],
            },
            {
                $set: {
                    lockedBy: `${process.pid}`,
                    status: "running",
                    lockedAt: now,
                    expiresAt,
                },
            },
            { returnDocument: "after" }
        );
        return taken ? { acquired: true, lock: taken } : { acquired: false, reason: "lost_race" };
    }
    try {
        const created = await MealSchedulerLock.create({
            lockKey,
            lockedBy: `${process.pid}`,
            status: "running",
            lockedAt: now,
            expiresAt,
        });
        return { acquired: true, lock: created };
    } catch (err) {
        if (err.code === 11000) return { acquired: false, reason: "lost_race" };
        throw err;
    }
}

/**
 * Main ACJU Zone 12 synchronization workflow (runs server-side only).
 */
async function syncACJUZone12({
    trigger = "manual",
    force = false,
    years = null,
    performedByName = "System Scheduler",
} = {}) {
    const startedAt = Date.now();
    const lockRes = await acquireSyncLock();
    if (!lockRes.acquired) {
        return {
            success: false,
            skipped: true,
            reason: "Sync already in progress",
        };
    }

    const config = await getOrCreateConfig();
    config.lastSyncAttemptAt = new Date();

    const colomboNow = getColomboParts(new Date());
    const targetYears =
        Array.isArray(years) && years.length > 0
            ? years.map(Number)
            : [colomboNow.year, colomboNow.year + 1];

    const sourceUrls = [];
    const validationErrors = [];
    let monthsChecked = 0;
    let monthsUpdated = 0;

    try {
        const discovered = await discoverOfficialACJUZone12Links();
        config.lastDiscoveredUrlCount =
            discovered.monthly.length + (discovered.ramadan ? 1 : 0);

        // Fetch & parse each official monthly Zone 12 PDF once, then upsert target years cleanly
        for (const item of discovered.monthly) {
            sourceUrls.push(item.url);
            try {
                const pdfBuffer = Buffer.from(
                    await fetchWithRetry(item.url, "arraybuffer", 2)
                );
                const checksum = crypto
                    .createHash("sha256")
                    .update(pdfBuffer)
                    .digest("hex");

                const pdfParsed = await pdfParse(pdfBuffer);

                for (const yr of targetYears) {
                    monthsChecked++;
                    const existing = await PrayerSchedule.findOne({
                        zone: ZONE,
                        scheduleType: "monthly",
                        year: yr,
                        month: item.month,
                    }).select("sourceChecksum sourceType");

                    // Never overwrite if checksum matches unless forced
                    if (
                        !force &&
                        existing &&
                        existing.sourceChecksum === checksum
                    ) {
                        continue;
                    }

                    const parsed = parseACJUTimetableText(pdfParsed.text, {
                        month: item.month,
                        targetYear: yr,
                    });

                    await PrayerSchedule.findOneAndUpdate(
                        {
                            zone: ZONE,
                            scheduleType: "monthly",
                            year: yr,
                            month: item.month,
                        },
                        {
                            zone: ZONE,
                            regionName: REGION_NAME,
                            scheduleType: "monthly",
                            year: yr,
                            month: item.month,
                            title: `${item.monthName} ${yr} - ACJU Zone 12`,
                            sourceType: "acju-auto",
                            sourceUrl: item.url,
                            sourcePageUrl: ACJU_PRAYER_PAGE_URL,
                            sourceChecksum: checksum,
                            lastSyncedAt: new Date(),
                            validation: {
                                valid: true,
                                rowCount: parsed.days.length,
                                warnings: parsed.warnings,
                                detectedColumns: parsed.detectedColumns,
                            },
                            days: parsed.days,
                        },
                        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
                    );
                    monthsUpdated++;
                }
            } catch (err) {
                validationErrors.push(
                    `Month ${item.monthName} (${item.url}): ${err.message}`
                );
            }
        }

        // Sync official Ramadan timetable if published on ACJU
        if (discovered.ramadan?.url) {
            sourceUrls.push(discovered.ramadan.url);
            monthsChecked++;
            try {
                const pdfBuffer = Buffer.from(
                    await fetchWithRetry(discovered.ramadan.url, "arraybuffer", 2)
                );
                const checksum = crypto
                    .createHash("sha256")
                    .update(pdfBuffer)
                    .digest("hex");

                const ramadanYear =
                    discovered.ramadan.gregorianYear || colomboNow.year;
                const existingRam = await PrayerSchedule.findOne({
                    zone: ZONE,
                    scheduleType: "ramadan",
                    year: ramadanYear,
                }).select("sourceChecksum");

                if (force || !existingRam || existingRam.sourceChecksum !== checksum) {
                    const pdfParsed = await pdfParse(pdfBuffer);
                    const parsed = parseACJUTimetableText(pdfParsed.text, {
                        targetYear: ramadanYear,
                    });

                    await PrayerSchedule.findOneAndUpdate(
                        {
                            zone: ZONE,
                            scheduleType: "ramadan",
                            year: ramadanYear,
                            month: parsed.days[0]?.month || 2,
                        },
                        {
                            zone: ZONE,
                            regionName: REGION_NAME,
                            scheduleType: "ramadan",
                            year: ramadanYear,
                            month: parsed.days[0]?.month || 2,
                            hijriYear:
                                parsed.hijriYear ||
                                discovered.ramadan.hijriYear ||
                                null,
                            hijriMonthLabel:
                                parsed.hijriMonthLabel ||
                                discovered.ramadan.title ||
                                "Ramadan",
                            title: discovered.ramadan.title,
                            sourceType: "acju-auto",
                            sourceUrl: discovered.ramadan.url,
                            sourcePageUrl: ACJU_PRAYER_PAGE_URL,
                            sourceChecksum: checksum,
                            lastSyncedAt: new Date(),
                            validation: {
                                valid: true,
                                rowCount: parsed.days.length,
                                warnings: parsed.warnings,
                                detectedColumns: parsed.detectedColumns,
                            },
                            days: parsed.days,
                        },
                        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
                    );
                    monthsUpdated++;
                }
            } catch (err) {
                validationErrors.push(
                    `Ramadan Schedule (${discovered.ramadan.url}): ${err.message}`
                );
            }
        }

        const status =
            validationErrors.length === 0
                ? monthsUpdated > 0
                    ? "success"
                    : "skipped-unchanged"
                : monthsUpdated > 0
                ? "partial"
                : "failed";

        config.lastSyncStatus =
            status === "skipped-unchanged" ? "success" : status;
        if (status !== "failed") {
            config.lastSyncSuccessAt = new Date();
            config.lastSyncError = validationErrors.join(" | ");
        } else {
            config.lastSyncError =
                validationErrors.join(" | ") || "ACJU sync validation failed";
        }
        await config.save();

        const durationMs = Date.now() - startedAt;
        const log = await PrayerSyncLog.create({
            trigger,
            status,
            zone: ZONE,
            monthsChecked,
            monthsUpdated,
            sourceUrls,
            validationErrors,
            errorMessage: validationErrors.join(" | "),
            durationMs,
            performedByName,
        });

        invalidatePrayerCache();

        return {
            success: status !== "failed",
            status,
            monthsChecked,
            monthsUpdated,
            validationErrors,
            durationMs,
            log,
        };
    } catch (err) {
        config.lastSyncStatus = "failed";
        config.lastSyncError = err.message;
        await config.save();

        const durationMs = Date.now() - startedAt;
        const log = await PrayerSyncLog.create({
            trigger,
            status: "failed",
            zone: ZONE,
            monthsChecked,
            monthsUpdated,
            sourceUrls,
            validationErrors: [...validationErrors, err.message],
            errorMessage: err.message,
            durationMs,
            performedByName,
        });

        return {
            success: false,
            status: "failed",
            error: err.message,
            durationMs,
            log,
        };
    } finally {
        if (lockRes.lock) {
            lockRes.lock.status = "completed";
            lockRes.lock.completedAt = new Date();
            lockRes.lock.expiresAt = new Date();
            await lockRes.lock.save().catch(() => {});
        }
    }
}

/**
 * Fallback: allows an authorized administrator to upload an official ACJU Zone 12 PDF directly.
 */
async function importUploadedACJUPdf({
    buffer,
    targetYear,
    targetMonth,
    scheduleType = "monthly",
    user,
    req = null,
}) {
    const startedAt = Date.now();
    if (!buffer || buffer.length === 0) {
        throw new Error("Empty PDF file uploaded");
    }
    const checksum = crypto.createHash("sha256").update(buffer).digest("hex");
    const pdfParsed = await pdfParse(buffer);
    const parsed = parseACJUTimetableText(pdfParsed.text, {
        month: targetMonth ? Number(targetMonth) : undefined,
        targetYear: targetYear ? Number(targetYear) : undefined,
    });

    const finalType =
        scheduleType === "ramadan" || parsed.scheduleType === "ramadan"
            ? "ramadan"
            : "monthly";
    const finalYear = Number(targetYear || parsed.year);
    const finalMonth = Number(targetMonth || parsed.month || parsed.days[0].month);

    const schedule = await PrayerSchedule.findOneAndUpdate(
        {
            zone: ZONE,
            scheduleType: finalType,
            year: finalYear,
            month: finalMonth,
        },
        {
            zone: ZONE,
            regionName: REGION_NAME,
            scheduleType: finalType,
            year: finalYear,
            month: finalMonth,
            hijriYear: parsed.hijriYear || null,
            hijriMonthLabel: parsed.hijriMonthLabel || "",
            title:
                finalType === "ramadan"
                    ? `Ramadan ${parsed.hijriYear || ""} (${finalYear}) - Uploaded Official ACJU PDF`
                    : `${MONTH_NAMES[finalMonth - 1]} ${finalYear} - Uploaded Official ACJU PDF`,
            sourceType: "acju-pdf-upload",
            sourceUrl: "admin-pdf-upload",
            sourcePageUrl: ACJU_PRAYER_PAGE_URL,
            sourceChecksum: checksum,
            lastSyncedAt: new Date(),
            validation: {
                valid: true,
                rowCount: parsed.days.length,
                warnings: parsed.warnings,
                detectedColumns: parsed.detectedColumns,
            },
            days: parsed.days,
        },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );

    const config = await getOrCreateConfig();
    config.lastSyncAttemptAt = new Date();
    config.lastSyncSuccessAt = new Date();
    config.lastSyncStatus = "success";
    config.lastSyncError = "";
    await config.save();

    const durationMs = Date.now() - startedAt;
    await PrayerSyncLog.create({
        trigger: "pdf-upload",
        status: "success",
        zone: ZONE,
        monthsChecked: 1,
        monthsUpdated: 1,
        sourceUrls: ["admin-pdf-upload"],
        validationErrors: parsed.warnings,
        durationMs,
        performedByName: user?.name || "Admin",
    });

    await PrayerAuditLog.create({
        actionType: "PDF_FALLBACK_IMPORTED",
        targetDateKey: `${finalYear}-${String(finalMonth).padStart(2, "0")}`,
        field: finalType,
        originalValue: null,
        updatedValue: { rowCount: parsed.days.length, checksum },
        reason: "Uploaded official ACJU Zone 12 PDF",
        performedBy: user?._id || null,
        performedByName: user?.name || "Admin",
        performedByEmail: user?.email || "",
    });

    await logActivity({
        req,
        user,
        action: "PRAYER_PDF_UPLOADED",
        category: "OTHER",
        message: `${user?.name || "Admin"} imported ACJU Zone 12 PDF for ${finalYear}-${String(finalMonth).padStart(2, "0")} (${finalType})`,
    });

    invalidatePrayerCache();
    return schedule;
}

/**
 * Returns today's prayer timetable + tomorrow's Fajr + live status metadata + Ramadan overlay if active.
 */
async function getTodayPrayerResponse() {
    const colomboNow = getColomboParts(new Date());
    const nowMs = Date.now();
    if (
        responseCache.today.data &&
        responseCache.today.expiresAt > nowMs &&
        responseCache.today.dateKey === colomboNow.dateKey
    ) {
        // Recompute live status seconds accurately for current clock even when DB read is cached
        const cached = responseCache.today.data;
        const liveStatus = cached._rawToday
            ? computePrayerStatus({
                  todayEntry: cached._rawToday,
                  tomorrowEntry: cached._rawTomorrow,
                  asrMethod: cached.config.asrMethod,
                  now: new Date(),
              })
            : null;
        return {
            ...cached.publicPayload,
            status: liveStatus,
            serverTimestamp: new Date().toISOString(),
        };
    }

    const config = await getOrCreateConfig();
    const adjMap = buildManualAdjMap(config);
    const tomorrowKey = addDaysToDateKey(colomboNow.dateKey, 1);
    const [tYear, tMonth] = tomorrowKey.split("-").map(Number);

    const [currSchedule, nextMonthSchedule, ramadanSchedules] = await Promise.all([
        PrayerSchedule.findOne({
            zone: ZONE,
            scheduleType: "monthly",
            year: colomboNow.year,
            month: colomboNow.month,
        }).lean(),
        tMonth !== colomboNow.month || tYear !== colomboNow.year
            ? PrayerSchedule.findOne({
                  zone: ZONE,
                  scheduleType: "monthly",
                  year: tYear,
                  month: tMonth,
              }).lean()
            : Promise.resolve(null),
        PrayerSchedule.find({
            zone: ZONE,
            scheduleType: "ramadan",
            "days.dateKey": colomboNow.dateKey,
        }).lean(),
    ]);

    const todayRawAcju = currSchedule?.days?.find((d) => d.dateKey === colomboNow.dateKey) || null;
    const tomorrowSource =
        tMonth === colomboNow.month && tYear === colomboNow.year
            ? currSchedule
            : nextMonthSchedule;
    const tomorrowRawAcju = tomorrowSource?.days?.find((d) => d.dateKey === tomorrowKey) || null;

    // Check if an official Ramadan schedule covers today (for Sahr End & Ramadan badge)
    const ramadanTodayRaw =
        ramadanSchedules?.[0]?.days?.find((d) => d.dateKey === colomboNow.dateKey) || null;

    const mergedTodayRaw = todayRawAcju
        ? {
              ...todayRawAcju,
              sahrEnd: ramadanTodayRaw?.sahrEnd || todayRawAcju.sahrEnd || null,
          }
        : ramadanTodayRaw;

    const todayEffective = applyManualAdjustment(mergedTodayRaw, adjMap);
    const tomorrowEffective = applyManualAdjustment(tomorrowRawAcju, adjMap);

    const hijri = getHijriDateInfo(
        colomboNow.dateKey,
        config.hijriOffsetDays,
        config.hilaalAnnouncement
    );

    const status = todayEffective
        ? computePrayerStatus({
              todayEntry: todayEffective,
              tomorrowEntry: tomorrowEffective,
              asrMethod: config.asrMethod,
              now: new Date(),
          })
        : null;

    const syncAgeDays = config.lastSyncSuccessAt
        ? (Date.now() - new Date(config.lastSyncSuccessAt).getTime()) / (1000 * 60 * 60 * 24)
        : null;
    const isStale =
        config.lastSyncStatus === "failed" ||
        (syncAgeDays !== null && syncAgeDays > 35);

    const publicPayload = {
        available: Boolean(todayEffective),
        mosque: {
            name: config.mosqueName,
            location: config.location,
            timezone: TIMEZONE,
        },
        source: {
            authority: "All Ceylon Jamiyyathul Ulama (ACJU)",
            zone: ZONE,
            regionName: REGION_NAME,
            officialUrl: ACJU_PRAYER_PAGE_URL,
            documentUrl: currSchedule?.sourceUrl || ACJU_PRAYER_PAGE_URL,
            scheduleMonthLabel: `${MONTH_NAMES[colomboNow.month - 1]} ${colomboNow.year}`,
            asrMethod: config.asrMethod,
            lastSyncedAt: currSchedule?.lastSyncedAt || config.lastSyncSuccessAt || null,
            syncStatus: config.lastSyncStatus,
            isStale,
            staleNotice: isStale
                ? "Displaying last verified ACJU Zone 12 timetable. Synchronization needs attention."
                : null,
        },
        date: {
            gregorianDateKey: colomboNow.dateKey,
            weekday: colomboNow.weekday,
            monthName: MONTH_NAMES[colomboNow.month - 1],
            year: colomboNow.year,
            day: colomboNow.day,
            hijri,
        },
        today: serializeDayForPublic(todayEffective, config.asrMethod),
        tomorrowFajr: tomorrowEffective
            ? {
                  dateKey: tomorrowEffective.dateKey,
                  fajr24: tomorrowEffective.fajr,
                  fajr: format24hTo12h(tomorrowEffective.fajr),
              }
            : null,
        iqamah: sanitizeIqamah(config.iqamahSchedule),
        ramadanIqamah: sanitizeIqamah(config.ramadanIqamahSchedule),
        isRamadanScheduleActive: Boolean(ramadanTodayRaw),
    };

    responseCache.today = {
        dateKey: colomboNow.dateKey,
        expiresAt: nowMs + 60 * 1000,
        data: {
            publicPayload,
            _rawToday: todayEffective,
            _rawTomorrow: tomorrowEffective,
            config: { asrMethod: config.asrMethod },
        },
    };

    return {
        ...publicPayload,
        status,
        serverTimestamp: new Date().toISOString(),
    };
}

/**
 * Returns a full monthly ACJU Zone 12 schedule + available synced months list.
 */
async function getMonthlyPrayerResponse(year, month) {
    const targetYear = Number(year);
    const targetMonth = Number(month);
    const cacheKey = `${targetYear}-${targetMonth}`;
    const nowMs = Date.now();
    const cached = responseCache.months.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
        return cached.data;
    }

    const config = await getOrCreateConfig();
    const adjMap = buildManualAdjMap(config);

    const [schedule, allMeta, ramadanSchedules] = await Promise.all([
        PrayerSchedule.findOne({
            zone: ZONE,
            scheduleType: "monthly",
            year: targetYear,
            month: targetMonth,
        }).lean(),
        PrayerSchedule.find({ zone: ZONE, scheduleType: "monthly" })
            .select("year month title lastSyncedAt sourceUrl")
            .sort({ year: 1, month: 1 })
            .lean(),
        PrayerSchedule.find({ zone: ZONE, scheduleType: "ramadan" })
            .select("year month hijriYear hijriMonthLabel title sourceUrl lastSyncedAt days")
            .sort({ year: -1 })
            .lean(),
    ]);

    const ramadanDaysByDate = new Map();
    for (const rSched of ramadanSchedules) {
        for (const d of rSched.days || []) {
            ramadanDaysByDate.set(d.dateKey, d);
        }
    }

    const days = (schedule?.days || []).map((d) => {
        const ram = ramadanDaysByDate.get(d.dateKey);
        const merged = ram ? { ...d, sahrEnd: ram.sahrEnd || d.sahrEnd || null } : d;
        const effective = applyManualAdjustment(merged, adjMap);
        return serializeDayForPublic(effective, config.asrMethod);
    });

    const payload = {
        available: days.length > 0,
        year: targetYear,
        month: targetMonth,
        monthName: MONTH_NAMES[targetMonth - 1] || "",
        zone: ZONE,
        regionName: REGION_NAME,
        asrMethod: config.asrMethod,
        sourceUrl: schedule?.sourceUrl || ACJU_PRAYER_PAGE_URL,
        officialUrl: ACJU_PRAYER_PAGE_URL,
        lastSyncedAt: schedule?.lastSyncedAt || config.lastSyncSuccessAt || null,
        days,
        iqamah: sanitizeIqamah(config.iqamahSchedule),
        availableMonths: allMeta.map((m) => ({
            year: m.year,
            month: m.month,
            monthName: MONTH_NAMES[m.month - 1],
            lastSyncedAt: m.lastSyncedAt,
        })),
    };

    responseCache.months.set(cacheKey, {
        data: payload,
        expiresAt: nowMs + 5 * 60 * 1000,
    });
    return payload;
}

async function getRamadanPrayerResponse() {
    const nowMs = Date.now();
    if (responseCache.ramadan.data && responseCache.ramadan.expiresAt > nowMs) {
        return responseCache.ramadan.data;
    }

    const config = await getOrCreateConfig();
    const adjMap = buildManualAdjMap(config);
    const schedules = await PrayerSchedule.find({
        zone: ZONE,
        scheduleType: "ramadan",
    })
        .sort({ year: -1, month: -1 })
        .lean();

    const active = schedules[0] || null;
    const days = (active?.days || []).map((d) => {
        const effective = applyManualAdjustment(d, adjMap);
        return serializeDayForPublic(effective, config.asrMethod);
    });

    const payload = {
        available: days.length > 0,
        title: active?.title || "ACJU Zone 12 Ramadan Schedule",
        hijriYear: active?.hijriYear || null,
        hijriMonthLabel: active?.hijriMonthLabel || "Ramadan",
        zone: ZONE,
        regionName: REGION_NAME,
        asrMethod: config.asrMethod,
        sourceUrl: active?.sourceUrl || ACJU_PRAYER_PAGE_URL,
        officialUrl: ACJU_PRAYER_PAGE_URL,
        lastSyncedAt: active?.lastSyncedAt || null,
        days,
        ramadanIqamah: sanitizeIqamah(config.ramadanIqamahSchedule),
    };

    responseCache.ramadan = { data: payload, expiresAt: nowMs + 5 * 60 * 1000 };
    return payload;
}

module.exports = {
    ACJU_PRAYER_PAGE_URL,
    ZONE,
    REGION_NAME,
    getOrCreateConfig,
    invalidatePrayerCache,
    syncACJUZone12,
    importUploadedACJUPdf,
    getTodayPrayerResponse,
    getMonthlyPrayerResponse,
    getRamadanPrayerResponse,
    applyManualAdjustment,
    buildManualAdjMap,
};
