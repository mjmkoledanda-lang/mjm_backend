const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pdfParse = require("pdf-parse");

const {
    extractZone12LinksFromACJUHtml,
    parseACJUTimetableText,
} = require("../services/acjuPrayerParser");
const {
    getColomboParts,
    parseTimeTo24h,
    format24hTo12h,
    computePrayerStatus,
    getHijriDateInfo,
} = require("../services/prayerTimeUtils");
const {
    applyManualAdjustment,
} = require("../services/acjuPrayerService");

const FIXTURES_DIR = path.join(__dirname, "fixtures");

describe("ACJU Zone 12 Prayer Time System", () => {
    it("1. Extracts Zone 12 Galle/Matara monthly & Ramadan links from ACJU HTML", () => {
        const htmlPath = path.join(FIXTURES_DIR, "acju.html");
        assert.ok(fs.existsSync(htmlPath), "Missing fixture acju.html");
        const html = fs.readFileSync(htmlPath, "utf8");
        const discovered = extractZone12LinksFromACJUHtml(html);

        assert.equal(discovered.monthly.length, 12);
        assert.equal(discovered.monthly[0].month, 1);
        assert.equal(discovered.monthly[11].month, 12);
        assert.match(discovered.monthly[11].url, /12\.-Galle-District-Matara-District/i);
        assert.ok(discovered.ramadan?.url);
        assert.match(discovered.ramadan.url, /012\.pdf$/i);
    });

    it("2. Parses official ACJU December Zone 12 PDF accurately with Shafi & Hanafi Asr separated", async () => {
        const pdfPath = path.join(FIXTURES_DIR, "acju_dec_z12.pdf");
        assert.ok(fs.existsSync(pdfPath), "Missing fixture acju_dec_z12.pdf");
        const parsedPdf = await pdfParse(fs.readFileSync(pdfPath));
        const res = parseACJUTimetableText(parsedPdf.text, { month: 12, targetYear: 2026 });

        assert.equal(res.zone, "12");
        assert.equal(res.scheduleType, "monthly");
        assert.equal(res.days.length, 31);

        const dec24 = res.days.find((d) => d.dateKey === "2026-12-24");
        assert.ok(dec24);
        assert.equal(dec24.fajr, "04:53");
        assert.equal(dec24.sunrise, "06:16");
        assert.equal(dec24.dhuhr, "12:10");
        assert.equal(dec24.asrShafi, "15:32");
        assert.equal(dec24.asrHanafi, "16:25");
        assert.equal(dec24.maghrib, "18:04");
        assert.equal(dec24.isha, "19:18");
    });

    it("3. Parses official ACJU Ramadan 1448 Zone 12 PDF with Sahr End & multi-month transitions", async () => {
        const pdfPath = path.join(FIXTURES_DIR, "acju_ramadan_z12.pdf");
        assert.ok(fs.existsSync(pdfPath), "Missing fixture acju_ramadan_z12.pdf");
        const parsedPdf = await pdfParse(fs.readFileSync(pdfPath));
        const res = parseACJUTimetableText(parsedPdf.text, { targetYear: 2027 });

        assert.equal(res.scheduleType, "ramadan");
        assert.equal(res.hijriYear, 1448);
        assert.equal(res.days.length, 38);
        assert.equal(res.days[0].dateKey, "2027-02-08");
        assert.equal(res.days[0].sahrEnd, "04:53");
        assert.equal(res.days[0].fajr, "05:08");
        assert.equal(res.days[res.days.length - 1].dateKey, "2027-03-17");
    });

    it("4. Rejects wrong zone, swapped Shafi/Hanafi headers, duplicates, and incomplete schedules", () => {
        assert.throws(() =>
            parseACJUTimetableText("Zone: 01\nCOLOMBO DISTRICT\nDATE FAJR SUNRISE LUHR ASR-SHAFIE ASR-HANAFI MAGRIB ISHA\n1-Dec 4:43 AM 6:05 AM 12:00 PM 3:22 PM 4:15 PM 5:54 PM 7:07 PM"),
            /Zone mismatch/
        );

        assert.throws(() =>
            parseACJUTimetableText("Zone: 12\nGALLE DISTRICT, MATARA DISTRICT\nDATE FAJR SUNRISE LUHR ASR-HANAFI ASR-SHAFIE MAGRIB ISHA\n1-Dec 4:43 AM 6:05 AM 12:00 PM 3:22 PM 4:15 PM 5:54 PM 7:07 PM"),
            /Hanafi appears before Shafi/
        );

        assert.throws(() =>
            parseACJUTimetableText("Zone: 12\nGALLE DISTRICT, MATARA DISTRICT\nDATE FAJR SUNRISE LUHR ASR-SHAFIE ASR-HANAFI MAGRIB ISHA\n1-Dec 4:43 AM 6:05 AM 12:00 PM 3:22 PM 4:15 PM 5:54 PM 7:07 PM\n1-Dec 4:43 AM 6:05 AM 12:00 PM 3:22 PM 4:15 PM 5:54 PM 7:07 PM"),
            /Duplicate date/
        );
    });

    it("5. Computes Asia/Colombo prayer windows, Sunrise separation, and midnight rollover to tomorrow Fajr", () => {
        const dec24 = {
            dateKey: "2026-12-24",
            fajr: "04:53",
            sunrise: "06:16",
            dhuhr: "12:10",
            asrShafi: "15:32",
            asrHanafi: "16:25",
            maghrib: "18:04",
            isha: "19:18",
        };
        const dec25 = {
            dateKey: "2026-12-25",
            fajr: "04:54",
            sunrise: "06:16",
            dhuhr: "12:11",
            asrShafi: "15:33",
            asrHanafi: "16:25",
            maghrib: "18:04",
            isha: "19:18",
        };

        // 05:30 AM Asia/Colombo (00:00 UTC) -> inside Fajr window, Sunrise upcoming, next salah Dhuhr
        const morningUtc = new Date("2026-12-24T00:00:00.000Z"); // 05:30 +05:30
        const statusMorning = computePrayerStatus({
            todayEntry: dec24,
            tomorrowEntry: dec25,
            asrMethod: "shafi",
            now: morningUtc,
        });
        assert.equal(statusMorning.colomboDateKey, "2026-12-24");
        assert.equal(statusMorning.currentPeriod.key, "fajr");
        assert.equal(statusMorning.nextPrayer.key, "dhuhr");
        assert.equal(statusMorning.sunriseInfo.passed, false);
        assert.equal(statusMorning.sunriseInfo.secondsUntilSunrise, 46 * 60);

        // 15:45 +05:30 -> Shafi already in Asr (next Maghrib), Hanafi still in Dhuhr (next Asr 16:25)!
        const afternoonUtc = new Date("2026-12-24T10:15:00.000Z"); // 15:45 +05:30
        const shafiStatus = computePrayerStatus({ todayEntry: dec24, tomorrowEntry: dec25, asrMethod: "shafi", now: afternoonUtc });
        const hanafiStatus = computePrayerStatus({ todayEntry: dec24, tomorrowEntry: dec25, asrMethod: "hanafi", now: afternoonUtc });
        assert.equal(shafiStatus.currentPeriod.key, "asr");
        assert.equal(shafiStatus.nextPrayer.key, "maghrib");
        assert.equal(hanafiStatus.currentPeriod.key, "dhuhr");
        assert.equal(hanafiStatus.nextPrayer.key, "asr");
        assert.equal(hanafiStatus.nextPrayer.time24, "16:25");

        // 23:50 +05:30 -> Isha active, next prayer is tomorrow Fajr (04:54) = 5h 04m = 18240s
        const lateNightUtc = new Date("2026-12-24T18:20:00.000Z"); // 23:50 +05:30
        const nightStatus = computePrayerStatus({ todayEntry: dec24, tomorrowEntry: dec25, asrMethod: "shafi", now: lateNightUtc });
        assert.equal(nightStatus.currentPeriod.key, "isha");
        assert.equal(nightStatus.nextPrayer.isTomorrow, true);
        assert.equal(nightStatus.nextPrayer.dateKey, "2026-12-25");
        assert.equal(nightStatus.secondsRemaining, (10 * 60) + (4 * 3600 + 54 * 60));

        // Friday detection -> 2026-12-25 12:20 +05:30 = Jummah / Dhuhr
        const fridayUtc = new Date("2026-12-25T06:50:00.000Z"); // 12:20 +05:30 Friday
        const friStatus = computePrayerStatus({ todayEntry: dec25, tomorrowEntry: dec25, asrMethod: "shafi", now: fridayUtc });
        assert.equal(friStatus.isFriday, true);
        assert.equal(friStatus.currentPeriod.label, "Jummah / Dhuhr");
    });

    it("6. Preserves original ACJU record separately when admin applies a manual day adjustment", () => {
        const raw = {
            dateKey: "2026-12-24",
            day: 24,
            month: 12,
            year: 2026,
            label: "24-Dec",
            fajr: "04:53",
            sunrise: "06:16",
            dhuhr: "12:10",
            asrShafi: "15:32",
            asrHanafi: "16:25",
            maghrib: "18:04",
            isha: "19:18",
        };
        const adjMap = new Map([
            [
                "2026-12-24",
                {
                    dateKey: "2026-12-24",
                    maghrib: "18:05",
                    reason: "Official Ramadan Maghrib +1 min advisory",
                    updatedByName: "Chief Imam",
                },
            ],
        ]);
        const merged = applyManualAdjustment(raw, adjMap);
        assert.equal(merged.maghrib, "18:05");
        assert.equal(merged.fajr, "04:53");
        assert.equal(merged.hasManualAdjustment, true);
        assert.equal(merged.acjuOriginal.maghrib, "18:04");
    });

    it("7. Normalizes 12h/24h time conversions and Hijri date offsets cleanly", () => {
        assert.equal(parseTimeTo24h("4:43 AM"), "04:43");
        assert.equal(parseTimeTo24h("12:00 PM"), "12:00");
        assert.equal(parseTimeTo24h("12:15 AM"), "00:15");
        assert.equal(parseTimeTo24h("7:07 PM"), "19:07");
        assert.equal(format24hTo12h("15:32"), "3:32 PM");
        assert.equal(format24hTo12h("04:53"), "4:53 AM");

        const parts = getColomboParts(new Date("2026-12-24T18:25:00.000Z"));
        assert.equal(parts.dateKey, "2026-12-24");

        const hijri0 = getHijriDateInfo("2026-12-24", 0);
        const hijri1 = getHijriDateInfo("2026-12-24", -1);
        assert.ok(hijri0.year > 1400);
        assert.equal(hijri0.status, "astronomical-estimate");
        assert.notEqual(hijri0.formatted, hijri1.formatted);
    });
});
