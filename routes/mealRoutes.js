const express = require("express");
const router = express.Router();

const mealController = require("../controllers/mealController");
const { protect } = require("../middleware/authMiddleware");
const { authorizeRoles } = require("../middleware/roleMiddleware");

const adminOnly = [protect, authorizeRoles("superadmin", "admin")];

// Recurring Template
router.get("/template", ...adminOnly, mealController.getTemplate);
router.post("/template", ...adminOnly, mealController.createOrUpdateTemplate);
router.put("/template", ...adminOnly, mealController.updateTemplate);

// Monthly Schedule
router.get("/monthly", ...adminOnly, mealController.getMonthlySchedule);
router.post("/monthly/generate", ...adminOnly, mealController.generateMonthlySchedule);
router.put("/monthly/:id", ...adminOnly, mealController.updateMonthlySchedule);
router.post("/monthly/:id/reset", ...adminOnly, mealController.resetMonthlySchedule);

// Supplier Management
router.get("/suppliers", ...adminOnly, mealController.getSuppliers);
router.post("/suppliers", ...adminOnly, mealController.createSupplier);
router.put("/suppliers/:id", ...adminOnly, mealController.updateSupplier);
router.delete("/suppliers/:id", ...adminOnly, mealController.deleteSupplier);

// SMS Reminders
router.get("/reminders", ...adminOnly, mealController.getReminders);
router.get("/reminders/:id", ...adminOnly, mealController.getReminderById);
router.post("/reminders/:id/retry", ...adminOnly, mealController.retryReminder);
router.post("/reminders/preview", ...adminOnly, mealController.previewReminders);

module.exports = router;
