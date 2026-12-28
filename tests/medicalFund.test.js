const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const Counter = require("../models/Counter");
const MedicalPatient = require("../models/MedicalPatient");
const MedicalFundTransaction = require("../models/MedicalFundTransaction");
const MedicalFundSettings = require("../models/MedicalFundSettings");
const MedicalFundAuditLog = require("../models/MedicalFundAuditLog");
const Income = require("../models/Income");
const Expense = require("../models/Expense");
const Payment = require("../models/Payment");
const Family = require("../models/Family");
const Member = require("../models/Member");

const medicalFundService = require("../services/medicalFundService");
const medicalFundController = require("../controllers/medicalFundController");
const medicalFundRoutes = require("../routes/medicalFundRoutes");
const {
    generateMedicalReportPDFBuffer,
    generateTransactionReceiptPDFBuffer,
    generateMedicalReportExcelXml,
} = require("../services/medicalFundExportService");
const {
    authorizeMedicalPermission,
    authorizeAnyMedicalPermission,
} = require("../middleware/medicalFundPermissionMiddleware");

let store;

function matchesFilter(doc, filter = {}) {
    if (!filter || Object.keys(filter).length === 0) return true;
    for (const [key, cond] of Object.entries(filter)) {
        if (key === "$or") {
            const ok = cond.some((sub) => matchesFilter(doc, sub));
            if (!ok) return false;
            continue;
        }
        const val = key.split(".").reduce((acc, part) => (acc ? acc[part] : undefined), doc);
        if (cond && typeof cond === "object" && !(cond instanceof Date) && !(cond instanceof RegExp)) {
            if ("$regex" in cond) {
                const flags = cond.$options || "";
                const re = new RegExp(cond.$regex, flags);
                if (!re.test(String(val ?? ""))) return false;
                continue;
            }
            if ("$ne" in cond) {
                if (val === cond.$ne) return false;
                continue;
            }
            if ("$gt" in cond) {
                if (!(Number(val) > Number(cond.$gt))) return false;
                continue;
            }
            if ("$gte" in cond || "$lte" in cond) {
                const target = val instanceof Date || key.toLowerCase().includes("date") || key === "createdAt"
                    ? new Date(val).getTime()
                    : Number(val);
                if ("$gte" in cond) {
                    const bound = cond.$gte instanceof Date ? cond.$gte.getTime() : Number(cond.$gte);
                    if (!(target >= bound)) return false;
                }
                if ("$lte" in cond) {
                    const bound = cond.$lte instanceof Date ? cond.$lte.getTime() : Number(cond.$lte);
                    if (!(target <= bound)) return false;
                }
                continue;
            }
        }
        if (cond instanceof RegExp) {
            if (!cond.test(String(val ?? ""))) return false;
        } else if (String(val ?? "") !== String(cond ?? "")) {
            return false;
        }
    }
    return true;
}

function makeQuery(getResultFn) {
    let sortSpec = null;
    let skipCount = 0;
    let limitCount = null;

    const execute = async () => {
        let res = await getResultFn();
        if (Array.isArray(res)) {
            res = [...res];
            if (sortSpec) {
                res.sort((a, b) => {
                    for (const [field, dir] of Object.entries(sortSpec)) {
                        const va = a[field] instanceof Date ? a[field].getTime() : a[field];
                        const vb = b[field] instanceof Date ? b[field].getTime() : b[field];
                        if (va < vb) return dir === 1 ? -1 : 1;
                        if (va > vb) return dir === 1 ? 1 : -1;
                    }
                    return 0;
                });
            }
            if (skipCount > 0) res = res.slice(skipCount);
            if (limitCount !== null) res = res.slice(0, limitCount);
        }
        return res;
    };

    const query = {
        sort(spec) {
            sortSpec = spec;
            return query;
        },
        skip(n) {
            skipCount = n;
            return query;
        },
        limit(n) {
            limitCount = n;
            return query;
        },
        select() {
            return query;
        },
        session() {
            return query;
        },
        lean() {
            return execute().then((res) => JSON.parse(JSON.stringify(res)));
        },
        then(onFulfilled, onRejected) {
            return execute().then(onFulfilled, onRejected);
        },
    };
    return query;
}

function installInMemoryStore() {
    let seq = 1;
    store = {
        counters: {},
        settings: [],
        patients: [],
        transactions: [],
        auditLogs: [],
    };

    const wrap = (collection, doc) => {
        doc.toObject = function () {
            const copy = { ...this };
            delete copy.save;
            delete copy.toObject;
            return JSON.parse(JSON.stringify(copy));
        };
        doc.save = async function () {
            this.updatedAt = new Date();
            const idx = collection.findIndex((item) => item._id === this._id);
            if (idx >= 0) collection[idx] = this;
            else collection.push(this);
            return this;
        };
        return doc;
    };

    Counter.findOneAndUpdate = async (filter) => {
        const key = filter._id;
        store.counters[key] = (store.counters[key] || 0) + 1;
        return { _id: key, sequence: store.counters[key] };
    };

    MedicalFundSettings.findOne = (filter = {}) =>
        makeQuery(async () => store.settings.find((s) => matchesFilter(s, filter)) || null);
    MedicalFundSettings.create = async (data) => {
        const defaults = {
            settingsKey: "default",
            openingBalance: 0,
            openingBalanceSet: false,
            currentBalance: 0,
            incomeCategories: [...MedicalFundSettings.DEFAULT_INCOME_CATEGORIES],
            deductionCategories: [...MedicalFundSettings.DEFAULT_DEDUCTION_CATEGORIES],
            expenseReasons: [...MedicalFundSettings.DEFAULT_EXPENSE_REASONS],
            paymentMethods: [...MedicalFundSettings.DEFAULT_PAYMENT_METHODS],
            rolePermissions: JSON.parse(JSON.stringify(MedicalFundSettings.DEFAULT_ROLE_PERMISSIONS)),
        };
        const doc = wrap(store.settings, {
            _id: `650000000000000000000${String(seq++).padStart(3, "0")}`,
            ...defaults,
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
        });
        store.settings.push(doc);
        return doc;
    };

    MedicalPatient.findOne = (filter = {}) =>
        makeQuery(async () => store.patients.find((p) => matchesFilter(p, filter)) || null);
    MedicalPatient.findById = (id) =>
        makeQuery(async () => store.patients.find((p) => String(p._id) === String(id)) || null);
    MedicalPatient.find = (filter = {}) =>
        makeQuery(async () => store.patients.filter((p) => matchesFilter(p, filter)));
    MedicalPatient.countDocuments = async (filter = {}) =>
        store.patients.filter((p) => matchesFilter(p, filter)).length;
    MedicalPatient.create = async (data) => {
        const doc = wrap(store.patients, {
            _id: `651000000000000000000${String(seq++).padStart(3, "0")}`,
            totalAssistanceReceived: 0,
            assistanceCount: 0,
            lastAssistanceDate: null,
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
        });
        store.patients.push(doc);
        return doc;
    };

    MedicalFundTransaction.findOne = (filter = {}) =>
        makeQuery(async () => store.transactions.find((t) => matchesFilter(t, filter)) || null);
    MedicalFundTransaction.findById = (id) =>
        makeQuery(async () => store.transactions.find((t) => String(t._id) === String(id)) || null);
    MedicalFundTransaction.find = (filter = {}) =>
        makeQuery(async () => store.transactions.filter((t) => matchesFilter(t, filter)));
    MedicalFundTransaction.countDocuments = async (filter = {}) =>
        store.transactions.filter((t) => matchesFilter(t, filter)).length;
    MedicalFundTransaction.create = async (data) => {
        if (data.idempotencyKey) {
            const dup = store.transactions.find((t) => t.idempotencyKey === data.idempotencyKey);
            if (dup) throw new Error("Duplicate idempotencyKey");
        }
        const doc = wrap(store.transactions, {
            _id: `652000000000000000000${String(seq++).padStart(3, "0")}`,
            isReversed: false,
            reversedByTransactionId: null,
            editCount: 0,
            ...data,
            createdAt: new Date(Date.now() + seq * 10),
            updatedAt: new Date(),
        });
        store.transactions.push(doc);
        return doc;
    };

    MedicalFundAuditLog.find = (filter = {}) =>
        makeQuery(async () => store.auditLogs.filter((l) => matchesFilter(l, filter)));
    MedicalFundAuditLog.countDocuments = async (filter = {}) =>
        store.auditLogs.filter((l) => matchesFilter(l, filter)).length;
    MedicalFundAuditLog.create = async (data) => {
        const doc = {
            _id: `653000000000000000000${String(seq++).padStart(3, "0")}`,
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
        };
        store.auditLogs.push(doc);
        return doc;
    };
}

const superAdmin = { _id: "659000000000000000000001", name: "Chief Trustee", email: "chief@mjmk.lk", role: "superadmin" };
const regularAdmin = { _id: "659000000000000000000002", name: "Masjid Secretary", email: "sec@mjmk.lk", role: "admin" };
const cashierUser = { _id: "659000000000000000000003", name: "Desk Cashier", email: "cashier@mjmk.lk", role: "cashier" };

describe("Separate Medical Fund Management & Cashbook Module", () => {
    beforeEach(() => {
        installInMemoryStore();
    });

    it("1. Sets initial opening balance once, locks edits once transactions exist, and supports audited adjustments", async () => {
        const ob = await medicalFundService.setInitialOpeningBalance(
            { amount: 50000, date: "2026-01-01", notes: "Initial Medical Fund Reserve" },
            superAdmin
        );
        assert.equal(ob.transaction.transactionId, "MF-OB-00001");
        assert.equal(ob.transaction.amount, 50000);
        assert.equal(ob.settings.currentBalance, 50000);

        // Silent change of opening balance must be rejected
        await assert.rejects(
            () => medicalFundService.setInitialOpeningBalance({ amount: 75000, date: "2026-01-01" }, superAdmin),
            /locked/i
        );

        // Audited adjustment works cleanly
        const adj = await medicalFundService.createFundAdjustment(
            {
                amount: 5000,
                direction: "CREDIT",
                date: "2026-01-02",
                reason: "Reconciled prior year petty cash reserve",
            },
            superAdmin
        );
        assert.equal(adj.transaction.transactionId, "MF-ADJ-00001");
        assert.equal(adj.currentBalance, 55000);
    });

    it("2. Registers, searches, edits patients separately and tracks medical assistance totals", async () => {
        const p1 = await medicalFundService.createPatient(
            {
                fullName: "Mohamed A",
                age: 54,
                contactNumber: "0771234567",
                disease: "Kidney Disease",
                address: "Koledanda, Weligama",
                registrationDate: "2026-02-01",
                notes: "Weekly dialysis support",
            },
            regularAdmin
        );
        assert.equal(p1.patientId, "PAT-00001");
        assert.equal(p1.status, "Active");

        const p2 = await medicalFundService.createPatient(
            {
                fullName: "Fathima N",
                age: 38,
                contactNumber: "0719876543",
                disease: "Cardiac Care",
                registrationDate: "2026-02-02",
            },
            regularAdmin
        );
        assert.equal(p2.patientId, "PAT-00002");

        const searchByCode = await medicalFundService.listPatients({ search: "PAT-00001" });
        assert.equal(searchByCode.patients.length, 1);
        assert.equal(searchByCode.patients[0].fullName, "Mohamed A");

        const searchByPhone = await medicalFundService.listPatients({ search: "071987" });
        assert.equal(searchByPhone.patients.length, 1);
        assert.equal(searchByPhone.patients[0].fullName, "Fathima N");

        const updated = await medicalFundService.updatePatient(
            p1.patientId,
            { disease: "Chronic Kidney Disease (Stage 4)", status: "Active" },
            regularAdmin
        );
        assert.equal(updated.disease, "Chronic Kidney Disease (Stage 4)");
        assert.ok(store.auditLogs.some((l) => l.action === "PATIENT_UPDATED" && l.entityId === "PAT-00001"));
    });

    it("3. Executes the exact cashbook scenario (Opening 50k + Income 10k - PatientA 15k - PatientB 5k - Deduction 2k = 38k)", async () => {
        await medicalFundService.setInitialOpeningBalance(
            { amount: 50000, date: "2026-03-01" },
            superAdmin
        );

        const patientA = await medicalFundService.createPatient(
            { fullName: "Patient A", age: 45, contactNumber: "0770001111", disease: "Kidney Disease", registrationDate: "2026-03-01" },
            regularAdmin
        );
        const patientB = await medicalFundService.createPatient(
            { fullName: "Patient B", age: 62, contactNumber: "0770002222", disease: "Diabetes Medication", registrationDate: "2026-03-01" },
            regularAdmin
        );

        await medicalFundService.createIncome(
            {
                date: "2026-03-05",
                category: "General Medical Fund Donation",
                description: "Jummah Medical Collection",
                donorName: "Anonymous Donor",
                amount: 10000,
                paymentMethod: "Cash",
            },
            regularAdmin
        );

        await medicalFundService.createPatientExpense(
            {
                date: "2026-03-08",
                patientId: patientA.patientId,
                amount: 15000,
                reason: "Medical Treatment Assistance",
                description: "Treatment session",
                paymentMethod: "Cash",
            },
            regularAdmin
        );

        await medicalFundService.createPatientExpense(
            {
                date: "2026-03-10",
                patientId: patientB.patientId,
                amount: 5000,
                reason: "Medication & Pharmacy",
                description: "Monthly medicine",
                paymentMethod: "Bank Transfer",
            },
            regularAdmin
        );

        await medicalFundService.createSpecialDeduction(
            {
                date: "2026-03-12",
                amount: 2000,
                category: "Administrative Medical Fund Expense",
                reason: "Medical voucher printing & bank charge",
                authorizedBy: "Chief Trustee",
            },
            regularAdmin
        );

        const cashbookAsc = await medicalFundService.getCashbook({ sort: "asc", paginate: "false" });
        assert.equal(cashbookAsc.currentFundBalance, 38000);
        assert.deepEqual(
            cashbookAsc.entries.map((e) => e.runningBalance),
            [50000, 60000, 45000, 40000, 38000]
        );

        // Descending sort must preserve exact historical running balance on each entry!
        const cashbookDesc = await medicalFundService.getCashbook({ sort: "desc", paginate: "false" });
        assert.deepEqual(
            cashbookDesc.entries.map((e) => e.runningBalance),
            [38000, 40000, 45000, 60000, 50000]
        );

        // Date-range filtering computes brought-forward balance accurately
        const midMonthCb = await medicalFundService.getCashbook({
            startDate: "2026-03-08",
            endDate: "2026-03-12",
            sort: "asc",
        });
        assert.equal(midMonthCb.broughtForwardBalance, 60000);
        assert.equal(midMonthCb.closingBalance, 38000);
        assert.equal(midMonthCb.entries.length, 3);

        // Patient profile reflects exact assistance history
        const profA = await medicalFundService.getPatientProfile(patientA.patientId);
        assert.equal(profA.patient.totalAssistanceReceived, 15000);
        assert.equal(profA.patient.assistanceCount, 1);
    });

    it("4. Rejects insufficient-balance expenses by default and enforces authorized overdraft approval", async () => {
        await medicalFundService.setInitialOpeningBalance({ amount: 10000, date: "2026-04-01" }, superAdmin);
        const patient = await medicalFundService.createPatient(
            { fullName: "Tariq M", age: 31, contactNumber: "0775554444", disease: "Emergency Surgery", registrationDate: "2026-04-01" },
            regularAdmin
        );

        // Default behavior rejects insufficient balance
        await assert.rejects(
            () =>
                medicalFundService.createPatientExpense(
                    {
                        date: "2026-04-02",
                        patientId: patient.patientId,
                        amount: 15000,
                        reason: "Emergency Surgery",
                    },
                    regularAdmin
                ),
            (err) => err.code === "INSUFFICIENT_BALANCE" && err.statusCode === 400
        );

        // Regular admin CANNOT approve overdraft
        await assert.rejects(
            () =>
                medicalFundService.createPatientExpense(
                    {
                        date: "2026-04-02",
                        patientId: patient.patientId,
                        amount: 15000,
                        reason: "Emergency Surgery",
                        allowOverdraft: true,
                        overdraftReason: "Urgent hospital bill",
                    },
                    regularAdmin
                ),
            (err) => err.statusCode === 403
        );

        // Superadmin CAN explicitly approve overdraft with written justification
        const overdraftTx = await medicalFundService.createPatientExpense(
            {
                date: "2026-04-02",
                patientId: patient.patientId,
                amount: 15000,
                reason: "Emergency Surgery",
                allowOverdraft: true,
                overdraftReason: "Emergency life-saving surgery approved by trustee board",
            },
            superAdmin
        );
        assert.equal(overdraftTx.currentBalance, -5000);
        assert.equal(overdraftTx.transaction.overdraftApproved, true);
        assert.ok(store.auditLogs.some((l) => l.action === "OVERDRAFT_APPROVED"));
    });

    it("5. Prevents duplicate idempotency submissions, audits edits, and reverses via adjustment instead of deletion", async () => {
        await medicalFundService.setInitialOpeningBalance({ amount: 25000, date: "2026-05-01" }, superAdmin);

        const key = "idem-inc-001";
        const inc = await medicalFundService.createIncome(
            {
                date: "2026-05-02",
                category: "Individual Donation",
                description: "Donor support",
                donorName: "Haji Ismail",
                amount: 10000,
                idempotencyKey: key,
            },
            regularAdmin
        );
        assert.equal(inc.currentBalance, 35000);

        await assert.rejects(
            () =>
                medicalFundService.createIncome(
                    {
                        date: "2026-05-02",
                        category: "Individual Donation",
                        description: "Donor support",
                        donorName: "Haji Ismail",
                        amount: 10000,
                        idempotencyKey: key,
                    },
                    regularAdmin
                ),
            (err) => err.code === "DUPLICATE_TRANSACTION" && err.statusCode === 409
        );

        // Edit income upward with audit reason
        const edited = await medicalFundService.updateIncome(
            inc.transaction.transactionId,
            { amount: 12000, editReason: "Corrected cheque amount from bank slip" },
            regularAdmin
        );
        assert.equal(edited.currentBalance, 37000);
        assert.ok(store.auditLogs.some((l) => l.action === "INCOME_UPDATED" && l.changes.length > 0));

        // Reverse via audited adjustment transaction
        const reversed = await medicalFundService.reverseTransaction(
            inc.transaction.transactionId,
            { reason: "Cheque dishonoured by bank" },
            superAdmin
        );
        assert.equal(reversed.currentBalance, 25000);
        assert.equal(reversed.originalTransaction.isReversed, true);
        assert.equal(reversed.reversalTransaction.direction, "DEBIT");
    });

    it("6. Generates all 8 financial reports, PDF buffers, Excel XML, and enforces role permissions without touching main mosque models", async () => {
        await medicalFundService.setInitialOpeningBalance({ amount: 40000, date: "2026-06-01" }, superAdmin);
        const patient = await medicalFundService.createPatient(
            { fullName: "Zainab K", age: 60, contactNumber: "0778889999", disease: "Eye Surgery", registrationDate: "2026-06-01" },
            regularAdmin
        );
        const inc = await medicalFundService.createIncome(
            { date: "2026-06-03", category: "Special Donation", description: "Medical drive", donorName: "Trust Member", amount: 15000 },
            regularAdmin
        );
        await medicalFundService.createPatientExpense(
            { date: "2026-06-05", patientId: patient.patientId, amount: 12000, reason: "Cataract surgery" },
            regularAdmin
        );
        await medicalFundService.createSpecialDeduction(
            { date: "2026-06-06", amount: 1500, category: "Bank Charges", reason: "Account maintenance", authorizedBy: "Treasurer" },
            regularAdmin
        );

        const dash = await medicalFundService.getDashboardData({ dateFilter: "all" }, regularAdmin);
        assert.equal(dash.allTime.currentBalance, 41500);
        assert.equal(dash.patients.totalRegistered, 1);
        assert.equal(dash.patients.patientsAssistedAllTime, 1);

        const reportTypes = [
            "income",
            "patient-assistance",
            "expense",
            "deduction",
            "cashbook",
            "monthly-summary",
            "yearly-summary",
            "patient-statement",
        ];

        for (const reportType of reportTypes) {
            const report = await medicalFundService.generateReportData({
                reportType,
                patientId: patient.patientId,
            });
            assert.equal(report.reportType, reportType);
            const pdf = await generateMedicalReportPDFBuffer(report);
            assert.ok(Buffer.isBuffer(pdf) && pdf.slice(0, 4).toString() === "%PDF");
            const xls = generateMedicalReportExcelXml(report);
            assert.ok(xls.includes("<Workbook") && xls.includes("Muhiyaddeen Jumma Masjid"));
        }

        const voucherPdf = await generateTransactionReceiptPDFBuffer(inc.transaction);
        assert.ok(Buffer.isBuffer(voucherPdf) && voucherPdf.slice(0, 4).toString() === "%PDF");

        // Enforce permission middleware: cashier is blocked from viewing Medical Fund or Patient data
        const viewGuard = authorizeMedicalPermission("VIEW_MEDICAL_FUND");
        const patientGuard = authorizeAnyMedicalPermission("MANAGE_PATIENTS", "ADD_PATIENT_EXPENSE", "VIEW_REPORTS");
        let statusCode = 0;
        let nextCalled = false;

        await viewGuard(
            { user: cashierUser },
            { status: (c) => { statusCode = c; return { json: () => {} }; } },
            () => { nextCalled = true; }
        );
        assert.equal(statusCode, 403);
        assert.equal(nextCalled, false);

        statusCode = 0;
        await patientGuard(
            { user: cashierUser },
            { status: (c) => { statusCode = c; return { json: () => {} }; } },
            () => { nextCalled = true; }
        );
        assert.equal(statusCode, 403);
        assert.equal(nextCalled, false);

        // Verify strict separation: existing main mosque models remain completely untouched
        assert.ok(Income && Expense && Payment && Family && Member);
        assert.notEqual(MedicalFundTransaction.modelName, Income.modelName);
        assert.notEqual(MedicalPatient.modelName, Member.modelName);
    });

    it("7. Exercises medicalFundController HTTP endpoints & validates router setup", async () => {
        assert.ok(medicalFundRoutes && Array.isArray(medicalFundRoutes.stack));
        assert.ok(medicalFundRoutes.stack.length >= 20);

        const invoke = async (handler, { body = {}, query = {}, params = {}, user = superAdmin } = {}) => {
            const resState = { statusCode: 200, headers: {}, body: null };
            const req = { body, query, params, user, headers: {}, ip: "127.0.0.1" };
            const res = {
                status(code) {
                    resState.statusCode = code;
                    return res;
                },
                setHeader(k, v) {
                    resState.headers[k] = v;
                },
                json(payload) {
                    resState.body = payload;
                    return res;
                },
                send(payload) {
                    resState.body = payload;
                    return res;
                },
            };
            await handler(req, res);
            return resState;
        };

        const obRes = await invoke(medicalFundController.setOpeningBalance, {
            body: { amount: 20000, date: "2026-07-01" },
        });
        assert.equal(obRes.statusCode, 201);

        const patRes = await invoke(medicalFundController.createPatient, {
            body: { fullName: "Hassan R", age: 40, contactNumber: "0771112222", disease: "Asthma" },
        });
        assert.equal(patRes.statusCode, 201);
        const patId = patRes.body.patient.patientId;

        const incRes = await invoke(medicalFundController.createIncome, {
            body: {
                date: "2026-07-02",
                category: "Individual Donation",
                description: "Cash donation",
                donorName: "Brother Ali",
                amount: 5000,
            },
        });
        assert.equal(incRes.statusCode, 201);

        // Exceeds Rs. 25,000 balance -> 400
        const badExpRes = await invoke(medicalFundController.createExpense, {
            body: {
                date: "2026-07-03",
                patientId: patId,
                amount: 30000,
                reason: "Hospital bill",
            },
        });
        assert.equal(badExpRes.statusCode, 400);
        assert.equal(badExpRes.body.code, "INSUFFICIENT_BALANCE");

        const goodExpRes = await invoke(medicalFundController.createExpense, {
            body: {
                date: "2026-07-03",
                patientId: patId,
                amount: 8000,
                reason: "Medication",
            },
        });
        assert.equal(goodExpRes.statusCode, 201);

        const cbRes = await invoke(medicalFundController.getCashbook, { query: { sort: "asc" } });
        assert.equal(cbRes.statusCode, 200);
        assert.equal(cbRes.body.currentFundBalance, 17000);

        const pdfRes = await invoke(medicalFundController.exportReportPDF, {
            query: { reportType: "cashbook" },
        });
        assert.equal(pdfRes.statusCode, 200);
        assert.equal(pdfRes.headers["Content-Type"], "application/pdf");

        const xlsRes = await invoke(medicalFundController.exportReportExcel, {
            query: { reportType: "cashbook" },
        });
        assert.equal(xlsRes.statusCode, 200);
        assert.ok(String(xlsRes.headers["Content-Type"]).includes("application/vnd.ms-excel"));
    });
});
