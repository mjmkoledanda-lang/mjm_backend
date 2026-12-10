exports.authorizeRoles = (...roles) => {
    return (req, res, next) => {
        if (
            !req.user ||
            (req.user.role !== "ultrasuperadmin" && !roles.includes(req.user.role))
        ) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to access this route"
            });
        }
        next();
    };
};