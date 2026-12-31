const START_YEAR = 2020;
const START_MONTH = 1;

/**
 * Returns the applicable monthly contribution amount for a family in a given year.
 * Supports scheduled rate transitions (e.g., Rs. 200 before 2027 -> Rs. 300 from Jan 2027).
 *
 * @param {Object} family
 * @param {number} year
 * @returns {number}
 */
function getMonthlyAmountForYear(family, year) {
    const currentAmount = Number(family?.monthlyAmount || 0);
    const effectiveYear = Number(family?.monthlyAmountEffectiveYear);
    const prevAmount = family?.previousMonthlyAmount;

    if (
        Number.isFinite(effectiveYear) &&
        effectiveYear > 0 &&
        prevAmount !== null &&
        prevAmount !== undefined &&
        Number.isFinite(Number(prevAmount)) &&
        Number(year) < effectiveYear
    ) {
        return Number(prevAmount);
    }

    return Number.isFinite(currentAmount) ? currentAmount : 0;
}

/**
 * Calculates arrears for a family given their payments.
 * Ensures changing monthlyAmount does NOT retroactively penalize past paid months,
 * and respects pre-effectiveYear pricing (e.g. Rs. 200 for 2020-2026, Rs. 300 for 2027+).
 *
 * @param {Object} family - Family document or object with monthlyAmount, manualArrears, optional previousMonthlyAmount & monthlyAmountEffectiveYear
 * @param {Array} payments - Array of payment objects for this family
 * @param {Date} [referenceDate] - Optional date (defaults to now)
 * @returns {Object} { totalMonths, paidMonthsCount, unpaidMonths, monthlyAmount, arrearsAfter2020, manualArrears, totalArrears }
 */
function calculateFamilyArrears(family, payments = [], referenceDate = new Date()) {
    const currentYear = referenceDate.getFullYear();
    const currentMonth = referenceDate.getMonth() + 1;

    const totalMonths = (currentYear - START_YEAR) * 12 + (currentMonth - START_MONTH + 1);

    // Count distinct paid months from START_YEAR (2020) onwards, both total and per-year
    const paidSet = new Set();
    const paidCountByYear = new Map();
    for (const p of payments || []) {
        const y = Number(p.year);
        const m = Number(p.month);
        const amt = Number(p.amount || 0);
        if (y >= START_YEAR && amt > 0) {
            const key = `${y}_${m}`;
            if (!paidSet.has(key)) {
                paidSet.add(key);
                paidCountByYear.set(y, (paidCountByYear.get(y) || 0) + 1);
            }
        }
    }

    return calculateArrearsFromPaidCounts(
        family,
        { paidMonthsCount: paidSet.size, paidCountByYear },
        referenceDate
    );
}

/**
 * Shared arrears calculation using pre-aggregated distinct paid counts by year.
 */
function calculateArrearsFromPaidCounts(
    family,
    { paidMonthsCount = 0, paidCountByYear = new Map() } = {},
    referenceDate = new Date()
) {
    const currentYear = referenceDate.getFullYear();
    const currentMonth = referenceDate.getMonth() + 1;
    const totalMonths = Math.max(0, (currentYear - START_YEAR) * 12 + (currentMonth - START_MONTH + 1));

    const currentRate = Number(family?.monthlyAmount || 0);
    const effectiveYear = Number(family?.monthlyAmountEffectiveYear);
    const prevRateRaw = family?.previousMonthlyAmount;
    const hasTieredRate =
        Number.isFinite(effectiveYear) &&
        effectiveYear > START_YEAR &&
        prevRateRaw !== null &&
        prevRateRaw !== undefined &&
        Number.isFinite(Number(prevRateRaw));

    const prevRate = hasTieredRate ? Number(prevRateRaw) : currentRate;
    const activeDisplayRate = getMonthlyAmountForYear(family, currentYear);
    const manualArrears = Number.isFinite(Number(family?.manualArrears))
        ? Number(family.manualArrears)
        : 0;

    if (!hasTieredRate) {
        const unpaidMonths = Math.max(0, totalMonths - paidMonthsCount);
        const arrearsAfter2020 = unpaidMonths * (Number.isFinite(currentRate) ? currentRate : 0);
        return {
            totalMonths,
            paidMonthsCount,
            unpaidMonths,
            monthlyAmount: Number.isFinite(currentRate) ? currentRate : 0,
            arrearsAfter2020,
            manualArrears,
            totalArrears: arrearsAfter2020 + manualArrears
        };
    }

    if (currentYear < effectiveYear) {
        const unpaidMonths = Math.max(0, totalMonths - paidMonthsCount);
        const arrearsAfter2020 = unpaidMonths * prevRate;
        return {
            totalMonths,
            paidMonthsCount,
            unpaidMonths,
            monthlyAmount: activeDisplayRate,
            arrearsAfter2020,
            manualArrears,
            totalArrears: arrearsAfter2020 + manualArrears
        };
    }

    let prePaidCount = 0;
    let postPaidCount = 0;
    for (const [y, cnt] of paidCountByYear.entries()) {
        if (y >= START_YEAR && y < effectiveYear) {
            prePaidCount += cnt;
        } else if (y >= effectiveYear) {
            postPaidCount += cnt;
        }
    }

    const preTotalMonths = Math.max(0, (effectiveYear - START_YEAR) * 12);
    const postTotalMonths = Math.max(0, (currentYear - effectiveYear) * 12 + currentMonth);

    const preUnpaidMonths = Math.max(0, preTotalMonths - prePaidCount);
    const postUnpaidMonths = Math.max(0, postTotalMonths - postPaidCount);
    const unpaidMonths = preUnpaidMonths + postUnpaidMonths;

    const arrearsAfter2020 =
        preUnpaidMonths * prevRate +
        postUnpaidMonths * (Number.isFinite(currentRate) ? currentRate : 0);

    return {
        totalMonths,
        paidMonthsCount,
        unpaidMonths,
        monthlyAmount: activeDisplayRate,
        arrearsAfter2020,
        manualArrears,
        totalArrears: arrearsAfter2020 + manualArrears
    };
}

module.exports = {
    START_YEAR,
    START_MONTH,
    getMonthlyAmountForYear,
    calculateFamilyArrears,
    calculateArrearsFromPaidCounts
};
