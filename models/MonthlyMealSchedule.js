const mongoose = require("mongoose");

const monthlyMealSlotSchema = new mongoose.Schema(
    {
        supplierId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "MealSupplier",
            default: null,
        },
        supplierName: {
            type: String,
            trim: true,
            default: "",
        },
        contactNumber: {
            type: String,
            trim: true,
            default: "",
        },
        notes: {
            type: String,
            trim: true,
            default: "",
        },
        isActive: {
            type: Boolean,
            default: true,
        },
        isOverridden: {
            type: Boolean,
            default: false,
        },
    },
    { _id: true }
);

const monthlyDaySchema = new mongoose.Schema(
    {
        day: {
            type: Number,
            required: true,
            min: 1,
            max: 31,
        },
        date: {
            type: String, // YYYY-MM-DD
            required: true,
        },
        breakfast: {
            type: monthlyMealSlotSchema,
            default: null,
        },
        lunch: {
            type: monthlyMealSlotSchema,
            default: null,
        },
        dinner: {
            type: monthlyMealSlotSchema,
            default: null,
        },
    },
    { _id: true }
);

const monthlyMealScheduleSchema = new mongoose.Schema(
    {
        templateId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "MealScheduleTemplate",
            default: null,
        },
        month: {
            type: Number,
            required: true,
            min: 1,
            max: 12,
        },
        year: {
            type: Number,
            required: true,
            min: 2020,
            max: 2100,
        },
        dailyAssignments: {
            type: [monthlyDaySchema],
            default: [],
        },
        isCustomized: {
            type: Boolean,
            default: false,
        },
        customizedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        customizedAt: {
            type: Date,
            default: null,
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
    },
    { timestamps: true }
);

monthlyMealScheduleSchema.index({ year: 1, month: 1 }, { unique: true });

module.exports = mongoose.model(
    "MonthlyMealSchedule",
    monthlyMealScheduleSchema
);
