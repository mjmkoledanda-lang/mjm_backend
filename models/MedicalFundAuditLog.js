const mongoose = require("mongoose");

const medicalFundAuditLogSchema = new mongoose.Schema(
    {
        action: {
            type: String,
            required: true,
            index: true,
        },
        entityType: {
            type: String,
            enum: ["PATIENT", "TRANSACTION", "SETTINGS", "REPORT"],
            required: true,
            index: true,
        },
        entityId: {
            type: String,
            default: "",
            index: true,
        },
        transactionRef: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "MedicalFundTransaction",
            default: null,
        },
        patientRef: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "MedicalPatient",
            default: null,
        },
        amount: {
            type: Number,
            default: null,
        },
        balanceBefore: {
            type: Number,
            default: null,
        },
        balanceAfter: {
            type: Number,
            default: null,
        },
        changes: {
            type: [mongoose.Schema.Types.Mixed],
            default: [],
        },
        reason: {
            type: String,
            default: "",
        },
        message: {
            type: String,
            required: true,
        },
        metadata: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        performedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        performedByName: {
            type: String,
            default: "System",
        },
        performedByEmail: {
            type: String,
            default: "",
        },
        performedByRole: {
            type: String,
            default: "",
        },
        ipAddress: {
            type: String,
            default: "",
        },
    },
    { timestamps: true }
);

medicalFundAuditLogSchema.index({ createdAt: -1 });
medicalFundAuditLogSchema.index({ entityType: 1, entityId: 1, createdAt: -1 });
medicalFundAuditLogSchema.index({ action: 1, createdAt: -1 });

module.exports = mongoose.model("MedicalFundAuditLog", medicalFundAuditLogSchema);
