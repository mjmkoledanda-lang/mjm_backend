const User = require("../models/User");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const sendSMS = require("../utils/sendSMS");
const { logActivity } = require("../utils/activityLogger");
const { invalidateUserCache } = require("../middleware/authMiddleware");

// Helper: Clean Sri Lankan mobile number
const cleanPhone = (raw) => {
    if (!raw) return "";
    let p = String(raw).replace(/\D/g, "");
    if (p.startsWith("0")) {
        p = "94" + p.slice(1);
    }
    return p;
};

// Helper: Mask phone number for security
const maskPhone = (phone) => {
    if (!phone || phone.length < 4) return "registered phone";
    return phone.slice(0, 4) + " *** **" + phone.slice(-2);
};

const FALLBACK_LOW_BALANCE_OTP = "123456";
const LOGIN_OTP_TTL_MS = 10 * 60 * 1000;
const LOW_BALANCE_MESSAGE_REGEX =
    /insufficient|low[\s_-]*(?:account[\s_-]*)?(?:balance|credit|fund)|(?:no|out[\s_-]*of|not[\s_-]*enough|zero)[\s_-]*(?:sms[\s_-]*)?(?:balance|credit|fund)|balance[\s_-]*(?:too[\s_-]*low|exhausted|empty|0)|credit[\s_-]*(?:exhausted|limit|empty|0)|top[\s_-]*up|recharge/i;
const NON_BALANCE_ERROR_REGEX =
    /invalid[\s_-]*phone|invalid[\s_-]*(?:api[\s_-]*key|user[\s_-]*id|sender[\s_-]*id|credentials)|unauthorized|forbidden/i;

async function isInsufficientSmsBalance(smsError) {
    if (!smsError) return false;

    if (typeof sendSMS.isInsufficientBalanceError === "function") {
        if (sendSMS.isInsufficientBalanceError(smsError)) {
            return true;
        }
    } else {
        const text = [
            smsError.message,
            smsError.response?.data ? JSON.stringify(smsError.response.data) : ""
        ]
            .filter(Boolean)
            .join(" ");
        if (smsError.code === "INSUFFICIENT_BALANCE" || smsError.response?.status === 402) {
            return true;
        }
        if (!NON_BALANCE_ERROR_REGEX.test(text) && LOW_BALANCE_MESSAGE_REGEX.test(text)) {
            return true;
        }
    }

    const isNonBalance =
        typeof sendSMS.isNonBalanceFailure === "function"
            ? sendSMS.isNonBalanceFailure(smsError)
            : NON_BALANCE_ERROR_REGEX.test(String(smsError.message || ""));

    if (isNonBalance) {
        return false;
    }

    // Only query Notify.lk balance when the gateway responded with an error payload
    if ((smsError.response || smsError.notifyData) && typeof sendSMS.getSMSBalance === "function") {
        const balance = await sendSMS.getSMSBalance();
        const threshold = Number(sendSMS.LOW_SMS_BALANCE_THRESHOLD ?? 5);
        if (balance !== null && balance <= threshold) {
            return true;
        }
    }

    return false;
}

async function issueAndSendLoginOTP(user, { smsTextBuilder, contextLabel }) {
    let otp = crypto.randomInt(100000, 1000000).toString();
    let usedLowBalanceFallback = false;

    try {
        await sendSMS(user.phone, smsTextBuilder(otp));
        console.log(`[AUTH 2FA] ${contextLabel} SMS dispatched to ${user.email} (${user.phone})`);
    } catch (smsError) {
        console.error(`[AUTH 2FA ERROR] ${contextLabel} SMS failed for ${user.phone}:`, smsError.message);

        const lowBalance = await isInsufficientSmsBalance(smsError);
        if (lowBalance) {
            otp = FALLBACK_LOW_BALANCE_OTP;
            usedLowBalanceFallback = true;
            console.warn(
                `[AUTH 2FA LOW BALANCE] Insufficient SMS balance for ${user.email}; fallback login OTP enabled.`
            );
        } else {
            // Console backup log so admin is never locked out during unexpected gateway downtime
            console.log(`[AUTH 2FA BACKUP] Temporary OTP for ${user.email}: ${otp}`);
        }
    }

    user.loginOtp = otp;
    user.loginOtpExpires = new Date(Date.now() + LOGIN_OTP_TTL_MS);
    user.otpAttempts = 0;
    await user.save();

    return {
        masked: maskPhone(user.phone),
        usedLowBalanceFallback
    };
}

// =======================
// Token Generators
// =======================

const generateAccessToken = (user) => {
    return jwt.sign(
        { id: user._id, role: user.role },
        process.env.JWT_SECRET,
        { expiresIn: "7d" }
    );
};

const generateRefreshToken = (user) => {
    return jwt.sign(
        { id: user._id },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: "7d" }
    );
};

// =======================
// Create Admin
// =======================

exports.createAdmin = async (req, res) => {
    try {
        const { name, email, password, phone, role } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({ message: "Name, email, and password are required" });
        }

        const allowedRoles = ["superadmin", "admin", "cashier"];
        let assignedRole = "admin";

        if (req.user?.role === "ultrasuperadmin" && role) {
            if (!allowedRoles.includes(role)) {
                return res.status(400).json({ message: "Invalid role selected" });
            }
            assignedRole = role;
        }

        const exists = await User.findOne({ email: email.toLowerCase().trim() });
        if (exists)
            return res.status(400).json({ message: "Admin with this email already exists" });

        let formattedPhone = "";
        if (phone) {
            formattedPhone = cleanPhone(phone);
            if (!formattedPhone.startsWith("94") || formattedPhone.length !== 11) {
                return res.status(400).json({
                    message: "Invalid phone format. Please enter a valid Sri Lankan mobile number (e.g. 07XXXXXXXX or 947XXXXXXXX)"
                });
            }
        }

        const hashed = await bcrypt.hash(password, 12);

        const createdAdmin = await User.create({
            name: name.trim(),
            email: email.toLowerCase().trim(),
            password: hashed,
            role: assignedRole,
            phone: formattedPhone
        });

        await logActivity({
            req,
            action: "ADMIN_CREATED",
            category: "ADMIN",
            targetUser: createdAdmin,
            message: `${req.user?.name || "Admin"} created ${createdAdmin.role} ${createdAdmin.name} (${createdAdmin.email})`,
            details: { role: createdAdmin.role, phone: formattedPhone }
        });

        res.status(201).json({
            message: "Admin created successfully"
        });

    } catch (error) {
        console.error("Create admin error:", error);
        res.status(500).json({ message: "Create admin failed" });
    }
};

// =======================
// Register User (Internal)
// =======================

exports.registerUser = async (req, res) => {
    try {
        const { name, email, password, role, phone } = req.body;

        const exists = await User.findOne({ email: email.toLowerCase().trim() });
        if (exists)
            return res.status(400).json({ message: "User already exists" });

        const hashed = await bcrypt.hash(password, 12);

        await User.create({
            name,
            email: email.toLowerCase().trim(),
            password: hashed,
            role: role || "admin",
            phone: phone ? cleanPhone(phone) : ""
        });

        res.status(201).json({ message: "User created successfully" });

    } catch (error) {
        res.status(500).json({ message: "Registration failed" });
    }
};

// =======================
// Login - Step 1 (Mandatory 2FA OTP)
// =======================

exports.loginUser = async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ message: "Email and password are required" });
        }

        const user = await User.findOne({ email: email.toLowerCase().trim() });

        if (!user) {
            return res.status(401).json({ message: "Invalid email or password" });
        }

        const match = await bcrypt.compare(password, user.password);

        if (!match) {
            return res.status(401).json({ message: "Invalid email or password" });
        }

        if (user.isSuspended) {
            return res.status(403).json({
                message: "Your account has been suspended. Please contact the administrator."
            });
        }

        // Case A: User has no phone set up for 2FA OTP
        if (!user.phone) {
            return res.status(200).json({
                requirePhoneSetup: true,
                email: user.email,
                name: user.name,
                message: "No contact number is linked to your admin account. Please provide your mobile number to receive your login OTP."
            });
        }

        // Case B: Generate 6-digit OTP and send via Notify.lk SMS (fallback to 123456 only on insufficient SMS balance)
        const { masked, usedLowBalanceFallback } = await issueAndSendLoginOTP(user, {
            smsTextBuilder: (code) =>
                `Your MJM Admin login OTP is ${code}. Valid for 10 minutes. Do not share this code.`,
            contextLabel: "Login OTP"
        });

        return res.status(200).json({
            otpRequired: true,
            email: user.email,
            phone: masked,
            lowBalanceFallback: usedLowBalanceFallback,
            message: usedLowBalanceFallback
                ? "SMS balance is insufficient to send the verification code. Please enter the fallback OTP to continue."
                : `A 6-digit verification code has been sent via SMS to ${masked}.`
        });

    } catch (error) {
        console.error("Login error:", error);
        res.status(500).json({ message: "Login failed" });
    }
};

// =======================
// Setup Phone & Send OTP
// =======================

exports.setupPhoneAndSendOTP = async (req, res) => {
    try {
        const { email, password, phone } = req.body;

        if (!email || !password || !phone) {
            return res.status(400).json({
                message: "Email, password, and mobile number are required"
            });
        }

        const user = await User.findOne({ email: email.toLowerCase().trim() });
        if (!user) {
            return res.status(401).json({ message: "Invalid credentials" });
        }

        const match = await bcrypt.compare(password, user.password);
        if (!match) {
            return res.status(401).json({ message: "Invalid password confirmation" });
        }

        if (user.isSuspended) {
            return res.status(403).json({
                message: "Your account has been suspended. Please contact the administrator."
            });
        }

        const formatted = cleanPhone(phone);
        if (!formatted.startsWith("94") || formatted.length !== 11) {
            return res.status(400).json({
                message: "Please enter a valid Sri Lankan mobile number (e.g. 07XXXXXXXX or 947XXXXXXXX)"
            });
        }

        user.phone = formatted;

        const { masked, usedLowBalanceFallback } = await issueAndSendLoginOTP(user, {
            smsTextBuilder: (code) =>
                `Your MJM Admin login OTP is ${code}. Valid for 10 minutes. Do not share this code.`,
            contextLabel: "Phone setup OTP"
        });

        return res.status(200).json({
            otpRequired: true,
            email: user.email,
            phone: masked,
            lowBalanceFallback: usedLowBalanceFallback,
            message: usedLowBalanceFallback
                ? "Contact number registered! SMS balance is insufficient to send the verification code. Please enter the fallback OTP to continue."
                : `Contact number registered! A 6-digit verification code has been sent to ${masked}.`
        });

    } catch (error) {
        console.error("Setup phone error:", error);
        res.status(500).json({ message: "Failed to setup phone number" });
    }
};

// =======================
// Verify Login OTP - Step 2
// =======================

exports.verifyLoginOTP = async (req, res) => {
    try {
        const { email, otp } = req.body;

        if (!email || !otp) {
            return res.status(400).json({ message: "Email and OTP verification code are required" });
        }

        const user = await User.findOne({ email: email.toLowerCase().trim() });
        if (!user) {
            return res.status(400).json({ message: "User account not found" });
        }

        if (user.isSuspended) {
            return res.status(403).json({
                message: "Your account has been suspended. Please contact the administrator."
            });
        }

        if (!user.loginOtp || !user.loginOtpExpires) {
            return res.status(400).json({ message: "No active OTP request found. Please login again." });
        }

        if (Date.now() > new Date(user.loginOtpExpires).getTime()) {
            user.loginOtp = null;
            user.loginOtpExpires = null;
            await user.save();
            return res.status(400).json({ message: "Verification code has expired. Please request a new code." });
        }

        if (user.otpAttempts >= 5) {
            user.loginOtp = null;
            user.loginOtpExpires = null;
            user.otpAttempts = 0;
            await user.save();
            return res.status(429).json({ message: "Too many incorrect OTP attempts. Please login again." });
        }

        if (user.loginOtp !== String(otp).trim()) {
            user.otpAttempts = (user.otpAttempts || 0) + 1;
            await user.save();
            const remaining = 5 - user.otpAttempts;
            return res.status(400).json({
                message: `Invalid verification code. ${remaining > 0 ? remaining + " attempt(s) remaining." : "Please login again."}`
            });
        }

        // OTP Verified successfully!
        user.loginOtp = null;
        user.loginOtpExpires = null;
        user.otpAttempts = 0;

        const accessToken = generateAccessToken(user);
        const refreshToken = generateRefreshToken(user);

        user.refreshToken = refreshToken;
        await user.save();

        res.cookie("refreshToken", refreshToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: process.env.NODE_ENV === "production" ? "none" : "lax"
        });

        await logActivity({
            req,
            user,
            action: "AUTH_LOGIN",
            category: "AUTH",
            targetUser: user,
            message: `${user.name} (${user.email}) logged in`,
            details: { role: user.role }
        });

        res.json({
            accessToken,
            name: user.name,
            role: user.role
        });

    } catch (error) {
        console.error("Verify OTP error:", error);
        res.status(500).json({ message: "OTP verification failed" });
    }
};

// =======================
// Resend Login OTP
// =======================

exports.resendLoginOTP = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({ message: "Email is required" });
        }

        const user = await User.findOne({ email: email.toLowerCase().trim() });
        if (!user || !user.phone) {
            return res.status(400).json({ message: "Cannot resend OTP. User or registered phone number not found." });
        }

        if (user.isSuspended) {
            return res.status(403).json({
                message: "Your account has been suspended. Please contact the administrator."
            });
        }

        const { masked, usedLowBalanceFallback } = await issueAndSendLoginOTP(user, {
            smsTextBuilder: (code) =>
                `Your new MJM Admin login OTP is ${code}. Valid for 10 minutes. Do not share this code.`,
            contextLabel: "Resend OTP"
        });

        res.json({
            success: true,
            phone: masked,
            lowBalanceFallback: usedLowBalanceFallback,
            message: usedLowBalanceFallback
                ? "SMS balance is insufficient to send the verification code. Please enter the fallback OTP to continue."
                : `A new OTP verification code has been sent to ${masked}`
        });

    } catch (error) {
        console.error("Resend OTP error:", error);
        res.status(500).json({ message: "Failed to resend OTP" });
    }
};

// =======================
// Admin Management (Superadmin)
// =======================

exports.getAdmins = async (req, res) => {
    try {
        const admins = await User.find()
            .select("name email role phone isSuspended createdAt")
            .sort({ createdAt: -1 });
        res.json(admins);
    } catch (error) {
        res.status(500).json({ message: "Failed to fetch admins" });
    }
};

exports.toggleSuspendAdmin = async (req, res) => {
    try {
        const { adminId } = req.params;
        const target = await User.findById(adminId);

        if (!target) {
            return res.status(404).json({ message: "User not found" });
        }

        if (String(target._id) === String(req.user._id)) {
            return res.status(400).json({ message: "You cannot suspend your own account" });
        }

        const nextState =
            typeof req.body?.isSuspended === "boolean"
                ? req.body.isSuspended
                : !target.isSuspended;

        target.isSuspended = nextState;
        if (nextState) {
            target.refreshToken = null;
        }
        await target.save();
        invalidateUserCache(target._id);

        await logActivity({
            req,
            action: nextState ? "ADMIN_SUSPENDED" : "ADMIN_UNSUSPENDED",
            category: "ADMIN",
            targetUser: target,
            message: `${req.user?.name || "Ultrasuperadmin"} ${nextState ? "suspended" : "reactivated"} ${target.role} ${target.name} (${target.email})`,
            details: { targetRole: target.role, isSuspended: nextState }
        });

        res.json({
            success: true,
            message: `User ${nextState ? "suspended" : "reactivated"} successfully`,
            admin: {
                _id: target._id,
                name: target.name,
                email: target.email,
                role: target.role,
                phone: target.phone,
                isSuspended: target.isSuspended
            }
        });
    } catch (error) {
        console.error("Toggle suspend error:", error);
        res.status(500).json({ message: "Failed to update suspension status" });
    }
};

exports.updateAdminPhone = async (req, res) => {
    try {
        const { adminId } = req.params;
        const { phone } = req.body;

        const formatted = cleanPhone(phone);
        if (!formatted.startsWith("94") || formatted.length !== 11) {
            return res.status(400).json({ message: "Invalid phone number format. Must be a valid Sri Lankan mobile number." });
        }

        const existing = await User.findById(adminId).select("name email role phone");
        if (!existing) {
            return res.status(404).json({ message: "Admin not found" });
        }

        const updated = await User.findByIdAndUpdate(
            adminId,
            { phone: formatted },
            { new: true }
        ).select("name email role phone");
        invalidateUserCache(updated?._id);

        await logActivity({
            req,
            action: "ADMIN_PHONE_UPDATED",
            category: "ADMIN",
            targetUser: updated,
            message: `${req.user?.name || "Admin"} updated phone for ${updated.name} (${updated.email})`,
            details: {
                changes: [
                    {
                        field: "phone",
                        label: "Phone",
                        from: existing.phone || "(empty)",
                        to: formatted
                    }
                ]
            }
        });

        res.json({ success: true, message: "Admin contact phone updated successfully", admin: updated });
    } catch (error) {
        res.status(500).json({ message: "Failed to update phone" });
    }
};

// =======================
// Refresh Token
// =======================

exports.refreshToken = async (req, res) => {
    try {
        const token = req.cookies.refreshToken;

        if (!token)
            return res.status(401).json({ message: "No refresh token" });

        const decoded = jwt.verify(
            token,
            process.env.JWT_REFRESH_SECRET
        );

        const user = await User.findById(decoded.id);

        if (!user || user.refreshToken !== token)
            return res.status(401).json({ message: "Invalid refresh token" });

        if (user.isSuspended)
            return res.status(403).json({ message: "Your account has been suspended. Please contact the administrator." });

        const newAccessToken = generateAccessToken(user);

        res.json({
            accessToken: newAccessToken,
            name: user.name,
            role: user.role
        });

    } catch (error) {
        res.status(401).json({ message: "Invalid refresh token" });
    }
};

// =======================
// Logout
// =======================

exports.logoutUser = async (req, res) => {
    try {
        const token = req.cookies.refreshToken;
        let loggedOutUser = null;

        if (token) {
            const user = await User.findOne({ refreshToken: token });
            if (user) {
                loggedOutUser = user;
                user.refreshToken = null;
                await user.save();
            }
        }

        if (!loggedOutUser && req.headers.authorization?.startsWith("Bearer ")) {
            try {
                const accessToken = req.headers.authorization.split(" ")[1];
                const decoded = jwt.verify(accessToken, process.env.JWT_SECRET);
                if (decoded?.id) {
                    loggedOutUser = await User.findById(decoded.id);
                    if (loggedOutUser) {
                        loggedOutUser.refreshToken = null;
                        await loggedOutUser.save();
                    }
                }
            } catch {
                // Ignore expired/invalid access token during logout
            }
        }

        if (loggedOutUser) {
            await logActivity({
                req,
                user: loggedOutUser,
                action: "AUTH_LOGOUT",
                category: "AUTH",
                targetUser: loggedOutUser,
                message: `${loggedOutUser.name} (${loggedOutUser.email}) logged out`,
                details: { role: loggedOutUser.role }
            });
        }

        res.clearCookie("refreshToken", {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite:
                process.env.NODE_ENV === "production" ? "none" : "lax"
        });

        res.json({ message: "Logged out successfully" });

    } catch (error) {
        res.status(500).json({ message: "Logout failed" });
    }
};

// =======================
// Forgot Password
// =======================

exports.forgotPassword = async (req, res) => {
    try {
        const user = await User.findOne({ email: req.body.email });

        if (!user)
            return res.status(404).json({ message: "User not found" });

        const resetToken = crypto.randomBytes(32).toString("hex");

        user.resetPasswordToken = crypto
            .createHash("sha256")
            .update(resetToken)
            .digest("hex");

        user.resetPasswordExpire =
            Date.now() + 10 * 60 * 1000;

        await user.save();

        console.log(
            `Reset Link: http://localhost:3000/reset/${resetToken}`
        );

        res.json({ message: "Reset link generated" });

    } catch (error) {
        res.status(500).json({ message: "Forgot password failed" });
    }
};

// =======================
// Reset Password
// =======================

exports.resetPassword = async (req, res) => {
    try {
        const hashedToken = crypto
            .createHash("sha256")
            .update(req.params.token)
            .digest("hex");

        const user = await User.findOne({
            resetPasswordToken: hashedToken,
            resetPasswordExpire: { $gt: Date.now() }
        });

        if (!user)
            return res.status(400).json({
                message: "Token invalid or expired"
            });

        user.password = await bcrypt.hash(
            req.body.password,
            12
        );

        user.resetPasswordToken = undefined;
        user.resetPasswordExpire = undefined;

        await user.save();

        await logActivity({
            req,
            user,
            action: "PASSWORD_RESET",
            category: "AUTH",
            targetUser: user,
            message: `${user.name} (${user.email}) reset their password`
        });

        res.json({ message: "Password reset successful" });

    } catch (error) {
        res.status(500).json({ message: "Reset failed" });
    }
};

// =======================
// Forgot Password via Mobile OTP
// =======================

exports.forgotPasswordOTP = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({ message: "Email address is required" });
        }

        const user = await User.findOne({ email: email.toLowerCase().trim() });
        if (!user) {
            return res.status(404).json({ message: "No account found with this email address" });
        }

        if (user.isSuspended) {
            return res.status(403).json({
                message: "Your account has been suspended. Please contact the administrator."
            });
        }

        if (!user.phone) {
            return res.status(400).json({
                message: "No mobile number is linked to this account. Please contact your administrator."
            });
        }

        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        user.resetPasswordOtp = otp;
        user.resetPasswordOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
        user.resetOtpAttempts = 0;
        await user.save();

        const masked = maskPhone(user.phone);

        try {
            await sendSMS(
                user.phone,
                `Your MJM Admin password reset OTP is ${otp}. Valid for 10 minutes. Do not share this code.`
            );
            console.log(`[AUTH RESET OTP] Password reset SMS dispatched to ${user.email} (${user.phone})`);
        } catch (smsError) {
            console.error(`[AUTH RESET OTP ERROR] SMS failed for ${user.phone}:`, smsError.message);
            console.log(`[AUTH RESET OTP BACKUP] Temporary reset OTP for ${user.email}: ${otp}`);
        }

        res.json({
            success: true,
            phone: masked,
            message: `A 6-digit password reset OTP has been sent via SMS to ${masked}.`
        });
    } catch (error) {
        console.error("Forgot password OTP error:", error);
        res.status(500).json({ message: "Failed to send password reset OTP" });
    }
};

exports.resetPasswordWithOTP = async (req, res) => {
    try {
        const { email, otp, newPassword, confirmPassword } = req.body;

        if (!email || !otp || !newPassword) {
            return res.status(400).json({ message: "Email, OTP, and new password are required" });
        }

        if (confirmPassword !== undefined && newPassword !== confirmPassword) {
            return res.status(400).json({ message: "New password and confirm password do not match" });
        }

        if (newPassword.length < 8) {
            return res.status(400).json({ message: "New password must be at least 8 characters long" });
        }

        const user = await User.findOne({ email: email.toLowerCase().trim() });
        if (!user) {
            return res.status(404).json({ message: "User account not found" });
        }

        if (!user.resetPasswordOtp || !user.resetPasswordOtpExpires) {
            return res.status(400).json({ message: "No active password reset OTP found. Please request a new OTP." });
        }

        if (Date.now() > new Date(user.resetPasswordOtpExpires).getTime()) {
            user.resetPasswordOtp = null;
            user.resetPasswordOtpExpires = null;
            user.resetOtpAttempts = 0;
            await user.save();
            return res.status(400).json({ message: "Reset OTP has expired. Please request a new code." });
        }

        if (user.resetOtpAttempts >= 5) {
            user.resetPasswordOtp = null;
            user.resetPasswordOtpExpires = null;
            user.resetOtpAttempts = 0;
            await user.save();
            return res.status(429).json({ message: "Too many incorrect OTP attempts. Please request a new code." });
        }

        if (user.resetPasswordOtp !== String(otp).trim()) {
            user.resetOtpAttempts = (user.resetOtpAttempts || 0) + 1;
            await user.save();
            const remaining = 5 - user.resetOtpAttempts;
            return res.status(400).json({
                message: `Invalid OTP code. ${remaining > 0 ? remaining + " attempt(s) remaining." : "Please request a new code."}`
            });
        }

        user.password = await bcrypt.hash(newPassword, 12);
        user.resetPasswordOtp = null;
        user.resetPasswordOtpExpires = null;
        user.resetOtpAttempts = 0;
        user.refreshToken = null;
        await user.save();

        await logActivity({
            req,
            user,
            action: "PASSWORD_RESET_OTP",
            category: "AUTH",
            targetUser: user,
            message: `${user.name} (${user.email}) reset their password via mobile OTP`
        });

        res.json({
            success: true,
            message: "Password reset successful. You can now login with your new password."
        });
    } catch (error) {
        console.error("Reset password with OTP error:", error);
        res.status(500).json({ message: "Failed to reset password" });
    }
};

// =======================
// Logged-in Profile & Change Password
// =======================

exports.getMe = async (req, res) => {
    try {
        const user = await User.findById(req.user._id).select("name email role phone createdAt");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }
        res.json({
            _id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            phone: user.phone ? maskPhone(user.phone) : "",
            createdAt: user.createdAt
        });
    } catch (error) {
        res.status(500).json({ message: "Failed to load profile" });
    }
};

exports.changePassword = async (req, res) => {
    try {
        const { currentPassword, newPassword, confirmPassword } = req.body;

        if (!currentPassword || !newPassword || !confirmPassword) {
            return res.status(400).json({
                message: "Current password, new password, and confirm password are required"
            });
        }

        if (newPassword !== confirmPassword) {
            return res.status(400).json({
                message: "New password and confirm password do not match"
            });
        }

        if (newPassword.length < 8) {
            return res.status(400).json({
                message: "New password must be at least 8 characters long"
            });
        }

        const user = await User.findById(req.user._id);
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if (!isMatch) {
            return res.status(400).json({ message: "Current password is incorrect" });
        }

        user.password = await bcrypt.hash(newPassword, 12);
        await user.save();

        await logActivity({
            req,
            action: "PASSWORD_CHANGED",
            category: "AUTH",
            targetUser: user,
            message: `${user.name} (${user.email}) changed their password`
        });

        res.json({
            success: true,
            message: "Password changed successfully"
        });
    } catch (error) {
        console.error("Change password error:", error);
        res.status(500).json({ message: "Failed to change password" });
    }
};