const MealSupplier = require("../models/MealSupplier");
const MealScheduleTemplate = require("../models/MealScheduleTemplate");
const MonthlyMealSchedule = require("../models/MonthlyMealSchedule");
const MealReminderLog = require("../models/MealReminderLog");
const {
    MEAL_TYPES,
    normalizeSriLankanPhone,
    buildEmptyTemplateAssignments,
    normalizeAndValidateSlot,
    getOrCreateActiveTemplate,
    generateDailyAssignmentsFromTemplate,
    getOrGenerateMonthlySchedule,
    syncNonCustomizedFutureMonths,
} = require("../services/mealScheduleService");
const {
    getColomboDateParts,
    getTomorrowColomboDateParts,
    previewRemindersForDate,
    retryReminderLog,
} = require("../services/mealReminderService");
const {
    runDailyMealReminderJob,
    runMealDayReminderJobs,
} = require("../services/mealScheduler");

function handleControllerError(res, err, fallbackMessage) {
    const status = err.statusCode || (err.code === 11000 ? 409 : 500);
    return res.status(status).json({
        success: false,
        message:
            err.code === 11000
                ? "A record with this unique value already exists"
                : err.message || fallbackMessage,
    });
}

// =====================================================
// RECURRING TEMPLATE
// =====================================================

exports.getTemplate = async (req, res) => {
    try {
        const template = await getOrCreateActiveTemplate(req.user?._id);
        return res.status(200).json({
            success: true,
            data: template,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to load meal template");
    }
};

async function saveTemplateData(req, res) {
    try {
        const { name, monthlyAssignments } = req.body;

        if (!Array.isArray(monthlyAssignments)) {
            return res.status(400).json({
                success: false,
                message: "monthlyAssignments must be an array",
            });
        }

        const template = await getOrCreateActiveTemplate(req.user?._id);
        const dayMap = new Map();

        for (const item of monthlyAssignments) {
            const day = Number(item?.day);
            if (!Number.isInteger(day) || day < 1 || day > 31) {
                return res.status(400).json({
                    success: false,
                    message: `Invalid day number: ${item?.day}. Must be between 1 and 31.`,
                });
            }

            const entry = { day, breakfast: null, lunch: null, dinner: null };
            for (const mealType of MEAL_TYPES) {
                entry[mealType] = await normalizeAndValidateSlot(
                    item[mealType],
                    req.user?._id
                );
            }
            dayMap.set(day, entry);
        }

        const normalizedDays = [];
        for (let day = 1; day <= 31; day++) {
            normalizedDays.push(
                dayMap.get(day) || { day, breakfast: null, lunch: null, dinner: null }
            );
        }

        if (name && typeof name === "string" && name.trim()) {
            template.name = name.trim();
        }
        template.monthlyAssignments = normalizedDays;
        template.updatedBy = req.user?._id;
        await template.save();

        const syncedCount = await syncNonCustomizedFutureMonths(
            template,
            req.user?._id
        );

        return res.status(200).json({
            success: true,
            message: "Recurring meal schedule saved successfully",
            data: template,
            syncedFutureMonths: syncedCount,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to save meal template");
    }
}

exports.createOrUpdateTemplate = saveTemplateData;
exports.updateTemplate = saveTemplateData;

// =====================================================
// MONTHLY SCHEDULE
// =====================================================

exports.getMonthlySchedule = async (req, res) => {
    try {
        const nowColombo = getColomboDateParts();
        const month = Number(req.query.month || nowColombo.month);
        const year = Number(req.query.year || nowColombo.year);

        if (
            !Number.isInteger(month) ||
            month < 1 ||
            month > 12 ||
            !Number.isInteger(year) ||
            year < 2020 ||
            year > 2100
        ) {
            return res.status(400).json({
                success: false,
                message: "Valid month (1-12) and year (2020-2100) are required",
            });
        }

        const schedule = await getOrGenerateMonthlySchedule(
            year,
            month,
            req.user?._id
        );

        const monthPrefix = `${year}-${String(month).padStart(2, "0")}-`;
        const reminderLogs = await MealReminderLog.find({
            mealDate: { $regex: `^${monthPrefix}` },
        }).sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            data: schedule,
            reminderLogs,
        });
    } catch (err) {
        return handleControllerError(
            res,
            err,
            "Failed to load monthly meal schedule"
        );
    }
};

exports.generateMonthlySchedule = async (req, res) => {
    try {
        const nowColombo = getColomboDateParts();
        const month = Number(req.body.month || nowColombo.month);
        const year = Number(req.body.year || nowColombo.year);
        const forceReset = Boolean(req.body.force);

        if (
            !Number.isInteger(month) ||
            month < 1 ||
            month > 12 ||
            !Number.isInteger(year) ||
            year < 2020 ||
            year > 2100
        ) {
            return res.status(400).json({
                success: false,
                message: "Valid month (1-12) and year (2020-2100) are required",
            });
        }

        let schedule = await MonthlyMealSchedule.findOne({ year, month });
        if (schedule && !forceReset) {
            return res.status(200).json({
                success: true,
                message: "Monthly schedule already exists",
                data: schedule,
            });
        }

        const template = await getOrCreateActiveTemplate(req.user?._id);
        const dailyAssignments = generateDailyAssignmentsFromTemplate(
            template,
            year,
            month
        );

        if (!schedule) {
            schedule = await MonthlyMealSchedule.create({
                templateId: template._id,
                month,
                year,
                dailyAssignments,
                isCustomized: false,
                createdBy: req.user?._id,
                updatedBy: req.user?._id,
            });
        } else {
            schedule.templateId = template._id;
            schedule.dailyAssignments = dailyAssignments;
            schedule.isCustomized = false;
            schedule.customizedBy = null;
            schedule.customizedAt = null;
            schedule.updatedBy = req.user?._id;
            await schedule.save();
        }

        return res.status(201).json({
            success: true,
            message: "Monthly schedule generated from master template",
            data: schedule,
        });
    } catch (err) {
        return handleControllerError(
            res,
            err,
            "Failed to generate monthly schedule"
        );
    }
};

exports.updateMonthlySchedule = async (req, res) => {
    try {
        const schedule = await MonthlyMealSchedule.findById(req.params.id);
        if (!schedule) {
            return res.status(404).json({
                success: false,
                message: "Monthly meal schedule not found",
            });
        }

        const { dailyAssignments, dayUpdate } = req.body;

        if (dayUpdate && typeof dayUpdate === "object") {
            const targetDay = Number(dayUpdate.day);
            const dayEntry = schedule.dailyAssignments.find(
                (d) => d.day === targetDay
            );
            if (!dayEntry) {
                return res.status(400).json({
                    success: false,
                    message: `Day ${targetDay} is not valid for ${schedule.month}/${schedule.year}`,
                });
            }

            for (const mealType of MEAL_TYPES) {
                if (Object.prototype.hasOwnProperty.call(dayUpdate, mealType)) {
                    const normalized = await normalizeAndValidateSlot(
                        dayUpdate[mealType],
                        req.user?._id
                    );
                    dayEntry[mealType] = normalized
                        ? { ...normalized, isOverridden: true }
                        : null;
                }
            }
        } else if (Array.isArray(dailyAssignments)) {
            const byDay = new Map();
            for (const item of dailyAssignments) {
                byDay.set(Number(item.day), item);
            }

            for (const dayEntry of schedule.dailyAssignments) {
                const incoming = byDay.get(dayEntry.day);
                if (!incoming) continue;

                for (const mealType of MEAL_TYPES) {
                    if (Object.prototype.hasOwnProperty.call(incoming, mealType)) {
                        const normalized = await normalizeAndValidateSlot(
                            incoming[mealType],
                            req.user?._id
                        );
                        dayEntry[mealType] = normalized
                            ? { ...normalized, isOverridden: true }
                            : null;
                    }
                }
            }
        } else {
            return res.status(400).json({
                success: false,
                message: "Provide dailyAssignments or dayUpdate to update schedule",
            });
        }

        schedule.isCustomized = true;
        schedule.customizedBy = req.user?._id;
        schedule.customizedAt = new Date();
        schedule.updatedBy = req.user?._id;
        await schedule.save();

        return res.status(200).json({
            success: true,
            message: "Monthly meal schedule updated (master template unchanged)",
            data: schedule,
        });
    } catch (err) {
        return handleControllerError(
            res,
            err,
            "Failed to update monthly schedule"
        );
    }
};

exports.resetMonthlySchedule = async (req, res) => {
    try {
        const schedule = await MonthlyMealSchedule.findById(req.params.id);
        if (!schedule) {
            return res.status(404).json({
                success: false,
                message: "Monthly meal schedule not found",
            });
        }

        const template = await getOrCreateActiveTemplate(req.user?._id);
        schedule.templateId = template._id;
        schedule.dailyAssignments = generateDailyAssignmentsFromTemplate(
            template,
            schedule.year,
            schedule.month
        );
        schedule.isCustomized = false;
        schedule.customizedBy = null;
        schedule.customizedAt = null;
        schedule.updatedBy = req.user?._id;
        await schedule.save();

        return res.status(200).json({
            success: true,
            message: "Monthly schedule reset to recurring master template",
            data: schedule,
        });
    } catch (err) {
        return handleControllerError(
            res,
            err,
            "Failed to reset monthly schedule"
        );
    }
};

// =====================================================
// SUPPLIER MANAGEMENT
// =====================================================

exports.getSuppliers = async (req, res) => {
    try {
        const { search, activeOnly } = req.query;
        const filter = {};

        if (activeOnly === "true") {
            filter.isActive = true;
        }

        if (search && search.trim()) {
            const regex = new RegExp(search.trim(), "i");
            filter.$or = [{ name: regex }, { contactNumber: regex }, { notes: regex }];
        }

        const suppliers = await MealSupplier.find(filter).sort({ name: 1 });
        return res.status(200).json({
            success: true,
            data: suppliers,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to load suppliers");
    }
};

exports.createSupplier = async (req, res) => {
    try {
        const { name, contactNumber, notes, isActive } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({
                success: false,
                message: "Supplier name is required",
            });
        }

        const normalizedPhone = normalizeSriLankanPhone(contactNumber);
        if (!normalizedPhone) {
            return res.status(400).json({
                success: false,
                message:
                    "Invalid Sri Lankan mobile number. Use format 07XXXXXXXX or 947XXXXXXXX.",
            });
        }

        const existing = await MealSupplier.findOne({
            contactNumber: normalizedPhone,
        });
        if (existing) {
            return res.status(409).json({
                success: false,
                message: "A supplier with this contact number already exists",
                data: existing,
            });
        }

        const supplier = await MealSupplier.create({
            name: name.trim(),
            contactNumber: normalizedPhone,
            notes: (notes || "").trim(),
            isActive: isActive !== undefined ? Boolean(isActive) : true,
            createdBy: req.user?._id,
            updatedBy: req.user?._id,
        });

        return res.status(201).json({
            success: true,
            message: "Supplier created successfully",
            data: supplier,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to create supplier");
    }
};

exports.updateSupplier = async (req, res) => {
    try {
        const supplier = await MealSupplier.findById(req.params.id);
        if (!supplier) {
            return res.status(404).json({
                success: false,
                message: "Supplier not found",
            });
        }

        const { name, contactNumber, notes, isActive } = req.body;

        if (name !== undefined) {
            if (!name.trim()) {
                return res.status(400).json({
                    success: false,
                    message: "Supplier name cannot be empty",
                });
            }
            supplier.name = name.trim();
        }

        if (contactNumber !== undefined) {
            const normalizedPhone = normalizeSriLankanPhone(contactNumber);
            if (!normalizedPhone) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid Sri Lankan mobile number. Use format 07XXXXXXXX or 947XXXXXXXX.",
                });
            }
            const duplicate = await MealSupplier.findOne({
                contactNumber: normalizedPhone,
                _id: { $ne: supplier._id },
            });
            if (duplicate) {
                return res.status(409).json({
                    success: false,
                    message: "Another supplier already uses this contact number",
                });
            }
            supplier.contactNumber = normalizedPhone;
        }

        if (notes !== undefined) {
            supplier.notes = String(notes).trim();
        }

        if (isActive !== undefined) {
            supplier.isActive = Boolean(isActive);
        }

        supplier.updatedBy = req.user?._id;
        await supplier.save();

        return res.status(200).json({
            success: true,
            message: "Supplier updated successfully",
            data: supplier,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to update supplier");
    }
};

exports.deleteSupplier = async (req, res) => {
    try {
        const supplier = await MealSupplier.findByIdAndDelete(req.params.id);
        if (!supplier) {
            return res.status(404).json({
                success: false,
                message: "Supplier not found",
            });
        }

        return res.status(200).json({
            success: true,
            message: "Supplier deleted successfully",
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to delete supplier");
    }
};

// =====================================================
// SMS REMINDERS
// =====================================================

exports.getReminders = async (req, res) => {
    try {
        const { status, month, year, mealDate, limit = 100 } = req.query;
        const filter = {};

        if (status && ["pending", "sent", "failed"].includes(status)) {
            filter.status = status;
        }

        if (mealDate) {
            filter.mealDate = mealDate;
        } else if (month && year) {
            const prefix = `${Number(year)}-${String(Number(month)).padStart(2, "0")}-`;
            filter.mealDate = { $regex: `^${prefix}` };
        }

        const logs = await MealReminderLog.find(filter)
            .sort({ mealDate: -1, createdAt: -1 })
            .limit(Math.min(Number(limit) || 100, 500));

        return res.status(200).json({
            success: true,
            data: logs,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to load reminder logs");
    }
};

exports.getReminderById = async (req, res) => {
    try {
        const log = await MealReminderLog.findById(req.params.id);
        if (!log) {
            return res.status(404).json({
                success: false,
                message: "Reminder log not found",
            });
        }

        return res.status(200).json({
            success: true,
            data: log,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to load reminder log");
    }
};

exports.retryReminder = async (req, res) => {
    try {
        const updated = await retryReminderLog(req.params.id);
        return res.status(updated.status === "sent" ? 200 : 502).json({
            success: updated.status === "sent",
            message:
                updated.status === "sent"
                    ? "Reminder SMS sent successfully"
                    : `Reminder retry failed: ${updated.errorMessage}`,
            data: updated,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to retry reminder");
    }
};

exports.previewReminders = async (req, res) => {
    try {
        const { date, reminderType } = req.body || {};
        let targetParts;

        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
            const [y, m, d] = date.split("-").map(Number);
            targetParts = { year: y, month: m, day: d, dateStr: date };
        } else {
            targetParts = getTomorrowColomboDateParts();
        }

        const validType = reminderType === "meal_day" ? "meal_day" : "day_before";
        const preview = await previewRemindersForDate(targetParts, validType);
        return res.status(200).json({
            success: true,
            data: preview,
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to preview reminders");
    }
};

exports.triggerSchedulerTick = async (req, res) => {
    try {
        const mealDayResults = await runMealDayReminderJobs();
        const dayBeforeResult = await runDailyMealReminderJob();
        return res.status(200).json({
            success: true,
            data: {
                mealDayResults,
                dayBeforeResult,
            },
        });
    } catch (err) {
        return handleControllerError(res, err, "Failed to execute scheduler tick");
    }
};
