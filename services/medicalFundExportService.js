const PDFDocument = require("pdfkit");
const {
    formatColomboDateKey,
    formatTransactionTypeLabel,
} = require("./medicalFundHelpers");

function fmtLkr(val) {
    const num = Number(val || 0);
    return `Rs. ${num.toLocaleString("en-LK", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

function escapeXml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function getReportTableSpec(reportData) {
    const { reportType, rows = [] } = reportData;

    switch (reportType) {
        case "income":
            return {
                landscape: true,
                columns: [
                    { header: "Date", width: 72, get: (r) => r.dateKey || formatColomboDateKey(r.transactionDate) },
                    { header: "Income ID", width: 88, get: (r) => r.transactionId },
                    { header: "Category", width: 125, get: (r) => r.category },
                    { header: "Donor / Received From", width: 145, get: (r) => r.donor?.name || "—" },
                    { header: "Description", width: 175, get: (r) => r.description },
                    { header: "Method", width: 75, get: (r) => r.paymentMethod || "Cash" },
                    { header: "Amount (LKR)", width: 95, align: "right", numeric: true, get: (r) => Number(r.amount || 0) },
                ],
                rows,
            };

        case "expense":
            return {
                landscape: true,
                columns: [
                    { header: "Date", width: 72, get: (r) => r.dateKey || formatColomboDateKey(r.transactionDate) },
                    { header: "Expense ID", width: 88, get: (r) => r.transactionId },
                    { header: "Patient ID", width: 78, get: (r) => r.patientSnapshot?.patientId || "—" },
                    { header: "Patient Name", width: 130, get: (r) => r.patientSnapshot?.fullName || "—" },
                    { header: "Condition", width: 120, get: (r) => r.patientSnapshot?.disease || "—" },
                    { header: "Reason for Assistance", width: 190, get: (r) => r.reason || r.description },
                    { header: "Amount (LKR)", width: 95, align: "right", numeric: true, get: (r) => Number(r.amount || 0) },
                ],
                rows,
            };

        case "deduction":
            return {
                landscape: true,
                columns: [
                    { header: "Date", width: 72, get: (r) => r.dateKey || formatColomboDateKey(r.transactionDate) },
                    { header: "Deduction ID", width: 88, get: (r) => r.transactionId },
                    { header: "Category", width: 145, get: (r) => r.category },
                    { header: "Reason / Description", width: 225, get: (r) => r.reason || r.description },
                    { header: "Authorized By", width: 115, get: (r) => r.authorizedBy || "—" },
                    { header: "Method", width: 65, get: (r) => r.paymentMethod || "Cash" },
                    { header: "Amount (LKR)", width: 95, align: "right", numeric: true, get: (r) => Number(r.amount || 0) },
                ],
                rows,
            };

        case "patient-assistance":
            return {
                landscape: true,
                columns: [
                    { header: "Patient ID", width: 82, get: (r) => r.patientId },
                    { header: "Full Name", width: 155, get: (r) => r.fullName },
                    { header: "Age", width: 45, align: "right", numeric: true, get: (r) => Number(r.age || 0) },
                    { header: "Contact", width: 95, get: (r) => r.contactNumber },
                    { header: "Medical Condition", width: 150, get: (r) => r.disease },
                    { header: "Cases", width: 52, align: "right", numeric: true, get: (r) => Number(r.assistanceCount || 0) },
                    { header: "Last Aid", width: 78, get: (r) => (r.lastAssistanceDate ? formatColomboDateKey(r.lastAssistanceDate) : "—") },
                    { header: "Total Received", width: 105, align: "right", numeric: true, get: (r) => Number(r.totalAmount || 0) },
                ],
                rows,
            };

        case "monthly-summary":
        case "yearly-summary":
            return {
                landscape: true,
                columns: [
                    { header: "Period", width: 85, get: (r) => r.period },
                    { header: "Opening", width: 95, align: "right", numeric: true, get: (r) => Number(r.openingBalance || 0) },
                    { header: "Income", width: 98, align: "right", numeric: true, get: (r) => Number(r.income || 0) },
                    { header: "Patient Exp.", width: 98, align: "right", numeric: true, get: (r) => Number(r.patientExpenses || 0) },
                    { header: "Special Ded.", width: 98, align: "right", numeric: true, get: (r) => Number(r.specialDeductions || 0) },
                    { header: "Adjustments", width: 95, align: "right", numeric: true, get: (r) => Number(r.netAdjustments || 0) },
                    { header: "Closing Bal.", width: 105, align: "right", numeric: true, get: (r) => Number(r.closingBalance || 0) },
                    { header: "Txns", width: 55, align: "right", numeric: true, get: (r) => Number(r.transactionCount || 0) },
                ],
                rows,
            };

        case "patient-statement":
            return {
                landscape: true,
                columns: [
                    { header: "Date", width: 75, get: (r) => r.dateKey || formatColomboDateKey(r.transactionDate) },
                    { header: "Transaction ID", width: 95, get: (r) => r.transactionId },
                    { header: "Type", width: 120, get: (r) => formatTransactionTypeLabel(r.transactionType) },
                    { header: "Reason / Description", width: 225, get: (r) => r.reason || r.description },
                    { header: "Method", width: 85, get: (r) => r.paymentMethod || "Cash" },
                    { header: "Status", width: 70, get: (r) => (r.isReversed ? "Reversed" : "Active") },
                    { header: "Amount (LKR)", width: 98, align: "right", numeric: true, get: (r) => Number(r.amount || 0) },
                ],
                rows,
            };

        case "cashbook":
        default:
            return {
                landscape: true,
                columns: [
                    { header: "Date", width: 68, get: (r) => r.dateKey || formatColomboDateKey(r.transactionDate) },
                    { header: "Transaction ID", width: 86, get: (r) => r.transactionId },
                    { header: "Description", width: 175, get: (r) => r.description },
                    { header: "Patient / Donor", width: 135, get: (r) => r.patientOrDonor || "—" },
                    { header: "Income (LKR)", width: 95, align: "right", numeric: true, get: (r) => Number(r.incomeAmount || 0) },
                    { header: "Expense (LKR)", width: 95, align: "right", numeric: true, get: (r) => Number(r.expenseAmount || 0) },
                    { header: "Balance (LKR)", width: 100, align: "right", numeric: true, get: (r) => Number(r.runningBalance || 0) },
                ],
                rows,
            };
    }
}

function generateMedicalReportPDFBuffer(reportData) {
    return new Promise((resolve, reject) => {
        try {
            const spec = getReportTableSpec(reportData);
            const doc = new PDFDocument({
                size: "A4",
                layout: spec.landscape ? "landscape" : "portrait",
                margin: 32,
                bufferPages: true,
                info: {
                    Title: reportData.title || "Medical Fund Financial Report",
                    Author: "Muhiyaddeen Jumma Masjid - Medical Fund Module",
                },
            });

            const buffers = [];
            doc.on("data", (chunk) => buffers.push(chunk));
            doc.on("end", () => resolve(Buffer.concat(buffers)));
            doc.on("error", reject);

            const pageWidth = doc.page.width - 64;
            const startX = 32;
            const primary = "#263C30";
            const accent = "#3D7357";
            const muted = "#555F57";
            const border = "#D6D3CD";

            // Header Banner
            doc.rect(startX, 28, pageWidth, 5).fill(accent);
            doc.fillColor(primary)
                .fontSize(15)
                .font("Helvetica-Bold")
                .text("MUHIYADDEEN JUMMA MASJID — KOLEDANDA, WELIGAMA", startX, 40, {
                    width: pageWidth,
                    align: "center",
                });
            doc.fillColor(accent)
                .fontSize(10)
                .font("Helvetica-Bold")
                .text("SEPARATE MEDICAL FUND MANAGEMENT & CASHBOOK MODULE", startX, 58, {
                    width: pageWidth,
                    align: "center",
                });
            doc.fillColor(primary)
                .fontSize(13)
                .font("Helvetica-Bold")
                .text(reportData.title || "Financial Report", startX, 76, {
                    width: pageWidth,
                    align: "center",
                });

            const filterLabel =
                reportData.filter?.startKey || reportData.filter?.endKey
                    ? `Period: ${reportData.filter?.startKey || "Start"} to ${reportData.filter?.endKey || "Present"}`
                    : "Period: All Time";
            doc.fillColor(muted)
                .fontSize(8.5)
                .font("Helvetica")
                .text(
                    `${filterLabel}   |   Generated: ${new Date().toLocaleString("en-GB", {
                        timeZone: "Asia/Colombo",
                    })} (Asia/Colombo)`,
                    startX,
                    95,
                    { width: pageWidth, align: "center" }
                );

            let y = 114;

            // Patient Statement Info Block
            if (reportData.reportType === "patient-statement" && reportData.patient) {
                const p = reportData.patient;
                doc.rect(startX, y, pageWidth, 42).fillAndStroke("#F2EDE2", "#D6BC85");
                doc.fillColor(primary).fontSize(9).font("Helvetica-Bold");
                doc.text(
                    `Patient: ${p.fullName} (${p.patientId})   |   Age: ${p.age}   |   Contact: ${p.contactNumber}`,
                    startX + 10,
                    y + 8
                );
                doc.font("Helvetica").fillColor(muted).fontSize(8.5);
                doc.text(
                    `Medical Condition: ${p.disease}   |   Status: ${p.status}   |   Total Assistance Received: ${fmtLkr(reportData.summary?.totalReceived || 0)}`,
                    startX + 10,
                    y + 23
                );
                y += 52;
            }

            // Summary KPI Row
            const summaryPairs = Object.entries(reportData.summary || {})
                .filter(([, v]) => v !== null && v !== undefined)
                .slice(0, 6);
            if (summaryPairs.length > 0) {
                const boxW = pageWidth / summaryPairs.length;
                summaryPairs.forEach(([key, val], idx) => {
                    const bx = startX + idx * boxW;
                    doc.rect(bx, y, boxW - 4, 34).fillAndStroke("#FBFAF6", border);
                    const label = key
                        .replace(/([A-Z])/g, " $1")
                        .replace(/^./, (s) => s.toUpperCase());
                    const formattedVal =
                        key.toLowerCase().includes("count") ||
                        key.toLowerCase().includes("assisted")
                            ? String(val)
                            : typeof val === "number"
                              ? fmtLkr(val)
                              : String(val);
                    doc.fillColor(muted).fontSize(7.5).font("Helvetica").text(label, bx + 6, y + 5, {
                        width: boxW - 14,
                    });
                    doc.fillColor(primary).fontSize(9).font("Helvetica-Bold").text(formattedVal, bx + 6, y + 17, {
                        width: boxW - 14,
                    });
                });
                y += 44;
            }

            // Draw Table Header Helper
            const totalColWidth = spec.columns.reduce((s, c) => s + c.width, 0);
            const scale = pageWidth / totalColWidth;
            const cols = spec.columns.map((c) => ({
                ...c,
                scaledWidth: c.width * scale,
            }));

            const drawHeader = (topY) => {
                doc.rect(startX, topY, pageWidth, 22).fill(primary);
                let cx = startX;
                doc.fillColor("#FFFFFF").fontSize(8).font("Helvetica-Bold");
                cols.forEach((col) => {
                    doc.text(col.header, cx + 5, topY + 7, {
                        width: col.scaledWidth - 10,
                        align: col.align || "left",
                        lineBreak: false,
                        ellipsis: true,
                    });
                    cx += col.scaledWidth;
                });
                return topY + 22;
            };

            y = drawHeader(y);

            if (spec.rows.length === 0) {
                doc.rect(startX, y, pageWidth, 28).fillAndStroke("#FFFFFF", border);
                doc.fillColor(muted)
                    .fontSize(9)
                    .font("Helvetica")
                    .text("No Medical Fund records matched the selected filter criteria.", startX, y + 9, {
                        width: pageWidth,
                        align: "center",
                    });
            } else {
                const maxY = doc.page.height - 48;
                spec.rows.forEach((row, idx) => {
                    if (y + 20 > maxY) {
                        doc.addPage();
                        y = drawHeader(32);
                    }
                    const bg = idx % 2 === 0 ? "#FFFFFF" : "#F8F7F3";
                    doc.rect(startX, y, pageWidth, 20).fillAndStroke(bg, border);

                    let cx = startX;
                    doc.fillColor("#1E2923").fontSize(7.8).font("Helvetica");
                    cols.forEach((col) => {
                        const raw = col.get(row);
                        let text;
                        if (col.numeric) {
                            const num = Number(raw || 0);
                            if (col.header.toLowerCase().includes("lkr") || col.header.toLowerCase().includes("total") || col.header.toLowerCase().includes("bal") || col.header.toLowerCase().includes("income") || col.header.toLowerCase().includes("exp") || col.header.toLowerCase().includes("ded") || col.header.toLowerCase().includes("opening") || col.header.toLowerCase().includes("adjust")) {
                                text = num === 0 && (reportData.reportType === "cashbook") && (col.header.includes("Income") || col.header.includes("Expense"))
                                    ? "—"
                                    : fmtLkr(num);
                            } else {
                                text = String(num);
                            }
                        } else {
                            text = String(raw ?? "—");
                        }

                        doc.text(text, cx + 5, y + 6, {
                            width: col.scaledWidth - 10,
                            align: col.align || "left",
                            lineBreak: false,
                            ellipsis: true,
                        });
                        cx += col.scaledWidth;
                    });
                    y += 20;
                });
            }

            // Footer page numbers
            const range = doc.bufferedPageRange();
            for (let i = 0; i < range.count; i++) {
                doc.switchToPage(i);
                doc.fillColor(muted)
                    .fontSize(7.5)
                    .font("Helvetica")
                    .text(
                        `Medical Fund Separate Ledger • Muhiyaddeen Jumma Masjid • Page ${i + 1} of ${range.count}`,
                        startX,
                        doc.page.height - 28,
                        { width: pageWidth, align: "center" }
                    );
            }

            doc.end();
        } catch (err) {
            reject(err);
        }
    });
}

function generateTransactionReceiptPDFBuffer(tx) {
    return new Promise((resolve, reject) => {
        try {
            const doc = new PDFDocument({
                size: "A4",
                margin: 40,
                info: {
                    Title: `Medical Fund Voucher - ${tx.transactionId}`,
                    Author: "Muhiyaddeen Jumma Masjid - Medical Fund",
                },
            });

            const buffers = [];
            doc.on("data", (chunk) => buffers.push(chunk));
            doc.on("end", () => resolve(Buffer.concat(buffers)));
            doc.on("error", reject);

            const primary = "#263C30";
            const accent = "#3D7357";
            const muted = "#555F57";
            const border = "#D6D3CD";

            doc.rect(40, 36, 515, 6).fill(accent);
            doc.fillColor(primary)
                .fontSize(18)
                .font("Helvetica-Bold")
                .text("MUHIYADDEEN JUMMA MASJID", 40, 54, { align: "center", width: 515 });
            doc.fillColor(muted)
                .fontSize(10)
                .font("Helvetica")
                .text("Koledanda, Weligama, Sri Lanka  •  Separate Medical Fund Account", 40, 76, {
                    align: "center",
                    width: 515,
                });

            const docTitle =
                tx.transactionType === "INCOME"
                    ? "OFFICIAL MEDICAL FUND INCOME RECEIPT"
                    : tx.transactionType === "PATIENT_EXPENSE"
                      ? "MEDICAL ASSISTANCE EXPENSE VOUCHER"
                      : tx.transactionType === "SPECIAL_DEDUCTION"
                        ? "SPECIAL DEDUCTION AUTHORIZATION RECORD"
                        : "MEDICAL FUND LEDGER VOUCHER";

            doc.rect(40, 102, 515, 32).fillAndStroke("#E7EEE6", "#3D7357");
            doc.fillColor(primary)
                .fontSize(12)
                .font("Helvetica-Bold")
                .text(docTitle, 40, 112, { align: "center", width: 515 });

            let y = 154;
            const addRow = (label, value) => {
                doc.rect(40, y, 175, 24).fillAndStroke("#FBFAF6", border);
                doc.rect(215, y, 340, 24).fillAndStroke("#FFFFFF", border);
                doc.fillColor(muted).fontSize(9).font("Helvetica-Bold").text(label, 50, y + 7, { width: 155 });
                doc.fillColor(primary).fontSize(9.5).font("Helvetica").text(String(value || "—"), 225, y + 7, {
                    width: 320,
                    ellipsis: true,
                });
                y += 24;
            };

            addRow("Transaction ID", tx.transactionId);
            addRow("Transaction Type", formatTransactionTypeLabel(tx.transactionType));
            addRow("Transaction Date", formatColomboDateKey(tx.transactionDate));
            addRow("Amount (LKR)", fmtLkr(tx.amount));
            addRow("Category", tx.category);
            addRow("Payment Method", tx.paymentMethod || "Cash");
            addRow("Reference Number", tx.referenceNumber || "—");

            if (tx.donor?.name) {
                addRow("Donor / Received From", tx.donor.name);
                if (tx.donor.contactNumber) addRow("Donor Contact", tx.donor.contactNumber);
            }
            if (tx.patientSnapshot?.fullName) {
                addRow("Patient ID", tx.patientSnapshot.patientId);
                addRow("Patient Name", tx.patientSnapshot.fullName);
                addRow("Age / Contact", `${tx.patientSnapshot.age ?? "—"} yrs  •  ${tx.patientSnapshot.contactNumber || "—"}`);
                addRow("Disease / Condition", tx.patientSnapshot.disease || "—");
            }
            if (tx.authorizedBy) {
                addRow("Authorized By", tx.authorizedBy);
            }
            addRow("Reason / Description", tx.reason || tx.description);
            if (tx.notes) {
                addRow("Additional Notes", tx.notes);
            }
            if (tx.overdraftApproved && tx.overdraftApproval) {
                addRow(
                    "Overdraft Approved",
                    `Yes — Approved by ${tx.overdraftApproval.approvedByName}: ${tx.overdraftApproval.reason}`
                );
            }
            addRow("Recorded By", `${tx.createdByName || "Admin"} (${tx.createdByRole || ""})`);

            y += 45;
            doc.moveTo(60, y).lineTo(220, y).strokeColor(muted).stroke();
            doc.moveTo(355, y).lineTo(525, y).strokeColor(muted).stroke();
            doc.fillColor(muted).fontSize(8.5).font("Helvetica");
            doc.text("Prepared / Recorded By", 60, y + 6, { width: 160, align: "center" });
            doc.text("Authorized Trustee / Signature", 355, y + 6, { width: 170, align: "center" });

            doc.end();
        } catch (err) {
            reject(err);
        }
    });
}

function generateMedicalReportExcelXml(reportData) {
    const spec = getReportTableSpec(reportData);
    const worksheetName = escapeXml(
        (reportData.reportType || "Report").replace(/[^\w\s-]/g, "").slice(0, 30) || "MedicalFund"
    );

    const headerCells = spec.columns
        .map(
            (col) =>
                `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(col.header)}</Data></Cell>`
        )
        .join("");

    const dataRows = spec.rows
        .map((row) => {
            const cells = spec.columns
                .map((col) => {
                    const val = col.get(row);
                    if (col.numeric) {
                        return `<Cell ss:StyleID="Number"><Data ss:Type="Number">${Number(val || 0)}</Data></Cell>`;
                    }
                    return `<Cell ss:StyleID="Cell"><Data ss:Type="String">${escapeXml(val ?? "")}</Data></Cell>`;
                })
                .join("");
            return `<Row>${cells}</Row>`;
        })
        .join("\n");

    const summaryRows = Object.entries(reportData.summary || {})
        .map(([k, v]) => {
            const label = k.replace(/([A-Z])/g, " $1").replace(/^./, (s) => s.toUpperCase());
            const type = typeof v === "number" ? "Number" : "String";
            return `<Row><Cell ss:StyleID="SummaryLabel"><Data ss:Type="String">${escapeXml(label)}</Data></Cell><Cell ss:StyleID="SummaryVal"><Data ss:Type="${type}">${escapeXml(v)}</Data></Cell></Row>`;
        })
        .join("\n");

    return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title"><Font ss:Bold="1" ss:Size="13" ss:Color="#263C30"/></Style>
  <Style ss:ID="SubTitle"><Font ss:Size="10" ss:Color="#555F57"/></Style>
  <Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#263C30" ss:Pattern="Solid"/></Style>
  <Style ss:ID="Cell"><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/></Borders></Style>
  <Style ss:ID="Number"><NumberFormat ss:Format="#,##0.00"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/></Borders></Style>
  <Style ss:ID="SummaryLabel"><Font ss:Bold="1"/><Interior ss:Color="#E7EEE6" ss:Pattern="Solid"/></Style>
  <Style ss:ID="SummaryVal"><Font ss:Bold="1"/><NumberFormat ss:Format="#,##0.00"/><Interior ss:Color="#E7EEE6" ss:Pattern="Solid"/></Style>
 </Styles>
 <Worksheet ss:Name="${worksheetName}">
  <Table>
   <Row><Cell ss:StyleID="Title"><Data ss:Type="String">${escapeXml("Muhiyaddeen Jumma Masjid — " + (reportData.title || "Medical Fund Report"))}</Data></Cell></Row>
   <Row><Cell ss:StyleID="SubTitle"><Data ss:Type="String">${escapeXml("Generated: " + new Date().toISOString())}</Data></Cell></Row>
   <Row/>
   <Row>${headerCells}</Row>
   ${dataRows}
   <Row/>
   ${summaryRows}
  </Table>
 </Worksheet>
</Workbook>`;
}

module.exports = {
    generateMedicalReportPDFBuffer,
    generateTransactionReceiptPDFBuffer,
    generateMedicalReportExcelXml,
};
