const mongoose = require("mongoose");

const mealSupplierSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: [true, "Supplier name is required"],
            trim: true,
            maxlength: [120, "Supplier name cannot exceed 120 characters"],
        },
        contactNumber: {
            type: String,
            required: [true, "Contact number is required"],
            trim: true,
            unique: true,
        },
        notes: {
            type: String,
            default: "",
            trim: true,
            maxlength: [500, "Notes cannot exceed 500 characters"],
        },
        isActive: {
            type: Boolean,
            default: true,
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
    },
    { timestamps: true }
);

mealSupplierSchema.index({ isActive: 1, name: 1 });

module.exports = mongoose.model("MealSupplier", mealSupplierSchema);
