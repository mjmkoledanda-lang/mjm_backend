const express = require("express");
const router = express.Router();

const Family = require("../models/Family");
const Payment = require("../models/Payment");
const { sendContactEmail } = require("../controllers/contactController");
const { getQRByNIC } = require("../controllers/publicController");
const { getPublicAds } = require("../controllers/adController");
const { getMonthlyReport } = require("../controllers/reportController");
const { calculateFamilyArrears, getMonthlyAmountForYear } = require("../utils/arrearsHelper");

// ===============================
// TV DISPLAY & PUBLIC REPORTS
// ===============================
router.get("/ads", getPublicAds);
router.get("/monthly-report/:year", getMonthlyReport);

// ===============================
// SUMMARY ROUTE
// ===============================
router.get("/summary/:familyCode/:year", async (req, res) => {
    try {
        const { familyCode, year } = req.params;

        const value = familyCode.trim().toUpperCase();

        const cleanNIC = familyCode.trim().toUpperCase();

        const family = await Family.findOne({
            nic: cleanNIC
        });

        if (!family) {
            return res.status(404).json({ message: "Invalid Family ID" });
        }

        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1;
        const selectedYearNum = Number(year) || currentYear;

        const allPayments = await Payment.find({
            family: family._id
        });

        const paymentsByYear = {};
        let allPaidRecords = [];

        allPayments.forEach(p => {
            if (!paymentsByYear[p.year]) {
                paymentsByYear[p.year] = new Set();
            }

            paymentsByYear[p.year].add(Number(p.month));

            allPaidRecords.push({
                year: Number(p.year),
                month: Number(p.month)
            });
        });

        const {
            totalArrears: totalArrearsAllYears,
            unpaidMonths: totalUnpaidMonthsAllYears,
            monthlyAmount: activeMonthlyAmount
        } = calculateFamilyArrears(family, allPayments, now);

        let lastPaid = null;

        if (allPaidRecords.length > 0) {
            lastPaid = allPaidRecords.reduce((latest, current) => {
                if (!latest) return current;

                if (
                    current.year > latest.year ||
                    (current.year === latest.year && current.month > latest.month)
                ) {
                    return current;
                }

                return latest;
            }, null);
        }

        const paidMonthsSet = paymentsByYear[selectedYearNum] || new Set();

        const totalMonths =
            selectedYearNum === currentYear ? currentMonth : 12;

        const unpaidMonths = Math.max(
            0,
            totalMonths - paidMonthsSet.size
        );

        const arrears = unpaidMonths * getMonthlyAmountForYear(family, selectedYearNum);

        res.json({
            headTitle: family.headTitle,
            headName: family.headName,
            familyId: family.familyId,
            nic: family.nic,
            phone: family.phone || "",
            monthlyAmount: activeMonthlyAmount,

            paidMonths: [...paidMonthsSet],
            unpaidMonths,
            arrears,

            totalArrearsAllYears,
            totalUnpaidMonthsAllYears,

            lastPaidMonth: lastPaid ? lastPaid.month : null,
            lastPaidYear: lastPaid ? lastPaid.year : null
        });

    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Error fetching summary" });
    }
});

// ===============================
// CONTACT ROUTE (ADD HERE ONLY)
// ===============================
router.post("/contact", sendContactEmail);


router.get("/qr-by-nic/:nic", getQRByNIC);
module.exports = router;