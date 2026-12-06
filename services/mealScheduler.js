const os = require("os");
const MealSchedulerLock = require("../models/MealSchedulerLock");
const {
    getColomboDateParts,
    getTomorrowColomboDateParts,
    sendRemindersForDate,
    sendMealDayReminderForMeal,
} = require("./mealReminderService");

const MEAL_DAY_SCHEDULE = [
    { mealType: "breakfast", hour: 6, minute: 45 },
    { mealType: "lunch", hour: 11, minute: 0 },
    { mealType: "dinner", hour: 18, minute: 0 },
];

const INSTANCE_ID = `${os.hostname()}-${process.pid}`;
const LOCK_TTL_MS = 5 * 60 * 1000; // 5 minutes
const COMPLETED_RETENTION_MS = 48 * 60 * 60 * 1000; // 48 hours
const CHECK_INTERVAL_MS = 30 * 1000; // 30 seconds

let schedulerTimer = null;
let isLocalTickRunning = false;

async function acquireLockByKey(lockKey, now = new Date()) {
    const expiresAt = new Date(now.getTime() + LOCK_TTL_MS);

    // Check if already completed or actively locked
    const existing = await MealSchedulerLock.findOne({ lockKey });
    if (existing) {
        if (existing.status === "completed") {
            return { acquired: false, reason: "already_completed", lock: existing };
        }
        if (existing.status === "running" && existing.expiresAt > now) {
            return { acquired: false, reason: "already_running", lock: existing };
        }

        // Expired running lock or failed lock -> attempt atomic takeover
        const taken = await MealSchedulerLock.findOneAndUpdate(
            {
                _id: existing._id,
                $or: [
                    { status: "failed" },
                    { status: "running", expiresAt: { $lte: now } },
                ],
            },
            {
                $set: {
                    lockedBy: INSTANCE_ID,
                    status: "running",
                    lockedAt: now,
                    expiresAt,
                },
            },
            { new: true }
        );

        if (!taken) {
            return { acquired: false, reason: "lost_race", lock: null };
        }

        return { acquired: true, lock: taken };
    }

    try {
        const created = await MealSchedulerLock.create({
            lockKey,
            lockedBy: INSTANCE_ID,
            status: "running",
            lockedAt: now,
            expiresAt,
        });
        return { acquired: true, lock: created };
    } catch (err) {
        if (err.code === 11000) {
            return { acquired: false, reason: "lost_race", lock: null };
        }
        throw err;
    }
}

async function acquireDailyLock(targetDateStr, now = new Date()) {
    return acquireLockByKey(`meal-reminder-run:${targetDateStr}`, now);
}

async function runDailyMealReminderJob(options = {}) {
    const now = options.now ? new Date(options.now) : new Date();
    const force = Boolean(options.force);
    const colomboNow = getColomboDateParts(now);

    // Only execute at or after 19:00 (7:00 PM) Asia/Colombo unless forced
    if (!force && colomboNow.hour < 19) {
        return {
            executed: false,
            reason: "before_7pm_colombo",
            colomboTime: colomboNow,
        };
    }

    const tomorrow = getTomorrowColomboDateParts(now);
    const lockResult = await acquireDailyLock(tomorrow.dateStr, now);

    if (!lockResult.acquired) {
        return {
            executed: false,
            reason: lockResult.reason,
            targetDate: tomorrow.dateStr,
        };
    }

    const lock = lockResult.lock;

    try {
        const summary = await sendRemindersForDate(tomorrow, {
            smsSender: options.smsSender,
        });

        lock.status = "completed";
        lock.completedAt = new Date();
        lock.expiresAt = new Date(Date.now() + COMPLETED_RETENTION_MS);
        lock.summary = {
            targetDate: summary.targetDate,
            sent: summary.sent,
            failed: summary.failed,
            skipped: summary.skipped,
        };
        await lock.save();

        console.log(
            `[MealScheduler] Daily reminders for ${tomorrow.dateStr}: sent=${summary.sent}, failed=${summary.failed}, skipped=${summary.skipped}`
        );

        return {
            executed: true,
            targetDate: tomorrow.dateStr,
            summary,
        };
    } catch (err) {
        lock.status = "failed";
        lock.expiresAt = new Date();
        lock.summary = { error: err.message };
        await lock.save();

        console.error("[MealScheduler] Job failed:", err.message);
        throw err;
    }
}

async function runMealDayReminderJobs(options = {}) {
    const now = options.now ? new Date(options.now) : new Date();
    const forceMealType = options.mealType || null;
    const colomboNow = getColomboDateParts(now);
    const results = [];

    for (const slot of MEAL_DAY_SCHEDULE) {
        if (forceMealType && slot.mealType !== forceMealType) {
            continue;
        }

        const isDue =
            Boolean(options.force) ||
            colomboNow.hour > slot.hour ||
            (colomboNow.hour === slot.hour && colomboNow.minute >= slot.minute);

        if (!isDue) {
            results.push({
                mealType: slot.mealType,
                executed: false,
                reason: `before_${slot.hour}_${slot.minute}_colombo`,
            });
            continue;
        }

        const lockKey = `meal-day-reminder-run:${colomboNow.dateStr}:${slot.mealType}`;
        const lockResult = await acquireLockByKey(lockKey, now);

        if (!lockResult.acquired) {
            results.push({
                mealType: slot.mealType,
                executed: false,
                reason: lockResult.reason,
                targetDate: colomboNow.dateStr,
            });
            continue;
        }

        const lock = lockResult.lock;
        try {
            const summary = await sendMealDayReminderForMeal(
                colomboNow,
                slot.mealType,
                { smsSender: options.smsSender }
            );

            lock.status = "completed";
            lock.completedAt = new Date();
            lock.expiresAt = new Date(Date.now() + COMPLETED_RETENTION_MS);
            lock.summary = {
                targetDate: summary.targetDate,
                mealType: slot.mealType,
                sent: summary.sent,
                failed: summary.failed,
                skipped: summary.skipped,
            };
            await lock.save();

            console.log(
                `[MealScheduler] Meal-day ${slot.mealType} reminder for ${colomboNow.dateStr}: sent=${summary.sent}, failed=${summary.failed}, skipped=${summary.skipped}`
            );

            results.push({
                mealType: slot.mealType,
                executed: true,
                targetDate: colomboNow.dateStr,
                summary,
            });
        } catch (err) {
            lock.status = "failed";
            lock.expiresAt = new Date();
            lock.summary = { error: err.message };
            await lock.save();
            throw err;
        }
    }

    return results;
}

function startMealReminderScheduler() {
    if (schedulerTimer) {
        return schedulerTimer;
    }

    const tick = async () => {
        if (isLocalTickRunning) return;
        isLocalTickRunning = true;
        try {
            await runMealDayReminderJobs();
            await runDailyMealReminderJob();
        } catch (err) {
            console.error("[MealScheduler] Tick error:", err.message);
        } finally {
            isLocalTickRunning = false;
        }
    };

    // Run an initial non-blocking check shortly after startup (handles missed jobs on restart)
    setTimeout(tick, 5000).unref();

    schedulerTimer = setInterval(tick, CHECK_INTERVAL_MS);
    if (typeof schedulerTimer.unref === "function") {
        schedulerTimer.unref();
    }

    console.log(
        `⏰ Meal Reminder Scheduler started (Meal-day: 6:45 AM, 11:00 AM, 6:00 PM & Day-before: 7:00 PM Asia/Colombo, instance=${INSTANCE_ID})`
    );

    return schedulerTimer;
}

function stopMealReminderScheduler() {
    if (schedulerTimer) {
        clearInterval(schedulerTimer);
        schedulerTimer = null;
    }
}

module.exports = {
    MEAL_DAY_SCHEDULE,
    acquireLockByKey,
    acquireDailyLock,
    runDailyMealReminderJob,
    runMealDayReminderJobs,
    startMealReminderScheduler,
    stopMealReminderScheduler,
};
