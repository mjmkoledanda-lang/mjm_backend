const mongoose = require("mongoose");

const mealSchedulerLockSchema = new mongoose.Schema(
    {
        lockKey: {
            type: String,
            required: true,
            unique: true,
        },
        lockedBy: {
            type: String,
            required: true,
        },
        status: {
            type: String,
            enum: ["running", "completed", "failed"],
            default: "running",
        },
        lockedAt: {
            type: Date,
            default: Date.now,
        },
        expiresAt: {
            type: Date,
            required: true,
        },
        completedAt: {
            type: Date,
            default: null,
        },
        summary: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
    },
    { timestamps: true }
);

mealSchedulerLockSchema.index({ expiresAt: 1 });

module.exports = mongoose.model("MealSchedulerLock", mealSchedulerLockSchema);
