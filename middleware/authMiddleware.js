const jwt = require("jsonwebtoken");
const User = require("../models/User");

const USER_CACHE_TTL_MS = 30 * 1000;
const userCache = new Map();

function invalidateUserCache(userId) {
    if (!userId) return;
    userCache.delete(String(userId));
}

exports.invalidateUserCache = invalidateUserCache;

exports.protect = async (req, res, next) => {
    let token;

    if (
        req.headers.authorization &&
        req.headers.authorization.startsWith("Bearer")
    ) {
        token = req.headers.authorization.split(" ")[1];
    }

    if (!token) {
        return res.status(401).json({ message: "Not authorized" });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const cacheKey = String(decoded.id);
        const now = Date.now();
        const cached = userCache.get(cacheKey);

        let user;
        if (cached && cached.expiresAt > now) {
            user = cached.user;
        } else {
            user = await User.findById(decoded.id).select("-password").lean();
            if (user) {
                if (userCache.size > 500) {
                    userCache.clear();
                }
                userCache.set(cacheKey, { user, expiresAt: now + USER_CACHE_TTL_MS });
            }
        }

        if (!user) {
            return res.status(401).json({ message: "User account not found or deactivated" });
        }

        if (user.isSuspended) {
            return res.status(403).json({
                message: "Your account has been suspended. Please contact the administrator."
            });
        }

        req.user = user;
        next();
    } catch (error) {
        if (error.name === "TokenExpiredError") {
            return res.status(401).json({ message: "Token expired" });
        }

        return res.status(401).json({ message: "Invalid token" });
    }
};
