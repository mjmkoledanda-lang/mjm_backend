const { syncACJUZone12, getOrCreateConfig } = require("./acjuPrayerService");
const PrayerSchedule = require("../models/PrayerSchedule");
const { getColomboParts } = require("./prayerTimeUtils");

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // Check every 6 hours for new ACJU monthly publications

let prayerTimer = null;
let isSyncRunning = false;

async function runScheduledACJUCheck(trigger = "scheduled") {
    if (isSyncRunning) return null;
    isSyncRunning = true;
    try {
        const config = await getOrCreateConfig();
        if (!config.autoSyncEnabled && trigger === "scheduled") {
            return { skipped: true, reason: "autoSyncEnabled is false" };
        }

        const colombo = getColomboParts(new Date());
        const existingCount = await PrayerSchedule.countDocuments({
            zone: "12",
            scheduleType: "monthly",
            year: colombo.year,
        });

        const lastSuccessAgeHours = config.lastSyncSuccessAt
            ? (Date.now() - new Date(config.lastSyncSuccessAt).getTime()) / (1000 * 60 * 60)
            : Infinity;

        // Always sync on startup if current year has < 12 months OR last sync was >= syncIntervalHours ago
        if (existingCount < 12 || lastSuccessAgeHours >= (config.syncIntervalHours || 6)) {
            const result = await syncACJUZone12({
                trigger,
                force: false,
                performedByName: "System Scheduler",
            });
            console.log(
                `[ACJUScheduler] Sync (${trigger}): status=${result.status || "skipped"}, updated=${result.monthsUpdated || 0}`
            );
            return result;
        }
        return { skipped: true, reason: "Already synced recently" };
    } catch (err) {
        console.error("[ACJUScheduler] Error:", err.message);
        return { success: false, error: err.message };
    } finally {
        isSyncRunning = false;
    }
}

function startPrayerSyncScheduler() {
    if (prayerTimer) return prayerTimer;

    // Non-blocking startup sync 12 seconds after boot so server startup stays instantaneous
    setTimeout(() => {
        runScheduledACJUCheck("startup").catch((err) =>
            console.error("[ACJUScheduler] Startup check failed:", err.message)
        );
    }, 12000).unref();

    prayerTimer = setInterval(() => {
        runScheduledACJUCheck("scheduled").catch((err) =>
            console.error("[ACJUScheduler] Periodic check failed:", err.message)
        );
    }, CHECK_INTERVAL_MS);

    if (typeof prayerTimer.unref === "function") {
        prayerTimer.unref();
    }

    console.log("🕌 ACJU Zone 12 Prayer Synchronization Scheduler started (interval: 6h)");
    return prayerTimer;
}

function stopPrayerSyncScheduler() {
    if (prayerTimer) {
        clearInterval(prayerTimer);
        prayerTimer = null;
    }
}

module.exports = {
    runScheduledACJUCheck,
    startPrayerSyncScheduler,
    stopPrayerSyncScheduler,
};
