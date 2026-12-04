const sendSMS = require("../utils/sendSMS");
const MealReminderLog = require("../models/MealReminderLog");
const {
    MEAL_TYPES,
    normalizeSriLankanPhone,
    getOrGenerateMonthlySchedule,
} = require("./mealScheduleService");

const COLOMBO_TIMEZONE = "Asia/Colombo";

const MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

function getColomboDateParts(date = new Date()) {
    const formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: COLOMBO_TIMEZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
    });

    const parts = formatter.formatToParts(date);
    const get = (type) => Number(parts.find((p) => p.type === type).value);

    const year = get("year");
    const month = get("month");
    const day = get("day");
    const hour = get("hour") % 24;
    const minute = get("minute");
    const second = get("second");

    const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

    return { year, month, day, hour, minute, second, dateStr };
}

function getTomorrowColomboDateParts(date = new Date()) {
    const today = getColomboDateParts(date);
    const tomorrowUtc = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));

    const year = tomorrowUtc.getUTCFullYear();
    const month = tomorrowUtc.getUTCMonth() + 1;
    const day = tomorrowUtc.getUTCDate();
    const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

    return { year, month, day, dateStr };
}

function formatDisplayDate(mealDateStr) {
    const [, mm, dd] = mealDateStr.split("-").map(Number);
    const monthName = MONTH_NAMES[mm - 1] || "";
    return `${String(dd).padStart(2, "0")} ${monthName}`;
}

function capitalizeMeal(mealType) {
    return mealType.charAt(0).toUpperCase() + mealType.slice(1);
}

function getMosqueDisplayName() {
    const baseName = (
        process.env.MOSQUE_NAME || "Muhiyaddeen Jumma Mosque"
    ).trim();

    if (baseName.toLowerCase().includes("moulavi mahalla")) {
        return baseName;
    }

    return `${baseName} Moulavi Mahalla`;
}

function buildReminderMessage(mealType, mealDateStr) {
    const mealLabel = capitalizeMeal(mealType);
    const displayDate = formatDisplayDate(mealDateStr);
    const mosqueLabel = getMosqueDisplayName();

    return `Assalamu Alaikum. This is a reminder that you are scheduled to provide ${mealLabel} for ${mosqueLabel} on ${displayDate}. Please arrange the meal accordingly. Jazakallah Khair.`;
}

function buildMealDayReminderMessage(mealType, mealDateStr) {
    const mealLabel = capitalizeMeal(mealType);
    const displayDate = formatDisplayDate(mealDateStr);
    const mosqueLabel = getMosqueDisplayName();

    return `Assalamu Alaikum. This is a reminder that you are scheduled to provide ${mealLabel} for ${mosqueLabel} today (${displayDate}). Please arrange the meal accordingly. Jazakallah Khair.`;
}

function buildIdempotencyKey(
    mealDateStr,
    mealType,
    normalizedPhone,
    reminderType = "day_before"
) {
    if (reminderType === "meal_day") {
        return `${mealDateStr}:${mealType}:meal_day:${normalizedPhone}`;
    }
    return `${mealDateStr}:${mealType}:${normalizedPhone}`;
}

async function previewRemindersForDate(targetDateParts) {
    const schedule = await getOrGenerateMonthlySchedule(
        targetDateParts.year,
        targetDateParts.month
    );

    const dayEntry = schedule.dailyAssignments.find(
        (d) => d.day === targetDateParts.day
    );

    const items = [];
    for (const mealType of MEAL_TYPES) {
        const slot = dayEntry?.[mealType];
        if (
            !slot ||
            slot.isActive === false ||
            !slot.supplierName ||
            !slot.contactNumber
        ) {
            items.push({
                mealDate: targetDateParts.dateStr,
                mealType,
                assigned: false,
                willSend: false,
                reason: "Unassigned or inactive",
            });
            continue;
        }

        const normalizedPhone = normalizeSriLankanPhone(slot.contactNumber);
        if (!normalizedPhone) {
            items.push({
                mealDate: targetDateParts.dateStr,
                mealType,
                assigned: true,
                supplierName: slot.supplierName,
                contactNumber: slot.contactNumber,
                willSend: false,
                reason: "Invalid phone number",
            });
            continue;
        }

        const idempotencyKey = buildIdempotencyKey(
            targetDateParts.dateStr,
            mealType,
            normalizedPhone
        );
        const existing = await MealReminderLog.findOne({ idempotencyKey });

        items.push({
            mealDate: targetDateParts.dateStr,
            mealType,
            assigned: true,
            supplierName: slot.supplierName,
            contactNumber: normalizedPhone,
            message: buildReminderMessage(mealType, targetDateParts.dateStr),
            alreadySent: existing?.status === "sent",
            willSend: existing?.status !== "sent",
            existingStatus: existing?.status || null,
        });
    }

    return {
        targetDate: targetDateParts.dateStr,
        scheduleId: schedule._id,
        items,
    };
}

async function processSingleMealReminder({
    schedule,
    dayEntry,
    mealType,
    targetDateStr,
    reminderType = "day_before",
    smsSender = sendSMS,
}) {
    const slot = dayEntry?.[mealType];

    if (
        !slot ||
        slot.isActive === false ||
        !slot.supplierName ||
        !slot.contactNumber
    ) {
        return { outcome: "skipped", log: null };
    }

    const normalizedPhone = normalizeSriLankanPhone(slot.contactNumber);
    if (!normalizedPhone) {
        return { outcome: "skipped", log: null };
    }

    const idempotencyKey = buildIdempotencyKey(
        targetDateStr,
        mealType,
        normalizedPhone,
        reminderType
    );

    let log = await MealReminderLog.findOne({ idempotencyKey });
    if (log && log.status === "sent") {
        return { outcome: "skipped", log };
    }

    const message =
        reminderType === "meal_day"
            ? buildMealDayReminderMessage(mealType, targetDateStr)
            : buildReminderMessage(mealType, targetDateStr);

    if (!log) {
        try {
            log = await MealReminderLog.create({
                scheduleId: schedule._id,
                assignmentId: slot._id ? String(slot._id) : "",
                mealDate: targetDateStr,
                mealType,
                reminderType,
                supplierId: slot.supplierId || null,
                supplierName: slot.supplierName,
                contactNumber: normalizedPhone,
                message,
                status: "pending",
                attemptCount: 1,
                lastAttemptAt: new Date(),
                idempotencyKey,
            });
        } catch (err) {
            if (err.code === 11000) {
                log = await MealReminderLog.findOne({ idempotencyKey });
                if (log && log.status === "sent") {
                    return { outcome: "skipped", log };
                }
            } else {
                throw err;
            }
        }
    } else {
        log.attemptCount = (log.attemptCount || 0) + 1;
        log.lastAttemptAt = new Date();
        log.message = message;
        await log.save();
    }

    try {
        const providerResponse = await smsSender(normalizedPhone, message);
        log.status = "sent";
        log.sentAt = new Date();
        log.providerResponse = providerResponse || { status: "success" };
        log.errorMessage = "";
        await log.save();
        return { outcome: "sent", log };
    } catch (err) {
        log.status = "failed";
        log.errorMessage = err.message || "SMS sending failed";
        log.providerResponse = err.response?.data || null;
        await log.save();
        return { outcome: "failed", log };
    }
}

async function sendRemindersForDate(targetDateParts, options = {}) {
    const smsSender = options.smsSender || sendSMS;
    const schedule = await getOrGenerateMonthlySchedule(
        targetDateParts.year,
        targetDateParts.month
    );

    const dayEntry = schedule.dailyAssignments.find(
        (d) => d.day === targetDateParts.day
    );

    const results = {
        targetDate: targetDateParts.dateStr,
        sent: 0,
        failed: 0,
        skipped: 0,
        logs: [],
    };

    if (!dayEntry) {
        return results;
    }

    for (const mealType of MEAL_TYPES) {
        const { outcome, log } = await processSingleMealReminder({
            schedule,
            dayEntry,
            mealType,
            targetDateStr: targetDateParts.dateStr,
            reminderType: "day_before",
            smsSender,
        });
        results[outcome]++;
        if (log) results.logs.push(log);
    }

    return results;
}

async function sendMealDayReminderForMeal(targetDateParts, mealType, options = {}) {
    const smsSender = options.smsSender || sendSMS;
    const schedule = await getOrGenerateMonthlySchedule(
        targetDateParts.year,
        targetDateParts.month
    );

    const dayEntry = schedule.dailyAssignments.find(
        (d) => d.day === targetDateParts.day
    );

    const results = {
        targetDate: targetDateParts.dateStr,
        mealType,
        sent: 0,
        failed: 0,
        skipped: 0,
        logs: [],
    };

    if (!dayEntry) {
        results.skipped++;
        return results;
    }

    const { outcome, log } = await processSingleMealReminder({
        schedule,
        dayEntry,
        mealType,
        targetDateStr: targetDateParts.dateStr,
        reminderType: "meal_day",
        smsSender,
    });
    results[outcome]++;
    if (log) results.logs.push(log);

    return results;
}

async function retryReminderLog(logId, options = {}) {
    const smsSender = options.smsSender || sendSMS;
    const log = await MealReminderLog.findById(logId);

    if (!log) {
        const err = new Error("Reminder log not found");
        err.statusCode = 404;
        throw err;
    }

    if (log.status === "sent") {
        const err = new Error("Reminder has already been sent");
        err.statusCode = 400;
        throw err;
    }

    log.attemptCount = (log.attemptCount || 0) + 1;
    log.lastAttemptAt = new Date();

    try {
        const providerResponse = await smsSender(log.contactNumber, log.message);
        log.status = "sent";
        log.sentAt = new Date();
        log.providerResponse = providerResponse || { status: "success" };
        log.errorMessage = "";
        await log.save();
        return log;
    } catch (err) {
        log.status = "failed";
        log.errorMessage = err.message || "SMS retry failed";
        log.providerResponse = err.response?.data || null;
        await log.save();
        return log;
    }
}

module.exports = {
    COLOMBO_TIMEZONE,
    getColomboDateParts,
    getTomorrowColomboDateParts,
    formatDisplayDate,
    buildReminderMessage,
    buildMealDayReminderMessage,
    buildIdempotencyKey,
    previewRemindersForDate,
    sendRemindersForDate,
    sendMealDayReminderForMeal,
    retryReminderLog,
};
