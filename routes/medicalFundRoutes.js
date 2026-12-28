const express = require("express");
const router = express.Router();

const medicalFundController = require("../controllers/medicalFundController");
const { protect } = require("../middleware/authMiddleware");
const {
    authorizeMedicalPermission,
    authorizeAnyMedicalPermission,
} = require("../middleware/medicalFundPermissionMiddleware");

router.use(protect);

// Dashboard
router.get(
    "/dashboard",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.getDashboard
);

// Patients
router.get(
    "/patients",
    authorizeAnyMedicalPermission(
        "MANAGE_PATIENTS",
        "ADD_PATIENT_EXPENSE",
        "EDIT_PATIENT_EXPENSE",
        "VIEW_REPORTS"
    ),
    medicalFundController.listPatients
);
router.post(
    "/patients",
    authorizeMedicalPermission("MANAGE_PATIENTS"),
    medicalFundController.createPatient
);
router.get(
    "/patients/:id",
    authorizeAnyMedicalPermission(
        "MANAGE_PATIENTS",
        "ADD_PATIENT_EXPENSE",
        "EDIT_PATIENT_EXPENSE",
        "VIEW_REPORTS"
    ),
    medicalFundController.getPatientById
);
router.put(
    "/patients/:id",
    authorizeMedicalPermission("MANAGE_PATIENTS"),
    medicalFundController.updatePatient
);

// Income
router.get(
    "/income",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.listIncome
);
router.post(
    "/income",
    authorizeMedicalPermission("ADD_INCOME"),
    medicalFundController.createIncome
);
router.put(
    "/income/:id",
    authorizeMedicalPermission("EDIT_INCOME"),
    medicalFundController.updateIncome
);

// Patient Expenses
router.get(
    "/expenses",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.listExpenses
);
router.post(
    "/expenses",
    authorizeMedicalPermission("ADD_PATIENT_EXPENSE"),
    medicalFundController.createExpense
);
router.put(
    "/expenses/:id",
    authorizeMedicalPermission("EDIT_PATIENT_EXPENSE"),
    medicalFundController.updateExpense
);

// Special Deductions
router.get(
    "/deductions",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.listDeductions
);
router.post(
    "/deductions",
    authorizeMedicalPermission("ADD_SPECIAL_DEDUCTION"),
    medicalFundController.createDeduction
);
router.put(
    "/deductions/:id",
    authorizeMedicalPermission("EDIT_SPECIAL_DEDUCTION"),
    medicalFundController.updateDeduction
);

// Cashbook & Transactions
router.get(
    "/cashbook",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.getCashbook
);
router.get(
    "/cashbook/export/pdf",
    authorizeMedicalPermission("EXPORT_REPORTS"),
    medicalFundController.exportCashbookPDF
);
router.get(
    "/cashbook/export/excel",
    authorizeMedicalPermission("EXPORT_REPORTS"),
    medicalFundController.exportCashbookExcel
);
router.get(
    "/transactions/:id",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.getTransactionById
);
router.get(
    "/transactions/:id/receipt-pdf",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.downloadTransactionReceiptPDF
);
router.post(
    "/transactions/:id/reverse",
    authorizeMedicalPermission("APPROVE_OVERDRAFT_AND_ADJUSTMENT"),
    medicalFundController.reverseTransaction
);

// Financial Reports & Exports
router.get(
    "/reports",
    authorizeMedicalPermission("VIEW_REPORTS"),
    medicalFundController.getReports
);
router.get(
    "/reports/export/pdf",
    authorizeMedicalPermission("EXPORT_REPORTS"),
    medicalFundController.exportReportPDF
);
router.get(
    "/reports/export/excel",
    authorizeMedicalPermission("EXPORT_REPORTS"),
    medicalFundController.exportReportExcel
);

// Settings, Opening Balance & Adjustments
router.get(
    "/settings",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.getSettings
);
router.post(
    "/settings/opening-balance",
    authorizeMedicalPermission("MANAGE_SETTINGS"),
    medicalFundController.setOpeningBalance
);
router.put(
    "/settings",
    authorizeMedicalPermission("MANAGE_SETTINGS"),
    medicalFundController.updateSettings
);
router.post(
    "/adjustments",
    authorizeMedicalPermission("APPROVE_OVERDRAFT_AND_ADJUSTMENT"),
    medicalFundController.createAdjustment
);

// Audit Logs
router.get(
    "/audit-logs",
    authorizeMedicalPermission("VIEW_MEDICAL_FUND"),
    medicalFundController.listAuditLogs
);

module.exports = router;
