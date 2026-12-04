const mongoose = require("mongoose");

const mealSlotSchema = new mongoose.Schema(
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
    },
    { _id: true }
);

const templateDaySchema = new mongoose.Schema(
    {
        day: {
            type: Number,
            required: true,
            min: 1,
            max: 31,
        },
        breakfast: {
            type: mealSlotSchema,
            default: null,
        },
        lunch: {
            type: mealSlotSchema,
            default: null,
        },
        dinner: {
            type: mealSlotSchema,
            default: null,
        },
    },
    { _id: false }
);

const mealScheduleTemplateSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            default: "Default Monthly Meal Schedule",
            trim: true,
        },
        monthlyAssignments: {
            type: [templateDaySchema],
            default: [],
        },
        isActive: {
            type: Boolean,
            default: true,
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

mealScheduleTemplateSchema.index({ isActive: 1 });

module.exports = mongoose.model(
    "MealScheduleTemplate",
    mealScheduleTemplateSchema
);
