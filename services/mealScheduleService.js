const MealSupplier = require("../models/MealSupplier");
const MealScheduleTemplate = require("../models/MealScheduleTemplate");
const MonthlyMealSchedule = require("../models/MonthlyMealSchedule");

const MEAL_TYPES = ["breakfast", "lunch", "dinner"];

/**
 * Normalize and validate a Sri Lankan mobile number.
 * Matches existing sendSMS.js convention (94XXXXXXXXX, 11 digits)
 * while ensuring it is a valid Sri Lankan mobile (947XXXXXXXX).
 */
function normalizeSriLankanPhone(rawPhone) {
    if (!rawPhone || typeof rawPhone !== "string") {
        return null;
    }

    let phone = rawPhone.replace(/\D/g, "");

    if (phone.startsWith("0")) {
        phone = "94" + phone.slice(1);
    }

    if (!/^947\d{8}$/.test(phone)) {
        return null;
    }

    return phone;
}

function getDaysInMonth(year, month) {
    return new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
}

function formatMealDate(year, month, day) {
    const mm = String(month).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    return `${year}-${mm}-${dd}`;
}

function buildEmptyTemplateAssignments() {
    const days = [];
    for (let day = 1; day <= 31; day++) {
        days.push({
            day,
            breakfast: null,
            lunch: null,
            dinner: null,
        });
    }
    return days;
}

function cloneSlot(slot, isOverridden = false) {
    if (!slot || (!slot.supplierName && !slot.contactNumber && !slot.supplierId)) {
        return null;
    }

    return {
        supplierId: slot.supplierId || null,
        supplierName: (slot.supplierName || "").trim(),
        contactNumber: (slot.contactNumber || "").trim(),
        notes: (slot.notes || "").trim(),
        isActive: slot.isActive !== undefined ? Boolean(slot.isActive) : true,
        ...(isOverridden !== undefined ? { isOverridden } : {}),
    };
}

async function normalizeAndValidateSlot(slotInput, userId) {
    if (
        !slotInput ||
        (!slotInput.supplierId &&
            !slotInput.supplierName?.trim() &&
            !slotInput.contactNumber?.trim())
    ) {
        return null;
    }

    let supplier = null;

    if (slotInput.supplierId) {
        supplier = await MealSupplier.findById(slotInput.supplierId);
        if (!supplier) {
            const err = new Error("Selected meal supplier not found");
            err.statusCode = 404;
            throw err;
        }
    }

    const rawName = (slotInput.supplierName || supplier?.name || "").trim();
    const rawPhone = (
        slotInput.contactNumber ||
        supplier?.contactNumber ||
        ""
    ).trim();

    if (!rawName) {
        const err = new Error("Supplier name is required for assigned meal");
        err.statusCode = 400;
        throw err;
    }

    const normalizedPhone = normalizeSriLankanPhone(rawPhone);
    if (!normalizedPhone) {
        const err = new Error(
            `Invalid Sri Lankan mobile number "${rawPhone}". Use format 07XXXXXXXX or 947XXXXXXXX.`
        );
        err.statusCode = 400;
        throw err;
    }

    // Reuse or create supplier record by normalized phone to avoid duplicates
    if (!supplier) {
        supplier = await MealSupplier.findOne({ contactNumber: normalizedPhone });
        if (!supplier) {
            supplier = await MealSupplier.create({
                name: rawName,
                contactNumber: normalizedPhone,
                notes: (slotInput.notes || "").trim(),
                isActive: true,
                createdBy: userId || undefined,
                updatedBy: userId || undefined,
            });
        }
    }

    return {
        supplierId: supplier._id,
        supplierName: rawName,
        contactNumber: normalizedPhone,
        notes: (slotInput.notes !== undefined ? slotInput.notes : supplier.notes || "").trim(),
        isActive:
            slotInput.isActive !== undefined
                ? Boolean(slotInput.isActive)
                : supplier.isActive !== false,
    };
}

async function getOrCreateActiveTemplate(userId) {
    let template = await MealScheduleTemplate.findOne({ isActive: true }).sort({
        updatedAt: -1,
    });

    if (!template) {
        template = await MealScheduleTemplate.create({
            name: "Default Monthly Meal Schedule",
            monthlyAssignments: buildEmptyTemplateAssignments(),
            isActive: true,
            createdBy: userId || undefined,
            updatedBy: userId || undefined,
        });
    }

    return template;
}

function generateDailyAssignmentsFromTemplate(template, year, month) {
    const daysInMonth = getDaysInMonth(year, month);
    const byDay = new Map();

    for (const item of template?.monthlyAssignments || []) {
        if (item && item.day >= 1 && item.day <= 31) {
            byDay.set(item.day, item);
        }
    }

    const dailyAssignments = [];
    for (let day = 1; day <= daysInMonth; day++) {
        const src = byDay.get(day);
        dailyAssignments.push({
            day,
            date: formatMealDate(year, month, day),
            breakfast: src ? cloneSlot(src.breakfast, false) : null,
            lunch: src ? cloneSlot(src.lunch, false) : null,
            dinner: src ? cloneSlot(src.dinner, false) : null,
        });
    }

    return dailyAssignments;
}

async function getOrGenerateMonthlySchedule(year, month, userId) {
    const numYear = Number(year);
    const numMonth = Number(month);

    let schedule = await MonthlyMealSchedule.findOne({
        year: numYear,
        month: numMonth,
    });

    if (schedule) {
        return schedule;
    }

    const template = await getOrCreateActiveTemplate(userId);
    const dailyAssignments = generateDailyAssignmentsFromTemplate(
        template,
        numYear,
        numMonth
    );

    try {
        schedule = await MonthlyMealSchedule.create({
            templateId: template._id,
            month: numMonth,
            year: numYear,
            dailyAssignments,
            isCustomized: false,
            createdBy: userId || undefined,
            updatedBy: userId || undefined,
        });
        return schedule;
    } catch (err) {
        if (err.code === 11000) {
            return MonthlyMealSchedule.findOne({ year: numYear, month: numMonth });
        }
        throw err;
    }
}

async function syncNonCustomizedFutureMonths(template, userId, referenceDate = new Date()) {
    // Determine current Colombo year/month
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Colombo",
        year: "numeric",
        month: "2-digit",
    }).formatToParts(referenceDate);

    const currentYear = Number(parts.find((p) => p.type === "year").value);
    const currentMonth = Number(parts.find((p) => p.type === "month").value);

    const nonCustomized = await MonthlyMealSchedule.find({
        isCustomized: false,
        $or: [
            { year: { $gt: currentYear } },
            { year: currentYear, month: { $gte: currentMonth } },
        ],
    });

    for (const doc of nonCustomized) {
        doc.templateId = template._id;
        doc.dailyAssignments = generateDailyAssignmentsFromTemplate(
            template,
            doc.year,
            doc.month
        );
        if (userId) {
            doc.updatedBy = userId;
        }
        await doc.save();
    }

    return nonCustomized.length;
}

module.exports = {
    MEAL_TYPES,
    normalizeSriLankanPhone,
    getDaysInMonth,
    formatMealDate,
    buildEmptyTemplateAssignments,
    normalizeAndValidateSlot,
    getOrCreateActiveTemplate,
    generateDailyAssignmentsFromTemplate,
    getOrGenerateMonthlySchedule,
    syncNonCustomizedFutureMonths,
};
