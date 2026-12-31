const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const Payment = require("../models/Payment");
const Family = require("../models/Family");
const Income = require("../models/Income");
const Expense = require("../models/Expense");
const AccountAdjustment = require("../models/AccountAdjustment");
const ActivityLog = require("../models/ActivityLog");

const paymentController = require("../controllers/paymentController");
const accountsController = require("../controllers/accountsController");

function createRes() {
    return {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        }
    };
}

function makeChainQuery(getResultFn, storeRef = null) {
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

describe("Cashbook synchronization when marking and unmarking monthly payments", () => {
    let store;
    let seq;

    const oid = () => String(seq++).padStart(24, "0");

    beforeEach(() => {
        seq = 1;
        store = {
            families: [
                {
                    _id: "000000000000000000000010",
                    familyId: "F010",
                    headName: "Cashbook Family",
                    monthlyAmount: 300,
                    previousMonthlyAmount: 200,
                    monthlyAmountEffectiveYear: 2027,
                    manualArrears: 0
                }
            ],
            payments: [],
            incomes: [],
            expenses: [],
            adjustments: []
        };

        Family.findById = (id) =>
            makeQueryWith(store, () => store.families.find((f) => String(f._id) === String(id)) || null);

        function makeQueryWith(s, fn) {
            return makeChainQuery(async () => fn(), s);
        }

        Payment.find = (filter = {}) =>
            makeChainQuery(async () => {
                return store.payments.filter((p) => {
                    if (filter.family !== undefined && String(p.family) !== String(filter.family)) {
                        return false;
                    }
                    if (filter.paidDate) {
                        const t = new Date(p.paidDate).getTime();
                        if (filter.paidDate.$gte && t < filter.paidDate.$gte.getTime()) return false;
                        if (filter.paidDate.$lt && t >= filter.paidDate.$lt.getTime()) return false;
                        if (filter.paidDate.$lte && t > filter.paidDate.$lte.getTime()) return false;
                    }
                    if (filter.$or) {
                        return filter.$or.some((clause) => {
                            if (clause.paidDate) {
                                const t = new Date(p.paidDate).getTime();
                                if (clause.paidDate.$gte && t < clause.paidDate.$gte.getTime()) return false;
                                if (clause.paidDate.$lte && t > clause.paidDate.$lte.getTime()) return false;
                                return true;
                            }
                            return false;
                        });
                    }
                    if (filter._id?.$in) {
                        return filter._id.$in.some((id) => String(id) === String(p._id));
                    }
                    return true;
                });
            }, store);

        Payment.findOne = (filter = {}) =>
            makeChainQuery(async () =>
                store.payments.find(
                    (p) =>
                        (!filter.family || String(p.family) === String(filter.family)) &&
                        (!filter.year || Number(p.year) === Number(filter.year)) &&
                        (!filter.month || Number(p.month) === Number(filter.month))
                ) || null
            );

        Payment.aggregate = async (pipeline = []) => {
            const match = pipeline.find((s) => s.$match)?.$match || {};
            const matched = store.payments.filter((p) => {
                if (match.paidDate) {
                    const t = new Date(p.paidDate).getTime();
                    if (match.paidDate.$lt && t >= match.paidDate.$lt.getTime()) return false;
                    if (match.paidDate.$gte && t < match.paidDate.$gte.getTime()) return false;
                    if (match.paidDate.$lte && t > match.paidDate.$lte.getTime()) return false;
                }
                return true;
            });
            if (matched.length === 0) return [];
            const total = matched.reduce((sum, p) => sum + Number(p.amount || 0), 0);
            return [{ _id: null, total }];
        };

        Payment.insertMany = async (docs) => {
            const inserted = docs.map((d) => {
                const doc = { _id: oid(), ...d };
                store.payments.push(doc);
                return { ...doc, toObject: () => ({ ...doc }) };
            });
            return inserted;
        };

        Payment.findOneAndUpdate = (filter, update) =>
            makeChainQuery(async () => {
                let target = store.payments.find(
                    (p) =>
                        String(p.family) === String(filter.family) &&
                        Number(p.year) === Number(filter.year) &&
                        Number(p.month) === Number(filter.month)
                );
                if (target) {
                    Object.assign(target, update.$set);
                } else {
                    target = {
                        _id: oid(),
                        ...(update.$setOnInsert || {}),
                        ...(update.$set || {})
                    };
                    store.payments.push(target);
                }
                return target;
            });

        Payment.findByIdAndDelete = (id) =>
            makeChainQuery(async () => {
                const idx = store.payments.findIndex((p) => String(p._id) === String(id));
                if (idx === -1) return null;
                const [removed] = store.payments.splice(idx, 1);
                return removed;
            }, store);

        Payment.deleteMany = async (filter) => {
            const ids = new Set((filter._id?.$in || []).map(String));
            const before = store.payments.length;
            store.payments = store.payments.filter((p) => !ids.has(String(p._id)));
            return { deletedCount: before - store.payments.length };
        };

        Income.aggregate = async () => [];
        Income.find = () => makeChainQuery(async () => []);
        Expense.aggregate = async () => [];
        Expense.find = () => makeChainQuery(async () => []);

        AccountAdjustment.find = (filter = {}) =>
            makeChainQuery(async () =>
                store.adjustments.filter((a) => {
                    if (filter.date?.$in) return filter.date.$in.includes(a.date);
                    if (filter.date?.$lt && !(a.date < filter.date.$lt)) return false;
                    if (filter.date?.$gte && a.date < filter.date.$gte) return false;
                    if (filter.date?.$lte && a.date > filter.date.$lte) return false;
                    return true;
                })
            );

        AccountAdjustment.updateOne = async (filter, update) => {
            const target = store.adjustments.find((a) => String(a._id) === String(filter._id));
            if (target && update.$set) {
                Object.assign(target, update.$set);
            }
            return { modifiedCount: target ? 1 : 0 };
        };

        ActivityLog.create = async (doc) => doc;
    });

    it("adds then deducts from cashbook when unmarking via single deletePayment without adjustments", async () => {
        const markRes = createRes();
        await paymentController.markBulkPayments(
            {
                body: {
                    family: "000000000000000000000010",
                    months: [{ year: 2026, month: 12 }, { year: 2027, month: 1 }]
                },
                user: { _id: "000000000000000000000099", name: "Admin" }
            },
            markRes
        );

        assert.equal(markRes.statusCode, 200);
        assert.equal(markRes.body.length, 2);

        const nowDate = new Date(markRes.body[0].paidDate);
        const year = nowDate.getUTCFullYear();
        const month = nowDate.getUTCMonth() + 1;

        const accAfterMark = createRes();
        await accountsController.getAccounts({ params: { year, month } }, accAfterMark);
        assert.equal(accAfterMark.body.transactions[0].amount, 500);

        // Unmark Jan 2027 (Rs. 300)
        const jan2027Payment = markRes.body.find((p) => Number(p.year) === 2027);
        const delRes = createRes();
        await paymentController.deletePayment(
            { params: { id: jan2027Payment._id }, query: {}, user: { name: "Admin" } },
            delRes
        );
        assert.equal(delRes.statusCode, 200);

        const accAfterUnmark = createRes();
        await accountsController.getAccounts({ params: { year, month } }, accAfterUnmark);
        assert.equal(accAfterUnmark.body.transactions[0].amount, 200);
    });

    it("deducts unmarked past payment from adjusted cashbook row AND next month openingBalance", async () => {
        // Existing Dec 15 payments total 1000 raw, plus admin edited cashbook to 1500
        const paidDec15 = new Date("2026-12-15T10:00:00.000Z");
        store.payments.push(
            {
                _id: "000000000000000000000101",
                family: "000000000000000000000010",
                year: 2026,
                month: 11,
                amount: 800,
                paidDate: paidDec15
            },
            {
                _id: "000000000000000000000102",
                family: "000000000000000000000010",
                year: 2026,
                month: 12,
                amount: 200,
                paidDate: paidDec15
            }
        );
        store.adjustments.push({
            _id: "000000000000000000000901",
            date: "2026-12-15",
            description: "Monthly Payment (Edited)",
            amount: 1500,
            isDeleted: false
        });

        // Unmark the Rs. 200 payment
        await paymentController.deletePayment(
            { params: { id: "000000000000000000000102" }, query: {}, user: { name: "Admin" } },
            createRes()
        );

        const decAcc = createRes();
        await accountsController.getAccounts({ params: { year: 2026, month: 12 } }, decAcc);
        assert.equal(decAcc.body.transactions.length, 1);
        assert.equal(decAcc.body.transactions[0].amount, 1300);

        // Next month's openingBalance must also reflect the Rs. 200 deduction (1500 -> 1300)
        const janAcc = createRes();
        await accountsController.getAccounts({ params: { year: 2027, month: 1 } }, janAcc);
        assert.equal(janAcc.body.openingBalance, 1300);
    });

    it("restores a deleted cashbook day on new mark and removes it again on bulk unmark", async () => {
        const todayKey = new Date().toISOString().slice(0, 10);
        const nowDate = new Date();
        const year = nowDate.getUTCFullYear();
        const month = nowDate.getUTCMonth() + 1;

        store.adjustments.push({
            _id: "000000000000000000000902",
            date: todayKey,
            description: "Monthly Payment (Removed)",
            amount: 0,
            isDeleted: true
        });

        const markRes = createRes();
        await paymentController.markBulkPayments(
            {
                body: {
                    family: "000000000000000000000010",
                    months: [{ year: 2026, month: 12 }, { year: 2027, month: 1 }]
                },
                user: { _id: "000000000000000000000099", name: "Admin" }
            },
            markRes
        );

        const accAfterMark = createRes();
        await accountsController.getAccounts({ params: { year, month } }, accAfterMark);
        assert.equal(accAfterMark.body.transactions.length, 1);
        assert.equal(accAfterMark.body.transactions[0].amount, 500);

        await paymentController.deleteBulkPayments(
            {
                body: { paymentIds: markRes.body.map((p) => p._id) },
                user: { name: "Admin" }
            },
            createRes()
        );

        const accAfterUnmark = createRes();
        await accountsController.getAccounts({ params: { year, month } }, accAfterUnmark);
        assert.equal(accAfterUnmark.body.transactions.length, 0);
    });
});
