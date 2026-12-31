require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
const dns = require("node:dns");
dns.setServers(["1.1.1.1", "8.8.8.8"]);
const mongoose = require("mongoose");
const Family = require("../models/Family");
const Payment = require("../models/Payment");

async function run() {
    const isDryRun = process.argv.includes("--dry-run");
    if (!process.env.MONGO_URI) {
        throw new Error("MONGO_URI is not defined in .env");
    }

    await mongoose.connect(process.env.MONGO_URI);

    try {
        const familiesAt200 = await Family.find({ monthlyAmount: 200 })
            .select("_id familyId headName monthlyAmount previousMonthlyAmount monthlyAmountEffectiveYear")
            .lean();

        const alreadyMigrated = await Family.countDocuments({
            monthlyAmount: 300,
            previousMonthlyAmount: 200,
            monthlyAmountEffectiveYear: 2027
        });

        const existing2027At200Count = await Payment.countDocuments({
            year: { $gte: 2027 },
            amount: 200
        });

        console.log(JSON.stringify({
            mode: isDryRun ? "dry-run" : "apply",
            familiesAt200Count: familiesAt200.length,
            alreadyMigratedCount: alreadyMigrated,
            existing2027PaymentsAt200Count: existing2027At200Count,
            sampleFamilyIds: familiesAt200.slice(0, 5).map((f) => f.familyId)
        }, null, 2));

        if (!isDryRun && familiesAt200.length > 0) {
            const res = await Family.updateMany(
                { monthlyAmount: 200 },
                {
                    $set: {
                        monthlyAmount: 300,
                        previousMonthlyAmount: 200,
                        monthlyAmountEffectiveYear: 2027
                    }
                }
            );
            console.log(JSON.stringify({
                matchedCount: res.matchedCount,
                modifiedCount: res.modifiedCount
            }, null, 2));
        }
    } finally {
        await mongoose.disconnect();
    }
}

run().catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
});
