const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
    {
        name: { type: String, required: true },

        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true
        },

        password: {
            type: String,
            required: true,
            minlength: 8
        },

        role: {
            type: String,
            enum: ["ultrasuperadmin", "superadmin", "admin", "cashier"],
            default: "admin"
        },

        isSuspended: {
            type: Boolean,
            default: false
        },

        phone: {
            type: String,
            trim: true
        },

        loginOtp: {
            type: String
        },

        loginOtpExpires: {
            type: Date
        },

        otpAttempts: {
            type: Number,
            default: 0
        },

        failedLoginAttempts: {
            type: Number,
            default: 0
        },

        lockUntil: Date,

        resetPasswordToken: String,
        resetPasswordExpire: Date,

        resetPasswordOtp: String,
        resetPasswordOtpExpires: Date,
        resetOtpAttempts: {
            type: Number,
            default: 0
        },

        refreshToken: String
    },
    { timestamps: true }
);

module.exports = mongoose.model("User", userSchema);