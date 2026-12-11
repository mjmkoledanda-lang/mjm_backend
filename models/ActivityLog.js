const mongoose = require("mongoose");

const activityLogSchema = new mongoose.Schema(
    {
        action: {
            type: String,
            required: true,
            index: true
        },
        category: {
            type: String,
            enum: ["AUTH", "PAYMENT", "ACCOUNTS", "FAMILY", "SMS", "ADMIN", "MEAL", "NASHA", "POST", "OTHER"],
            default: "OTHER",
            index: true
        },
        performedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            index: true
        },
        performedByName: {
            type: String,
            default: "System"
        },
        performedByEmail: {
            type: String,
            default: ""
        },
        performedByRole: {
            type: String,
            default: ""
        },
        targetFamily: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Family"
        },
        targetFamilyId: {
            type: String,
            default: ""
        },
        targetFamilyName: {
            type: String,
            default: ""
        },
        targetUser: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        },
        targetUserEmail: {
            type: String,
            default: ""
        },
        amount: {
            type: Number
        },
        message: {
            type: String,
            required: true
        },
        details: {
            type: mongoose.Schema.Types.Mixed,
            default: {}
        }
    },
    { timestamps: true }
);

activityLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model("ActivityLog", activityLogSchema);
