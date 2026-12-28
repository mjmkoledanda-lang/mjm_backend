const mongoose = require("mongoose");

const TRANSACTION_TYPES = [
    "OPENING_BALANCE",
    "INCOME",
    "PATIENT_EXPENSE",
    "SPECIAL_DEDUCTION",
    "ADJUSTMENT",
];

const PAYMENT_METHODS = [
    "Cash",
    "Bank Transfer",
    "Cheque",
    "Online / Card",
    "Other",
];

const medicalFundTransactionSchema = new mongoose.Schema(
    {
        transactionId: {
            type: String,
            required: true,
            unique: true,
            uppercase: true,
            trim: true,
        },
        transactionType: {
            type: String,
            enum: TRANSACTION_TYPES,
            required: true,
            index: true,
        },
        direction: {
            type: String,
            enum: ["CREDIT", "DEBIT"],
            required: true,
        },
        transactionDate: {
            type: Date,
            required: true,
            index: true,
        },
        amount: {
            type: Number,
            required: true,
            min: [0, "Amount cannot be negative"],
        },
        description: {
            type: String,
            required: true,
            trim: true,
            maxlength: 500,
        },
        reason: {
            type: String,
            default: "",
            trim: true,
            maxlength: 500,
        },
        patient: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "MedicalPatient",
            default: null,
            index: true,
        },
        patientSnapshot: {
            type: {
                patientId: { type: String, default: "" },
                fullName: { type: String, default: "" },
                age: { type: Number, default: null },
                contactNumber: { type: String, default: "" },
                disease: { type: String, default: "" },
            },
            default: null,
        },
        donor: {
            type: {
                name: { type: String, default: "", trim: true },
                contactNumber: { type: String, default: "", trim: true },
            },
            default: null,
        },
        authorizedBy: {
            type: String,
            default: "",
            trim: true,
            maxlength: 160,
        },
        category: {
            type: String,
            required: true,
            trim: true,
            maxlength: 140,
            index: true,
        },
        paymentMethod: {
            type: String,
            enum: PAYMENT_METHODS,
            default: "Cash",
        },
        referenceNumber: {
            type: String,
            default: "",
            trim: true,
            maxlength: 120,
        },
        notes: {
            type: String,
            default: "",
            trim: true,
            maxlength: 1000,
        },
        overdraftApproved: {
            type: Boolean,
            default: false,
        },
        overdraftApproval: {
            type: {
                approvedBy: {
                    type: mongoose.Schema.Types.ObjectId,
                    ref: "User",
                    default: null,
                },
                approvedByName: { type: String, default: "" },
                reason: { type: String, default: "" },
                approvedAt: { type: Date, default: null },
                balanceBefore: { type: Number, default: null },
                balanceAfter: { type: Number, default: null },
            },
            default: null,
        },
        idempotencyKey: {
            type: String,
            sparse: true,
            unique: true,
            trim: true,
        },
        isReversed: {
            type: Boolean,
            default: false,
        },
        reversedByTransactionId: {
            type: String,
            default: null,
        },
        relatedTransaction: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "MedicalFundTransaction",
            default: null,
        },
        editCount: {
            type: Number,
            default: 0,
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        createdByName: {
            type: String,
            default: "",
        },
        createdByRole: {
            type: String,
            default: "",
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
        updatedByRole: {
            type: String,
            default: "",
        },
    },
    { timestamps: true }
);

medicalFundTransactionSchema.index({ transactionDate: 1, createdAt: 1, _id: 1 });
medicalFundTransactionSchema.index({ transactionType: 1, transactionDate: -1 });
medicalFundTransactionSchema.index({ patient: 1, transactionDate: -1 });
medicalFundTransactionSchema.index({ category: 1, transactionDate: -1 });

module.exports = mongoose.model("MedicalFundTransaction", medicalFundTransactionSchema);
module.exports.TRANSACTION_TYPES = TRANSACTION_TYPES;
module.exports.PAYMENT_METHODS = PAYMENT_METHODS;
