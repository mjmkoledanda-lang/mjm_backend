const Family = require("../models/Family");
const Member = require("../models/Member");
const QRCode = require("qrcode");
const { v4: uuidv4 } = require("uuid");
const { logActivity, computeChanges } = require("../utils/activityLogger");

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

        const family = await Family.findOne({
            familyId: req.params.id
        });

        if (!family) {
            return res.status(404).json({
                message: "Family not found"
            });
        }

        const members = await Member.find({
            family: family._id
        });


        // ✅ Generate QR if not already saved
        if (!family.qrCode) {

            const qrId = family.qrId || uuidv4();

            const qrData = `https://mjmk.lk/scan/${qrId}`;

            const qrImage = await QRCode.toDataURL(qrData);

            family.qrId = qrId;
            family.qrCode = qrImage;

            await family.save();
        }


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
        const families = await Family.find().sort({ familyId: 1 }).lean();
        const members = await Member.find().select("family gender name").lean();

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
// SEARCH FAMILY
// ============================
exports.searchFamilies = async (req, res) => {
    try {
        const keyword = (req.params.keyword || "").trim();
        if (!keyword) {
            return res.json([]);
        }

        const escapedKeyword = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const regex = new RegExp(escapedKeyword, "i");
        const searchSelect = "familyId oldNumber headTitle headName nic houseNumber address phone";

        // 1 & 2. Search Families (including oldNumber) and Members in parallel
        const [familiesDirect, matchingMembers] = await Promise.all([
            Family.find({
                $or: [
                    { familyId: regex },
                    { oldNumber: regex },
                    { headName: regex },
                    { nic: regex },
                    { houseNumber: regex },
                    { address: regex },
                    { phone: regex }
                ]
            })
                .select(searchSelect)
                .limit(30)
                .lean(),
            Member.find({
                $or: [
                    { name: regex },
                    { registerNumber: regex },
                    { nic: regex }
                ]
            })
                .select("family name registerNumber")
                .limit(40)
                .lean()
        ]);

        const memberByFamilyId = {};
        const memberFamilyIds = [];
        matchingMembers.forEach(m => {
            if (m.family) {
                const fId = m.family.toString();
                if (!memberByFamilyId[fId]) {
                    memberByFamilyId[fId] = [];
                    memberFamilyIds.push(m.family);
                }
                const label = m.name || m.registerNumber;
                if (label && !memberByFamilyId[fId].includes(label)) {
                    memberByFamilyId[fId].push(label);
                }
            }
        });

        // 3. Find families of matching members that weren't found directly
        const familiesFromMembers = memberFamilyIds.length > 0
            ? await Family.find({ _id: { $in: memberFamilyIds } }).select(searchSelect).limit(30).lean()
            : [];

        // 4. Merge all families into a map
        const familyMap = new Map();

        familiesDirect.forEach(f => {
            const id = f._id.toString();
            familyMap.set(id, {
                ...f,
                matchedMember: memberByFamilyId[id]?.join(", ") || ""
            });
        });

        familiesFromMembers.forEach(f => {
            const id = f._id.toString();
            if (familyMap.has(id)) {
                const existing = familyMap.get(id);
                if (!existing.matchedMember && memberByFamilyId[id]) {
                    existing.matchedMember = memberByFamilyId[id].join(", ");
                }
            } else {
                familyMap.set(id, {
                    ...f,
                    matchedMember: memberByFamilyId[id]?.join(", ") || ""
                });
            }
        });

        const allFamilies = Array.from(familyMap.values());

        // 5. Smart sort: best match on top
        const upperQuery = keyword.toUpperCase();
        const escapedForWord = upperQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const wordRegex = new RegExp(`\\b${escapedForWord}`);

        const getMatchScore = (f) => {
            const id = String(f.familyId || "").toUpperCase();
            const oldNo = String(f.oldNumber || "").toUpperCase();
            const head = String(f.headName || "").toUpperCase();
            const nic = String(f.nic || "").toUpperCase();
            const phone = String(f.phone || "").toUpperCase();
            const house = String(f.houseNumber || "").toUpperCase();

            if (id === upperQuery || oldNo === upperQuery || head === upperQuery) return 100;
            if (id.startsWith(upperQuery) || oldNo.startsWith(upperQuery)) return 90;
            if (head.startsWith(upperQuery)) return 80;
            if (wordRegex.test(head)) return 70;
            if (nic === upperQuery || phone === upperQuery || house === upperQuery) return 65;
            if (id.includes(upperQuery) || oldNo.includes(upperQuery) || head.includes(upperQuery)) return 50;
            if (nic.includes(upperQuery) || phone.includes(upperQuery) || house.includes(upperQuery)) return 40;
            return 20;
        };

        allFamilies.sort((a, b) => {
            const scoreDiff = getMatchScore(b) - getMatchScore(a);
            if (scoreDiff !== 0) return scoreDiff;

            const idA = String(a.familyId || "").toUpperCase();
            const idB = String(b.familyId || "").toUpperCase();
            return idA.localeCompare(idB, undefined, { numeric: true, sensitivity: "base" });
        });

        res.json(allFamilies.slice(0, 30));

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

        const family = await Family.findByIdAndUpdate(
            req.params.id,
            updateData,
            { new: true }
        );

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