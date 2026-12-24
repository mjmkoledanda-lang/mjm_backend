const mongoose = require("mongoose");

const mosqueContentSchema = new mongoose.Schema(
    {
        category: {
            type: String,
            enum: [
                "jummah_bayan",
                "ramadan_program",
                "education_program",
                "islamic_event",
                "islamic_calendar",
                "funeral_notice",
                "gallery_photo",
            ],
            required: true,
            index: true,
        },
        title: { type: String, required: true, trim: true },
        subtitle: { type: String, default: "", trim: true },
        description: { type: String, default: "" },
        speaker: { type: String, default: "", trim: true },
        speakerRole: { type: String, default: "", trim: true },
        eventDate: { type: String, default: "" }, // YYYY-MM-DD
        eventTime: { type: String, default: "" },
        hijriDateLabel: { type: String, default: "" },
        location: { type: String, default: "Muhiyaddeen Jumma Mosque, Koledanda" },
        imageUrl: { type: String, default: "" },
        tags: { type: [String], default: [] },
        isFeatured: { type: Boolean, default: false },
        isPublished: { type: Boolean, default: true, index: true },
        sortOrder: { type: Number, default: 0 },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

mosqueContentSchema.index({ category: 1, isPublished: 1, eventDate: -1, createdAt: -1 });

module.exports = mongoose.model("MosqueContent", mosqueContentSchema);
