const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const ZakatConfig = require("../models/ZakatConfig");
const ZakatAuditLog = require("../models/ZakatAuditLog");
const { authorizeRoles } = require("../middleware/roleMiddleware");

const {
    getPublicZakatConfig,
    getAdminZakatOverview,
    saveZakatDraft,
    approveAndPublishDraft,
    rejectZakatDraft,
    updateMetalPrices,
} = require("../services/zakatConfigService");

let store;

function installInMemoryStubs() {
    store = {
        configs: [],
        auditLogs: [],
    };

    const wrapDoc = (doc) => {
        doc.save = async function () {
            this.updatedAt = new Date();
            const idx = store.configs.findIndex((c) => c.configKey === this.configKey);
            if (idx >= 0) store.configs[idx] = this;
            else store.configs.push(this);
            return this;
        };
        return doc;
    };

    ZakatConfig.findOne = async (query = {}) => {
        return store.configs.find((c) => c.configKey === (query.configKey || "default")) || null;
    };

    ZakatConfig.create = async (data) => {
        const doc = wrapDoc(JSON.parse(JSON.stringify(data)));
        store.configs.push(doc);
        return doc;
    };

    ZakatAuditLog.create = async (entry) => {
        const saved = {
            _id: `audit-${store.auditLogs.length + 1}`,
            createdAt: new Date(),
            ...entry,
        };
        store.auditLogs.unshift(saved);
        return saved;
    };

    ZakatAuditLog.find = () => ({
        sort: () => ({
            limit: () => ({
                lean: async () => store.auditLogs.slice(0, 50),
            }),
        }),
    });
}

describe("Zakat Methodology Governance & Scholar Approval Workflow", () => {
    beforeEach(() => {
        installInMemoryStubs();
    });

    it("initializes with Shafi'i Gold 87.48g default and pending scholar review status", async () => {
        const pub = await getPublicZakatConfig();
        assert.equal(pub.approvedMadhhab, "shafi");
        assert.equal(pub.nisabBasis, "gold");
        assert.equal(pub.goldNisabGrams, "87.48");
        assert.equal(pub.scholarApproval.status, "pending_scholar_review");
    });

    it("keeps draft edits unpublished until an authorised scholar approves and records audit logs", async () => {
        const adminUser = { _id: "u1", name: "Masjid Secretary", email: "sec@mjmk.lk", role: "admin" };

        const draftRes = await saveZakatDraft({
            payload: {
                nisabBasis: "silver",
                jewelleryTreatment: "include_all_gold",
                debtDeductionRule: "shafii_strict_no_deduction",
                educationalOverrides: {
                    en: { generalNote: "Reviewed local Zakat collection timings for Ramadan." },
                },
            },
            user: adminUser,
            reason: "Proposed update for annual scholar review",
        });

        assert.equal(draftRes.hasPendingDraft, true);
        assert.equal(draftRes.draft.nisabBasis, "silver");
        assert.equal(draftRes.draft.scholarApproval.status, "pending_scholar_review");

        // Published public config MUST remain unchanged (still gold default!)
        const pubBeforeApproval = await getPublicZakatConfig();
        assert.equal(pubBeforeApproval.nisabBasis, "gold");
        assert.equal(pubBeforeApproval.jewelleryTreatment, "shafii_customary_exempt_excess_zakatable");
        assert.equal(pubBeforeApproval.scholarApproval.status, "pending_scholar_review");

        // Admin cannot bypass approval (requires superadmin/ultrasuperadmin + scholar confirmation)
        await assert.rejects(
            () =>
                approveAndPublishDraft({
                    payload: {
                        scholarConfirmed: true,
                        scholarName: "Ash-Sheikh M. N. Al-Weligami",
                        scholarQualification: "Mufti / Shafi'i Fiqh Board",
                        methodologyReviewDate: "2026-12-26",
                    },
                    user: adminUser,
                }),
            /authoris|senior/i
        );

        // Missing scholar confirmation or scholar name is rejected even for superadmin
        const superAdmin = { _id: "u2", name: "Chief Trustee", email: "chief@mjmk.lk", role: "superadmin" };
        await assert.rejects(
            () =>
                approveAndPublishDraft({
                    payload: {
                        scholarConfirmed: false,
                        scholarName: "",
                        scholarQualification: "",
                        methodologyReviewDate: "",
                    },
                    user: superAdmin,
                }),
            /Scholar approval confirmation/i
        );

        // Authorised scholar approval publishes draft cleanly and bumps version
        const pubRes = await approveAndPublishDraft({
            payload: {
                scholarConfirmed: true,
                scholarName: "Ash-Sheikh M. N. Al-Weligami",
                scholarQualification: "Alim / Mosque Fiqh Committee",
                scholarNotes: "Approved after joint committee review.",
                methodologyReviewDate: "2026-12-26",
            },
            user: superAdmin,
        });

        assert.equal(pubRes.publishedVersion, 2);
        assert.equal(pubRes.hasPendingDraft, false);
        assert.equal(pubRes.published.scholarApproval.status, "approved");

        const pubAfterApproval = await getPublicZakatConfig();
        assert.equal(pubAfterApproval.nisabBasis, "silver");
        assert.equal(pubAfterApproval.scholarApproval.scholarName, "Ash-Sheikh M. N. Al-Weligami");

        const overview = await getAdminZakatOverview();
        assert.equal(overview.auditLogs.length, 2);
        assert.equal(overview.auditLogs[0].actionType, "METHODOLOGY_APPROVED_PUBLISHED");
        assert.equal(overview.auditLogs[1].actionType, "DRAFT_UPDATED");
    });

    it("rejects invalid methodology inputs and negative/zero reference metal prices", async () => {
        const adminUser = { _id: "u1", name: "Admin", email: "a@mjmk.lk", role: "admin" };

        await assert.rejects(
            () => saveZakatDraft({ payload: { nisabBasis: "crypto" }, user: adminUser }),
            /Invalid nisabBasis/i
        );

        await assert.rejects(
            () =>
                updateMetalPrices({
                    payload: {
                        goldPricePerGramLkr: -100,
                        silverPricePerGramLkr: 450,
                        priceUpdatedAt: "2026-12-26",
                        priceSource: "Colombo Bullion",
                    },
                    user: adminUser,
                }),
            /greater than zero/i
        );

        const priceRes = await updateMetalPrices({
            payload: {
                goldPricePerGramLkr: 44100,
                silverPricePerGramLkr: 465,
                priceUpdatedAt: "2026-12-26",
                priceSource: "Colombo Bullion Market Verified",
                priceStatus: "admin_verified",
            },
            user: adminUser,
        });
        assert.equal(priceRes.goldPricePerGramLkr, 44100);
        assert.equal(priceRes.priceStatus, "admin_verified");

        const pub = await getPublicZakatConfig();
        assert.equal(pub.goldPricePerGramLkr, "44100");
        assert.equal(pub.priceStatus, "admin_verified");
    });

    it("allows draft rejection without changing published config and enforces role middleware", async () => {
        const superAdmin = { _id: "u2", name: "Chief", email: "c@mjmk.lk", role: "superadmin" };
        const adminUser = { _id: "u1", name: "Admin", email: "a@mjmk.lk", role: "admin" };

        await saveZakatDraft({ payload: { nisabBasis: "lower_of_gold_silver" }, user: adminUser });
        const rej = await rejectZakatDraft({
            reason: "Keep Gold 87.48g per mosque committee resolution.",
            scholarName: "Ash-Sheikh M. N. Al-Weligami",
            user: superAdmin,
        });
        assert.equal(rej.draft.scholarApproval.status, "rejected");

        const pub = await getPublicZakatConfig();
        assert.equal(pub.nisabBasis, "gold");

        // Role middleware check: cashier blocked from admin routes
        const middleware = authorizeRoles("superadmin", "admin");
        let statusSet = 0;
        let nextCalled = false;
        middleware(
            { user: { role: "cashier" } },
            { status: (s) => { statusSet = s; return { json: () => {} }; } },
            () => { nextCalled = true; }
        );
        assert.equal(statusSet, 403);
        assert.equal(nextCalled, false);
    });
});
