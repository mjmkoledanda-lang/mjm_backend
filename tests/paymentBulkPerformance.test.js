const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const Payment = require("../models/Payment");
const Family = require("../models/Family");
const ActivityLog = require("../models/ActivityLog");
const paymentController = require("../controllers/paymentController");

let seq = 1;
const oid = () => {
    const hex = String(seq++).padStart(24, "0");
    return hex;
};

function makeQuery(getResultFn, storeRef = null) {
    let sortSpec = null;
    let populateField = null;
    const execute = async () => {
        let res = await getResultFn();
        if (Array.isArray(res) && sortSpec) {
            res = [...res].sort((a, b) => {
                for (const [k, dir] of Object.entries(sortSpec)) {
                    const va = Number(a[k]);
                    const vb = Number(b[k]);
                    if (va < vb) return dir === 1 ? -1 : 1;
                    if (va > vb) return dir === 1 ? 1 : -1;
                }
                return 0;
            });
        }
        if (populateField === "family" && storeRef) {
            const populateOne = (item) => {
                if (!item || typeof item !== "object") return item;
                const fam =
                    storeRef.families.find((f) => String(f._id) === String(item.family)) || null;
                return { ...item, family: fam };
            };
            res = Array.isArray(res) ? res.map(populateOne) : populateOne(res);
        }
        return res;
    };

    const q = {
        select() {
            return q;
        },
        sort(spec) {
            sortSpec = spec;
            return q;
        },
        populate(field) {
            populateField = field;
            return q;
        },
        lean() {
            return execute().then((r) => (r ? JSON.parse(JSON.stringify(r)) : r));
        },
        then(onFulfilled, onRejected) {
            return execute().then(onFulfilled, onRejected);
        }
    };
    return q;
}

function setupPaymentStore() {
    const store = {
        families: [],
        payments: [],
        logs: [],
        calls: {
            insertManyCount: 0,
            bulkWriteCount: 0,
            findOneCount: 0
        }
    };

    Family.findById = (id) =>
        makeQuery(async () => store.families.find((f) => String(f._id) === String(id)) || null);

    Family.findOne = (filter = {}) =>
        makeQuery(async () => {
            if (filter.$or) {
                return (
                    store.families.find((f) =>
                        filter.$or.some((sub) => {
                            if (sub.familyId !== undefined) return f.familyId === sub.familyId;
                            if (sub.nic?.$regex) {
                                return new RegExp(sub.nic.$regex, sub.nic.$options || "").test(
                                    String(f.nic || "")
                                );
                            }
                            return false;
                        })
                    ) || null
                );
            }
            return store.families[0] || null;
        });

    Family.find = () => makeQuery(async () => [...store.families]);

    Payment.findOne = async () => {
        store.calls.findOneCount++;
        return null;
    };

    Payment.find = (filter = {}) =>
        makeQuery(async () => {
            return store.payments.filter((p) => {
                if (filter.family !== undefined && String(p.family) !== String(filter.family)) {
                    return false;
                }
                if (filter.year !== undefined && Number(p.year) !== Number(filter.year)) {
                    return false;
                }
                if (filter._id?.$in) {
                    return filter._id.$in.some((id) => String(id) === String(p._id));
                }
                return true;
            });
        }, store);

    Payment.insertMany = async (docs) => {
        store.calls.insertManyCount++;
        const inserted = [];
        for (const d of docs) {
            const dup = store.payments.find(
                (p) =>
                    String(p.family) === String(d.family) &&
                    Number(p.year) === Number(d.year) &&
                    Number(p.month) === Number(d.month)
            );
            if (dup) {
                const err = new Error("Duplicate key");
                err.code = 11000;
                throw err;
            }
            const doc = { _id: oid(), ...d };
            store.payments.push(doc);
            inserted.push({ ...doc, toObject: () => ({ ...doc }) });
        }
        return inserted;
    };

    Payment.bulkWrite = async (ops) => {
        store.calls.bulkWriteCount++;
        for (const op of ops) {
            if (op.updateOne) {
                const target = store.payments.find(
                    (p) => String(p._id) === String(op.updateOne.filter._id)
                );
                if (target && op.updateOne.update.$set) {
                    Object.assign(target, op.updateOne.update.$set);
                }
            }
        }
        return { modifiedCount: ops.length };
    };

    Payment.findByIdAndDelete = (id) =>
        makeQuery(async () => {
            const idx = store.payments.findIndex((p) => String(p._id) === String(id));
            if (idx === -1) return null;
            const [removed] = store.payments.splice(idx, 1);
            const fam = store.families.find((f) => String(f._id) === String(removed.family)) || null;
            return { ...removed, family: fam };
        });

    Payment.deleteMany = async (filter = {}) => {
        const ids = filter._id?.$in || [];
        const before = store.payments.length;
        store.payments = store.payments.filter(
            (p) => !ids.some((id) => String(id) === String(p._id))
        );
        return { deletedCount: before - store.payments.length };
    };

    Payment.aggregate = async () => {
        const grouped = new Map();
        for (const p of store.payments) {
            if (Number(p.year) >= 2020 && Number(p.amount) > 0) {
                const famKey = String(p.family);
                if (!grouped.has(famKey)) grouped.set(famKey, new Set());
                grouped.get(famKey).add(`${p.year}_${p.month}`);
            }
        }
        return Array.from(grouped.entries()).map(([famId, set]) => ({
            _id: famId,
            paidMonthsCount: set.size
        }));
    };

    ActivityLog.create = async (entry) => {
        store.logs.push(entry);
        return entry;
    };

    return store;
}

function invoke(handler, { body = {}, params = {}, query = {}, user = null } = {}) {
    return new Promise((resolve, reject) => {
        const resState = { statusCode: 200, body: null };
        const req = {
            body,
            params,
            query,
            user: user || { _id: oid(), name: "Cashier", email: "c@mjmk.lk", role: "cashier" },
            headers: {}
        };
        const res = {
            status(code) {
                resState.statusCode = code;
                return res;
            },
            json(payload) {
                resState.body = payload;
                resolve(resState);
                return res;
            }
        };
        Promise.resolve(handler(req, res)).catch(reject);
    });
}

describe("Fast Payment Marking & Summary Controller", () => {
    let store;
    let familyA;

    beforeEach(() => {
        store = setupPaymentStore();
        familyA = {
            _id: new mongoose.Types.ObjectId().toString(),
            familyId: "F001",
            headName: "Abdul Rahman",
            nic: "199012345678",
            monthlyAmount: 500,
            manualArrears: 1000
        };
        store.families.push(familyA);
    });

    it("1. Marks 36 months in a single insertMany call (0 sequential findOne queries)", async () => {
        // Seed 2020..2023 as already paid (48 months)
        for (let y = 2020; y <= 2023; y++) {
            for (let m = 1; m <= 12; m++) {
                store.payments.push({
                    _id: oid(),
                    family: familyA._id,
                    year: y,
                    month: m,
                    amount: 500,
                    paidDate: new Date("2023-12-15T00:00:00Z"),
                    receiptPrinted: false
                });
            }
        }

        const res = await invoke(paymentController.markBulkPayments, {
            body: {
                family: familyA._id,
                upToYear: 2026,
                upToMonth: 12,
                includeSummary: true
            }
        });

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.payments.length, 36);
        assert.equal(store.calls.insertManyCount, 1);
        assert.equal(store.calls.findOneCount, 0);
        assert.equal(res.body.payments[0].year, 2024);
        assert.equal(res.body.payments[0].month, 1);
        assert.equal(res.body.payments[35].year, 2026);
        assert.equal(res.body.payments[35].month, 12);
        assert.equal(res.body.summary.lastPaidYear, 2026);
        assert.equal(res.body.summary.lastPaidMonth, "12/2026");
        assert.equal(res.body.summary.paidMonthsCount, 84);
        assert.equal(res.body.summary.payments.length, 84);
    });

    it("2. Supports legacy { months: [...] } format and bulk-updates zero-amount existing docs", async () => {
        store.payments.push({
            _id: oid(),
            family: familyA._id,
            year: 2026,
            month: 1,
            amount: 0,
            paidDate: new Date("2026-01-01T00:00:00Z")
        });

        const res = await invoke(paymentController.markBulkPayments, {
            body: {
                family: familyA._id,
                months: [
                    { year: 2026, month: 1 },
                    { year: 2026, month: 2 },
                    { year: 2026, month: 3 }
                ]
            }
        });

        assert.equal(res.statusCode, 200);
        assert.ok(Array.isArray(res.body));
        assert.equal(res.body.length, 3);
        assert.equal(res.body[0].amount, 500);
        assert.equal(store.calls.bulkWriteCount, 1);
        assert.equal(store.calls.insertManyCount, 1);
    });

    it("3. Returns lastPaidYear (and null when no payments) in getPaymentSummary", async () => {
        const emptyRes = await invoke(paymentController.getPaymentSummary, {
            params: { familyId: "F001" }
        });
        assert.equal(emptyRes.statusCode, 200);
        assert.equal(emptyRes.body.lastPaidYear, null);
        assert.deepEqual(emptyRes.body.payments, []);

        store.payments.push(
            { _id: oid(), family: familyA._id, year: 2023, month: 5, amount: 500, paidDate: new Date() },
            { _id: oid(), family: familyA._id, year: 2025, month: 8, amount: 500, paidDate: new Date() }
        );

        const populatedRes = await invoke(paymentController.getPaymentSummary, {
            params: { familyId: "F001" }
        });
        assert.equal(populatedRes.statusCode, 200);
        assert.equal(populatedRes.body.lastPaidYear, 2025);
        assert.equal(populatedRes.body.lastPaidMonth, "8/2025");
        assert.equal(populatedRes.body.payments.length, 2);
    });

    it("4. Single delete and bulk delete return updated summary when includeSummary is set", async () => {
        const p1 = { _id: oid(), family: familyA._id, year: 2027, month: 1, amount: 500, paidDate: new Date() };
        const p2 = { _id: oid(), family: familyA._id, year: 2027, month: 2, amount: 500, paidDate: new Date() };
        const p3 = { _id: oid(), family: familyA._id, year: 2026, month: 12, amount: 500, paidDate: new Date() };
        store.payments.push(p1, p2, p3);

        const singleDel = await invoke(paymentController.deletePayment, {
            params: { id: p2._id },
            query: { includeSummary: "true" }
        });
        assert.equal(singleDel.statusCode, 200);
        assert.equal(singleDel.body.summary.lastPaidMonth, "1/2027");

        const bulkDel = await invoke(paymentController.deleteBulkPayments, {
            body: { paymentIds: [p1._id], includeSummary: true }
        });
        assert.equal(bulkDel.statusCode, 200);
        assert.equal(bulkDel.body.deletedCount, 1);
        assert.equal(bulkDel.body.summary.lastPaidYear, 2026);
        assert.equal(bulkDel.body.summary.lastPaidMonth, "12/2026");
    });

    it("5. Computes total arrears across all families accurately", async () => {
        const familyB = {
            _id: new mongoose.Types.ObjectId().toString(),
            familyId: "F002",
            headName: "Mohamed",
            monthlyAmount: 300,
            manualArrears: 500
        };
        store.families.push(familyB);
        store.payments.push({
            _id: oid(),
            family: familyA._id,
            year: 2020,
            month: 1,
            amount: 500,
            paidDate: new Date()
        });

        const res = await invoke(paymentController.getTotalArrearsAllFamilies);
        assert.equal(res.statusCode, 200);

        const now = new Date();
        const totalMonths = (now.getFullYear() - 2020) * 12 + (now.getMonth() + 1);
        const expectedA = Math.max(0, totalMonths - 1) * 500 + 1000;
        const expectedB = totalMonths * 300 + 500;
        assert.equal(res.body.totalArrears, expectedA + expectedB);
    });
});
