const mongoose = require("mongoose");

const familySchema = new mongoose.Schema({
    familyId: {
        type: String,
        required: true,
        unique: true,
        trim: true

    },

    oldNumber: {
        type: String,
        trim: true,
        uppercase: true,
        index: true
    },



    headTitle: {
        type: String
    },

    color: {
        type: [String],
        enum: ["red", "green", "yellow", "black"],
        default: ["green"]
    },

    headName: String,

    headGender: {
        type: String,
        enum: ["MALE", "FEMALE"],
        uppercase: true,
        trim: true
    },

    nic: String,

    headDateOfBirth: {
        type: Date
    },

    phone: String,
    whatsapp: String,
    email: String,

    houseNumber: String,
    address: String,
    addressOther: String,
    gsDivision: String,
    qrCode: {
        type: String
    },

    qrId: {
        type: String,
        unique: true,
        sparse: true // ✅ Add this!
    },

    kanjiRecords: [
        {
            date: String
        }
    ],

    qurbanYear: Number,



    manualArrears: {
        type: Number,
        default: 0
    },

    monthlyAmount: {
        type: Number,
        required: true
    },

    previousMonthlyAmount: {
        type: Number,
        default: null
    },

    monthlyAmountEffectiveYear: {
        type: Number,
        default: null
    },

    // Converted family
    converted: {
        type: Boolean,
        default: false
    },

    // =========================
    // HEAD DETAILS
    // =========================
    headOccupation: String,

    headEducationLevel: String,

    headMaritalStatus: {
        type: String,
        enum: ["SINGLE", "MARRIED", "WIDOW", "DIVORCED", "SEPARATED"],
        uppercase: true,
        trim: true
    },

    headDisability: {
        type: Boolean,
        default: false
    },

    headDisabilityType: {
        type: String,
        default: ""
    },

    headDisabilityDetails: {
        type: String,
        default: ""
    },

    // =========================
    // HOUSE DETAILS
    // =========================
    houseType: String,
    familyType: String,
    disasterStatus: String,
    landOwnership: String,

    utilities: {
        electricity: Boolean,
        water: Boolean,
        bathroom: Boolean,
        toilet: Boolean
    }

}, { timestamps: true });

familySchema.index({ headName: 1 });
familySchema.index({ nic: 1 });
familySchema.index({ phone: 1 });
familySchema.index({ houseNumber: 1 });

module.exports = mongoose.model("Family", familySchema);