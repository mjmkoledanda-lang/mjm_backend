const mongoose = require("mongoose");
const Counter = require("../models/Counter");
const MedicalPatient = require("../models/MedicalPatient");
const MedicalFundTransaction = require("../models/MedicalFundTransaction");
const MedicalFundSettings = require("../models/MedicalFundSettings");
const MedicalFundAuditLog = require("../models/MedicalFundAuditLog");
const {
    hasMedicalPermission,
    resolvePermissionsForRole,
} = require("../middleware/medicalFundPermissionMiddleware");
const {
    toCents,
    fromCents,
    createHttpError,
    escapeRegex,
    formatColomboDateKey,
    parseTransactionDate,
    colomboDayBoundary,
    getColomboDateRange,
    summarizeTransactions,
    buildChronologicalCashbookEntries,
    formatTransactionTypeLabel,
    normalizeSortOrder,
    validatePositiveAmount,
    validateNonNegativeAmount,
    computeChanges,
} = require("./medicalFundHelpers");

let mutationQueue = Promise.resolve();

function enqueueMutation(fn) {
    const run = mutationQueue.then(fn, fn);
    mutationQueue = run.catch(() => {});
    return run;
}

function isUnsupportedTransactionError(err) {
    const msg = String(err?.message || "");
    return (
        err?.code === 20 ||
        err?.codeName === "IllegalOperation" ||
        msg.includes("Transaction numbers are only allowed on a replica set") ||
        msg.includes("Sessions are not supported")
    );
}

async function runWithLockAndSession(workFn) {
    return enqueueMutation(async () => {
        const canUseSession =
            mongoose.connection &&
            mongoose.connection.readyState === 1 &&
            typeof mongoose.startSession === "function";

        if (!canUseSession) {
            return workFn(null);
        }

        const session = await mongoose.startSession();
        try {
            session.startTransaction();
            const result = await workFn(session);
            await session.commitTransaction();
            return result;
        } catch (err) {
            try {
                if (session.inTransaction()) {
                    await session.abortTransaction();
                }
            } catch {
                // ignore abort errors
            }
            if (isUnsupportedTransactionError(err)) {
                return workFn(null);
            }
            throw err;
        } finally {
            try {
                await session.endSession();
            } catch {
                // ignore session close errors
            }
        }
    });
}

async function createDoc(Model, data, session) {
    if (session) {
        const [created] = await Model.create([data], { session });
        return created;
    }
    return Model.create(data);
}

async function saveDoc(doc, session) {
    if (session && typeof doc.save === "function") {
        return doc.save({ session });
    }
    if (typeof doc.save === "function") {
        return doc.save();
    }
    return doc;
}

function applySession(query, session) {
    if (session && query && typeof query.session === "function") {
        return query.session(session);
    }
    return query;
}

async function getNextFormattedId(prefix, counterKey, session = null) {
    const options = {
        new: true,
        upsert: true,
        setDefaultsOnInsert: true,
        ...(session ? { session } : {}),
    };
    const counter = await Counter.findOneAndUpdate(
        { _id: counterKey },
        { $inc: { sequence: 1 } },
        options
    );
    const seq = counter?.sequence || 1;
    return `${prefix}-${String(seq).padStart(5, "0")}`;
}

async function getOrCreateSettings(session = null) {
    let settings = await applySession(
        MedicalFundSettings.findOne({ settingsKey: "default" }),
        session
    );

    if (!settings) {
        settings = await createDoc(
            MedicalFundSettings,
            { settingsKey: "default" },
            session
        );
    }
    return settings;
}

async function fetchAllTransactionsChronological(session = null) {
    const query = applySession(MedicalFundTransaction.find({}), session);
    const list =
        query && typeof query.lean === "function"
            ? await query.lean()
            : await query;
    return Array.isArray(list) ? list : [];
}

async function computeAuthoritativeSummary(session = null) {
    const allTransactions = await fetchAllTransactionsChronological(session);
    const summary = summarizeTransactions(allTransactions);
    return { summary, allTransactions };
}

async function recordAuditLog(
    {
        action,
        entityType,
        entityId = "",
        transactionRef = null,
        patientRef = null,
        amount = null,
        balanceBefore = null,
        balanceAfter = null,
        changes = [],
        reason = "",
        message,
        metadata = {},
        user = null,
        ipAddress = "",
    },
    session = null
) {
    return createDoc(
        MedicalFundAuditLog,
        {
            action,
            entityType,
            entityId,
            transactionRef,
            patientRef,
            amount,
            balanceBefore,
            balanceAfter,
            changes,
            reason,
            message,
            metadata,
            performedBy: user?._id || null,
            performedByName: user?.name || "System",
            performedByEmail: user?.email || "",
            performedByRole: user?.role || "",
            ipAddress: ipAddress || "",
        },
        session
    );
}

async function findPatientByIdOrCode(idOrCode, session = null) {
    const raw = String(idOrCode || "").trim();
    if (!raw) return null;

    if (mongoose.Types.ObjectId.isValid(raw)) {
        const byId = await applySession(MedicalPatient.findById(raw), session);
        if (byId) return byId;
    }

    return applySession(
        MedicalPatient.findOne({ patientId: raw.toUpperCase() }),
        session
    );
}

async function findTransactionByIdOrCode(idOrCode, session = null) {
    const raw = String(idOrCode || "").trim();
    if (!raw) return null;

    if (mongoose.Types.ObjectId.isValid(raw)) {
        const byId = await applySession(
            MedicalFundTransaction.findById(raw),
            session
        );
        if (byId) return byId;
    }

    return applySession(
        MedicalFundTransaction.findOne({ transactionId: raw.toUpperCase() }),
        session
    );
}

async function assertNoDuplicateIdempotency(idempotencyKey, session = null) {
    const key = String(idempotencyKey || "").trim();
    if (!key) return null;

    const existing = await applySession(
        MedicalFundTransaction.findOne({ idempotencyKey: key }),
        session
    );
    if (existing) {
        throw createHttpError(
            409,
            `Duplicate transaction blocked (reference: ${existing.transactionId})`,
            "DUPLICATE_TRANSACTION",
            { existingTransaction: existing }
        );
    }
    return key;
}

async function syncPatientAssistanceStats(patientId, session = null) {
    if (!patientId) return null;
    const patient = await applySession(
        MedicalPatient.findById(patientId),
        session
    );
    if (!patient) return null;

    const query = applySession(
        MedicalFundTransaction.find({
            patient: patient._id,
            transactionType: "PATIENT_EXPENSE",
            isReversed: { $ne: true },
        }),
        session
    );
    const txs =
        query && typeof query.lean === "function"
            ? await query.lean()
            : await query;

    let totalCents = 0;
    let lastDate = null;
    for (const tx of txs || []) {
        totalCents += toCents(tx.amount) || 0;
        const d = new Date(tx.transactionDate);
        if (!Number.isNaN(d.getTime()) && (!lastDate || d > lastDate)) {
            lastDate = d;
        }
    }

    patient.totalAssistanceReceived = fromCents(totalCents);
    patient.assistanceCount = (txs || []).length;
    patient.lastAssistanceDate = lastDate;
    await saveDoc(patient, session);
    return patient;
}

async function validateSufficientFundsOrOverdraft({
    requiredDeductionCents,
    availableBalance,
    allowOverdraft,
    overdraftReason,
    user,
    settings,
    attemptedAction,
    entityType,
    entityId,
    ipAddress,
}) {
    const availableCents = toCents(availableBalance);
    const resultingCents = availableCents - requiredDeductionCents;

    if (resultingCents >= 0) {
        return {
            overdraftTriggered: false,
            balanceBefore: fromCents(availableCents),
            balanceAfter: fromCents(resultingCents),
        };
    }

    const shortfall = fromCents(Math.abs(resultingCents));
    const requestedAmount = fromCents(requiredDeductionCents);

    if (!allowOverdraft) {
        // Log rejected insufficient-balance attempt outside any aborted transaction
        try {
            await recordAuditLog({
                action: attemptedAction,
                entityType,
                entityId,
                amount: requestedAmount,
                balanceBefore: fromCents(availableCents),
                balanceAfter: fromCents(availableCents),
                message: `${user?.name || "Admin"} attempted ${entityType.toLowerCase()} deduction of Rs. ${requestedAmount.toLocaleString()} exceeding available Medical Fund balance of Rs. ${fromCents(availableCents).toLocaleString()} (Rejected)`,
                metadata: { shortfall, rejected: true },
                user,
                ipAddress,
            });
        } catch {
            // Do not mask validation error if audit log write fails
        }

        throw createHttpError(
            400,
            `Insufficient Medical Fund balance. Available balance is Rs. ${fromCents(availableCents).toLocaleString("en-LK", { minimumFractionDigits: 2 })}, shortfall of Rs. ${shortfall.toLocaleString("en-LK", { minimumFractionDigits: 2 })}.`,
            "INSUFFICIENT_BALANCE",
            {
                availableBalance: fromCents(availableCents),
                requestedAmount,
                shortfall,
            }
        );
    }

    if (!hasMedicalPermission(user, "APPROVE_OVERDRAFT_AND_ADJUSTMENT", settings)) {
        throw createHttpError(
            403,
            "Overdraft approval requires an explicitly authorized senior administrator (Superadmin / Ultrasuperadmin).",
            "OVERDRAFT_UNAUTHORIZED"
        );
    }

    const cleanReason = String(overdraftReason || "").trim();
    if (cleanReason.length < 5) {
        throw createHttpError(
            400,
            "An explicit written justification (minimum 5 characters) is required to authorize a Medical Fund overdraft."
        );
    }

    return {
        overdraftTriggered: true,
        overdraftReason: cleanReason,
        balanceBefore: fromCents(availableCents),
        balanceAfter: fromCents(resultingCents),
    };
}

// =====================================================
// SETTINGS & OPENING BALANCE
// =====================================================

async function getMedicalFundSettingsOverview(user = null) {
    const settings = await getOrCreateSettings();
    const { summary, allTransactions } = await computeAuthoritativeSummary();
    const plainSettings =
        typeof settings.toObject === "function" ? settings.toObject() : { ...settings };

    plainSettings.currentBalance = summary.currentBalance;
    plainSettings.hasTransactions = allTransactions.length > 0;
    plainSettings.transactionCount = allTransactions.length;

    return {
        settings: plainSettings,
        summary,
        permissions: user ? resolvePermissionsForRole(user.role, plainSettings) : [],
    };
}

async function setInitialOpeningBalance(payload = {}, user, meta = {}) {
    const amount = validateNonNegativeAmount(payload.amount, "Opening balance");
    const openingDate = parseTransactionDate(payload.date);
    if (!openingDate) {
        throw createHttpError(400, "Valid opening balance date is required");
    }
    const notes = String(payload.notes || "").trim();

    return runWithLockAndSession(async (session) => {
        const key = await assertNoDuplicateIdempotency(payload.idempotencyKey, session);
        const settings = await getOrCreateSettings(session);
        const existingTxCount = await applySession(
            MedicalFundTransaction.countDocuments({}),
            session
        );

        if (settings.openingBalanceSet || existingTxCount > 0) {
            throw createHttpError(
                409,
                "Initial Opening Balance is locked because Medical Fund transactions already exist. Use an audited Fund Adjustment transaction for corrections.",
                "OPENING_BALANCE_LOCKED"
            );
        }

        const transactionId = await getNextFormattedId(
            "MF-OB",
            "MEDICAL_TX_OPENING_BALANCE",
            session
        );

        const tx = await createDoc(
            MedicalFundTransaction,
            {
                transactionId,
                transactionType: "OPENING_BALANCE",
                direction: "CREDIT",
                transactionDate: openingDate,
                amount,
                description: "Initial Medical Fund Opening Balance",
                reason: notes || "Initial Medical Fund Opening Balance",
                category: "Opening Balance",
                paymentMethod: payload.paymentMethod || "Cash",
                referenceNumber: String(payload.referenceNumber || "").trim(),
                notes,
                ...(key ? { idempotencyKey: key } : {}),
                createdBy: user?._id || null,
                createdByName: user?.name || "System",
                createdByRole: user?.role || "",
            },
            session
        );

        settings.openingBalance = amount;
        settings.openingBalanceSet = true;
        settings.openingBalanceDate = openingDate;
        settings.openingBalanceNotes = notes;
        settings.openingBalanceSetBy = user?._id || null;
        settings.openingBalanceSetByName = user?.name || "System";
        settings.openingBalanceSetAt = new Date();
        settings.currentBalance = amount;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        await recordAuditLog(
            {
                action: "OPENING_BALANCE_SET",
                entityType: "SETTINGS",
                entityId: transactionId,
                transactionRef: tx._id,
                amount,
                balanceBefore: 0,
                balanceAfter: amount,
                reason: notes || "Initial opening balance configured",
                message: `${user?.name || "Admin"} set initial Medical Fund Opening Balance to Rs. ${amount.toLocaleString()} (${transactionId})`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return { transaction: tx, settings };
    });
}

async function createFundAdjustment(payload = {}, user, meta = {}) {
    const amount = validatePositiveAmount(payload.amount, "Adjustment amount");
    const direction = String(payload.direction || "").toUpperCase();
    if (!["CREDIT", "DEBIT"].includes(direction)) {
        throw createHttpError(400, "Adjustment direction must be CREDIT or DEBIT");
    }
    const reason = String(payload.reason || "").trim();
    if (reason.length < 3) {
        throw createHttpError(400, "Adjustment reason is required");
    }
    const txDate = parseTransactionDate(payload.date);
    if (!txDate) {
        throw createHttpError(400, "Valid adjustment date is required");
    }

    return runWithLockAndSession(async (session) => {
        const key = await assertNoDuplicateIdempotency(payload.idempotencyKey, session);
        const settings = await getOrCreateSettings(session);
        const { summary } = await computeAuthoritativeSummary(session);
        const balanceBefore = summary.currentBalance;

        let overdraftMeta = null;
        let balanceAfter;

        if (direction === "DEBIT") {
            const check = await validateSufficientFundsOrOverdraft({
                requiredDeductionCents: toCents(amount),
                availableBalance: balanceBefore,
                allowOverdraft: Boolean(payload.allowOverdraft),
                overdraftReason: payload.overdraftReason || reason,
                user,
                settings,
                attemptedAction: "ADJUSTMENT_REJECTED_INSUFFICIENT_BALANCE",
                entityType: "TRANSACTION",
                entityId: "ADJUSTMENT",
                ipAddress: meta.ipAddress,
            });
            balanceAfter = check.balanceAfter;
            if (check.overdraftTriggered) {
                overdraftMeta = {
                    approvedBy: user?._id || null,
                    approvedByName: user?.name || "Admin",
                    reason: check.overdraftReason,
                    approvedAt: new Date(),
                    balanceBefore: check.balanceBefore,
                    balanceAfter: check.balanceAfter,
                };
            }
        } else {
            balanceAfter = fromCents(toCents(balanceBefore) + toCents(amount));
        }

        const transactionId = await getNextFormattedId(
            "MF-ADJ",
            "MEDICAL_TX_ADJUSTMENT",
            session
        );

        const tx = await createDoc(
            MedicalFundTransaction,
            {
                transactionId,
                transactionType: "ADJUSTMENT",
                direction,
                transactionDate: txDate,
                amount,
                description:
                    String(payload.description || "").trim() ||
                    `Fund Adjustment (${direction === "CREDIT" ? "Addition" : "Deduction"}): ${reason}`,
                reason,
                authorizedBy: String(payload.authorizedBy || user?.name || "").trim(),
                category: String(payload.category || "Balance Adjustment").trim(),
                paymentMethod: payload.paymentMethod || "Other",
                referenceNumber: String(payload.referenceNumber || "").trim(),
                notes: String(payload.notes || "").trim(),
                overdraftApproved: Boolean(overdraftMeta),
                overdraftApproval: overdraftMeta,
                ...(key ? { idempotencyKey: key } : {}),
                createdBy: user?._id || null,
                createdByName: user?.name || "System",
                createdByRole: user?.role || "",
            },
            session
        );

        settings.currentBalance = balanceAfter;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        await recordAuditLog(
            {
                action: "ADJUSTMENT_CREATED",
                entityType: "TRANSACTION",
                entityId: transactionId,
                transactionRef: tx._id,
                amount,
                balanceBefore,
                balanceAfter,
                reason,
                message: `${user?.name || "Admin"} recorded audited ${direction} adjustment ${transactionId} for Rs. ${amount.toLocaleString()} (${reason})`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return { transaction: tx, currentBalance: balanceAfter };
    });
}

async function updateMedicalFundSettings(payload = {}, user, meta = {}) {
    return runWithLockAndSession(async (session) => {
        const settings = await getOrCreateSettings(session);
        const before = {
            incomeCategories: [...(settings.incomeCategories || [])],
            deductionCategories: [...(settings.deductionCategories || [])],
            expenseReasons: [...(settings.expenseReasons || [])],
        };

        const sanitizeList = (arr) =>
            Array.from(
                new Set(
                    (arr || [])
                        .map((item) => String(item || "").trim())
                        .filter(Boolean)
                )
            );

        if (Array.isArray(payload.incomeCategories)) {
            const clean = sanitizeList(payload.incomeCategories);
            if (clean.length === 0) {
                throw createHttpError(400, "At least one income category is required");
            }
            settings.incomeCategories = clean;
        }
        if (Array.isArray(payload.deductionCategories)) {
            const clean = sanitizeList(payload.deductionCategories);
            if (clean.length === 0) {
                throw createHttpError(400, "At least one deduction category is required");
            }
            settings.deductionCategories = clean;
        }
        if (Array.isArray(payload.expenseReasons)) {
            const clean = sanitizeList(payload.expenseReasons);
            if (clean.length === 0) {
                throw createHttpError(400, "At least one expense reason is required");
            }
            settings.expenseReasons = clean;
        }
        if (Array.isArray(payload.paymentMethods)) {
            const clean = sanitizeList(payload.paymentMethods);
            if (clean.length > 0) {
                settings.paymentMethods = clean;
            }
        }
        if (payload.rolePermissions && typeof payload.rolePermissions === "object") {
            const nextPerms = { ...(settings.rolePermissions || {}) };
            for (const roleKey of ["admin", "cashier"]) {
                if (Array.isArray(payload.rolePermissions[roleKey])) {
                    nextPerms[roleKey] = sanitizeList(payload.rolePermissions[roleKey]);
                }
            }
            settings.rolePermissions = nextPerms;
        }

        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        await recordAuditLog(
            {
                action: "SETTINGS_UPDATED",
                entityType: "SETTINGS",
                entityId: "default",
                message: `${user?.name || "Admin"} updated Medical Fund settings & categories`,
                metadata: { before },
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return settings;
    });
}

// =====================================================
// PATIENT MANAGEMENT
// =====================================================

async function createPatient(payload = {}, user, meta = {}) {
    const fullName = String(payload.fullName || "").trim();
    const age = Number(payload.age);
    const contactNumber = String(payload.contactNumber || "").trim();
    const disease = String(payload.disease || "").trim();

    if (!fullName) throw createHttpError(400, "Patient full name is required");
    if (!Number.isFinite(age) || age < 0 || age > 150) {
        throw createHttpError(400, "Valid patient age (0-150) is required");
    }
    if (!contactNumber) throw createHttpError(400, "Contact number is required");
    if (!disease) throw createHttpError(400, "Disease / medical condition is required");

    const regDate = parseTransactionDate(payload.registrationDate);
    if (!regDate) throw createHttpError(400, "Valid registration date is required");

    const status = payload.status === "Inactive" ? "Inactive" : "Active";

    return runWithLockAndSession(async (session) => {
        const patientId = await getNextFormattedId("PAT", "MEDICAL_PATIENT", session);

        const patient = await createDoc(
            MedicalPatient,
            {
                patientId,
                fullName,
                age,
                contactNumber,
                disease,
                address: String(payload.address || "").trim(),
                registrationDate: regDate,
                notes: String(payload.notes || "").trim(),
                status,
                createdBy: user?._id || null,
                createdByName: user?.name || "System",
                updatedBy: user?._id || null,
                updatedByName: user?.name || "System",
            },
            session
        );

        await recordAuditLog(
            {
                action: "PATIENT_CREATED",
                entityType: "PATIENT",
                entityId: patientId,
                patientRef: patient._id,
                message: `${user?.name || "Admin"} registered patient ${fullName} (${patientId}) for ${disease}`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return patient;
    });
}

async function updatePatient(idOrCode, payload = {}, user, meta = {}) {
    return runWithLockAndSession(async (session) => {
        const patient = await findPatientByIdOrCode(idOrCode, session);
        if (!patient) {
            throw createHttpError(404, "Medical patient not found");
        }

        const oldSnapshot =
            typeof patient.toObject === "function" ? patient.toObject() : { ...patient };

        const updatable = {};
        if (payload.fullName !== undefined) {
            const name = String(payload.fullName).trim();
            if (!name) throw createHttpError(400, "Patient full name cannot be empty");
            updatable.fullName = name;
        }
        if (payload.age !== undefined) {
            const age = Number(payload.age);
            if (!Number.isFinite(age) || age < 0 || age > 150) {
                throw createHttpError(400, "Valid patient age (0-150) is required");
            }
            updatable.age = age;
        }
        if (payload.contactNumber !== undefined) {
            const contact = String(payload.contactNumber).trim();
            if (!contact) throw createHttpError(400, "Contact number cannot be empty");
            updatable.contactNumber = contact;
        }
        if (payload.disease !== undefined) {
            const disease = String(payload.disease).trim();
            if (!disease) throw createHttpError(400, "Disease / medical condition cannot be empty");
            updatable.disease = disease;
        }
        if (payload.address !== undefined) {
            updatable.address = String(payload.address || "").trim();
        }
        if (payload.notes !== undefined) {
            updatable.notes = String(payload.notes || "").trim();
        }
        if (payload.registrationDate !== undefined) {
            const regDate = parseTransactionDate(payload.registrationDate, false);
            if (!regDate) throw createHttpError(400, "Valid registration date is required");
            updatable.registrationDate = regDate;
        }
        if (payload.status !== undefined) {
            if (!["Active", "Inactive"].includes(payload.status)) {
                throw createHttpError(400, "Status must be Active or Inactive");
            }
            updatable.status = payload.status;
        }

        const changes = computeChanges(oldSnapshot, updatable, {
            fullName: "Full Name",
            age: "Age",
            contactNumber: "Contact Number",
            disease: "Disease / Condition",
            address: "Address",
            notes: "Additional Notes",
            registrationDate: "Registration Date",
            status: "Status",
        });

        Object.assign(patient, updatable, {
            updatedBy: user?._id || null,
            updatedByName: user?.name || "System",
        });
        await saveDoc(patient, session);

        if (changes.length > 0) {
            await recordAuditLog(
                {
                    action: "PATIENT_UPDATED",
                    entityType: "PATIENT",
                    entityId: patient.patientId,
                    patientRef: patient._id,
                    changes,
                    message: `${user?.name || "Admin"} updated patient ${patient.fullName} (${patient.patientId})`,
                    user,
                    ipAddress: meta.ipAddress,
                },
                session
            );
        }

        return patient;
    });
}

async function listPatients(query = {}) {
    const filter = {};
    if (query.status && ["Active", "Inactive"].includes(query.status)) {
        filter.status = query.status;
    }
    if (query.disease && String(query.disease).trim()) {
        filter.disease = {
            $regex: escapeRegex(String(query.disease).trim()),
            $options: "i",
        };
    }
    if (query.search && String(query.search).trim()) {
        const regex = new RegExp(escapeRegex(String(query.search).trim()), "i");
        filter.$or = [
            { fullName: regex },
            { patientId: regex },
            { contactNumber: regex },
            { disease: regex },
        ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 25));
    const skip = (page - 1) * limit;

    const allowedSortFields = new Set([
        "createdAt",
        "registrationDate",
        "fullName",
        "patientId",
        "totalAssistanceReceived",
        "age",
    ]);
    const sortField = allowedSortFields.has(query.sortBy)
        ? query.sortBy
        : "createdAt";
    const sortOrder = normalizeSortOrder(query.sortOrder || "desc");

    const [patients, total, activeCount, assistedCount] = await Promise.all([
        MedicalPatient.find(filter)
            .sort({ [sortField]: sortOrder, _id: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        MedicalPatient.countDocuments(filter),
        MedicalPatient.countDocuments({ status: "Active" }),
        MedicalPatient.countDocuments({ assistanceCount: { $gt: 0 } }),
    ]);

    return {
        patients,
        pagination: {
            page,
            limit,
            total,
            totalPages: Math.max(1, Math.ceil(total / limit)),
        },
        stats: {
            totalMatching: total,
            activePatients: activeCount,
            patientsAssisted: assistedCount,
        },
    };
}

async function getPatientProfile(idOrCode) {
    const patient = await findPatientByIdOrCode(idOrCode);
    if (!patient) {
        throw createHttpError(404, "Medical patient not found");
    }

    const [transactions, auditLogs] = await Promise.all([
        MedicalFundTransaction.find({ patient: patient._id })
            .sort({ transactionDate: -1, createdAt: -1 })
            .lean(),
        MedicalFundAuditLog.find({ patientRef: patient._id })
            .sort({ createdAt: -1 })
            .limit(50)
            .lean(),
    ]);

    const activeExpenses = transactions.filter(
        (tx) => tx.transactionType === "PATIENT_EXPENSE" && !tx.isReversed
    );
    const totalReceivedCents = activeExpenses.reduce(
        (sum, tx) => sum + (toCents(tx.amount) || 0),
        0
    );

    const plainPatient =
        typeof patient.toObject === "function" ? patient.toObject() : { ...patient };

    return {
        patient: {
            ...plainPatient,
            totalAssistanceReceived: fromCents(totalReceivedCents),
            assistanceCount: activeExpenses.length,
        },
        transactions,
        auditLogs,
    };
}

// =====================================================
// MEDICAL FUND INCOME
// =====================================================

async function createIncome(payload = {}, user, meta = {}) {
    const amount = validatePositiveAmount(payload.amount, "Income amount");
    const txDate = parseTransactionDate(payload.date);
    if (!txDate) throw createHttpError(400, "Valid income date is required");

    const category = String(payload.category || "").trim();
    const description = String(payload.description || "").trim();
    const donorName = String(payload.donorName || "").trim();
    const donorContact = String(payload.donorContact || "").trim();
    const paymentMethod = String(payload.paymentMethod || "Cash").trim();

    if (!category) throw createHttpError(400, "Income category is required");
    if (!description) throw createHttpError(400, "Income description is required");
    if (!donorName) throw createHttpError(400, "Donor / received from name is required");

    return runWithLockAndSession(async (session) => {
        const key = await assertNoDuplicateIdempotency(payload.idempotencyKey, session);
        const settings = await getOrCreateSettings(session);
        const { summary } = await computeAuthoritativeSummary(session);
        const balanceBefore = summary.currentBalance;
        const balanceAfter = fromCents(toCents(balanceBefore) + toCents(amount));

        const transactionId = await getNextFormattedId(
            "MF-INC",
            "MEDICAL_TX_INCOME",
            session
        );

        const tx = await createDoc(
            MedicalFundTransaction,
            {
                transactionId,
                transactionType: "INCOME",
                direction: "CREDIT",
                transactionDate: txDate,
                amount,
                description,
                category,
                donor: {
                    name: donorName,
                    contactNumber: donorContact,
                },
                paymentMethod,
                referenceNumber: String(payload.referenceNumber || "").trim(),
                notes: String(payload.notes || "").trim(),
                ...(key ? { idempotencyKey: key } : {}),
                createdBy: user?._id || null,
                createdByName: user?.name || "System",
                createdByRole: user?.role || "",
                updatedBy: user?._id || null,
                updatedByName: user?.name || "System",
                updatedByRole: user?.role || "",
            },
            session
        );

        settings.currentBalance = balanceAfter;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        await recordAuditLog(
            {
                action: "INCOME_CREATED",
                entityType: "TRANSACTION",
                entityId: transactionId,
                transactionRef: tx._id,
                amount,
                balanceBefore,
                balanceAfter,
                message: `${user?.name || "Admin"} recorded Medical Fund income ${transactionId} of Rs. ${amount.toLocaleString()} from ${donorName}`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return { transaction: tx, currentBalance: balanceAfter };
    });
}

async function updateIncome(idOrCode, payload = {}, user, meta = {}) {
    const editReason = String(payload.editReason || payload.reason || "").trim();
    if (!editReason) {
        throw createHttpError(400, "Edit reason is required for financial audit trail");
    }

    return runWithLockAndSession(async (session) => {
        const tx = await findTransactionByIdOrCode(idOrCode, session);
        if (!tx || tx.transactionType !== "INCOME") {
            throw createHttpError(404, "Medical Fund income record not found");
        }
        if (tx.isReversed) {
            throw createHttpError(409, "Cannot edit a reversed transaction");
        }

        const settings = await getOrCreateSettings(session);
        const { summary } = await computeAuthoritativeSummary(session);
        const balanceBefore = summary.currentBalance;

        const oldPlain = {
            transactionDate: tx.transactionDate,
            category: tx.category,
            description: tx.description,
            donorName: tx.donor?.name || "",
            donorContact: tx.donor?.contactNumber || "",
            amount: tx.amount,
            paymentMethod: tx.paymentMethod,
            referenceNumber: tx.referenceNumber,
            notes: tx.notes,
        };

        const newAmount =
            payload.amount !== undefined
                ? validatePositiveAmount(payload.amount, "Income amount")
                : tx.amount;

        const deltaCents = toCents(newAmount) - toCents(tx.amount);
        let balanceAfter = fromCents(toCents(balanceBefore) + deltaCents);

        if (deltaCents < 0 && toCents(balanceBefore) + deltaCents < 0) {
            const check = await validateSufficientFundsOrOverdraft({
                requiredDeductionCents: Math.abs(deltaCents),
                availableBalance: balanceBefore,
                allowOverdraft: Boolean(payload.allowOverdraft),
                overdraftReason: payload.overdraftReason,
                user,
                settings,
                attemptedAction: "INCOME_EDIT_REJECTED_INSUFFICIENT_BALANCE",
                entityType: "TRANSACTION",
                entityId: tx.transactionId,
                ipAddress: meta.ipAddress,
            });
            balanceAfter = check.balanceAfter;
        }

        if (payload.date !== undefined) {
            const d = parseTransactionDate(payload.date, false);
            if (!d) throw createHttpError(400, "Valid income date is required");
            tx.transactionDate = d;
        }
        if (payload.category !== undefined) {
            const c = String(payload.category).trim();
            if (!c) throw createHttpError(400, "Income category is required");
            tx.category = c;
        }
        if (payload.description !== undefined) {
            const desc = String(payload.description).trim();
            if (!desc) throw createHttpError(400, "Income description is required");
            tx.description = desc;
        }
        if (payload.donorName !== undefined || payload.donorContact !== undefined) {
            const name =
                payload.donorName !== undefined
                    ? String(payload.donorName).trim()
                    : tx.donor?.name || "";
            if (!name) throw createHttpError(400, "Donor name is required");
            tx.donor = {
                name,
                contactNumber:
                    payload.donorContact !== undefined
                        ? String(payload.donorContact || "").trim()
                        : tx.donor?.contactNumber || "",
            };
        }
        if (payload.paymentMethod !== undefined) tx.paymentMethod = payload.paymentMethod;
        if (payload.referenceNumber !== undefined) {
            tx.referenceNumber = String(payload.referenceNumber || "").trim();
        }
        if (payload.notes !== undefined) {
            tx.notes = String(payload.notes || "").trim();
        }

        tx.amount = newAmount;
        tx.editCount = (tx.editCount || 0) + 1;
        tx.updatedBy = user?._id || null;
        tx.updatedByName = user?.name || "System";
        tx.updatedByRole = user?.role || "";
        await saveDoc(tx, session);

        const newPlain = {
            transactionDate: tx.transactionDate,
            category: tx.category,
            description: tx.description,
            donorName: tx.donor?.name || "",
            donorContact: tx.donor?.contactNumber || "",
            amount: tx.amount,
            paymentMethod: tx.paymentMethod,
            referenceNumber: tx.referenceNumber,
            notes: tx.notes,
        };

        const changes = computeChanges(oldPlain, newPlain, {
            transactionDate: "Date",
            category: "Category",
            description: "Description",
            donorName: "Donor Name",
            donorContact: "Donor Contact",
            amount: "Amount (LKR)",
            paymentMethod: "Payment Method",
            referenceNumber: "Reference Number",
            notes: "Notes",
        });

        settings.currentBalance = balanceAfter;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        await recordAuditLog(
            {
                action: "INCOME_UPDATED",
                entityType: "TRANSACTION",
                entityId: tx.transactionId,
                transactionRef: tx._id,
                amount: tx.amount,
                balanceBefore,
                balanceAfter,
                changes,
                reason: editReason,
                message: `${user?.name || "Admin"} edited income ${tx.transactionId} (${editReason})`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return { transaction: tx, currentBalance: balanceAfter };
    });
}

async function listIncome(query = {}) {
    const filter = { transactionType: "INCOME" };
    const { start, end } = getColomboDateRange(
        query.dateFilter || (query.startDate || query.endDate ? "custom" : "all"),
        query.startDate,
        query.endDate
    );
    if (start || end) {
        filter.transactionDate = {};
        if (start) filter.transactionDate.$gte = start;
        if (end) filter.transactionDate.$lte = end;
    }
    if (query.category && String(query.category).trim()) {
        filter.category = String(query.category).trim();
    }
    if (query.donor && String(query.donor).trim()) {
        filter["donor.name"] = {
            $regex: escapeRegex(String(query.donor).trim()),
            $options: "i",
        };
    }
    if (query.minAmount || query.maxAmount) {
        filter.amount = {};
        if (query.minAmount !== undefined && query.minAmount !== "") {
            filter.amount.$gte = Number(query.minAmount);
        }
        if (query.maxAmount !== undefined && query.maxAmount !== "") {
            filter.amount.$lte = Number(query.maxAmount);
        }
    }
    if (query.search && String(query.search).trim()) {
        const regex = new RegExp(escapeRegex(String(query.search).trim()), "i");
        filter.$or = [
            { transactionId: regex },
            { description: regex },
            { category: regex },
            { "donor.name": regex },
            { referenceNumber: regex },
        ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 25));
    const skip = (page - 1) * limit;

    const [items, total, matchingAll, { summary }] = await Promise.all([
        MedicalFundTransaction.find(filter)
            .sort({ transactionDate: -1, createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        MedicalFundTransaction.countDocuments(filter),
        MedicalFundTransaction.find(filter).select("amount isReversed").lean(),
        computeAuthoritativeSummary(),
    ]);

    const filteredTotal = fromCents(
        matchingAll.reduce((acc, item) => acc + (toCents(item.amount) || 0), 0)
    );

    return {
        items,
        pagination: {
            page,
            limit,
            total,
            totalPages: Math.max(1, Math.ceil(total / limit)),
        },
        filteredTotal,
        currentBalance: summary.currentBalance,
        allTimeIncome: summary.totalIncome,
    };
}

// =====================================================
// PATIENT MEDICAL EXPENSES
// =====================================================

async function createPatientExpense(payload = {}, user, meta = {}) {
    const amount = validatePositiveAmount(payload.amount, "Expense amount");
    const txDate = parseTransactionDate(payload.date);
    if (!txDate) throw createHttpError(400, "Valid expense date is required");

    const reason = String(payload.reason || "").trim();
    const description =
        String(payload.description || "").trim() || reason;
    const paymentMethod = String(payload.paymentMethod || "Cash").trim();

    if (!payload.patientId) {
        throw createHttpError(400, "Registered patient selection is required");
    }
    if (!reason) {
        throw createHttpError(400, "Reason for assistance is required");
    }

    return runWithLockAndSession(async (session) => {
        const key = await assertNoDuplicateIdempotency(payload.idempotencyKey, session);
        const patient = await findPatientByIdOrCode(payload.patientId, session);
        if (!patient) {
            throw createHttpError(404, "Selected medical patient was not found");
        }
        if (patient.status === "Inactive") {
            throw createHttpError(
                400,
                `Patient ${patient.fullName} (${patient.patientId}) is Inactive. Activate the patient profile before issuing assistance.`
            );
        }

        const settings = await getOrCreateSettings(session);
        const { summary } = await computeAuthoritativeSummary(session);
        const availableBalance = summary.currentBalance;

        const balanceCheck = await validateSufficientFundsOrOverdraft({
            requiredDeductionCents: toCents(amount),
            availableBalance,
            allowOverdraft: Boolean(payload.allowOverdraft),
            overdraftReason: payload.overdraftReason,
            user,
            settings,
            attemptedAction: "EXPENSE_REJECTED_INSUFFICIENT_BALANCE",
            entityType: "TRANSACTION",
            entityId: patient.patientId,
            ipAddress: meta.ipAddress,
        });

        const transactionId = await getNextFormattedId(
            "MF-EXP",
            "MEDICAL_TX_PATIENT_EXPENSE",
            session
        );

        const overdraftApproval = balanceCheck.overdraftTriggered
            ? {
                  approvedBy: user?._id || null,
                  approvedByName: user?.name || "Admin",
                  reason: balanceCheck.overdraftReason,
                  approvedAt: new Date(),
                  balanceBefore: balanceCheck.balanceBefore,
                  balanceAfter: balanceCheck.balanceAfter,
              }
            : null;

        const tx = await createDoc(
            MedicalFundTransaction,
            {
                transactionId,
                transactionType: "PATIENT_EXPENSE",
                direction: "DEBIT",
                transactionDate: txDate,
                amount,
                description,
                reason,
                category: String(payload.category || reason).trim(),
                patient: patient._id,
                patientSnapshot: {
                    patientId: patient.patientId,
                    fullName: patient.fullName,
                    age: patient.age,
                    contactNumber: patient.contactNumber,
                    disease: patient.disease,
                },
                paymentMethod,
                referenceNumber: String(payload.referenceNumber || "").trim(),
                notes: String(payload.notes || "").trim(),
                overdraftApproved: balanceCheck.overdraftTriggered,
                overdraftApproval,
                ...(key ? { idempotencyKey: key } : {}),
                createdBy: user?._id || null,
                createdByName: user?.name || "System",
                createdByRole: user?.role || "",
                updatedBy: user?._id || null,
                updatedByName: user?.name || "System",
                updatedByRole: user?.role || "",
            },
            session
        );

        settings.currentBalance = balanceCheck.balanceAfter;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        const updatedPatient = await syncPatientAssistanceStats(patient._id, session);

        await recordAuditLog(
            {
                action: "EXPENSE_CREATED",
                entityType: "TRANSACTION",
                entityId: transactionId,
                transactionRef: tx._id,
                patientRef: patient._id,
                amount,
                balanceBefore: balanceCheck.balanceBefore,
                balanceAfter: balanceCheck.balanceAfter,
                reason,
                message: `${user?.name || "Admin"} recorded medical assistance ${transactionId} of Rs. ${amount.toLocaleString()} for ${patient.fullName} (${patient.patientId}) — ${reason}`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        if (balanceCheck.overdraftTriggered) {
            await recordAuditLog(
                {
                    action: "OVERDRAFT_APPROVED",
                    entityType: "TRANSACTION",
                    entityId: transactionId,
                    transactionRef: tx._id,
                    patientRef: patient._id,
                    amount,
                    balanceBefore: balanceCheck.balanceBefore,
                    balanceAfter: balanceCheck.balanceAfter,
                    reason: balanceCheck.overdraftReason,
                    message: `${user?.name || "Admin"} explicitly approved overdraft for ${transactionId}: ${balanceCheck.overdraftReason}`,
                    user,
                    ipAddress: meta.ipAddress,
                },
                session
            );
        }

        return {
            transaction: tx,
            patient: updatedPatient,
            currentBalance: balanceCheck.balanceAfter,
        };
    });
}

async function updatePatientExpense(idOrCode, payload = {}, user, meta = {}) {
    const editReason = String(payload.editReason || "").trim();
    if (!editReason) {
        throw createHttpError(400, "Edit reason is required for financial audit trail");
    }

    return runWithLockAndSession(async (session) => {
        const tx = await findTransactionByIdOrCode(idOrCode, session);
        if (!tx || tx.transactionType !== "PATIENT_EXPENSE") {
            throw createHttpError(404, "Patient expense record not found");
        }
        if (tx.isReversed) {
            throw createHttpError(409, "Cannot edit a reversed transaction");
        }

        const settings = await getOrCreateSettings(session);
        const { summary } = await computeAuthoritativeSummary(session);
        const balanceBefore = summary.currentBalance;

        const oldPatientId = tx.patient ? String(tx.patient) : null;
        let targetPatient = oldPatientId
            ? await findPatientByIdOrCode(oldPatientId, session)
            : null;

        if (payload.patientId && String(payload.patientId) !== oldPatientId) {
            targetPatient = await findPatientByIdOrCode(payload.patientId, session);
            if (!targetPatient) {
                throw createHttpError(404, "Selected medical patient was not found");
            }
            if (targetPatient.status === "Inactive") {
                throw createHttpError(
                    400,
                    `Patient ${targetPatient.fullName} is Inactive.`
                );
            }
        }

        const newAmount =
            payload.amount !== undefined
                ? validatePositiveAmount(payload.amount, "Expense amount")
                : tx.amount;

        // Increase in expense consumes balance; decrease restores balance
        const extraDebitCents = toCents(newAmount) - toCents(tx.amount);
        let balanceAfter = fromCents(toCents(balanceBefore) - extraDebitCents);

        if (extraDebitCents > 0) {
            const check = await validateSufficientFundsOrOverdraft({
                requiredDeductionCents: extraDebitCents,
                availableBalance: balanceBefore,
                allowOverdraft: Boolean(payload.allowOverdraft),
                overdraftReason: payload.overdraftReason,
                user,
                settings,
                attemptedAction: "EXPENSE_EDIT_REJECTED_INSUFFICIENT_BALANCE",
                entityType: "TRANSACTION",
                entityId: tx.transactionId,
                ipAddress: meta.ipAddress,
            });
            balanceAfter = check.balanceAfter;
        }

        const oldPlain = {
            transactionDate: tx.transactionDate,
            patientId: tx.patientSnapshot?.patientId || "",
            amount: tx.amount,
            reason: tx.reason,
            description: tx.description,
            paymentMethod: tx.paymentMethod,
            referenceNumber: tx.referenceNumber,
            notes: tx.notes,
        };

        if (payload.date !== undefined) {
            const d = parseTransactionDate(payload.date, false);
            if (!d) throw createHttpError(400, "Valid expense date is required");
            tx.transactionDate = d;
        }
        if (targetPatient) {
            tx.patient = targetPatient._id;
            tx.patientSnapshot = {
                patientId: targetPatient.patientId,
                fullName: targetPatient.fullName,
                age: targetPatient.age,
                contactNumber: targetPatient.contactNumber,
                disease: targetPatient.disease,
            };
        }
        if (payload.reason !== undefined) {
            const r = String(payload.reason).trim();
            if (!r) throw createHttpError(400, "Reason for assistance is required");
            tx.reason = r;
            tx.category = r;
        }
        if (payload.description !== undefined) {
            tx.description = String(payload.description || "").trim() || tx.reason;
        }
        if (payload.paymentMethod !== undefined) tx.paymentMethod = payload.paymentMethod;
        if (payload.referenceNumber !== undefined) {
            tx.referenceNumber = String(payload.referenceNumber || "").trim();
        }
        if (payload.notes !== undefined) {
            tx.notes = String(payload.notes || "").trim();
        }

        tx.amount = newAmount;
        tx.editCount = (tx.editCount || 0) + 1;
        tx.updatedBy = user?._id || null;
        tx.updatedByName = user?.name || "System";
        tx.updatedByRole = user?.role || "";
        await saveDoc(tx, session);

        const newPlain = {
            transactionDate: tx.transactionDate,
            patientId: tx.patientSnapshot?.patientId || "",
            amount: tx.amount,
            reason: tx.reason,
            description: tx.description,
            paymentMethod: tx.paymentMethod,
            referenceNumber: tx.referenceNumber,
            notes: tx.notes,
        };

        const changes = computeChanges(oldPlain, newPlain, {
            transactionDate: "Expense Date",
            patientId: "Patient",
            amount: "Amount (LKR)",
            reason: "Reason for Assistance",
            description: "Description",
            paymentMethod: "Payment Method",
            referenceNumber: "Reference Number",
            notes: "Notes",
        });

        settings.currentBalance = balanceAfter;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        if (oldPatientId && targetPatient && oldPatientId !== String(targetPatient._id)) {
            await syncPatientAssistanceStats(oldPatientId, session);
        }
        if (targetPatient) {
            await syncPatientAssistanceStats(targetPatient._id, session);
        }

        await recordAuditLog(
            {
                action: "EXPENSE_UPDATED",
                entityType: "TRANSACTION",
                entityId: tx.transactionId,
                transactionRef: tx._id,
                patientRef: tx.patient,
                amount: tx.amount,
                balanceBefore,
                balanceAfter,
                changes,
                reason: editReason,
                message: `${user?.name || "Admin"} edited patient expense ${tx.transactionId} (${editReason})`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return { transaction: tx, currentBalance: balanceAfter };
    });
}

async function listPatientExpenses(query = {}) {
    const filter = { transactionType: "PATIENT_EXPENSE" };
    const { start, end } = getColomboDateRange(
        query.dateFilter || (query.startDate || query.endDate ? "custom" : "all"),
        query.startDate,
        query.endDate
    );
    if (start || end) {
        filter.transactionDate = {};
        if (start) filter.transactionDate.$gte = start;
        if (end) filter.transactionDate.$lte = end;
    }
    if (query.patientId && String(query.patientId).trim()) {
        const patient = await findPatientByIdOrCode(query.patientId);
        if (patient) {
            filter.patient = patient._id;
        } else {
            return {
                items: [],
                pagination: { page: 1, limit: 25, total: 0, totalPages: 1 },
                filteredTotal: 0,
                currentBalance: (await computeAuthoritativeSummary()).summary.currentBalance,
            };
        }
    }
    if (query.paymentMethod && String(query.paymentMethod).trim()) {
        filter.paymentMethod = String(query.paymentMethod).trim();
    }
    if (query.search && String(query.search).trim()) {
        const regex = new RegExp(escapeRegex(String(query.search).trim()), "i");
        filter.$or = [
            { transactionId: regex },
            { reason: regex },
            { description: regex },
            { "patientSnapshot.fullName": regex },
            { "patientSnapshot.patientId": regex },
            { "patientSnapshot.contactNumber": regex },
            { "patientSnapshot.disease": regex },
            { referenceNumber: regex },
        ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 25));
    const skip = (page - 1) * limit;

    const [items, total, matchingAll, { summary }] = await Promise.all([
        MedicalFundTransaction.find(filter)
            .sort({ transactionDate: -1, createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        MedicalFundTransaction.countDocuments(filter),
        MedicalFundTransaction.find(filter).select("amount").lean(),
        computeAuthoritativeSummary(),
    ]);

    const filteredTotal = fromCents(
        matchingAll.reduce((acc, item) => acc + (toCents(item.amount) || 0), 0)
    );

    return {
        items,
        pagination: {
            page,
            limit,
            total,
            totalPages: Math.max(1, Math.ceil(total / limit)),
        },
        filteredTotal,
        currentBalance: summary.currentBalance,
        allTimePatientExpenses: summary.totalPatientExpenses,
    };
}

// =====================================================
// SPECIAL DEDUCTIONS
// =====================================================

async function createSpecialDeduction(payload = {}, user, meta = {}) {
    const amount = validatePositiveAmount(payload.amount, "Deduction amount");
    const txDate = parseTransactionDate(payload.date);
    if (!txDate) throw createHttpError(400, "Valid deduction date is required");

    const category = String(payload.category || "").trim();
    const reason = String(payload.reason || payload.description || "").trim();
    const authorizedBy = String(payload.authorizedBy || "").trim();

    if (!category) throw createHttpError(400, "Deduction category is required");
    if (!reason) throw createHttpError(400, "Reason / description is required");
    if (!authorizedBy) throw createHttpError(400, "Authorized By is required");

    return runWithLockAndSession(async (session) => {
        const key = await assertNoDuplicateIdempotency(payload.idempotencyKey, session);
        const settings = await getOrCreateSettings(session);
        const { summary } = await computeAuthoritativeSummary(session);
        const availableBalance = summary.currentBalance;

        const balanceCheck = await validateSufficientFundsOrOverdraft({
            requiredDeductionCents: toCents(amount),
            availableBalance,
            allowOverdraft: Boolean(payload.allowOverdraft),
            overdraftReason: payload.overdraftReason,
            user,
            settings,
            attemptedAction: "DEDUCTION_REJECTED_INSUFFICIENT_BALANCE",
            entityType: "TRANSACTION",
            entityId: "SPECIAL_DEDUCTION",
            ipAddress: meta.ipAddress,
        });

        const transactionId = await getNextFormattedId(
            "MF-DED",
            "MEDICAL_TX_SPECIAL_DEDUCTION",
            session
        );

        const overdraftApproval = balanceCheck.overdraftTriggered
            ? {
                  approvedBy: user?._id || null,
                  approvedByName: user?.name || "Admin",
                  reason: balanceCheck.overdraftReason,
                  approvedAt: new Date(),
                  balanceBefore: balanceCheck.balanceBefore,
                  balanceAfter: balanceCheck.balanceAfter,
              }
            : null;

        const tx = await createDoc(
            MedicalFundTransaction,
            {
                transactionId,
                transactionType: "SPECIAL_DEDUCTION",
                direction: "DEBIT",
                transactionDate: txDate,
                amount,
                description: reason,
                reason,
                category,
                authorizedBy,
                paymentMethod: payload.paymentMethod || "Cash",
                referenceNumber: String(payload.referenceNumber || "").trim(),
                notes: String(payload.notes || "").trim(),
                overdraftApproved: balanceCheck.overdraftTriggered,
                overdraftApproval,
                ...(key ? { idempotencyKey: key } : {}),
                createdBy: user?._id || null,
                createdByName: user?.name || "System",
                createdByRole: user?.role || "",
                updatedBy: user?._id || null,
                updatedByName: user?.name || "System",
                updatedByRole: user?.role || "",
            },
            session
        );

        settings.currentBalance = balanceCheck.balanceAfter;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        await recordAuditLog(
            {
                action: "DEDUCTION_CREATED",
                entityType: "TRANSACTION",
                entityId: transactionId,
                transactionRef: tx._id,
                amount,
                balanceBefore: balanceCheck.balanceBefore,
                balanceAfter: balanceCheck.balanceAfter,
                reason,
                message: `${user?.name || "Admin"} recorded special deduction ${transactionId} of Rs. ${amount.toLocaleString()} (${category}) authorized by ${authorizedBy}`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        if (balanceCheck.overdraftTriggered) {
            await recordAuditLog(
                {
                    action: "OVERDRAFT_APPROVED",
                    entityType: "TRANSACTION",
                    entityId: transactionId,
                    transactionRef: tx._id,
                    amount,
                    balanceBefore: balanceCheck.balanceBefore,
                    balanceAfter: balanceCheck.balanceAfter,
                    reason: balanceCheck.overdraftReason,
                    message: `${user?.name || "Admin"} explicitly approved overdraft for special deduction ${transactionId}: ${balanceCheck.overdraftReason}`,
                    user,
                    ipAddress: meta.ipAddress,
                },
                session
            );
        }

        return { transaction: tx, currentBalance: balanceCheck.balanceAfter };
    });
}

async function updateSpecialDeduction(idOrCode, payload = {}, user, meta = {}) {
    const editReason = String(payload.editReason || "").trim();
    if (!editReason) {
        throw createHttpError(400, "Edit reason is required for financial audit trail");
    }

    return runWithLockAndSession(async (session) => {
        const tx = await findTransactionByIdOrCode(idOrCode, session);
        if (!tx || tx.transactionType !== "SPECIAL_DEDUCTION") {
            throw createHttpError(404, "Special deduction record not found");
        }
        if (tx.isReversed) {
            throw createHttpError(409, "Cannot edit a reversed transaction");
        }

        const settings = await getOrCreateSettings(session);
        const { summary } = await computeAuthoritativeSummary(session);
        const balanceBefore = summary.currentBalance;

        const newAmount =
            payload.amount !== undefined
                ? validatePositiveAmount(payload.amount, "Deduction amount")
                : tx.amount;

        const extraDebitCents = toCents(newAmount) - toCents(tx.amount);
        let balanceAfter = fromCents(toCents(balanceBefore) - extraDebitCents);

        if (extraDebitCents > 0) {
            const check = await validateSufficientFundsOrOverdraft({
                requiredDeductionCents: extraDebitCents,
                availableBalance: balanceBefore,
                allowOverdraft: Boolean(payload.allowOverdraft),
                overdraftReason: payload.overdraftReason,
                user,
                settings,
                attemptedAction: "DEDUCTION_EDIT_REJECTED_INSUFFICIENT_BALANCE",
                entityType: "TRANSACTION",
                entityId: tx.transactionId,
                ipAddress: meta.ipAddress,
            });
            balanceAfter = check.balanceAfter;
        }

        const oldPlain = {
            transactionDate: tx.transactionDate,
            amount: tx.amount,
            category: tx.category,
            reason: tx.reason,
            authorizedBy: tx.authorizedBy,
            paymentMethod: tx.paymentMethod,
            referenceNumber: tx.referenceNumber,
            notes: tx.notes,
        };

        if (payload.date !== undefined) {
            const d = parseTransactionDate(payload.date, false);
            if (!d) throw createHttpError(400, "Valid deduction date is required");
            tx.transactionDate = d;
        }
        if (payload.category !== undefined) {
            const c = String(payload.category).trim();
            if (!c) throw createHttpError(400, "Deduction category is required");
            tx.category = c;
        }
        if (payload.reason !== undefined || payload.description !== undefined) {
            const r = String(payload.reason ?? payload.description).trim();
            if (!r) throw createHttpError(400, "Reason / description is required");
            tx.reason = r;
            tx.description = r;
        }
        if (payload.authorizedBy !== undefined) {
            const auth = String(payload.authorizedBy).trim();
            if (!auth) throw createHttpError(400, "Authorized By is required");
            tx.authorizedBy = auth;
        }
        if (payload.paymentMethod !== undefined) tx.paymentMethod = payload.paymentMethod;
        if (payload.referenceNumber !== undefined) {
            tx.referenceNumber = String(payload.referenceNumber || "").trim();
        }
        if (payload.notes !== undefined) {
            tx.notes = String(payload.notes || "").trim();
        }

        tx.amount = newAmount;
        tx.editCount = (tx.editCount || 0) + 1;
        tx.updatedBy = user?._id || null;
        tx.updatedByName = user?.name || "System";
        tx.updatedByRole = user?.role || "";
        await saveDoc(tx, session);

        const newPlain = {
            transactionDate: tx.transactionDate,
            amount: tx.amount,
            category: tx.category,
            reason: tx.reason,
            authorizedBy: tx.authorizedBy,
            paymentMethod: tx.paymentMethod,
            referenceNumber: tx.referenceNumber,
            notes: tx.notes,
        };

        const changes = computeChanges(oldPlain, newPlain, {
            transactionDate: "Date",
            amount: "Amount (LKR)",
            category: "Category",
            reason: "Reason / Description",
            authorizedBy: "Authorized By",
            paymentMethod: "Payment Method",
            referenceNumber: "Reference Number",
            notes: "Notes",
        });

        settings.currentBalance = balanceAfter;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        await recordAuditLog(
            {
                action: "DEDUCTION_UPDATED",
                entityType: "TRANSACTION",
                entityId: tx.transactionId,
                transactionRef: tx._id,
                amount: tx.amount,
                balanceBefore,
                balanceAfter,
                changes,
                reason: editReason,
                message: `${user?.name || "Admin"} edited special deduction ${tx.transactionId} (${editReason})`,
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return { transaction: tx, currentBalance: balanceAfter };
    });
}

async function listSpecialDeductions(query = {}) {
    const filter = { transactionType: "SPECIAL_DEDUCTION" };
    const { start, end } = getColomboDateRange(
        query.dateFilter || (query.startDate || query.endDate ? "custom" : "all"),
        query.startDate,
        query.endDate
    );
    if (start || end) {
        filter.transactionDate = {};
        if (start) filter.transactionDate.$gte = start;
        if (end) filter.transactionDate.$lte = end;
    }
    if (query.category && String(query.category).trim()) {
        filter.category = String(query.category).trim();
    }
    if (query.authorizedBy && String(query.authorizedBy).trim()) {
        filter.authorizedBy = {
            $regex: escapeRegex(String(query.authorizedBy).trim()),
            $options: "i",
        };
    }
    if (query.search && String(query.search).trim()) {
        const regex = new RegExp(escapeRegex(String(query.search).trim()), "i");
        filter.$or = [
            { transactionId: regex },
            { category: regex },
            { reason: regex },
            { description: regex },
            { authorizedBy: regex },
            { notes: regex },
            { referenceNumber: regex },
        ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 25));
    const skip = (page - 1) * limit;

    const [items, total, matchingAll, { summary }] = await Promise.all([
        MedicalFundTransaction.find(filter)
            .sort({ transactionDate: -1, createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        MedicalFundTransaction.countDocuments(filter),
        MedicalFundTransaction.find(filter).select("amount").lean(),
        computeAuthoritativeSummary(),
    ]);

    const filteredTotal = fromCents(
        matchingAll.reduce((acc, item) => acc + (toCents(item.amount) || 0), 0)
    );

    return {
        items,
        pagination: {
            page,
            limit,
            total,
            totalPages: Math.max(1, Math.ceil(total / limit)),
        },
        filteredTotal,
        currentBalance: summary.currentBalance,
        allTimeSpecialDeductions: summary.totalSpecialDeductions,
    };
}

// =====================================================
// TRANSACTION DETAILS & AUDITED REVERSAL
// =====================================================

async function getTransactionDetails(idOrCode) {
    const tx = await findTransactionByIdOrCode(idOrCode);
    if (!tx) {
        throw createHttpError(404, "Medical Fund transaction not found");
    }

    const [auditLogs, settings] = await Promise.all([
        MedicalFundAuditLog.find({
            $or: [{ transactionRef: tx._id }, { entityId: tx.transactionId }],
        })
            .sort({ createdAt: -1 })
            .lean(),
        getOrCreateSettings(),
    ]);

    return {
        transaction: typeof tx.toObject === "function" ? tx.toObject() : tx,
        auditLogs,
        currentBalance: settings.currentBalance,
    };
}

async function reverseTransaction(idOrCode, payload = {}, user, meta = {}) {
    const reason = String(payload.reason || "").trim();
    if (reason.length < 3) {
        throw createHttpError(400, "A clear reversal reason is required");
    }

    return runWithLockAndSession(async (session) => {
        const key = await assertNoDuplicateIdempotency(payload.idempotencyKey, session);
        const orig = await findTransactionByIdOrCode(idOrCode, session);
        if (!orig) {
            throw createHttpError(404, "Transaction not found");
        }
        if (orig.transactionType === "OPENING_BALANCE") {
            throw createHttpError(
                400,
                "Initial Opening Balance cannot be reversed directly; use a Fund Adjustment instead."
            );
        }
        if (orig.isReversed) {
            throw createHttpError(409, "This transaction has already been reversed");
        }
        if (orig.relatedTransaction) {
            throw createHttpError(400, "Reversal adjustment transactions cannot be reversed");
        }

        const settings = await getOrCreateSettings(session);
        const { summary } = await computeAuthoritativeSummary(session);
        const balanceBefore = summary.currentBalance;

        const reversalDirection = orig.direction === "CREDIT" ? "DEBIT" : "CREDIT";
        let balanceAfter;
        let overdraftMeta = null;

        if (reversalDirection === "DEBIT") {
            const check = await validateSufficientFundsOrOverdraft({
                requiredDeductionCents: toCents(orig.amount),
                availableBalance: balanceBefore,
                allowOverdraft: Boolean(payload.allowOverdraft),
                overdraftReason: payload.overdraftReason || reason,
                user,
                settings,
                attemptedAction: "REVERSAL_REJECTED_INSUFFICIENT_BALANCE",
                entityType: "TRANSACTION",
                entityId: orig.transactionId,
                ipAddress: meta.ipAddress,
            });
            balanceAfter = check.balanceAfter;
            if (check.overdraftTriggered) {
                overdraftMeta = {
                    approvedBy: user?._id || null,
                    approvedByName: user?.name || "Admin",
                    reason: check.overdraftReason,
                    approvedAt: new Date(),
                    balanceBefore: check.balanceBefore,
                    balanceAfter: check.balanceAfter,
                };
            }
        } else {
            balanceAfter = fromCents(toCents(balanceBefore) + toCents(orig.amount));
        }

        const reversalId = await getNextFormattedId(
            "MF-ADJ",
            "MEDICAL_TX_ADJUSTMENT",
            session
        );

        const reversalTx = await createDoc(
            MedicalFundTransaction,
            {
                transactionId: reversalId,
                transactionType: "ADJUSTMENT",
                direction: reversalDirection,
                transactionDate: new Date(),
                amount: orig.amount,
                description: `Reversal of ${orig.transactionId}: ${orig.description}`,
                reason,
                patient: orig.patient || null,
                patientSnapshot: orig.patientSnapshot || null,
                donor: orig.donor || null,
                authorizedBy: user?.name || "Admin",
                category: "Transaction Reversal",
                paymentMethod: orig.paymentMethod || "Other",
                referenceNumber: orig.transactionId,
                notes: `Reverses ${orig.transactionId}. Reason: ${reason}`,
                relatedTransaction: orig._id,
                overdraftApproved: Boolean(overdraftMeta),
                overdraftApproval: overdraftMeta,
                ...(key ? { idempotencyKey: key } : {}),
                createdBy: user?._id || null,
                createdByName: user?.name || "System",
                createdByRole: user?.role || "",
            },
            session
        );

        orig.isReversed = true;
        orig.reversedByTransactionId = reversalId;
        orig.updatedBy = user?._id || null;
        orig.updatedByName = user?.name || "System";
        await saveDoc(orig, session);

        if (orig.transactionType === "PATIENT_EXPENSE" && orig.patient) {
            await syncPatientAssistanceStats(orig.patient, session);
        }

        settings.currentBalance = balanceAfter;
        settings.updatedBy = user?._id || null;
        settings.updatedByName = user?.name || "System";
        await saveDoc(settings, session);

        await recordAuditLog(
            {
                action: "TRANSACTION_REVERSED",
                entityType: "TRANSACTION",
                entityId: orig.transactionId,
                transactionRef: orig._id,
                patientRef: orig.patient || null,
                amount: orig.amount,
                balanceBefore,
                balanceAfter,
                reason,
                message: `${user?.name || "Admin"} reversed ${orig.transactionId} via audited adjustment ${reversalId} (${reason})`,
                metadata: { reversalTransactionId: reversalId },
                user,
                ipAddress: meta.ipAddress,
            },
            session
        );

        return {
            originalTransaction: orig,
            reversalTransaction: reversalTx,
            currentBalance: balanceAfter,
        };
    });
}

// =====================================================
// CHRONOLOGICAL CASHBOOK
// =====================================================

async function getCashbook(query = {}) {
    const allTransactions = await fetchAllTransactionsChronological();
    const chronologicalEntries = buildChronologicalCashbookEntries(allTransactions);
    const summaryAll = summarizeTransactions(allTransactions);

    const { start, end, startKey, endKey, filter } = getColomboDateRange(
        query.dateFilter || (query.startDate || query.endDate ? "custom" : "all"),
        query.startDate,
        query.endDate
    );

    let broughtForwardBalance = 0;
    let dateFiltered = chronologicalEntries;

    if (start) {
        const beforeStart = chronologicalEntries.filter(
            (e) => new Date(e.transactionDate) < start
        );
        if (beforeStart.length > 0) {
            broughtForwardBalance = beforeStart[beforeStart.length - 1].runningBalance;
        }
        dateFiltered = chronologicalEntries.filter((e) => {
            const d = new Date(e.transactionDate);
            if (d < start) return false;
            if (end && d > end) return false;
            return true;
        });
    } else if (end) {
        dateFiltered = chronologicalEntries.filter(
            (e) => new Date(e.transactionDate) <= end
        );
    }

    let resolvedPatientObjectId = null;
    if (query.patientId && String(query.patientId).trim()) {
        const p = await findPatientByIdOrCode(query.patientId);
        resolvedPatientObjectId = p ? String(p._id) : "__NONE__";
    }

    const typeFilter = query.transactionType
        ? String(query.transactionType).toUpperCase().trim()
        : "";
    const searchQ = query.search ? String(query.search).trim().toLowerCase() : "";

    const filteredEntries = dateFiltered.filter((entry) => {
        if (typeFilter && entry.transactionType !== typeFilter) return false;
        if (
            resolvedPatientObjectId &&
            String(entry.patient || "") !== resolvedPatientObjectId
        ) {
            return false;
        }
        if (searchQ) {
            const haystack = [
                entry.transactionId,
                entry.description,
                entry.reason,
                entry.category,
                entry.patientOrDonor,
                entry.donor?.name,
                entry.patientSnapshot?.fullName,
                entry.patientSnapshot?.patientId,
                entry.authorizedBy,
                entry.referenceNumber,
                entry.notes,
            ]
                .filter(Boolean)
                .join(" ")
                .toLowerCase();
            if (!haystack.includes(searchQ)) return false;
        }
        return true;
    });

    const periodIncomeCents = filteredEntries.reduce(
        (acc, e) => acc + (toCents(e.incomeAmount) || 0),
        0
    );
    const periodExpenseCents = filteredEntries.reduce(
        (acc, e) => acc + (toCents(e.expenseAmount) || 0),
        0
    );
    const closingBalance =
        filteredEntries.length > 0
            ? filteredEntries[filteredEntries.length - 1].runningBalance
            : broughtForwardBalance;

    const sortDir = String(query.sort || "asc").toLowerCase() === "desc" ? "desc" : "asc";
    const ordered =
        sortDir === "desc" ? [...filteredEntries].reverse() : filteredEntries;

    const paginate = query.paginate !== "false" && query.all !== "true";
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
    const entries = paginate
        ? ordered.slice((page - 1) * limit, page * limit)
        : ordered;

    return {
        entries,
        totalEntries: ordered.length,
        pagination: {
            page,
            limit,
            total: ordered.length,
            totalPages: Math.max(1, Math.ceil(ordered.length / limit)),
        },
        broughtForwardBalance,
        periodIncome: fromCents(periodIncomeCents),
        periodExpense: fromCents(periodExpenseCents),
        closingBalance,
        currentFundBalance: summaryAll.currentBalance,
        openingBalance: summaryAll.openingBalance,
        appliedFilter: {
            filter,
            startKey,
            endKey,
            sort: sortDir,
            transactionType: typeFilter || "ALL",
        },
    };
}

// =====================================================
// DASHBOARD ANALYTICS
// =====================================================

async function getDashboardData(query = {}, user = null) {
    const [settings, allTransactions, totalPatients, activePatients, patientsAssistedAll] =
        await Promise.all([
            getOrCreateSettings(),
            fetchAllTransactionsChronological(),
            MedicalPatient.countDocuments({}),
            MedicalPatient.countDocuments({ status: "Active" }),
            MedicalPatient.countDocuments({ assistanceCount: { $gt: 0 } }),
        ]);

    const allTimeSummary = summarizeTransactions(allTransactions);
    const chronological = buildChronologicalCashbookEntries(allTransactions);

    const range = getColomboDateRange(
        query.dateFilter || "all",
        query.startDate,
        query.endDate
    );

    const periodTransactions = chronological.filter((tx) => {
        const d = new Date(tx.transactionDate);
        if (range.start && d < range.start) return false;
        if (range.end && d > range.end) return false;
        return true;
    });

    const periodSummary = summarizeTransactions(periodTransactions);

    const assistedPatientSet = new Set();
    for (const tx of periodTransactions) {
        if (tx.transactionType === "PATIENT_EXPENSE" && !tx.isReversed && tx.patient) {
            assistedPatientSet.add(String(tx.patient));
        }
    }

    // Monthly Income vs Expenses (aggregate by YYYY-MM)
    const monthlyMap = {};
    for (const tx of periodTransactions) {
        const monthKey = (tx.dateKey || formatColomboDateKey(tx.transactionDate)).slice(0, 7);
        if (!monthKey) continue;
        if (!monthlyMap[monthKey]) {
            monthlyMap[monthKey] = {
                month: monthKey,
                incomeCents: 0,
                patientExpenseCents: 0,
                deductionCents: 0,
            };
        }
        const cents = toCents(tx.amount) || 0;
        if (tx.transactionType === "INCOME") {
            monthlyMap[monthKey].incomeCents += cents;
        } else if (tx.transactionType === "PATIENT_EXPENSE") {
            monthlyMap[monthKey].patientExpenseCents += cents;
        } else if (tx.transactionType === "SPECIAL_DEDUCTION") {
            monthlyMap[monthKey].deductionCents += cents;
        }
    }

    const monthlyChart = Object.values(monthlyMap)
        .sort((a, b) => a.month.localeCompare(b.month))
        .map((m) => ({
            month: m.month,
            income: fromCents(m.incomeCents),
            patientExpenses: fromCents(m.patientExpenseCents),
            specialDeductions: fromCents(m.deductionCents),
            expenses: fromCents(m.patientExpenseCents + m.deductionCents),
            net: fromCents(
                m.incomeCents - m.patientExpenseCents - m.deductionCents
            ),
        }));

    // Cash Flow Chart (daily closing balance points inside selected period)
    const dailyFlowMap = {};
    for (const tx of periodTransactions) {
        const dk = tx.dateKey;
        if (!dailyFlowMap[dk]) {
            dailyFlowMap[dk] = {
                date: dk,
                inflowCents: 0,
                outflowCents: 0,
                closingBalance: tx.runningBalance,
            };
        }
        dailyFlowMap[dk].inflowCents += toCents(tx.incomeAmount) || 0;
        dailyFlowMap[dk].outflowCents += toCents(tx.expenseAmount) || 0;
        dailyFlowMap[dk].closingBalance = tx.runningBalance;
    }

    const cashFlowChart = Object.values(dailyFlowMap)
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((d) => ({
            date: d.date,
            inflow: fromCents(d.inflowCents),
            outflow: fromCents(d.outflowCents),
            balance: d.closingBalance,
        }));

    // Category Breakdowns
    const incomeCatMap = {};
    const deductionCatMap = {};
    for (const tx of periodTransactions) {
        const cents = toCents(tx.amount) || 0;
        if (tx.transactionType === "INCOME") {
            incomeCatMap[tx.category] = (incomeCatMap[tx.category] || 0) + cents;
        } else if (tx.transactionType === "SPECIAL_DEDUCTION") {
            deductionCatMap[tx.category] = (deductionCatMap[tx.category] || 0) + cents;
        }
    }

    const recentTransactions = [...chronological].reverse().slice(0, 10);

    return {
        allTime: allTimeSummary,
        period: {
            ...periodSummary,
            filter: range.filter,
            startKey: range.startKey,
            endKey: range.endKey,
            transactionCount: periodTransactions.length,
            patientsAssisted:
                range.filter === "all"
                    ? patientsAssistedAll
                    : assistedPatientSet.size,
        },
        patients: {
            totalRegistered: totalPatients,
            activePatients,
            patientsAssistedAllTime: patientsAssistedAll,
        },
        recentTransactions,
        monthlyChart,
        cashFlowChart,
        incomeByCategory: Object.entries(incomeCatMap).map(([category, cents]) => ({
            category,
            total: fromCents(cents),
        })),
        deductionsByCategory: Object.entries(deductionCatMap).map(
            ([category, cents]) => ({
                category,
                total: fromCents(cents),
            })
        ),
        openingBalanceSet: Boolean(settings.openingBalanceSet),
        permissions: user ? resolvePermissionsForRole(user.role, settings) : [],
    };
}

// =====================================================
// FINANCIAL REPORTS (ALL 8 REPORT TYPES)
// =====================================================

async function generateReportData(query = {}) {
    const reportType = String(query.reportType || "cashbook").toLowerCase();
    const validTypes = [
        "income",
        "patient-assistance",
        "expense",
        "deduction",
        "cashbook",
        "monthly-summary",
        "yearly-summary",
        "patient-statement",
    ];
    if (!validTypes.includes(reportType)) {
        throw createHttpError(400, `Unsupported report type: ${reportType}`);
    }

    const range = getColomboDateRange(
        query.dateFilter || (query.startDate || query.endDate ? "custom" : "all"),
        query.startDate,
        query.endDate
    );

    const searchQ = query.search ? String(query.search).trim().toLowerCase() : "";
    const allTx = await fetchAllTransactionsChronological();
    const chronological = buildChronologicalCashbookEntries(allTx);
    const allTimeSummary = summarizeTransactions(allTx);

    const filterByDateAndSearch = (list) =>
        list.filter((tx) => {
            const d = new Date(tx.transactionDate);
            if (range.start && d < range.start) return false;
            if (range.end && d > range.end) return false;
            if (searchQ) {
                const text = [
                    tx.transactionId,
                    tx.description,
                    tx.reason,
                    tx.category,
                    tx.patientOrDonor,
                    tx.donor?.name,
                    tx.patientSnapshot?.fullName,
                    tx.patientSnapshot?.patientId,
                    tx.patientSnapshot?.disease,
                    tx.authorizedBy,
                    tx.referenceNumber,
                ]
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase();
                if (!text.includes(searchQ)) return false;
            }
            return true;
        });

    if (reportType === "cashbook") {
        const cb = await getCashbook({
            ...query,
            paginate: "false",
            sort: query.sort || "asc",
        });
        return {
            reportType,
            title: "Complete Medical Fund Cashbook",
            generatedAt: new Date().toISOString(),
            filter: range,
            summary: {
                broughtForwardBalance: cb.broughtForwardBalance,
                openingBalance: cb.openingBalance,
                periodIncome: cb.periodIncome,
                periodExpense: cb.periodExpense,
                closingBalance: cb.closingBalance,
                currentFundBalance: cb.currentFundBalance,
                recordCount: cb.entries.length,
            },
            rows: cb.entries,
        };
    }

    if (reportType === "income") {
        const rows = filterByDateAndSearch(
            chronological.filter((t) => t.transactionType === "INCOME")
        );
        const totalCents = rows.reduce((s, r) => s + (toCents(r.amount) || 0), 0);
        return {
            reportType,
            title: "Medical Fund Income Report",
            generatedAt: new Date().toISOString(),
            filter: range,
            summary: {
                totalIncome: fromCents(totalCents),
                recordCount: rows.length,
                currentFundBalance: allTimeSummary.currentBalance,
            },
            rows,
        };
    }

    if (reportType === "expense") {
        const rows = filterByDateAndSearch(
            chronological.filter((t) => t.transactionType === "PATIENT_EXPENSE")
        );
        const totalCents = rows.reduce((s, r) => s + (toCents(r.amount) || 0), 0);
        return {
            reportType,
            title: "Medical Fund Patient Expense Report",
            generatedAt: new Date().toISOString(),
            filter: range,
            summary: {
                totalExpenses: fromCents(totalCents),
                recordCount: rows.length,
                currentFundBalance: allTimeSummary.currentBalance,
            },
            rows,
        };
    }

    if (reportType === "deduction") {
        const rows = filterByDateAndSearch(
            chronological.filter((t) => t.transactionType === "SPECIAL_DEDUCTION")
        );
        const totalCents = rows.reduce((s, r) => s + (toCents(r.amount) || 0), 0);
        return {
            reportType,
            title: "Medical Fund Special Deduction Report",
            generatedAt: new Date().toISOString(),
            filter: range,
            summary: {
                totalDeductions: fromCents(totalCents),
                recordCount: rows.length,
                currentFundBalance: allTimeSummary.currentBalance,
            },
            rows,
        };
    }

    if (reportType === "patient-assistance") {
        const expenses = filterByDateAndSearch(
            chronological.filter(
                (t) => t.transactionType === "PATIENT_EXPENSE" && !t.isReversed
            )
        );
        const allPatients = await MedicalPatient.find({}).lean();
        const patientById = new Map(allPatients.map((p) => [String(p._id), p]));

        const grouped = new Map();
        for (const tx of expenses) {
            const key = String(tx.patient || tx.patientSnapshot?.patientId || tx._id);
            const pDoc = tx.patient ? patientById.get(String(tx.patient)) : null;
            if (!grouped.has(key)) {
                grouped.set(key, {
                    patientMongoId: tx.patient || null,
                    patientId: pDoc?.patientId || tx.patientSnapshot?.patientId || "—",
                    fullName: pDoc?.fullName || tx.patientSnapshot?.fullName || "Unknown",
                    age: pDoc?.age ?? tx.patientSnapshot?.age ?? "—",
                    contactNumber:
                        pDoc?.contactNumber || tx.patientSnapshot?.contactNumber || "—",
                    disease: pDoc?.disease || tx.patientSnapshot?.disease || "—",
                    status: pDoc?.status || "Active",
                    assistanceCount: 0,
                    totalCents: 0,
                    lastAssistanceDate: null,
                });
            }
            const entry = grouped.get(key);
            entry.assistanceCount += 1;
            entry.totalCents += toCents(tx.amount) || 0;
            const d = new Date(tx.transactionDate);
            if (!entry.lastAssistanceDate || d > new Date(entry.lastAssistanceDate)) {
                entry.lastAssistanceDate = tx.transactionDate;
            }
        }

        const rows = Array.from(grouped.values())
            .map((r) => ({
                ...r,
                totalAmount: fromCents(r.totalCents),
            }))
            .sort((a, b) => b.totalCents - a.totalCents);

        const grandTotalCents = rows.reduce((s, r) => s + r.totalCents, 0);
        return {
            reportType,
            title: "Patient Assistance Summary Report",
            generatedAt: new Date().toISOString(),
            filter: range,
            summary: {
                patientsAssisted: rows.length,
                totalAssistanceAmount: fromCents(grandTotalCents),
                totalAssistanceCount: expenses.length,
                currentFundBalance: allTimeSummary.currentBalance,
            },
            rows,
        };
    }

    if (reportType === "monthly-summary") {
        const filtered = filterByDateAndSearch(chronological);
        const byMonth = {};
        for (const tx of filtered) {
            const month = tx.dateKey.slice(0, 7);
            if (!byMonth[month]) {
                byMonth[month] = {
                    period: month,
                    openingCents: 0,
                    incomeCents: 0,
                    patientExpenseCents: 0,
                    specialDeductionCents: 0,
                    netAdjustmentCents: 0,
                    transactionCount: 0,
                    closingBalance: tx.runningBalance,
                };
            }
            const b = byMonth[month];
            const cents = toCents(tx.amount) || 0;
            b.transactionCount += 1;
            b.closingBalance = tx.runningBalance;
            if (tx.transactionType === "OPENING_BALANCE") b.openingCents += cents;
            else if (tx.transactionType === "INCOME") b.incomeCents += cents;
            else if (tx.transactionType === "PATIENT_EXPENSE") b.patientExpenseCents += cents;
            else if (tx.transactionType === "SPECIAL_DEDUCTION") b.specialDeductionCents += cents;
            else if (tx.transactionType === "ADJUSTMENT") {
                b.netAdjustmentCents += tx.direction === "DEBIT" ? -cents : cents;
            }
        }
        const rows = Object.values(byMonth)
            .sort((a, b) => a.period.localeCompare(b.period))
            .map((m) => ({
                period: m.period,
                openingBalance: fromCents(m.openingCents),
                income: fromCents(m.incomeCents),
                patientExpenses: fromCents(m.patientExpenseCents),
                specialDeductions: fromCents(m.specialDeductionCents),
                netAdjustments: fromCents(m.netAdjustmentCents),
                netChange: fromCents(
                    m.openingCents +
                        m.incomeCents -
                        m.patientExpenseCents -
                        m.specialDeductionCents +
                        m.netAdjustmentCents
                ),
                closingBalance: m.closingBalance,
                transactionCount: m.transactionCount,
            }));

        return {
            reportType,
            title: "Monthly Financial Summary Report",
            generatedAt: new Date().toISOString(),
            filter: range,
            summary: {
                periodsCount: rows.length,
                ...summarizeTransactions(filtered),
                currentFundBalance: allTimeSummary.currentBalance,
            },
            rows,
        };
    }

    if (reportType === "yearly-summary") {
        const filtered = filterByDateAndSearch(chronological);
        const byYear = {};
        for (const tx of filtered) {
            const year = tx.dateKey.slice(0, 4);
            if (!byYear[year]) {
                byYear[year] = {
                    period: year,
                    openingCents: 0,
                    incomeCents: 0,
                    patientExpenseCents: 0,
                    specialDeductionCents: 0,
                    netAdjustmentCents: 0,
                    transactionCount: 0,
                    closingBalance: tx.runningBalance,
                };
            }
            const b = byYear[year];
            const cents = toCents(tx.amount) || 0;
            b.transactionCount += 1;
            b.closingBalance = tx.runningBalance;
            if (tx.transactionType === "OPENING_BALANCE") b.openingCents += cents;
            else if (tx.transactionType === "INCOME") b.incomeCents += cents;
            else if (tx.transactionType === "PATIENT_EXPENSE") b.patientExpenseCents += cents;
            else if (tx.transactionType === "SPECIAL_DEDUCTION") b.specialDeductionCents += cents;
            else if (tx.transactionType === "ADJUSTMENT") {
                b.netAdjustmentCents += tx.direction === "DEBIT" ? -cents : cents;
            }
        }
        const rows = Object.values(byYear)
            .sort((a, b) => a.period.localeCompare(b.period))
            .map((y) => ({
                period: y.period,
                openingBalance: fromCents(y.openingCents),
                income: fromCents(y.incomeCents),
                patientExpenses: fromCents(y.patientExpenseCents),
                specialDeductions: fromCents(y.specialDeductionCents),
                netAdjustments: fromCents(y.netAdjustmentCents),
                netChange: fromCents(
                    y.openingCents +
                        y.incomeCents -
                        y.patientExpenseCents -
                        y.specialDeductionCents +
                        y.netAdjustmentCents
                ),
                closingBalance: y.closingBalance,
                transactionCount: y.transactionCount,
            }));

        return {
            reportType,
            title: "Yearly Financial Summary Report",
            generatedAt: new Date().toISOString(),
            filter: range,
            summary: {
                periodsCount: rows.length,
                ...summarizeTransactions(filtered),
                currentFundBalance: allTimeSummary.currentBalance,
            },
            rows,
        };
    }

    // Individual Patient Assistance Statement
    if (!query.patientId) {
        throw createHttpError(
            400,
            "Please select a patient to generate an Individual Patient Assistance Statement"
        );
    }
    const patient = await findPatientByIdOrCode(query.patientId);
    if (!patient) {
        throw createHttpError(404, "Selected patient not found");
    }

    const patientRows = filterByDateAndSearch(
        chronological.filter((tx) => String(tx.patient || "") === String(patient._id))
    );
    const activeTotalCents = patientRows
        .filter((r) => r.transactionType === "PATIENT_EXPENSE" && !r.isReversed)
        .reduce((s, r) => s + (toCents(r.amount) || 0), 0);

    return {
        reportType,
        title: `Individual Patient Assistance Statement — ${patient.fullName} (${patient.patientId})`,
        generatedAt: new Date().toISOString(),
        filter: range,
        patient: typeof patient.toObject === "function" ? patient.toObject() : patient,
        summary: {
            totalReceived: fromCents(activeTotalCents),
            assistanceCount: patientRows.filter(
                (r) => r.transactionType === "PATIENT_EXPENSE" && !r.isReversed
            ).length,
            recordCount: patientRows.length,
            currentFundBalance: allTimeSummary.currentBalance,
        },
        rows: patientRows,
    };
}

// =====================================================
// AUDIT LOGS
// =====================================================

async function listAuditLogs(query = {}) {
    const filter = {};
    if (query.action && String(query.action).trim()) {
        filter.action = String(query.action).trim();
    }
    if (query.entityType && String(query.entityType).trim()) {
        filter.entityType = String(query.entityType).trim();
    }
    if (query.entityId && String(query.entityId).trim()) {
        filter.entityId = String(query.entityId).trim().toUpperCase();
    }
    if (query.startDate || query.endDate) {
        filter.createdAt = {};
        if (query.startDate) {
            filter.createdAt.$gte = colomboDayBoundary(query.startDate, "start");
        }
        if (query.endDate) {
            filter.createdAt.$lte = colomboDayBoundary(query.endDate, "end");
        }
    }
    if (query.search && String(query.search).trim()) {
        const regex = new RegExp(escapeRegex(String(query.search).trim()), "i");
        filter.$or = [
            { message: regex },
            { entityId: regex },
            { action: regex },
            { reason: regex },
            { performedByName: regex },
        ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 40));
    const skip = (page - 1) * limit;

    const [logs, total] = await Promise.all([
        MedicalFundAuditLog.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        MedicalFundAuditLog.countDocuments(filter),
    ]);

    return {
        logs,
        pagination: {
            page,
            limit,
            total,
            totalPages: Math.max(1, Math.ceil(total / limit)),
        },
    };
}

module.exports = {
    getMedicalFundSettingsOverview,
    setInitialOpeningBalance,
    createFundAdjustment,
    updateMedicalFundSettings,
    createPatient,
    updatePatient,
    listPatients,
    getPatientProfile,
    createIncome,
    updateIncome,
    listIncome,
    createPatientExpense,
    updatePatientExpense,
    listPatientExpenses,
    createSpecialDeduction,
    updateSpecialDeduction,
    listSpecialDeductions,
    getTransactionDetails,
    reverseTransaction,
    getCashbook,
    getDashboardData,
    generateReportData,
    listAuditLogs,
    computeAuthoritativeSummary,
    formatTransactionTypeLabel,
};
