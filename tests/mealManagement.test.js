const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const MealSupplier = require("../models/MealSupplier");
const MealScheduleTemplate = require("../models/MealScheduleTemplate");
const MonthlyMealSchedule = require("../models/MonthlyMealSchedule");
const MealReminderLog = require("../models/MealReminderLog");
const MealSchedulerLock = require("../models/MealSchedulerLock");

const {
    normalizeSriLankanPhone,
    getDaysInMonth,
    buildEmptyTemplateAssignments,
    getOrCreateActiveTemplate,
    generateDailyAssignmentsFromTemplate,
    getOrGenerateMonthlySchedule,
    syncNonCustomizedFutureMonths,
} = require("../services/mealScheduleService");

const {
    getColomboDateParts,
    getTomorrowColomboDateParts,
    buildReminderMessage,
    sendRemindersForDate,
    retryReminderLog,
} = require("../services/mealReminderService");

const { runDailyMealReminderJob, runMealDayReminderJobs } = require("../services/mealScheduler");

// =====================================================
// IN-MEMORY DATABASE STUBS (NEVER TOUCHES PROD DB)
// =====================================================
let seq = 1;
const nextId = () => String(seq++).padStart(24, "0");

function createInMemoryStore() {
    const store = {
        templates: [],
        monthlySchedules: [],
        suppliers: [],
        reminderLogs: [],
        locks: [],
    };

    const wrapDoc = (collection, doc) => {
        doc.save = async function () {
            this.updatedAt = new Date();
            const idx = collection.findIndex((d) => d._id === this._id);
            if (idx >= 0) {
                collection[idx] = this;
            } else {
                collection.push(this);
            }
            return this;
        };
        return doc;
    };

    MealScheduleTemplate.findOne = (query = {}) => ({
        sort: async () => {
            const found = store.templates.find((t) =>
                query.isActive !== undefined ? t.isActive === query.isActive : true
            );
            return found || null;
        },
    });
    MealScheduleTemplate.create = async (data) => {
        const doc = wrapDoc(store.templates, {
            _id: nextId(),
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
        });
        store.templates.push(doc);
        return doc;
    };

    MonthlyMealSchedule.findOne = async (query = {}) => {
        return (
            store.monthlySchedules.find(
                (m) => m.year === query.year && m.month === query.month
            ) || null
        );
    };
    MonthlyMealSchedule.find = async (query = {}) => {
        return store.monthlySchedules.filter((m) => {
            if (
                query.isCustomized !== undefined &&
                m.isCustomized !== query.isCustomized
            ) {
                return false;
            }
            return true;
        });
    };
    MonthlyMealSchedule.create = async (data) => {
        const dup = store.monthlySchedules.find(
            (m) => m.year === data.year && m.month === data.month
        );
        if (dup) {
            const err = new Error("Duplicate");
            err.code = 11000;
            throw err;
        }
        const doc = wrapDoc(store.monthlySchedules, {
            _id: nextId(),
            ...data,
            dailyAssignments: (data.dailyAssignments || []).map((d) => ({
                _id: nextId(),
                ...d,
                breakfast: d.breakfast ? { _id: nextId(), ...d.breakfast } : null,
                lunch: d.lunch ? { _id: nextId(), ...d.lunch } : null,
                dinner: d.dinner ? { _id: nextId(), ...d.dinner } : null,
            })),
            createdAt: new Date(),
            updatedAt: new Date(),
        });
        store.monthlySchedules.push(doc);
        return doc;
    };

    MealSupplier.findOne = async (query = {}) => {
        return (
            store.suppliers.find((s) => s.contactNumber === query.contactNumber) ||
            null
        );
    };
    MealSupplier.create = async (data) => {
        const doc = wrapDoc(store.suppliers, {
            _id: nextId(),
            ...data,
        });
        store.suppliers.push(doc);
        return doc;
    };

    MealReminderLog.findOne = async (query = {}) => {
        return (
            store.reminderLogs.find(
                (l) => l.idempotencyKey === query.idempotencyKey
            ) || null
        );
    };
    MealReminderLog.findById = async (id) => {
        return store.reminderLogs.find((l) => l._id === id) || null;
    };
    MealReminderLog.create = async (data) => {
        const dup = store.reminderLogs.find(
            (l) => l.idempotencyKey === data.idempotencyKey
        );
        if (dup) {
            const err = new Error("Duplicate idempotencyKey");
            err.code = 11000;
            throw err;
        }
        const doc = wrapDoc(store.reminderLogs, {
            _id: nextId(),
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
        });
        store.reminderLogs.push(doc);
        return doc;
    };

    MealSchedulerLock.findOne = async (query = {}) => {
        return store.locks.find((l) => l.lockKey === query.lockKey) || null;
    };
    MealSchedulerLock.create = async (data) => {
        const dup = store.locks.find((l) => l.lockKey === data.lockKey);
        if (dup) {
            const err = new Error("Duplicate lock");
            err.code = 11000;
            throw err;
        }
        const doc = wrapDoc(store.locks, {
            _id: nextId(),
            ...data,
        });
        store.locks.push(doc);
        return doc;
    };
    MealSchedulerLock.findOneAndUpdate = async (filter, update) => {
        const found = store.locks.find((l) => l._id === filter._id);
        if (!found) return null;
        Object.assign(found, update.$set);
        return found;
    };

    return store;
}

describe("Monthly Meal Management & Automatic SMS Reminder System", () => {
    let store;

    beforeEach(() => {
        store = createInMemoryStore();
    });

    it("1 & 2. Creating and updating a recurring schedule", async () => {
        const tpl = await getOrCreateActiveTemplate("user1");
        assert.equal(tpl.monthlyAssignments.length, 31);

        tpl.monthlyAssignments[0].breakfast = {
            supplierName: "Supplier A",
            contactNumber: normalizeSriLankanPhone("0771234567"),
            isActive: true,
        };
        await tpl.save();

        const fetched = await getOrCreateActiveTemplate("user1");
        assert.equal(fetched.monthlyAssignments[0].breakfast.supplierName, "Supplier A");
        assert.equal(fetched.monthlyAssignments[0].breakfast.contactNumber, "94771234567");
    });

    it("3, 4, 5, 6, 7. Generating monthly schedules for 28, 29 (leap), 30, and 31-day months", async () => {
        const tpl = await getOrCreateActiveTemplate("user1");
        tpl.monthlyAssignments[28].lunch = {
            supplierName: "Day 29 Supplier",
            contactNumber: "94771111111",
            isActive: true,
        };
        tpl.monthlyAssignments[30].dinner = {
            supplierName: "Day 31 Supplier",
            contactNumber: "94772222222",
            isActive: true,
        };
        await tpl.save();

        assert.equal(getDaysInMonth(2025, 2), 28);
        assert.equal(getDaysInMonth(2024, 2), 29);
        assert.equal(getDaysInMonth(2026, 4), 30);
        assert.equal(getDaysInMonth(2026, 12), 31);

        const febNonLeap = generateDailyAssignmentsFromTemplate(tpl, 2025, 2);
        assert.equal(febNonLeap.length, 28);
        assert.equal(febNonLeap[27].date, "2025-02-28");

        const febLeap = generateDailyAssignmentsFromTemplate(tpl, 2024, 2);
        assert.equal(febLeap.length, 29);
        assert.equal(febLeap[28].date, "2024-02-29");
        assert.equal(febLeap[28].lunch.supplierName, "Day 29 Supplier");

        const apr = generateDailyAssignmentsFromTemplate(tpl, 2026, 4);
        assert.equal(apr.length, 30);

        const dec = generateDailyAssignmentsFromTemplate(tpl, 2026, 12);
        assert.equal(dec.length, 31);
        assert.equal(dec[30].dinner.supplierName, "Day 31 Supplier");
    });

    it("8. Month rollover (Dec 31 -> Jan 1 and Feb 28 -> Feb 29 / Mar 1)", () => {
        // Dec 31, 2026 16:00 Colombo (+05:30) = 10:30 UTC
        const dec31 = new Date("2026-12-31T10:30:00.000Z");
        const tomorrowJan1 = getTomorrowColomboDateParts(dec31);
        assert.equal(tomorrowJan1.dateStr, "2027-01-01");

        // Feb 28, 2024 (leap year) 16:00 Colombo
        const feb28Leap = new Date("2024-02-28T10:30:00.000Z");
        assert.equal(getTomorrowColomboDateParts(feb28Leap).dateStr, "2024-02-29");

        // Feb 28, 2025 (non-leap year) 16:00 Colombo
        const feb28NonLeap = new Date("2025-02-28T10:30:00.000Z");
        assert.equal(getTomorrowColomboDateParts(feb28NonLeap).dateStr, "2025-03-01");
    });

    it("9 & 10. Monthly custom overrides preserved on template sync and resettable", async () => {
        const tpl = await getOrCreateActiveTemplate("user1");
        tpl.monthlyAssignments[0].breakfast = {
            supplierName: "Master Supplier",
            contactNumber: "94770000001",
            isActive: true,
        };
        await tpl.save();

        const dec2026 = await getOrGenerateMonthlySchedule(2026, 12);
        const jan2027 = await getOrGenerateMonthlySchedule(2027, 1);

        // Customize Dec 2026
        dec2026.dailyAssignments[0].breakfast = {
            supplierName: "Custom Dec Supplier",
            contactNumber: "94770000099",
            isActive: true,
            isOverridden: true,
        };
        dec2026.isCustomized = true;
        await dec2026.save();

        // Update master template
        tpl.monthlyAssignments[0].breakfast.supplierName = "Updated Master";
        await tpl.save();
        await syncNonCustomizedFutureMonths(tpl, "user1", new Date("2026-12-01T10:00:00Z"));

        // Dec 2026 stays customized, Jan 2027 is synced
        assert.equal(dec2026.dailyAssignments[0].breakfast.supplierName, "Custom Dec Supplier");
        assert.equal(jan2027.dailyAssignments[0].breakfast.supplierName, "Updated Master");

        // Reset Dec 2026
        dec2026.dailyAssignments = generateDailyAssignmentsFromTemplate(tpl, 2026, 12);
        dec2026.isCustomized = false;
        await dec2026.save();
        assert.equal(dec2026.dailyAssignments[0].breakfast.supplierName, "Updated Master");
    });

    it("11-16. 7 PM Asia/Colombo execution, B/L/D reminders, skipping unassigned, duplicate prevention", async () => {
        const tpl = await getOrCreateActiveTemplate("user1");
        // Day 5: Breakfast & Lunch assigned, Dinner unassigned
        tpl.monthlyAssignments[4].breakfast = {
            supplierName: "Supplier A",
            contactNumber: "94771111111",
            isActive: true,
        };
        tpl.monthlyAssignments[4].lunch = {
            supplierName: "Supplier B",
            contactNumber: "94772222222",
            isActive: true,
        };
        tpl.monthlyAssignments[4].dinner = null;
        await tpl.save();

        const sentMessages = [];
        const mockSms = async (to, message) => {
            sentMessages.push({ to, message });
            return { status: "success", data: "mock-id" };
        };

        // Before 7 PM Colombo (18:59 Asia/Colombo = 13:29 UTC on Dec 4)
        const before7pm = new Date("2026-12-04T13:29:00.000Z");
        const earlyRun = await runDailyMealReminderJob({
            now: before7pm,
            smsSender: mockSms,
        });
        assert.equal(earlyRun.executed, false);
        assert.equal(earlyRun.reason, "before_7pm_colombo");
        assert.equal(sentMessages.length, 0);

        // Exactly 7:00 PM Colombo (19:00 Asia/Colombo = 13:30 UTC on Dec 4)
        const at7pm = new Date("2026-12-04T13:30:00.000Z");
        const run1 = await runDailyMealReminderJob({
            now: at7pm,
            smsSender: mockSms,
        });
        assert.equal(run1.executed, true);
        assert.equal(run1.targetDate, "2026-12-05");
        assert.equal(run1.summary.sent, 2);
        assert.equal(run1.summary.skipped, 1);
        assert.equal(sentMessages.length, 2);
        assert.equal(
            sentMessages[0].message,
            [
                "Assalamu Alaikum,",
                "Just a kind reminder.",
                "TOMORROW'S BREAKFAST (05 December)",
                "You are assigned to provide breakfast for Muhiyaddeen Jumma Mosque, Moulavi, tomorrow.",
                "Please get the food ready on time.",
                "Jazakallah Khair.",
            ].join("\n\n")
        );
        assert.equal(
            sentMessages[1].message,
            [
                "Assalamu Alaikum,",
                "Just a kind reminder.",
                "TOMORROW'S LUNCH (05 December)",
                "You are assigned to provide lunch for Muhiyaddeen Jumma Mosque, Moulavi, tomorrow.",
                "Please get the food ready on time.",
                "Jazakallah Khair.",
            ].join("\n\n")
        );

        // Duplicate run / second backend instance at 19:01 must not send duplicates
        const run2 = await runDailyMealReminderJob({
            now: new Date("2026-12-04T13:31:00.000Z"),
            smsSender: mockSms,
        });
        assert.equal(run2.executed, false);
        assert.equal(run2.reason, "already_completed");
        assert.equal(sentMessages.length, 2);
    });

    it("17 & 18. Handling failed SMS and retrying failed SMS", async () => {
        const tpl = await getOrCreateActiveTemplate("user1");
        tpl.monthlyAssignments[4].dinner = {
            supplierName: "Supplier C",
            contactNumber: "94773333333",
            isActive: true,
        };
        await tpl.save();

        const failingSms = async () => {
            throw new Error("Notify.lk timeout");
        };

        const res = await sendRemindersForDate(
            { year: 2026, month: 12, day: 5, dateStr: "2026-12-05" },
            { smsSender: failingSms }
        );
        assert.equal(res.failed, 1);
        assert.equal(res.sent, 0);
        assert.equal(store.reminderLogs[0].status, "failed");
        assert.equal(store.reminderLogs[0].errorMessage, "Notify.lk timeout");

        // Retry with working SMS
        const retried = await retryReminderLog(store.reminderLogs[0]._id, {
            smsSender: async () => ({ status: "success" }),
        });
        assert.equal(retried.status, "sent");
        assert.equal(retried.attemptCount, 2);
    });

    it("19 & 20. Changing supplier before execution notifies new supplier & backend restart preserves state", async () => {
        const schedule = await getOrGenerateMonthlySchedule(2026, 12);
        schedule.dailyAssignments[4].breakfast = {
            supplierName: "Old Supplier",
            contactNumber: "94774444444",
            isActive: true,
        };
        await schedule.save();

        // Change supplier before 7 PM execution
        schedule.dailyAssignments[4].breakfast = {
            supplierName: "New Supplier",
            contactNumber: "94775555555",
            isActive: true,
        };
        await schedule.save();

        const sentTo = [];
        await runDailyMealReminderJob({
            now: new Date("2026-12-04T13:30:00.000Z"),
            smsSender: async (to) => {
                sentTo.push(to);
                return { status: "success" };
            },
        });
        assert.deepEqual(sentTo, ["94775555555"]);

        // Simulate backend restart: lock and reminder logs are still in DB
        const afterRestart = await runDailyMealReminderJob({
            now: new Date("2026-12-04T14:00:00.000Z"),
            smsSender: async (to) => {
                sentTo.push(to);
                return { status: "success" };
            },
        });
        assert.equal(afterRestart.executed, false);
        assert.equal(sentTo.length, 1);
    });

    it("21. All 6 notification scenarios: Meal-day (6:45 AM, 11:00 AM, 6:00 PM) & Previous-day (7:00 PM) Asia/Colombo with exact templates", async () => {
        const tpl = await getOrCreateActiveTemplate("user1");
        // Day 5 assignments (05 December) with 3 distinct suppliers
        tpl.monthlyAssignments[4].breakfast = {
            supplierName: "Breakfast Supplier",
            contactNumber: "94771110001",
            isActive: true,
        };
        tpl.monthlyAssignments[4].lunch = {
            supplierName: "Lunch Supplier",
            contactNumber: "94772220002",
            isActive: true,
        };
        tpl.monthlyAssignments[4].dinner = {
            supplierName: "Dinner Supplier",
            contactNumber: "94773330003",
            isActive: true,
        };
        // Day 6 assignments (06 December) with 3 distinct suppliers
        tpl.monthlyAssignments[5].breakfast = {
            supplierName: "Next Breakfast Supplier",
            contactNumber: "94774440001",
            isActive: true,
        };
        tpl.monthlyAssignments[5].lunch = {
            supplierName: "Next Lunch Supplier",
            contactNumber: "94775550002",
            isActive: true,
        };
        tpl.monthlyAssignments[5].dinner = {
            supplierName: "Next Dinner Supplier",
            contactNumber: "94776660003",
            isActive: true,
        };
        await tpl.save();

        const sent = [];
        const mockSms = async (to, message) => {
            sent.push({ to, message });
            return { status: "success" };
        };

        // 1) Before 6:45 AM Colombo (06:44 Asia/Colombo on Dec 5 = 01:14 UTC)
        const at0644 = new Date("2026-12-05T01:14:00.000Z");
        await runMealDayReminderJobs({ now: at0644, smsSender: mockSms });
        assert.equal(sent.length, 0);

        // 2) At 6:45 AM Colombo (06:45 Asia/Colombo on Dec 5 = 01:15 UTC) -> Breakfast meal-day
        const at0645 = new Date("2026-12-05T01:15:00.000Z");
        await runMealDayReminderJobs({ now: at0645, smsSender: mockSms });
        assert.equal(sent.length, 1);
        assert.equal(sent[0].to, "94771110001");
        assert.equal(
            sent[0].message,
            [
                "Assalamu Alaikum,",
                "Just a kind reminder.",
                "TODAY'S BREAKFAST (05 December)",
                "You are assigned to provide breakfast for Muhiyaddeen Jumma Mosque, Moulavi, today.",
                "Please get the food ready on time.",
                "Jazakallah Khair.",
            ].join("\n\n")
        );

        // 3) At 10:59 AM Colombo (05:29 UTC) -> Lunch not due yet, Breakfast not duplicated
        const at1059 = new Date("2026-12-05T05:29:00.000Z");
        await runMealDayReminderJobs({ now: at1059, smsSender: mockSms });
        assert.equal(sent.length, 1);

        // 4) At 11:00 AM Colombo (05:30 UTC) -> Lunch meal-day
        const at1100 = new Date("2026-12-05T05:30:00.000Z");
        await runMealDayReminderJobs({ now: at1100, smsSender: mockSms });
        assert.equal(sent.length, 2);
        assert.equal(sent[1].to, "94772220002");
        assert.equal(
            sent[1].message,
            [
                "Assalamu Alaikum,",
                "Just a kind reminder.",
                "TODAY'S LUNCH (05 December)",
                "You are assigned to provide lunch for Muhiyaddeen Jumma Mosque, Moulavi, today.",
                "Please get the food ready on time.",
                "Jazakallah Khair.",
            ].join("\n\n")
        );

        // 5) At 5:59 PM Colombo (12:29 UTC) -> Dinner meal-day and Previous-day not due yet
        const at1759 = new Date("2026-12-05T12:29:00.000Z");
        await runMealDayReminderJobs({ now: at1759, smsSender: mockSms });
        await runDailyMealReminderJob({ now: at1759, smsSender: mockSms });
        assert.equal(sent.length, 2);

        // 6) At 6:00 PM Colombo (18:00 Asia/Colombo = 12:30 UTC on Dec 5) -> Dinner meal-day only (Previous-day is 7:00 PM)
        const at1800 = new Date("2026-12-05T12:30:00.000Z");
        await runMealDayReminderJobs({ now: at1800, smsSender: mockSms });
        await runDailyMealReminderJob({ now: at1800, smsSender: mockSms });
        assert.equal(sent.length, 3);
        assert.equal(sent[2].to, "94773330003");
        assert.equal(
            sent[2].message,
            [
                "Assalamu Alaikum,",
                "Just a kind reminder.",
                "TODAY'S DINNER (05 December)",
                "You are assigned to provide dinner for Muhiyaddeen Jumma Mosque, Moulavi, today.",
                "Please get the food ready on time.",
                "Jazakallah Khair.",
            ].join("\n\n")
        );

        // 7) At 6:59 PM Colombo (18:59 Asia/Colombo = 13:29 UTC on Dec 5) -> Previous-day not due yet
        const at1859 = new Date("2026-12-05T13:29:00.000Z");
        await runDailyMealReminderJob({ now: at1859, smsSender: mockSms });
        assert.equal(sent.length, 3);

        // 8) At 7:00 PM Colombo (19:00 Asia/Colombo = 13:30 UTC on Dec 5) -> Previous-day B/L/D for 06 December
        const at1900 = new Date("2026-12-05T13:30:00.000Z");
        await runDailyMealReminderJob({ now: at1900, smsSender: mockSms });
        assert.equal(sent.length, 6);
        assert.equal(sent[3].to, "94774440001");
        assert.equal(
            sent[3].message,
            [
                "Assalamu Alaikum,",
                "Just a kind reminder.",
                "TOMORROW'S BREAKFAST (06 December)",
                "You are assigned to provide breakfast for Muhiyaddeen Jumma Mosque, Moulavi, tomorrow.",
                "Please get the food ready on time.",
                "Jazakallah Khair.",
            ].join("\n\n")
        );
        assert.equal(sent[4].to, "94775550002");
        assert.equal(
            sent[4].message,
            [
                "Assalamu Alaikum,",
                "Just a kind reminder.",
                "TOMORROW'S LUNCH (06 December)",
                "You are assigned to provide lunch for Muhiyaddeen Jumma Mosque, Moulavi, tomorrow.",
                "Please get the food ready on time.",
                "Jazakallah Khair.",
            ].join("\n\n")
        );
        assert.equal(sent[5].to, "94776660003");
        assert.equal(
            sent[5].message,
            [
                "Assalamu Alaikum,",
                "Just a kind reminder.",
                "TOMORROW'ri" +
                "S DINNER (06 December)",
                "You are assigned to provide dinner for Muhiyaddeen Jumma Mosque, Moulavi, tomorrow.",
                "Please get the food ready on time.",
                "Jazakallah Khair.",
            ].join("\n\n")
        );

        // Verify all 6 messages use pure 7-bit ASCII (no curly apostrophes/smart quotes)
        for (const item of sent) {
            assert.match(item.message, /^[\x00-\x7F]*$/);
        }

        // 9) Duplicate run at 7:05 PM Colombo must not send any duplicate SMS
        const at1905 = new Date("2026-12-05T13:35:00.000Z");
        await runMealDayReminderJobs({ now: at1905, smsSender: mockSms });
        await runDailyMealReminderJob({ now: at1905, smsSender: mockSms });
        assert.equal(sent.length, 6);
    });
});
