const mongoose = require("mongoose");

const medicalPatientSchema = new mongoose.Schema(
    {
        patientId: {
            type: String,
            required: true,
            unique: true,
            uppercase: true,
            trim: true,
        },
        fullName: {
            type: String,
            required: [true, "Patient full name is required"],
            trim: true,
            maxlength: 160,
        },
        age: {
            type: Number,
            required: [true, "Patient age is required"],
            min: [0, "Age cannot be negative"],
            max: [150, "Age must be realistic"],
        },
        contactNumber: {
            type: String,
            required: [true, "Contact number is required"],
            trim: true,
            maxlength: 40,
        },
        disease: {
            type: String,
            required: [true, "Disease or medical condition is required"],
            trim: true,
            maxlength: 250,
        },
        address: {
            type: String,
            default: "",
            trim: true,
            maxlength: 400,
        },
        registrationDate: {
            type: Date,
            required: true,
            default: Date.now,
        },
        notes: {
            type: String,
            default: "",
            trim: true,
            maxlength: 1000,
        },
        status: {
            type: String,
            enum: ["Active", "Inactive"],
            default: "Active",
            index: true,
        },
        totalAssistanceReceived: {
            type: Number,
            default: 0,
            min: 0,
        },
        assistanceCount: {
            type: Number,
            default: 0,
            min: 0,
        },
        lastAssistanceDate: {
            type: Date,
            default: null,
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

medicalPatientSchema.index({ fullName: 1 });
medicalPatientSchema.index({ contactNumber: 1 });
medicalPatientSchema.index({ disease: 1 });
medicalPatientSchema.index({ registrationDate: -1 });
medicalPatientSchema.index({ status: 1, fullName: 1 });

module.exports = mongoose.model("MedicalPatient", medicalPatientSchema);
