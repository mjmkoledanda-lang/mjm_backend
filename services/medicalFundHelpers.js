const { computeChanges } = require("../utils/activityLogger");

const COLOMBO_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function toCents(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num)) return NaN;
    return Math.round(num * 100);
}

function fromCents(cents) {
    return Math.round(Number(cents || 0)) / 100;
}

function roundCurrency(amount) {
    const cents = toCents(amount);
    if (Number.isNaN(cents)) return NaN;
    return fromCents(cents);
}

function createHttpError(statusCode, message, code = null, details = null) {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (code) err.code = code;
    if (details) err.details = details;
    return err;
}

function escapeRegex(value) {
    return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Formats any Date into YYYY-MM-DD in Asia/Colombo (UTC+05:30).
 */
function formatColomboDateKey(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    if (Number.isNaN(d.getTime())) return "";
    const shifted = new Date(d.getTime() + COLOMBO_OFFSET_MS);
    return shifted.toISOString().slice(0, 10);
}

/**
 * Parses a user-supplied date ("YYYY-MM-DD" or ISO) cleanly.
 * Date-only strings are anchored at 12:00:00+05:30 so they never drift across midnight.
 */
function parseTransactionDate(dateInput, fallbackNow = true) {
    if (!dateInput) {
        return fallbackNow ? new Date() : null;
    }
    const str = String(dateInput).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
        const d = new Date(`${str}T12:00:00+05:30`);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(str);
    return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Converts a YYYY-MM-DD date string to Colombo start-of-day or end-of-day UTC Date.
 */
function colomboDayBoundary(dateStr, boundary = "start") {
    if (!dateStr) return null;
    const clean = String(dateStr).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
        const parsed = new Date(dateStr);
        if (Number.isNaN(parsed.getTime())) return null;
        return parsed;
    }
    const suffix = boundary === "end" ? "T23:59:59.999+05:30" : "T00:00:00.000+05:30";
    return new Date(`${clean}${suffix}`);
}

/**
 * Resolves Today / This Week / This Month / This Year / Custom / All filters
 * in Asia/Colombo time.
 */
function getColomboDateRange(filterType = "all", startDate = null, endDate = null, now = new Date()) {
    const todayKey = formatColomboDateKey(now);
    const [yearStr, monthStr] = todayKey.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);

    const normalized = String(filterType || "all").toLowerCase();

    if (normalized === "today") {
        return {
            filter: "today",
            startKey: todayKey,
            endKey: todayKey,
            start: colomboDayBoundary(todayKey, "start"),
            end: colomboDayBoundary(todayKey, "end"),
        };
    }

    if (normalized === "week") {
        const middayColombo = new Date(`${todayKey}T12:00:00+05:30`);
        const shifted = new Date(middayColombo.getTime() + COLOMBO_OFFSET_MS);
        const dayOfWeek = shifted.getUTCDay(); // 0=Sun..6=Sat
        const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
        const monday = new Date(shifted.getTime() + diffToMonday * 86400000);
        const sunday = new Date(monday.getTime() + 6 * 86400000);
        const startKey = monday.toISOString().slice(0, 10);
        const endKey = sunday.toISOString().slice(0, 10);
        return {
            filter: "week",
            startKey,
            endKey,
            start: colomboDayBoundary(startKey, "start"),
            end: colomboDayBoundary(endKey, "end"),
        };
    }

    if (normalized === "month") {
        const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
        const startKey = `${yearStr}-${monthStr}-01`;
        const endKey = `${yearStr}-${monthStr}-${String(daysInMonth).padStart(2, "0")}`;
        return {
            filter: "month",
            startKey,
            endKey,
            start: colomboDayBoundary(startKey, "start"),
            end: colomboDayBoundary(endKey, "end"),
        };
    }

    if (normalized === "year") {
        const startKey = `${yearStr}-01-01`;
        const endKey = `${yearStr}-12-31`;
        return {
            filter: "year",
            startKey,
            endKey,
            start: colomboDayBoundary(startKey, "start"),
            end: colomboDayBoundary(endKey, "end"),
        };
    }

    if (normalized === "custom" || startDate || endDate) {
        const start = startDate ? colomboDayBoundary(startDate, "start") : null;
        const end = endDate ? colomboDayBoundary(endDate, "end") : null;
        return {
            filter: "custom",
            startKey: startDate ? String(startDate).slice(0, 10) : null,
            endKey: endDate ? String(endDate).slice(0, 10) : null,
            start,
            end,
        };
    }

    return {
        filter: "all",
        startKey: null,
        endKey: null,
        start: null,
        end: null,
    };
}

/**
 * Computes authoritative financial summary from an array of transactions using integer cents.
 */
function summarizeTransactions(transactions = []) {
    let openingCents = 0;
    let incomeCents = 0;
    let patientExpenseCents = 0;
    let specialDeductionCents = 0;
    let adjustmentCreditCents = 0;
    let adjustmentDebitCents = 0;

    for (const tx of transactions) {
        const cents = toCents(tx.amount);
        if (Number.isNaN(cents)) continue;

        switch (tx.transactionType) {
            case "OPENING_BALANCE":
                openingCents += cents;
                break;
            case "INCOME":
                incomeCents += cents;
                break;
            case "PATIENT_EXPENSE":
                patientExpenseCents += cents;
                break;
            case "SPECIAL_DEDUCTION":
                specialDeductionCents += cents;
                break;
            case "ADJUSTMENT":
                if (tx.direction === "DEBIT") {
                    adjustmentDebitCents += cents;
                } else {
                    adjustmentCreditCents += cents;
                }
                break;
            default:
                break;
        }
    }

    const netAdjustmentCents = adjustmentCreditCents - adjustmentDebitCents;
    const totalOutflowCents = patientExpenseCents + specialDeductionCents + adjustmentDebitCents;
    const totalInflowCents = openingCents + incomeCents + adjustmentCreditCents;
    const currentBalanceCents = totalInflowCents - totalOutflowCents;

    return {
        openingBalance: fromCents(openingCents),
        totalIncome: fromCents(incomeCents),
        totalPatientExpenses: fromCents(patientExpenseCents),
        totalSpecialDeductions: fromCents(specialDeductionCents),
        adjustmentCredits: fromCents(adjustmentCreditCents),
        adjustmentDebits: fromCents(adjustmentDebitCents),
        netAdjustments: fromCents(netAdjustmentCents),
        totalExpensesAndDeductions: fromCents(patientExpenseCents + specialDeductionCents),
        currentBalance: fromCents(currentBalanceCents),
    };
}

/**
 * Sorts transactions strictly chronologically and attaches runningBalance to each entry.
 */
function buildChronologicalCashbookEntries(allTransactions = []) {
    const sorted = [...allTransactions].sort((a, b) => {
        const dateDiff = new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime();
        if (dateDiff !== 0) return dateDiff;
        const createdDiff = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
        if (createdDiff !== 0) return createdDiff;
        return String(a._id || a.transactionId).localeCompare(String(b._id || b.transactionId));
    });

    let runningCents = 0;

    return sorted.map((tx) => {
        const cents = toCents(tx.amount) || 0;
        const isCredit = tx.direction === "CREDIT";
        const balanceBefore = fromCents(runningCents);
        runningCents += isCredit ? cents : -cents;
        const runningBalance = fromCents(runningCents);

        const patientOrDonor =
            tx.patientSnapshot?.fullName
                ? `${tx.patientSnapshot.fullName} (${tx.patientSnapshot.patientId})`
                : tx.donor?.name
                  ? tx.donor.name
                  : tx.authorizedBy
                    ? `Auth: ${tx.authorizedBy}`
                    : tx.transactionType === "OPENING_BALANCE"
                      ? "Fund Opening"
                      : "—";

        return {
            ...tx,
            dateKey: formatColomboDateKey(tx.transactionDate),
            patientOrDonor,
            incomeAmount: isCredit ? fromCents(cents) : 0,
            expenseAmount: isCredit ? 0 : fromCents(cents),
            balanceBefore,
            runningBalance,
        };
    });
}

function formatTransactionTypeLabel(type) {
    const labels = {
        OPENING_BALANCE: "Opening Balance",
        INCOME: "Medical Fund Income",
        PATIENT_EXPENSE: "Patient Medical Expense",
        SPECIAL_DEDUCTION: "Special Deduction",
        ADJUSTMENT: "Fund Adjustment",
    };
    return labels[type] || type;
}

function normalizeSortOrder(sortOrder) {
    return String(sortOrder || "desc").toLowerCase() === "asc" ? 1 : -1;
}

function validatePositiveAmount(amount, fieldLabel = "Amount") {
    const rounded = roundCurrency(amount);
    if (Number.isNaN(rounded) || rounded <= 0) {
        throw createHttpError(400, `${fieldLabel} must be greater than zero`);
    }
    return rounded;
}

function validateNonNegativeAmount(amount, fieldLabel = "Amount") {
    const rounded = roundCurrency(amount);
    if (Number.isNaN(rounded) || rounded < 0) {
        throw createHttpError(400, `${fieldLabel} must be zero or greater`);
    }
    return rounded;
}

module.exports = {
    toCents,
    fromCents,
    roundCurrency,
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
};
