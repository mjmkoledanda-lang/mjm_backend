const mongoose = require("mongoose");

const mealReminderLogSchema = new mongoose.Schema(
    {
        scheduleId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "MonthlyMealSchedule",
            default: null,
        },
        assignmentId: {
            type: String,
            default: "",
        },
        mealDate: {
            type: String, // YYYY-MM-DD in Asia/Colombo
            required: true,
        },
        mealType: {
            type: String,
            enum: ["breakfast", "lunch", "dinner"],
            required: true,
        },
        reminderType: {
            type: String,
            enum: ["day_before", "meal_day"],
            default: "day_before",
        },
        supplierId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "MealSupplier",
            default: null,
        },
        supplierName: {
            type: String,
            required: true,
            trim: true,
        },
        contactNumber: {
            type: String,
            required: true,
            trim: true,
        },
        message: {
            type: String,
            required: true,
        },
        status: {
            type: String,
            enum: ["pending", "sent", "failed"],
            default: "pending",
        },
        providerResponse: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        errorMessage: {
            type: String,
            default: "",
        },
        sentAt: {
            type: Date,
            default: null,
        },
        attemptCount: {
            type: Number,
            default: 0,
        },
        lastAttemptAt: {
            type: Date,
            default: null,
        },
        idempotencyKey: {
            type: String,
            required: true,
            unique: true,
        },
    },
    { timestamps: true }
);

mealReminderLogSchema.index({ mealDate: 1, mealType: 1 });
mealReminderLogSchema.index({ status: 1, mealDate: -1 });

module.exports = mongoose.model("MealReminderLog", mealReminderLogSchema);
