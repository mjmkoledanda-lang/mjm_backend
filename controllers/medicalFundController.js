const medicalFundService = require("../services/medicalFundService");
const {
    generateMedicalReportPDFBuffer,
    generateTransactionReceiptPDFBuffer,
    generateMedicalReportExcelXml,
} = require("../services/medicalFundExportService");

function getRequestMeta(req) {
    return {
        ipAddress:
            req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
            req.ip ||
            "",
    };
}

function handleError(res, err, fallbackMessage = "Medical Fund operation failed") {
    const status = err?.statusCode || 500;
    return res.status(status).json({
        success: false,
        message: err?.message || fallbackMessage,
        ...(err?.code ? { code: err.code } : {}),
        ...(err?.details ? { details: err.details } : {}),
    });
}

// =====================================================
// DASHBOARD
// =====================================================

exports.getDashboard = async (req, res) => {
    try {
        const data = await medicalFundService.getDashboardData(req.query, req.user);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load Medical Fund dashboard");
    }
};

// =====================================================
// PATIENTS
// =====================================================

exports.listPatients = async (req, res) => {
    try {
        const data = await medicalFundService.listPatients(req.query);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load patients");
    }
};

exports.createPatient = async (req, res) => {
    try {
        const patient = await medicalFundService.createPatient(
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(201).json({
            success: true,
            message: `Patient ${patient.fullName} (${patient.patientId}) registered successfully`,
            patient,
        });
    } catch (err) {
        return handleError(res, err, "Failed to register patient");
    }
};

exports.getPatientById = async (req, res) => {
    try {
        const data = await medicalFundService.getPatientProfile(req.params.id);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load patient profile");
    }
};

exports.updatePatient = async (req, res) => {
    try {
        const patient = await medicalFundService.updatePatient(
            req.params.id,
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(200).json({
            success: true,
            message: `Patient ${patient.fullName} (${patient.patientId}) updated successfully`,
            patient,
        });
    } catch (err) {
        return handleError(res, err, "Failed to update patient");
    }
};

// =====================================================
// INCOME
// =====================================================

exports.listIncome = async (req, res) => {
    try {
        const data = await medicalFundService.listIncome(req.query);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load Medical Fund income");
    }
};

exports.createIncome = async (req, res) => {
    try {
        const data = await medicalFundService.createIncome(
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(201).json({
            success: true,
            message: `Income ${data.transaction.transactionId} recorded successfully`,
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to record Medical Fund income");
    }
};

exports.updateIncome = async (req, res) => {
    try {
        const data = await medicalFundService.updateIncome(
            req.params.id,
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(200).json({
            success: true,
            message: `Income ${data.transaction.transactionId} updated successfully`,
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to update Medical Fund income");
    }
};

// =====================================================
// PATIENT EXPENSES
// =====================================================

exports.listExpenses = async (req, res) => {
    try {
        const data = await medicalFundService.listPatientExpenses(req.query);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load patient expenses");
    }
};

exports.createExpense = async (req, res) => {
    try {
        const data = await medicalFundService.createPatientExpense(
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(201).json({
            success: true,
            message: `Medical assistance ${data.transaction.transactionId} recorded successfully`,
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to record patient medical expense");
    }
};

exports.updateExpense = async (req, res) => {
    try {
        const data = await medicalFundService.updatePatientExpense(
            req.params.id,
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(200).json({
            success: true,
            message: `Patient expense ${data.transaction.transactionId} updated successfully`,
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to update patient expense");
    }
};

// =====================================================
// SPECIAL DEDUCTIONS
// =====================================================

exports.listDeductions = async (req, res) => {
    try {
        const data = await medicalFundService.listSpecialDeductions(req.query);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load special deductions");
    }
};

exports.createDeduction = async (req, res) => {
    try {
        const data = await medicalFundService.createSpecialDeduction(
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(201).json({
            success: true,
            message: `Special deduction ${data.transaction.transactionId} recorded successfully`,
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to record special deduction");
    }
};

exports.updateDeduction = async (req, res) => {
    try {
        const data = await medicalFundService.updateSpecialDeduction(
            req.params.id,
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(200).json({
            success: true,
            message: `Special deduction ${data.transaction.transactionId} updated successfully`,
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to update special deduction");
    }
};

// =====================================================
// CASHBOOK & TRANSACTIONS
// =====================================================

exports.getCashbook = async (req, res) => {
    try {
        const data = await medicalFundService.getCashbook(req.query);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load Medical Fund cashbook");
    }
};

exports.getTransactionById = async (req, res) => {
    try {
        const data = await medicalFundService.getTransactionDetails(req.params.id);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load transaction details");
    }
};

exports.reverseTransaction = async (req, res) => {
    try {
        const data = await medicalFundService.reverseTransaction(
            req.params.id,
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(200).json({
            success: true,
            message: `Transaction reversed via audited adjustment ${data.reversalTransaction.transactionId}`,
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to reverse transaction");
    }
};

exports.downloadTransactionReceiptPDF = async (req, res) => {
    try {
        const { transaction } = await medicalFundService.getTransactionDetails(
            req.params.id
        );
        const pdfBuffer = await generateTransactionReceiptPDFBuffer(transaction);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="MedicalFund-${transaction.transactionId}.pdf"`
        );
        return res.send(pdfBuffer);
    } catch (err) {
        return handleError(res, err, "Failed to generate voucher PDF");
    }
};

// =====================================================
// REPORTS & EXPORTS
// =====================================================

exports.getReports = async (req, res) => {
    try {
        const report = await medicalFundService.generateReportData(req.query);
        return res.status(200).json({ success: true, report });
    } catch (err) {
        return handleError(res, err, "Failed to generate Medical Fund report");
    }
};

exports.exportReportPDF = async (req, res) => {
    try {
        const report = await medicalFundService.generateReportData(req.query);
        const pdfBuffer = await generateMedicalReportPDFBuffer(report);
        const safeName = String(report.reportType || "report").replace(/[^a-z0-9-_]/gi, "_");
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="medical-fund-${safeName}.pdf"`
        );
        return res.send(pdfBuffer);
    } catch (err) {
        return handleError(res, err, "Failed to export Medical Fund PDF report");
    }
};

exports.exportReportExcel = async (req, res) => {
    try {
        const report = await medicalFundService.generateReportData(req.query);
        const xml = generateMedicalReportExcelXml(report);
        const safeName = String(report.reportType || "report").replace(/[^a-z0-9-_]/gi, "_");
        res.setHeader("Content-Type", "application/vnd.ms-excel; charset=utf-8");
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="medical-fund-${safeName}.xls"`
        );
        return res.send(xml);
    } catch (err) {
        return handleError(res, err, "Failed to export Medical Fund Excel report");
    }
};

exports.exportCashbookPDF = async (req, res) => {
    try {
        const report = await medicalFundService.generateReportData({
            ...req.query,
            reportType: "cashbook",
        });
        const pdfBuffer = await generateMedicalReportPDFBuffer(report);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="medical-fund-cashbook.pdf"`
        );
        return res.send(pdfBuffer);
    } catch (err) {
        return handleError(res, err, "Failed to export cashbook PDF");
    }
};

exports.exportCashbookExcel = async (req, res) => {
    try {
        const report = await medicalFundService.generateReportData({
            ...req.query,
            reportType: "cashbook",
        });
        const xml = generateMedicalReportExcelXml(report);
        res.setHeader("Content-Type", "application/vnd.ms-excel; charset=utf-8");
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="medical-fund-cashbook.xls"`
        );
        return res.send(xml);
    } catch (err) {
        return handleError(res, err, "Failed to export cashbook Excel");
    }
};

// =====================================================
// SETTINGS, OPENING BALANCE & ADJUSTMENTS
// =====================================================

exports.getSettings = async (req, res) => {
    try {
        const data = await medicalFundService.getMedicalFundSettingsOverview(req.user);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load Medical Fund settings");
    }
};

exports.setOpeningBalance = async (req, res) => {
    try {
        const data = await medicalFundService.setInitialOpeningBalance(
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(201).json({
            success: true,
            message: "Initial Medical Fund Opening Balance configured successfully",
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to set opening balance");
    }
};

exports.updateSettings = async (req, res) => {
    try {
        const settings = await medicalFundService.updateMedicalFundSettings(
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(200).json({
            success: true,
            message: "Medical Fund settings updated successfully",
            settings,
        });
    } catch (err) {
        return handleError(res, err, "Failed to update settings");
    }
};

exports.createAdjustment = async (req, res) => {
    try {
        const data = await medicalFundService.createFundAdjustment(
            req.body,
            req.user,
            getRequestMeta(req)
        );
        return res.status(201).json({
            success: true,
            message: `Audited fund adjustment ${data.transaction.transactionId} recorded`,
            ...data,
        });
    } catch (err) {
        return handleError(res, err, "Failed to record fund adjustment");
    }
};

// =====================================================
// AUDIT LOGS
// =====================================================

exports.listAuditLogs = async (req, res) => {
    try {
        const data = await medicalFundService.listAuditLogs(req.query);
        return res.status(200).json({ success: true, ...data });
    } catch (err) {
        return handleError(res, err, "Failed to load Medical Fund audit logs");
    }
};
