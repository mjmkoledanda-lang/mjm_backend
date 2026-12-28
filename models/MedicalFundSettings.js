const mongoose = require("mongoose");

const DEFAULT_INCOME_CATEGORIES = [
    "General Medical Fund Donation",
    "Individual Donation",
    "Monthly Contribution",
    "Special Donation",
    "Other Income",
];

const DEFAULT_DEDUCTION_CATEGORIES = [
    "Emergency Medical Fund Usage",
    "Administrative Medical Fund Expense",
    "Bank Charges",
    "Other Authorized Deduction",
];

const DEFAULT_EXPENSE_REASONS = [
    "Medical Treatment Assistance",
    "Surgery & Hospitalization",
    "Medication & Pharmacy",
    "Diagnostic & Lab Tests",
    "Dialysis & Chronic Care",
    "Emergency Medical Aid",
    "Other Assistance",
];

const DEFAULT_PAYMENT_METHODS = [
    "Cash",
    "Bank Transfer",
    "Cheque",
    "Online / Card",
    "Other",
];

const DEFAULT_ROLE_PERMISSIONS = {
    ultrasuperadmin: [
        "VIEW_MEDICAL_FUND",
        "MANAGE_PATIENTS",
        "ADD_INCOME",
        "EDIT_INCOME",
        "ADD_PATIENT_EXPENSE",
        "EDIT_PATIENT_EXPENSE",
        "ADD_SPECIAL_DEDUCTION",
        "EDIT_SPECIAL_DEDUCTION",
        "MANAGE_SETTINGS",
        "APPROVE_OVERDRAFT_AND_ADJUSTMENT",
        "VIEW_REPORTS",
        "EXPORT_REPORTS",
    ],
    superadmin: [
        "VIEW_MEDICAL_FUND",
        "MANAGE_PATIENTS",
        "ADD_INCOME",
        "EDIT_INCOME",
        "ADD_PATIENT_EXPENSE",
        "EDIT_PATIENT_EXPENSE",
        "ADD_SPECIAL_DEDUCTION",
        "EDIT_SPECIAL_DEDUCTION",
        "MANAGE_SETTINGS",
        "APPROVE_OVERDRAFT_AND_ADJUSTMENT",
        "VIEW_REPORTS",
        "EXPORT_REPORTS",
    ],
    admin: [
        "VIEW_MEDICAL_FUND",
        "MANAGE_PATIENTS",
        "ADD_INCOME",
        "EDIT_INCOME",
        "ADD_PATIENT_EXPENSE",
        "EDIT_PATIENT_EXPENSE",
        "ADD_SPECIAL_DEDUCTION",
        "EDIT_SPECIAL_DEDUCTION",
        "VIEW_REPORTS",
        "EXPORT_REPORTS",
    ],
    cashier: [],
};

const medicalFundSettingsSchema = new mongoose.Schema(
    {
        settingsKey: {
            type: String,
            unique: true,
            default: "default",
        },
        openingBalance: {
            type: Number,
            default: 0,
            min: 0,
        },
        openingBalanceSet: {
            type: Boolean,
            default: false,
        },
        openingBalanceDate: {
            type: Date,
            default: null,
        },
        openingBalanceNotes: {
            type: String,
            default: "",
            trim: true,
        },
        openingBalanceSetBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        openingBalanceSetByName: {
            type: String,
            default: "",
        },
        openingBalanceSetAt: {
            type: Date,
            default: null,
        },
        currentBalance: {
            type: Number,
            default: 0,
        },
        incomeCategories: {
            type: [String],
            default: () => [...DEFAULT_INCOME_CATEGORIES],
        },
        deductionCategories: {
            type: [String],
            default: () => [...DEFAULT_DEDUCTION_CATEGORIES],
        },
        expenseReasons: {
            type: [String],
            default: () => [...DEFAULT_EXPENSE_REASONS],
        },
        paymentMethods: {
            type: [String],
            default: () => [...DEFAULT_PAYMENT_METHODS],
        },
        rolePermissions: {
            type: mongoose.Schema.Types.Mixed,
            default: () => JSON.parse(JSON.stringify(DEFAULT_ROLE_PERMISSIONS)),
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        updatedByName: {
            type: String,
            default: "",
        },
    },
    { timestamps: true }
);

module.exports = mongoose.model("MedicalFundSettings", medicalFundSettingsSchema);
module.exports.DEFAULT_INCOME_CATEGORIES = DEFAULT_INCOME_CATEGORIES;
module.exports.DEFAULT_DEDUCTION_CATEGORIES = DEFAULT_DEDUCTION_CATEGORIES;
module.exports.DEFAULT_EXPENSE_REASONS = DEFAULT_EXPENSE_REASONS;
module.exports.DEFAULT_PAYMENT_METHODS = DEFAULT_PAYMENT_METHODS;
module.exports.DEFAULT_ROLE_PERMISSIONS = DEFAULT_ROLE_PERMISSIONS;
