const {
    MONTH_ABBR,
    MONTH_NAMES,
    formatDateKey,
    getDaysInGregorianMonth,
    parseTimeTo24h,
    toMinutes,
} = require("./prayerTimeUtils");

const MONTH_NAME_TO_NUM = {
    january: 1, jan: 1,
    february: 2, feb: 2,
    march: 3, mar: 3,
    april: 4, apr: 4,
    may: 5,
    june: 6, jun: 6,
    july: 7, jul: 7,
    august: 8, aug: 8,
    september: 9, sep: 9, sept: 9,
    october: 10, oct: 10,
    november: 11, nov: 11,
    december: 12, dec: 12,
};

/**
 * Extracts <details> accordion block by heading text from ACJU prayer-times HTML.
 */
function extractAccordionBlock(html, titleFragment) {
    if (!html || typeof html !== "string") return null;
    const upperHtml = html.toUpperCase();
    const idx = upperHtml.indexOf(titleFragment.toUpperCase());
    if (idx === -1) return null;

    const start = html.lastIndexOf("<details", idx);
    if (start === -1) return null;

    let depth = 0;
    let i = start;
    while (i < html.length) {
        if (html.startsWith("<details", i)) {
            depth++;
            i += 8;
        } else if (html.startsWith("</details>", i)) {
            depth--;
            if (depth === 0) {
                return html.slice(start, i + 10);
            }
            i += 10;
        } else {
            i++;
        }
    }
    return html.slice(start, Math.min(html.length, start + 35000));
}

/**
 * Discovers official Zone 12 (Galle & Matara Districts) monthly PDFs and Ramadan Zone 12 PDF
 * from https://www.acju.lk/prayer-times/ HTML or wp-json page content.
 */
function extractZone12LinksFromACJUHtml(html) {
    const monthly = [];
    const galleBlock = extractAccordionBlock(html, "GALLE DISTRICT, MATARA DISTRICT");

    if (galleBlock) {
        // Walk month labels & .pdf links inside the Zone 12 block
        const tokens = [...galleBlock.matchAll(/(?:<strong[^>]*>([^<]+)<\/strong>|href=["'](https?:\/\/[^"']+\.pdf)["'])/gi)];
        let currentMonthNum = null;
        let currentMonthLabel = null;

        for (const t of tokens) {
            if (t[1]) {
                const label = t[1].trim();
                const mNum = MONTH_NAME_TO_NUM[label.toLowerCase()];
                if (mNum) {
                    currentMonthNum = mNum;
                    currentMonthLabel = MONTH_NAMES[mNum - 1];
                }
            } else if (t[2]) {
                const url = t[2].trim();
                // Fallback month inference from filename like _01_001.pdf or __12_012.pdf or -12.pdf
                let monthNum = currentMonthNum;
                if (!monthNum) {
                    const mFile = url.match(/(?:__|_|-)(\d{1,2})(?:_\d+)?\.pdf$/i);
                    if (mFile) {
                        const n = Number(mFile[1]);
                        if (n >= 1 && n <= 12) monthNum = n;
                    }
                }
                if (monthNum) {
                    monthly.push({
                        month: monthNum,
                        monthName: currentMonthLabel || MONTH_NAMES[monthNum - 1],
                        url,
                    });
                    currentMonthNum = null;
                }
            }
        }
    }

    // Also look for Ramadan Zone 12 (Galle) PDF
    let ramadan = null;
    const ramadanMatch = html.match(/RAMADAAN PRAYER TIME[^<]*/i);
    if (ramadanMatch) {
        const ramadanBlock = extractAccordionBlock(html, "RAMADAAN PRAYER TIME");
        if (ramadanBlock) {
            const titleText = ramadanMatch[0].trim();
            const hijriMatch = titleText.match(/(14\d{2})/);
            const yearMatch = titleText.match(/(20\d{2})/);

            // Look specifically for "Galle" label followed by .pdf link inside Ramadan block
            const galleToken = ramadanBlock.match(/<strong[^>]*>\s*Galle[^<]*<\/strong>[\s\S]{0,1600}?href=["'](https?:\/\/[^"']+\.pdf)["']/i);
            let ramadanPdfUrl = galleToken?.[1] || null;
            if (!ramadanPdfUrl) {
                const fallbackUrl = ramadanBlock.match(/href=["'](https?:\/\/[^"']*Ramadaan[^"']*_012\.pdf)["']/i);
                ramadanPdfUrl = fallbackUrl?.[1] || null;
            }
            if (ramadanPdfUrl) {
                ramadan = {
                    title: titleText,
                    hijriYear: hijriMatch ? Number(hijriMatch[1]) : null,
                    gregorianYear: yearMatch ? Number(yearMatch[1]) : null,
                    url: ramadanPdfUrl,
                };
            }
        }
    }

    // Deduplicate monthly by month
    const byMonth = new Map();
    for (const item of monthly) {
        if (!byMonth.has(item.month)) byMonth.set(item.month, item);
    }

    return {
        monthly: [...byMonth.values()].sort((a, b) => a.month - b.month),
        ramadan,
    };
}

/**
 * Parses and strictly validates extracted text from an official ACJU Zone 12 PDF.
 * Never invents missing dates or silently maps wrong columns.
 */
function parseACJUTimetableText(rawText, options = {}) {
    if (!rawText || typeof rawText !== "string") {
        throw new Error("Empty ACJU PDF text received");
    }

    const normalizedText = rawText.replace(/\r/g, "");
    const upperText = normalizedText.toUpperCase();

    // 1. Verify Zone 12 / Galle & Matara identity so an unrelated district PDF is never accepted
    const zoneMatch = upperText.match(/ZONE\s*:\s*(\d+)/);
    if (zoneMatch && zoneMatch[1] !== "12") {
        throw new Error(`ACJU Zone mismatch: expected Zone 12, found Zone ${zoneMatch[1]}`);
    }
    const hasGalleMatara =
        upperText.includes("GALLE") && upperText.includes("MATARA");
    if (!hasGalleMatara && !zoneMatch) {
        throw new Error("ACJU document verification failed: missing Zone 12 / Galle & Matara District header");
    }

    // 2. Detect table header format (regular vs Ramadan with SAHR END, and ensure Shafi & Hanafi positions)
    const lines = normalizedText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);

    const headerLine = lines.find((line) => {
        const compact = line.toUpperCase().replace(/\s+/g, "");
        return (
            compact.includes("DATE") &&
            compact.includes("FAJR") &&
            compact.includes("SUNRISE") &&
            (compact.includes("LUHR") || compact.includes("DHUHR")) &&
            compact.includes("ASR") &&
            (compact.includes("MAGRIB") || compact.includes("MAGHRIB")) &&
            compact.includes("ISHA")
        );
    });

    if (!headerLine) {
        throw new Error("ACJU timetable table header format changed or could not be detected");
    }

    const compactHeader = headerLine.toUpperCase().replace(/\s+/g, "");
    const hasSahrEnd = compactHeader.includes("SAHREND") || compactHeader.includes("SAHAREND");
    const hasShafi = compactHeader.includes("SHAFIE") || compactHeader.includes("SHAFI");
    const hasHanafi = compactHeader.includes("HANAFI");

    if (!hasShafi || !hasHanafi) {
        throw new Error("ACJU header format changed: missing explicit Shafi/Hanafi Asr columns");
    }

    // Confirm Shafi column precedes Hanafi column in header
    const shafiIdx = compactHeader.indexOf("SHAFI");
    const hanafiIdx = compactHeader.indexOf("HANAFI");
    if (hanafiIdx < shafiIdx) {
        throw new Error("ACJU column order changed: Hanafi appears before Shafi");
    }

    const isRamadanDoc = upperText.includes("RAMADAAN") || upperText.includes("RAMADAN") || hasSahrEnd;

    // Detect document month/year hints
    let inferredYear = options.year ? Number(options.year) : null;
    if (!inferredYear) {
        const yearMatches = [...upperText.matchAll(/\b(202\d|203\d)\b/g)].map((m) => Number(m[1]));
        inferredYear = yearMatches[0] || new Date().getUTCFullYear();
    }

    let inferredMonth = options.month ? Number(options.month) : null;
    if (!inferredMonth && !isRamadanDoc) {
        for (const mName of MONTH_NAMES) {
            const re = new RegExp(`\\b${mName.toUpperCase()}\\b`);
            if (re.test(upperText)) {
                inferredMonth = MONTH_NAME_TO_NUM[mName.toLowerCase()];
                break;
            }
        }
    }

    const hijriMatch = upperText.match(/RAMADAA?N\s+PRAYER\s+TIME\s*[-–]?\s*(14\d{2})/);
    const hijriYear = hijriMatch ? Number(hijriMatch[1]) : null;

    // 3. Parse every daily row
    const expectedTimeCount = hasSahrEnd ? 8 : 7;
    const rows = [];
    const seenDates = new Set();
    const warnings = [];

    const rowPrefixRe = /^(\d{1,2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(.*)$/i;
    const timeTokenRe = /(\d{1,2}:\d{2}\s*(?:AM|PM))/gi;

    for (const line of lines) {
        const m = line.match(rowPrefixRe);
        if (!m) continue;

        const day = Number(m[1]);
        const monAbbr = m[2].slice(0, 3);
        const rowMonth = MONTH_NAME_TO_NUM[monAbbr.toLowerCase()];
        const remainder = m[3];

        if (!rowMonth || day < 1 || day > 31) {
            throw new Error(`Invalid date token in ACJU row: "${line}"`);
        }

        const timeTokens = [...remainder.matchAll(timeTokenRe)].map((tm) => tm[1]);
        if (timeTokens.length !== expectedTimeCount) {
            throw new Error(
                `Row column count mismatch for "${line}": expected ${expectedTimeCount} times, found ${timeTokens.length}`
            );
        }

        const times24 = timeTokens.map((t) => {
            const parsed = parseTimeTo24h(t);
            if (!parsed) throw new Error(`Invalid time format "${t}" in row "${line}"`);
            return parsed;
        });

        let offset = 0;
        const sahrEnd = hasSahrEnd ? times24[offset++] : null;
        const fajr = times24[offset++];
        const sunrise = times24[offset++];
        const dhuhr = times24[offset++];
        const asrShafi = times24[offset++];
        const asrHanafi = times24[offset++];
        const maghrib = times24[offset++];
        const isha = times24[offset++];

        // 4. Validate strict chronological ordering of times within the day
        const seq = [
            ...(sahrEnd ? [["Sahr End", sahrEnd]] : []),
            ["Fajr", fajr],
            ["Sunrise", sunrise],
            ["Dhuhr", dhuhr],
            ["Asr (Shafi)", asrShafi],
            ["Asr (Hanafi)", asrHanafi],
            ["Maghrib", maghrib],
            ["Isha", isha],
        ];
        for (let i = 1; i < seq.length; i++) {
            const prevMin = toMinutes(seq[i - 1][1]);
            const currMin = toMinutes(seq[i][1]);
            // Sahr end can equal Fajr if ever adjusted, otherwise strictly ascending; Asr Shafi < Hanafi
            if (currMin < prevMin) {
                throw new Error(
                    `Chronological validation error on ${day}-${monAbbr}: ${seq[i][0]} (${seq[i][1]}) is before ${seq[i - 1][0]} (${seq[i - 1][1]})`
                );
            }
        }

        // Resolve row year (handles Dec->Jan transition if any multi-month Ramadan spans years)
        let rowYear = inferredYear;
        if (options.targetYear) rowYear = Number(options.targetYear);

        const maxDaysInRowMonth = getDaysInGregorianMonth(rowYear, rowMonth);
        // Handle perpetual ACJU Feb PDF having 29-Feb when target year is non-leap
        if (rowMonth === 2 && day === 29 && maxDaysInRowMonth === 28) {
            warnings.push(`Skipped 29-Feb from annual ACJU PDF for non-leap year ${rowYear}`);
            continue;
        }
        if (day > maxDaysInRowMonth) {
            throw new Error(`Invalid calendar day ${day}-${monAbbr}-${rowYear}`);
        }

        const dateKey = formatDateKey(rowYear, rowMonth, day);
        if (seenDates.has(dateKey)) {
            throw new Error(`Duplicate date entry detected in ACJU PDF: ${dateKey}`);
        }
        seenDates.add(dateKey);

        rows.push({
            dateKey,
            day,
            month: rowMonth,
            year: rowYear,
            label: `${day}-${MONTH_ABBR[rowMonth - 1]}`,
            sahrEnd,
            fajr,
            sunrise,
            dhuhr,
            asrShafi,
            asrHanafi,
            maghrib,
            isha,
        });
    }

    if (rows.length === 0) {
        throw new Error("No prayer time rows could be extracted from ACJU PDF");
    }

    // 5. Completeness check for regular monthly schedules
    if (!isRamadanDoc) {
        const targetM = inferredMonth || rows[0].month;
        const targetY = options.targetYear ? Number(options.targetYear) : rows[0].year;
        const expectedDays = getDaysInGregorianMonth(targetY, targetM);
        const matchingMonthRows = rows.filter((r) => r.month === targetM);
        if (matchingMonthRows.length !== expectedDays) {
            throw new Error(
                `Incomplete monthly timetable for ${MONTH_NAMES[targetM - 1]} ${targetY}: expected ${expectedDays} days, extracted ${matchingMonthRows.length}`
            );
        }
    }

    return {
        zone: "12",
        regionName: "Galle District, Matara District",
        scheduleType: isRamadanDoc ? "ramadan" : "monthly",
        year: options.targetYear ? Number(options.targetYear) : rows[0].year,
        month: inferredMonth || rows[0].month,
        hijriYear,
        hijriMonthLabel: hijriYear ? `Ramadan ${hijriYear}` : "",
        detectedColumns: hasSahrEnd
            ? ["DATE", "SAHR END", "FAJR", "SUNRISE", "LUHR", "ASR-SHAFIE", "ASR-HANAFI", "MAGRIB", "ISHA"]
            : ["DATE", "FAJR", "SUNRISE", "LUHR", "ASR-SHAFIE", "ASR-HANAFI", "MAGRIB", "ISHA"],
        days: rows,
        warnings,
    };
}

module.exports = {
    extractAccordionBlock,
    extractZone12LinksFromACJUHtml,
    parseACJUTimetableText,
};
