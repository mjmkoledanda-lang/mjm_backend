const mongoose = require("mongoose");
const AccountAdjustment = require("../models/AccountAdjustment");

/**
 * Formats a Date or date-like value as a UTC "YYYY-MM-DD" key matching accountsController.
 */
function toUtcDateKey(value) {
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString().slice(0, 10);
}

/**
 * Accumulates a positive (added) or negative (deducted) cashbook delta by UTC date key.
 */
function accumulateDateDelta(deltaMap, dateValue, delta) {
    const numericDelta = Number(delta || 0);
    if (!numericDelta || Number.isNaN(numericDelta)) return;
    const dateKey = toUtcDateKey(dateValue);
    if (!dateKey) return;
    deltaMap.set(dateKey, (deltaMap.get(dateKey) || 0) + numericDelta);
}

function isAccountAdjustmentAvailable() {
    const hasConnectedDb =
        AccountAdjustment.db?.readyState === 1 || mongoose.connection?.readyState === 1;
    const hasStubbedMethods =
        Object.prototype.hasOwnProperty.call(AccountAdjustment, "find") ||
        Object.prototype.hasOwnProperty.call(AccountAdjustment, "findOne");
    return hasConnectedDb || hasStubbedMethods;
}

/**
 * Synchronizes existing AccountAdjustment rows when underlying monthly Payments
 * are marked, updated, or unmarked/deleted so Cashbook totals and Opening Balance stay exact.
 */
async function applyCashbookPaymentDeltas(deltaMap) {
    if (!(deltaMap instanceof Map) || deltaMap.size === 0) return;
    if (!isAccountAdjustmentAvailable()) return;

    const nonZeroEntries = [];
    for (const [dateKey, delta] of deltaMap.entries()) {
        const num = Number(delta || 0);
        if (dateKey && num !== 0 && !Number.isNaN(num)) {
            nonZeroEntries.push([dateKey, num]);
        }
    }
    if (nonZeroEntries.length === 0) return;

    const dates = nonZeroEntries.map(([dateKey]) => dateKey);
    const adjustments = await AccountAdjustment.find({ date: { $in: dates } }).lean();
    if (!Array.isArray(adjustments) || adjustments.length === 0) return;

    const deltaByDate = new Map(nonZeroEntries);
    const updates = [];

    for (const adj of adjustments) {
        const delta = deltaByDate.get(adj.date);
        if (!delta) continue;

        if (adj.isDeleted) {
            if (delta > 0) {
                const restoredDescription =
                    !adj.description || adj.description === "Monthly Payment (Removed)"
                        ? "Monthly Payment"
                        : adj.description;
                updates.push(
                    AccountAdjustment.updateOne(
                        { _id: adj._id },
                        {
                            $set: {
                                isDeleted: false,
                                description: restoredDescription,
                                amount: delta
                            }
                        }
                    )
                );
            }
            continue;
        }

        const nextAmount = Number(adj.amount || 0) + delta;
        if (nextAmount > 0) {
            updates.push(
                AccountAdjustment.updateOne(
                    { _id: adj._id },
                    { $set: { amount: nextAmount } }
                )
            );
        } else {
            updates.push(
                AccountAdjustment.updateOne(
                    { _id: adj._id },
                    { $set: { amount: 0, isDeleted: true } }
                )
            );
        }
    }

    if (updates.length > 0) {
        await Promise.all(updates);
    }
}

module.exports = {
    toUtcDateKey,
    accumulateDateDelta,
    applyCashbookPaymentDeltas
};
