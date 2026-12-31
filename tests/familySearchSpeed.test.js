const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const Family = require("../models/Family");
const Member = require("../models/Member");
const ActivityLog = require("../models/ActivityLog");

const familyController = require("../controllers/familyController");
const memberController = require("../controllers/memberController");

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

function makeChainQuery(getDataFn, onSelect = null) {
    let selectedFields = null;
    const execute = async () => {
        if (onSelect) onSelect(selectedFields);
        return getDataFn(selectedFields);
    };

    const q = {
        select(fields) {
            selectedFields = fields;
            return q;
        },
        sort() {
            return q;
        },
        lean() {
            return execute();
        },
        then(onFulfilled, onRejected) {
            return execute().then(onFulfilled, onRejected);
        }
    };
    return q;
}

describe("Fast family search index, caching & invalidation", () => {
    let store;

    beforeEach(() => {
        familyController.invalidateFamilySearchCache();

        store = {
            families: [
                {
                    _id: "000000000000000000000001",
                    familyId: "F002",
                    oldNumber: "O12",
                    headTitle: "Mr.",
                    headName: "Mohamed Rizwan",
                    nic: "901234567V",
                    houseNumber: "14",
                    address: "Main Street",
                    phone: "0771111111",
                    monthlyAmount: 300,
                    previousMonthlyAmount: 200,
                    monthlyAmountEffectiveYear: 2027,
                    manualArrears: 0,
                    qrCode: "data:image/png;base64,HUGE_QR_BLOB"
                },
                {
                    _id: "000000000000000000000002",
                    familyId: "F010",
                    oldNumber: "O200",
                    headTitle: "Mr.",
                    headName: "Abdul Rauff",
                    nic: "881234567V",
                    houseNumber: "22A",
                    address: "Mosque Road",
                    phone: "0772222222",
                    monthlyAmount: 300,
                    previousMonthlyAmount: null,
                    monthlyAmountEffectiveYear: null,
                    manualArrears: 400,
                    qrCode: "data:image/png;base64,ANOTHER_HUGE_QR_BLOB"
                }
            ],
            members: [
                {
                    _id: "100000000000000000000001",
                    family: "000000000000000000000001",
                    name: "Amina Rizwan",
                    registerNumber: "REG-99",
                    nic: "995555555V"
                },
                {
                    _id: "100000000000000000000002",
                    family: "000000000000000000000002",
                    name: "Mohamed Ismail",
                    registerNumber: "REG-100",
                    nic: ""
                }
            ],
            dbCalls: {
                familyFind: 0,
                familyFindOne: 0,
                memberFind: 0
            }
        };

        Family.find = () => {
            store.dbCalls.familyFind++;
            return makeChainQuery(() => store.families.map((f) => {
                const { qrCode: _omitQr, ...leanDoc } = f;
                return leanDoc;
            }));
        };

        Family.findOne = (filter = {}) => {
            store.dbCalls.familyFindOne++;
            return makeChainQuery(() => {
                const found = store.families.find((f) => f.familyId === filter.familyId) || null;
                return found ? { ...found } : null;
            });
        };

        Family.findById = (id) =>
            makeChainQuery(() => store.families.find((f) => String(f._id) === String(id)) || null);

        Family.findByIdAndUpdate = async (id, update) => {
            const idx = store.families.findIndex((f) => String(f._id) === String(id));
            if (idx === -1) return null;
            store.families[idx] = { ...store.families[idx], ...update };
            return { ...store.families[idx] };
        };

        Member.find = (filter = {}) => {
            store.dbCalls.memberFind++;
            return makeChainQuery(() =>
                store.members
                    .filter((m) => !filter.family || String(m.family) === String(filter.family))
                    .map((m) => ({ ...m }))
            );
        };

        Member.findById = (id) =>
            makeChainQuery(() => store.members.find((m) => String(m._id) === String(id)) || null);

        Member.findByIdAndUpdate = async (id, update) => {
            const idx = store.members.findIndex((m) => String(m._id) === String(id));
            if (idx === -1) return null;
            store.members[idx] = { ...store.members[idx], ...update };
            return { ...store.members[idx] };
        };

        Member.findByIdAndDelete = async (id) => {
            const idx = store.members.findIndex((m) => String(m._id) === String(id));
            if (idx === -1) return null;
            const [removed] = store.members.splice(idx, 1);
            return removed;
        };

        ActivityLog.create = async (doc) => doc;
    });

    it("caches search directory across repeated searches with 0 extra DB queries", async () => {
        const idxRes = createRes();
        await familyController.getSearchIndex({}, idxRes);

        assert.equal(idxRes.statusCode, 200);
        assert.equal(idxRes.body.length, 2);
        assert.equal(idxRes.body[0].qrCode, undefined);
        assert.equal(store.dbCalls.familyFind, 1);
        assert.equal(store.dbCalls.memberFind, 1);

        for (const keyword of ["F002", "O200", "Amina", "REG-100", "Mosque", "Mohamed"]) {
            const searchRes = createRes();
            await familyController.searchFamilies({ params: { keyword } }, searchRes);
            assert.equal(searchRes.statusCode, 200);
            assert.ok(searchRes.body.length >= 1, `Expected match for ${keyword}`);
        }

        // All 6 searches served from in-memory directory cache -> still only 1 DB scan each
        assert.equal(store.dbCalls.familyFind, 1);
        assert.equal(store.dbCalls.memberFind, 1);
    });

    it("ranks exact Family ID / Head Name matches ahead of member/substring matches", async () => {
        const res = createRes();
        await familyController.searchFamilies({ params: { keyword: "Mohamed" } }, res);

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.length, 2);
        // F002 headName "Mohamed Rizwan" starts with Mohamed (score 80)
        // F010 matched member "Mohamed Ismail" (score 20)
        assert.equal(res.body[0].familyId, "F002");
        assert.equal(res.body[1].familyId, "F010");
        assert.equal(res.body[1].matchedMember, "Mohamed Ismail");
        assert.equal(res.body[0].members, undefined);
    });

    it("invalidates search cache when a family or member is updated or deleted", async () => {
        const firstIdx = createRes();
        await familyController.getSearchIndex({}, firstIdx);
        assert.equal(store.dbCalls.familyFind, 1);

        await familyController.updateFamily(
            { params: { id: "000000000000000000000001" }, body: { headName: "Updated Head Name" }, user: { name: "Tester" } },
            createRes()
        );

        const afterFamilyUpdate = createRes();
        await familyController.searchFamilies({ params: { keyword: "Updated Head" } }, afterFamilyUpdate);
        assert.equal(afterFamilyUpdate.body.length, 1);
        assert.equal(afterFamilyUpdate.body[0].familyId, "F002");
        assert.equal(store.dbCalls.familyFind, 2);

        await memberController.updateMember(
            { params: { id: "100000000000000000000001" }, body: { name: "Zainab Rizwan" }, user: { name: "Tester" } },
            createRes()
        );

        const afterMemberUpdate = createRes();
        await familyController.searchFamilies({ params: { keyword: "Zainab" } }, afterMemberUpdate);
        assert.equal(afterMemberUpdate.body.length, 1);
        assert.equal(afterMemberUpdate.body[0].matchedMember, "Zainab Rizwan");
        assert.equal(store.dbCalls.memberFind, 3);

        await memberController.deleteMember(
            { params: { id: "100000000000000000000001" }, user: { name: "Tester" } },
            createRes()
        );

        const afterMemberDelete = createRes();
        await familyController.searchFamilies({ params: { keyword: "Zainab" } }, afterMemberDelete);
        assert.equal(afterMemberDelete.body.length, 0);
        assert.equal(store.dbCalls.memberFind, 4);
    });

    it("skips Member query when getFamilyById is called with includeMembers=false", async () => {
        const res = createRes();
        await familyController.getFamilyById(
            { params: { id: "F002" }, query: { includeMembers: "false" } },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.family.familyId, "F002");
        assert.deepEqual(res.body.members, []);
        assert.equal(store.dbCalls.memberFind, 0);
    });
});
