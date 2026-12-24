const mongoose = require("mongoose");

const notificationSubscriptionSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            unique: true,
        },
        name: { type: String, default: "", trim: true },
        topics: {
            type: [String],
            default: ["announcements", "jummah", "ramadan"],
        },
        consentGiven: { type: Boolean, required: true, default: false },
        consentAt: { type: Date, default: Date.now },
        unsubscribeToken: { type: String, required: true, unique: true, index: true },
        active: { type: Boolean, default: true, index: true },
    },
    { timestamps: true }
);

module.exports = mongoose.model("NotificationSubscription", notificationSubscriptionSchema);
