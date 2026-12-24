const TIMEZONE = "Asia/Colombo";

const MONTH_ABBR = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

const MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
];

const ISLAMIC_MONTHS = [
    "Muharram",
    "Safar",
    "Rabi al-Awwal",
    "Rabi al-Thani",
    "Jumada al-Awwal",
    "Jumada al-Thani",
    "Rajab",
    "Sha'ban",
    "Ramadan",
    "Shawwal",
    "Dhu al-Qi'dah",
    "Dhu al-Hijjah",
];

function isLeapYear(year) {
    const y = Number(year);
    return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function getDaysInGregorianMonth(year, month) {
    return new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
}

function formatDateKey(year, month, day) {
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDaysToDateKey(dateKey, deltaDays) {
    const [y, m, d] = dateKey.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return formatDateKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * Returns authoritative date/time parts in Asia/Colombo regardless of server/browser TZ.
 */
function getColomboParts(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    const fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: TIMEZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        weekday: "long",
        hour12: false,
    });
    const map = {};
    for (const part of fmt.formatToParts(d)) {
        if (part.type !== "literal") {
            map[part.type] = part.value;
        }
    }
    const year = Number(map.year);
    const month = Number(map.month);
    const day = Number(map.day);
    let hour = Number(map.hour);
    if (hour === 24) hour = 0;
    const minute = Number(map.minute);
    const second = Number(map.second);
    return {
        year,
        month,
        day,
        hour,
        minute,
        second,
        weekday: map.weekday,
        dateKey: formatDateKey(year, month, day),
        secondsSinceMidnight: hour * 3600 + minute * 60 + second,
        minutesSinceMidnight: hour * 60 + minute,
    };
}

/**
 * Parses "4:43 AM", "12:00 PM", or "16:15" into normalized 24h "HH:MM".
 */
function parseTimeTo24h(raw) {
    if (!raw || typeof raw !== "string") return null;
    const s = raw.trim().toUpperCase();

    const ampmMatch = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
    if (ampmMatch) {
        let hour = Number(ampmMatch[1]);
        const minute = Number(ampmMatch[2]);
        const mer = ampmMatch[3];
        if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
        if (mer === "AM") {
            if (hour === 12) hour = 0;
        } else {
            if (hour !== 12) hour += 12;
        }
        return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }

    const h24Match = s.match(/^(\d{1,2}):(\d{2})$/);
    if (h24Match) {
        const hour = Number(h24Match[1]);
        const minute = Number(h24Match[2]);
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
        return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }

    return null;
}

function toMinutes(hhmm) {
    if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
}

function format24hTo12h(hhmm) {
    if (!hhmm) return null;
    const mins = toMinutes(hhmm);
    if (mins === null) return hhmm;
    const h24 = Math.floor(mins / 60);
    const m = mins % 60;
    const mer = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${String(m).padStart(2, "0")} ${mer}`;
}

/**
 * Computes astronomical Umm al-Qura Hijri date with optional admin/ACJU Hilaal offset.
 * Always marks source status clearly so estimates are never falsely presented as official moon-sighting.
 */
function getHijriDateInfo(dateKeyOrDate, offsetDays = 0, hilaalConfig = null) {
    let baseUtc;
    if (typeof dateKeyOrDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateKeyOrDate)) {
        const [y, m, d] = dateKeyOrDate.split("-").map(Number);
        // Noon UTC avoids DST/boundary drift when applying islamic-umalqura
        baseUtc = new Date(Date.UTC(y, m - 1, d + Number(offsetDays || 0), 12, 0, 0));
    } else {
        const parts = getColomboParts(dateKeyOrDate instanceof Date ? dateKeyOrDate : new Date());
        baseUtc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + Number(offsetDays || 0), 12, 0, 0));
    }

    try {
        const fmt = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", {
            timeZone: "UTC",
            day: "numeric",
            month: "numeric",
            year: "numeric",
        });
        const map = {};
        for (const p of fmt.formatToParts(baseUtc)) {
            if (p.type !== "literal") map[p.type] = p.value;
        }
        const day = Number(map.day);
        const monthIndex = Number(map.month) - 1;
        const year = Number(map.year);
        const monthName = ISLAMIC_MONTHS[monthIndex] || `Month ${map.month}`;
        const formatted = `${day} ${monthName} ${year} AH`;

        return {
            day,
            month: monthIndex + 1,
            monthName,
            year,
            formatted,
            offsetDays: Number(offsetDays || 0),
            status: hilaalConfig?.status || "astronomical-estimate",
            sourceNote:
                hilaalConfig?.note ||
                (hilaalConfig?.status === "official-acju"
                    ? "Adjusted to official ACJU Hilaal Committee declaration"
                    : "Astronomical Hijri estimate (subject to ACJU Hilaal sighting)"),
            isRamadan: monthIndex + 1 === 9,
        };
    } catch {
        return {
            day: null,
            month: null,
            monthName: "",
            year: null,
            formatted: "",
            offsetDays: Number(offsetDays || 0),
            status: "unavailable",
            sourceNote: "Hijri calendar unavailable",
            isRamadan: false,
        };
    }
}

/**
 * Given today's normalized day entry, optional tomorrow entry, selected Asr method, and Colombo time,
 * computes current prayer period, next obligatory salah, Sunrise solar status, and seconds remaining.
 */
function computePrayerStatus({ todayEntry, tomorrowEntry, asrMethod = "shafi", now = new Date() }) {
    if (!todayEntry) {
        return null;
    }

    const colombo = getColomboParts(now);
    const isFriday = colombo.weekday === "Friday";
    const asrTime = asrMethod === "hanafi" ? todayEntry.asrHanafi : todayEntry.asrShafi;

    const slots = [
        { key: "fajr", label: "Fajr", time24: todayEntry.fajr, isSalah: true },
        { key: "sunrise", label: "Sunrise", time24: todayEntry.sunrise, isSalah: false },
        { key: "dhuhr", label: isFriday ? "Jummah / Dhuhr" : "Dhuhr", time24: todayEntry.dhuhr, isSalah: true },
        { key: "asr", label: "Asr", time24: asrTime, isSalah: true },
        { key: "maghrib", label: "Maghrib", time24: todayEntry.maghrib, isSalah: true },
        { key: "isha", label: "Isha", time24: todayEntry.isha, isSalah: true },
    ];

    const secNow = colombo.secondsSinceMidnight;
    const fajrSec = toMinutes(todayEntry.fajr) * 60;
    const sunriseSec = toMinutes(todayEntry.sunrise) * 60;
    const dhuhrSec = toMinutes(todayEntry.dhuhr) * 60;
    const asrSec = toMinutes(asrTime) * 60;
    const maghribSec = toMinutes(todayEntry.maghrib) * 60;
    const ishaSec = toMinutes(todayEntry.isha) * 60;

    let currentPeriod = {
        key: "isha",
        label: "Isha",
        startedAt24: null,
        endsAt24: todayEntry.fajr,
        isPrayerWindow: true,
    };

    let nextPrayer = null;
    let secondsRemaining = null;
    let sunriseInfo = {
        passed: secNow >= sunriseSec,
        time24: todayEntry.sunrise,
        time12: format24hTo12h(todayEntry.sunrise),
        secondsUntilSunrise: secNow < sunriseSec ? sunriseSec - secNow : null,
    };

    if (secNow < fajrSec) {
        currentPeriod = {
            key: "night",
            label: "Isha (Pre-Fajr Night)",
            startedAt24: null,
            endsAt24: todayEntry.fajr,
            isPrayerWindow: true,
        };
        nextPrayer = { key: "fajr", label: "Fajr", time24: todayEntry.fajr, time12: format24hTo12h(todayEntry.fajr), dateKey: todayEntry.dateKey };
        secondsRemaining = fajrSec - secNow;
    } else if (secNow < sunriseSec) {
        currentPeriod = {
            key: "fajr",
            label: "Fajr",
            startedAt24: todayEntry.fajr,
            endsAt24: todayEntry.sunrise,
            isPrayerWindow: true,
            note: "Fajr window closes at Sunrise",
        };
        // Next obligatory salah after Fajr is Dhuhr (or Jummah on Friday), while Sunrise is flagged in sunriseInfo
        nextPrayer = {
            key: "dhuhr",
            label: isFriday ? "Jummah / Dhuhr" : "Dhuhr",
            time24: todayEntry.dhuhr,
            time12: format24hTo12h(todayEntry.dhuhr),
            dateKey: todayEntry.dateKey,
        };
        secondsRemaining = dhuhrSec - secNow;
    } else if (secNow < dhuhrSec) {
        currentPeriod = {
            key: "duha",
            label: "Post-Sunrise (Duha)",
            startedAt24: todayEntry.sunrise,
            endsAt24: todayEntry.dhuhr,
            isPrayerWindow: false,
            note: "Solar morning period before Dhuhr",
        };
        nextPrayer = {
            key: "dhuhr",
            label: isFriday ? "Jummah / Dhuhr" : "Dhuhr",
            time24: todayEntry.dhuhr,
            time12: format24hTo12h(todayEntry.dhuhr),
            dateKey: todayEntry.dateKey,
        };
        secondsRemaining = dhuhrSec - secNow;
    } else if (secNow < asrSec) {
        currentPeriod = {
            key: "dhuhr",
            label: isFriday ? "Jummah / Dhuhr" : "Dhuhr",
            startedAt24: todayEntry.dhuhr,
            endsAt24: asrTime,
            isPrayerWindow: true,
        };
        nextPrayer = {
            key: "asr",
            label: "Asr",
            time24: asrTime,
            time12: format24hTo12h(asrTime),
            dateKey: todayEntry.dateKey,
        };
        secondsRemaining = asrSec - secNow;
    } else if (secNow < maghribSec) {
        currentPeriod = {
            key: "asr",
            label: "Asr",
            startedAt24: asrTime,
            endsAt24: todayEntry.maghrib,
            isPrayerWindow: true,
        };
        nextPrayer = {
            key: "maghrib",
            label: "Maghrib",
            time24: todayEntry.maghrib,
            time12: format24hTo12h(todayEntry.maghrib),
            dateKey: todayEntry.dateKey,
        };
        secondsRemaining = maghribSec - secNow;
    } else if (secNow < ishaSec) {
        currentPeriod = {
            key: "maghrib",
            label: "Maghrib",
            startedAt24: todayEntry.maghrib,
            endsAt24: todayEntry.isha,
            isPrayerWindow: true,
        };
        nextPrayer = {
            key: "isha",
            label: "Isha",
            time24: todayEntry.isha,
            time12: format24hTo12h(todayEntry.isha),
            dateKey: todayEntry.dateKey,
        };
        secondsRemaining = ishaSec - secNow;
    } else {
        currentPeriod = {
            key: "isha",
            label: "Isha",
            startedAt24: todayEntry.isha,
            endsAt24: tomorrowEntry?.fajr || null,
            isPrayerWindow: true,
        };
        if (tomorrowEntry?.fajr) {
            const tomorrowFajrSec = toMinutes(tomorrowEntry.fajr) * 60;
            nextPrayer = {
                key: "fajr",
                label: "Fajr (Tomorrow)",
                time24: tomorrowEntry.fajr,
                time12: format24hTo12h(tomorrowEntry.fajr),
                dateKey: tomorrowEntry.dateKey,
                isTomorrow: true,
            };
            secondsRemaining = 86400 - secNow + tomorrowFajrSec;
        }
    }

    return {
        timezone: TIMEZONE,
        colomboDateKey: colombo.dateKey,
        colomboTime24: `${String(colombo.hour).padStart(2, "0")}:${String(colombo.minute).padStart(2, "0")}:${String(colombo.second).padStart(2, "0")}`,
        weekday: colombo.weekday,
        isFriday,
        asrMethod,
        currentPeriod,
        nextPrayer,
        secondsRemaining,
        sunriseInfo,
        slots: slots.map((s) => ({
            ...s,
            time12: format24hTo12h(s.time24),
            isCurrent: currentPeriod.key === s.key,
            isNext: nextPrayer?.key === s.key,
        })),
    };
}

module.exports = {
    TIMEZONE,
    MONTH_ABBR,
    MONTH_NAMES,
    ISLAMIC_MONTHS,
    isLeapYear,
    getDaysInGregorianMonth,
    formatDateKey,
    addDaysToDateKey,
    getColomboParts,
    parseTimeTo24h,
    toMinutes,
    format24hTo12h,
    getHijriDateInfo,
    computePrayerStatus,
};
