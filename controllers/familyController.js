const Family = require("../models/Family");
const Member = require("../models/Member");
const QRCode = require("qrcode");
const { v4: uuidv4 } = require("uuid");
const { logActivity, computeChanges } = require("../utils/activityLogger");
const { invalidateTotalArrearsCache } = require("./paymentController");

const SEARCH_CACHE_TTL_MS = 60 * 1000;
const SEARCH_INDEX_SELECT =
    "familyId oldNumber headTitle headName nic houseNumber address phone monthlyAmount previousMonthlyAmount monthlyAmountEffectiveYear manualArrears";

let familySearchCache = {
    expiresAt: 0,
    entries: null,
    pendingPromise: null
};

const invalidateFamilySearchCache = () => {
    familySearchCache = {
        expiresAt: 0,
        entries: null,
        pendingPromise: null
    };
};

exports.invalidateFamilySearchCache = invalidateFamilySearchCache;

const toUpper = (val) => (val == null ? "" : String(val).toUpperCase());

const buildFamilySearchDirectory = async () => {
    const [families, members] = await Promise.all([
        Family.find()
            .select(SEARCH_INDEX_SELECT)
            .sort({ familyId: 1 })
            .lean(),
        Member.find()
            .select("family name registerNumber nic")
            .lean()
    ]);

    const membersByFamilyId = new Map();
    for (const m of members) {
        if (!m.family) continue;
        const fid = String(m.family);
        let list = membersByFamilyId.get(fid);
        if (!list) {
            list = [];
            membersByFamilyId.set(fid, list);
        }
        const entry = {};
        if (m.name) entry.name = m.name;
        if (m.registerNumber) entry.registerNumber = m.registerNumber;
        if (m.nic) entry.nic = m.nic;
        if (entry.name || entry.registerNumber || entry.nic) {
            list.push(entry);
        }
    }

    return families.map((f) => {
        const fid = String(f._id);
        const famMembers = membersByFamilyId.get(fid) || [];
        return {
            family: famMembers.length > 0 ? { ...f, members: famMembers } : f,
            idUpper: toUpper(f.familyId),
            oldNoUpper: toUpper(f.oldNumber),
            headUpper: toUpper(f.headName),
            nicUpper: toUpper(f.nic),
            houseUpper: toUpper(f.houseNumber),
            addressUpper: toUpper(f.address),
            phoneUpper: toUpper(f.phone),
            membersSearch: famMembers.map((m) => ({
                label: m.name || m.registerNumber || "",
                nameUpper: toUpper(m.name),
                regUpper: toUpper(m.registerNumber),
                nicUpper: toUpper(m.nic)
            }))
        };
    });
};

const getFamilySearchDirectory = async () => {
    const now = Date.now();
    if (familySearchCache.entries && familySearchCache.expiresAt > now) {
        return familySearchCache.entries;
    }
    if (familySearchCache.pendingPromise) {
        return familySearchCache.pendingPromise;
    }

    const promise = buildFamilySearchDirectory()
        .then((entries) => {
            familySearchCache = {
                entries,
                expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
                pendingPromise: null
            };
            return entries;
        })
        .catch((err) => {
            familySearchCache.pendingPromise = null;
            throw err;
        });

    familySearchCache.pendingPromise = promise;
    return promise;
};

const FAMILY_FIELD_LABELS = {
    familyId: "Family ID",
    oldNumber: "Old Number",
    headTitle: "Title",
    headName: "Head Name",
    nic: "NIC",
    phone: "Phone",
    whatsapp: "WhatsApp",
    email: "Email",
    address: "Address",
    houseNumber: "House Number",
    lane: "Lane / Street",
    headGender: "Gender",
    headMaritalStatus: "Marital Status",
    headDateOfBirth: "Date of Birth",
    headOccupation: "Occupation",
    headEducation: "Education",
    headDisability: "Disability",
    headDisabilityType: "Disability Type",
    headDisabilityDetails: "Disability Details",
    monthlyAmount: "Monthly Amount",
    manualArrears: "Manual Arrears",
    houseOwnership: "House Ownership",
    waterSupply: "Water Supply",
    electricity: "Electricity",
    toiletFacility: "Toilet Facility",
    incomeSource: "Income Source",
    monthlyIncome: "Monthly Income",
    zakatEligible: "Zakat Eligible",
    samurdhi: "Samurdhi",
    notes: "Notes"
};



const normalizeOldNumber = (val) => {
    const trimmed = String(val || "").trim().toUpperCase();
    if (!trimmed || trimmed === "O") return "";
    return trimmed.startsWith("O") ? trimmed : `O${trimmed}`;
};

// ============================
// CREATE FAMILY
// ============================

exports.createFamily = async (req, res) => {
    try {

        const {
            familyId,
            headDisabilityType,
            headDisabilityDetails,
            headDisability,
            manualArrears,
            ...rest
        } = req.body;

        // remove empty enum
        if (rest.headMaritalStatus === "") {
            delete rest.headMaritalStatus;
        }

        if (rest.oldNumber !== undefined) {
            rest.oldNumber = normalizeOldNumber(rest.oldNumber);
        }

        // check duplicate familyId
        const existing = await Family.findOne({ familyId });

        if (existing) {
            return res.status(400).json({
                message: "Family ID already exists"
            });
        }

        // ============================
        // Disability logic
        // ============================

        const finalHeadDisability =
            headDisabilityType === "OTHER"
                ? headDisabilityDetails
                : headDisabilityType;

        // ============================
        // QR Generation
        // ============================

        const qrId = uuidv4();

        const qrData = `https://mjmk.lk/qr/scan/${qrId}`;

        const qrImage = await QRCode.toDataURL(qrData);

        // ============================
        // Create Family
        // ============================

        const family = await Family.create({

            familyId,

            ...rest,

            headDateOfBirth: rest.headDateOfBirth ? new Date(rest.headDateOfBirth) : null,

            headDisability: headDisability || false,

            headDisabilityType: headDisabilityType || "",

            headDisabilityDetails: headDisability
                ? finalHeadDisability
                : "",

            manualArrears: manualArrears || 0,

            qrId: qrId,

            qrCode: qrImage
        });

        invalidateFamilySearchCache();
        invalidateTotalArrearsCache();

        res.status(201).json({
            success: true,
            message: "Family created with QR",
            data: family
        });

        await logActivity({
            req,
            action: "FAMILY_CREATED",
            category: "FAMILY",
            targetFamily: family,
            amount: family.monthlyAmount,
            message: `${req.user?.name || "Admin"} added new family ${family.familyId} (${family.headName})`,
            details: {
                familyId: family.familyId,
                headName: family.headName,
                phone: family.phone,
                monthlyAmount: family.monthlyAmount
            }
        });

    } catch (error) {

        console.error("Create Family Error:", error);

        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

// ============================
// GET FAMILY BY FAMILY ID
// ============================
exports.getFamilyById = async (req, res) => {
    try {
        const includeMembers = req.query?.includeMembers !== "false";

        const familyQuery = Family.findOne({
            familyId: req.params.id
        });
        if (!includeMembers) {
            familyQuery.select(SEARCH_INDEX_SELECT);
        }

        const family = await familyQuery.lean();

        if (!family) {
            return res.status(404).json({
                message: "Family not found"
            });
        }

        if (!includeMembers) {
            return res.json({
                family,
                members: []
            });
        }

        const membersPromise = Member.find({
            family: family._id
        }).lean();

        // ✅ Generate QR if not already saved
        if (!family.qrCode) {
            const qrId = family.qrId || uuidv4();
            const qrData = `https://mjmk.lk/scan/${qrId}`;
            const [members, qrImage] = await Promise.all([
                membersPromise,
                QRCode.toDataURL(qrData)
            ]);

            family.qrId = qrId;
            family.qrCode = qrImage;

            await Family.findByIdAndUpdate(family._id, {
                qrId,
                qrCode: qrImage
            });

            return res.json({
                family,
                members
            });
        }

        const members = await membersPromise;

        res.json({
            family,
            members
        });

    } catch (error) {
        res.status(500).json({
            message: error.message
        });
    }
};

// ============================
// GET ALL FAMILIES
// ============================


exports.getAllFamilies = async (req, res) => {
    try {
        const [families, members] = await Promise.all([
            Family.find().sort({ familyId: 1 }).lean(),
            Member.find().select("family gender name").lean()
        ]);

        const memberMap = {};
        members.forEach(m => {
            const famId = m.family?.toString();
            if (!famId) return;
            if (!memberMap[famId]) memberMap[famId] = { male: 0, female: 0, memberNames: [] };
            if (m.gender?.toUpperCase() === "MALE") memberMap[famId].male++;
            if (m.gender?.toUpperCase() === "FEMALE") memberMap[famId].female++;
            if (m.name) memberMap[famId].memberNames.push(m.name);
        });

        const familiesWithStats = await Promise.all(
            families.map(async family => {
                const stats = memberMap[family._id.toString()] || { male: 0, female: 0, memberNames: [] };
                let maleCount = stats.male;
                let femaleCount = stats.female;

                if (family.headGender?.toUpperCase() === "MALE") maleCount++;
                if (family.headGender?.toUpperCase() === "FEMALE") femaleCount++;

                // ✅ Generate QR if missing
                if (!family.qrCode) {
                    const qrId = family.qrId || uuidv4();

                    const qrImage = await QRCode.toDataURL(
                        `https://mjmk.lk/scan/${qrId}`
                    );

                    family.qrId = qrId;
                    family.qrCode = qrImage;

                    await Family.findByIdAndUpdate(
                        family._id,
                        {
                            qrId,
                            qrCode: qrImage
                        }
                    );
                    family.qrCode = qrImage;
                }

                return {
                    ...family,
                    totalMembers: maleCount + femaleCount,
                    maleCount,
                    femaleCount,
                    memberNames: stats.memberNames || []
                };
            })
        );

        res.json(familiesWithStats);

    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// ============================
// FAMILY SEARCH INDEX (CACHED)
// ============================
exports.getSearchIndex = async (req, res) => {
    try {
        const directory = await getFamilySearchDirectory();
        res.json(directory.map((entry) => entry.family));
    } catch (error) {
        console.error("Family Search Index Error:", error);
        res.status(500).json({
            message: error.message
        });
    }
};

// ============================
// SEARCH FAMILY
// ============================
exports.searchFamilies = async (req, res) => {
    try {
        const keyword = (req.params.keyword || "").trim();
        if (!keyword) {
            return res.json([]);
        }

        const upperQuery = keyword.toUpperCase();
        const escapedForWord = upperQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const wordRegex = new RegExp(`\\b${escapedForWord}`);

        const directory = await getFamilySearchDirectory();
        const scoredMatches = [];

        for (const entry of directory) {
            const directMatch =
                entry.idUpper.includes(upperQuery) ||
                entry.oldNoUpper.includes(upperQuery) ||
                entry.headUpper.includes(upperQuery) ||
                entry.nicUpper.includes(upperQuery) ||
                entry.houseUpper.includes(upperQuery) ||
                entry.addressUpper.includes(upperQuery) ||
                entry.phoneUpper.includes(upperQuery);

            const matchedLabels = [];
            for (const m of entry.membersSearch) {
                if (
                    m.nameUpper.includes(upperQuery) ||
                    m.regUpper.includes(upperQuery) ||
                    m.nicUpper.includes(upperQuery)
                ) {
                    if (m.label && !matchedLabels.includes(m.label)) {
                        matchedLabels.push(m.label);
                    }
                }
            }

            if (!directMatch && matchedLabels.length === 0) {
                continue;
            }

            let score = 20;
            if (entry.idUpper === upperQuery || entry.oldNoUpper === upperQuery || entry.headUpper === upperQuery) {
                score = 100;
            } else if (entry.idUpper.startsWith(upperQuery) || entry.oldNoUpper.startsWith(upperQuery)) {
                score = 90;
            } else if (entry.headUpper.startsWith(upperQuery)) {
                score = 80;
            } else if (wordRegex.test(entry.headUpper)) {
                score = 70;
            } else if (entry.nicUpper === upperQuery || entry.phoneUpper === upperQuery || entry.houseUpper === upperQuery) {
                score = 65;
            } else if (entry.idUpper.includes(upperQuery) || entry.oldNoUpper.includes(upperQuery) || entry.headUpper.includes(upperQuery)) {
                score = 50;
            } else if (entry.nicUpper.includes(upperQuery) || entry.phoneUpper.includes(upperQuery) || entry.houseUpper.includes(upperQuery)) {
                score = 40;
            }

            const { members: _omitMembers, ...familyBase } = entry.family;
            scoredMatches.push({
                score,
                idUpper: entry.idUpper,
                item: {
                    ...familyBase,
                    matchedMember: matchedLabels.join(", ")
                }
            });
        }

        scoredMatches.sort((a, b) => {
            const scoreDiff = b.score - a.score;
            if (scoreDiff !== 0) return scoreDiff;
            return a.idUpper.localeCompare(b.idUpper, undefined, { numeric: true, sensitivity: "base" });
        });

        res.json(scoredMatches.slice(0, 30).map((m) => m.item));

    } catch (error) {
        console.error("Search Families Error:", error);
        res.status(500).json({
            message: error.message
        });
    }
};

// ============================
// UPDATE FAMILY
// ============================
exports.updateFamily = async (req, res) => {
    try {

        const updateData = { ...req.body };

        delete updateData._id;

        // ❗ protect QR fields
        delete updateData.qrId;
        delete updateData.qrCode;

        if (updateData.headMaritalStatus === "")
            delete updateData.headMaritalStatus;

        if (updateData.oldNumber !== undefined) {
            updateData.oldNumber = normalizeOldNumber(updateData.oldNumber);
        }

        if (updateData.headDateOfBirth !== undefined) {
            updateData.headDateOfBirth = updateData.headDateOfBirth ? new Date(updateData.headDateOfBirth) : null;
        }

        const existingFamily = await Family.findById(req.params.id).lean();
        if (!existingFamily) {
            return res.status(404).json({
                message: "Family not found"
            });
        }

        if (
            updateData.monthlyAmount !== undefined &&
            Number(updateData.monthlyAmount) !== Number(existingFamily.monthlyAmount) &&
            updateData.monthlyAmountEffectiveYear === undefined
        ) {
            updateData.previousMonthlyAmount = null;
            updateData.monthlyAmountEffectiveYear = null;
        }

        const family = await Family.findByIdAndUpdate(
            req.params.id,
            updateData,
            { new: true }
        );
        invalidateFamilySearchCache();
        invalidateTotalArrearsCache();

        const changes = computeChanges(existingFamily, updateData, FAMILY_FIELD_LABELS);
        const changeSummary = changes.length > 0
            ? changes.map(c => `${c.label}: ${c.from} → ${c.to}`).join(", ")
            : "No field values changed";

        await logActivity({
            req,
            action: "FAMILY_UPDATED",
            category: "FAMILY",
            targetFamily: family,
            message: `${req.user?.name || "Admin"} edited family ${family.familyId} (${family.headName}) — ${changeSummary}`,
            details: { changes }
        });

        res.json(family);

    } catch (error) {
        res.status(500).json({
            message: error.message
        });
    }
};

// ============================
// DELETE FAMILY
// ============================
exports.deleteFamily = async (req, res) => {
    try {

        const familyId = req.params.id;

        const family = await Family.findById(familyId);

        if (!family) {
            return res.status(404).json({
                message: "Family not found"
            });
        }

        await Member.deleteMany({ family: familyId });

        await Family.findByIdAndDelete(familyId);
        invalidateFamilySearchCache();
        invalidateTotalArrearsCache();

        await logActivity({
            req,
            action: "FAMILY_DELETED",
            category: "FAMILY",
            targetFamily: family,
            message: `${req.user?.name || "Admin"} deleted family ${family.familyId} (${family.headName})`,
            details: { familyId: family.familyId, headName: family.headName }
        });

        res.json({
            message: "Family deleted successfully"
        });

    } catch (error) {
        console.log(error);

        res.status(500).json({
            message: error.message
        });
    }
};

// ============================
// GET LAST FAMILY
// ============================
exports.getLastFamily = async (req, res) => {
    try {

        const lastFamily = await Family
            .findOne()
            .sort({ createdAt: -1 })
            .select("familyId oldNumber headName");

        res.json(lastFamily);

    } catch (error) {
        res.status(500).json({
            message: error.message
        });
    }
};