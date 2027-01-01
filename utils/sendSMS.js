const axios = require("axios");

const LOW_SMS_BALANCE_THRESHOLD = 5;

const INSUFFICIENT_BALANCE_REGEX =
    /insufficient|low[\s_-]*(?:account[\s_-]*)?(?:balance|credit|fund)|(?:no|out[\s_-]*of|not[\s_-]*enough|zero)[\s_-]*(?:sms[\s_-]*)?(?:balance|credit|fund)|balance[\s_-]*(?:too[\s_-]*low|exhausted|empty|0)|credit[\s_-]*(?:exhausted|limit|empty|0)|top[\s_-]*up|recharge/i;

const NON_BALANCE_AUTH_OR_INPUT_REGEX =
    /invalid[\s_-]*phone|invalid[\s_-]*(?:api[\s_-]*key|user[\s_-]*id|sender[\s_-]*id|credentials)|unauthorized|forbidden/i;

function extractNotifyErrorMessage(data) {
    if (!data) return "";
    if (typeof data === "string") return data.trim();
    if (typeof data.message === "string" && data.message.trim()) return data.message.trim();
    if (typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (Array.isArray(data.errors) && data.errors.length > 0) {
        return data.errors
            .map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)))
            .join(", ");
    }
    if (data.errors && typeof data.errors === "object") {
        return Object.values(data.errors)
            .flat()
            .map((entry) => String(entry))
            .join(", ");
    }
    return "";
}

function isInsufficientBalanceError(error) {
    if (!error) return false;
    if (error.code === "INSUFFICIENT_BALANCE") return true;
    if (error.response?.status === 402) return true;

    const combinedText = [
        error.message,
        extractNotifyErrorMessage(error.response?.data),
        error.response?.data ? JSON.stringify(error.response.data) : "",
        error.notifyData ? JSON.stringify(error.notifyData) : ""
    ]
        .filter(Boolean)
        .join(" ");

    if (NON_BALANCE_AUTH_OR_INPUT_REGEX.test(combinedText)) {
        return false;
    }

    return INSUFFICIENT_BALANCE_REGEX.test(combinedText);
}

function isNonBalanceFailure(error) {
    if (!error) return false;
    const combinedText = [
        error.message,
        extractNotifyErrorMessage(error.response?.data)
    ]
        .filter(Boolean)
        .join(" ");
    return NON_BALANCE_AUTH_OR_INPUT_REGEX.test(combinedText);
}

async function getSMSBalance() {
    try {
        if (!process.env.NOTIFY_USER_ID || !process.env.NOTIFY_API_KEY) {
            return null;
        }
        const response = await axios.get(
            "https://app.notify.lk/api/v1/status",
            {
                params: {
                    user_id: process.env.NOTIFY_USER_ID,
                    api_key: process.env.NOTIFY_API_KEY
                },
                timeout: 5000
            }
        );

        if (response.data?.status === "success" && response.data?.data) {
            const balance = Number(response.data.data.acc_balance);
            return Number.isFinite(balance) ? balance : null;
        }
        return null;
    } catch (error) {
        console.error(
            "Notify.lk Status Error:",
            error.response?.data || error.message
        );
        return null;
    }
}

const sendSMS = async (to, message) => {

    try {

        // Clean phone number
        let phone = to.replace(/\D/g, "");

        if (phone.startsWith("0")) {
            phone = "94" + phone.slice(1);
        }

        if (!phone.startsWith("94") || phone.length !== 11) {
            throw new Error("Invalid phone format: " + phone);
        }

        const response = await axios.get(
            "https://app.notify.lk/api/v1/send",
            {
                params: {
                    user_id: process.env.NOTIFY_USER_ID,
                    api_key: process.env.NOTIFY_API_KEY,
                    sender_id: process.env.NOTIFY_SENDER_ID,
                    to: phone,
                    message: message
                },
                timeout: 10000
            }
        );

        console.log("SMS Sent:", phone, response.data);

        if (response.data?.status !== "success") {
            const apiMessage = extractNotifyErrorMessage(response.data);
            const err = new Error(apiMessage || "SMS failed");
            err.response = response;
            err.notifyData = response.data;
            throw err;
        }

        return response.data;

    } catch (error) {

        console.error(
            "Notify.lk SMS Error:",
            error.response?.data || error.message
        );

        throw error;

    }

};

sendSMS.LOW_SMS_BALANCE_THRESHOLD = LOW_SMS_BALANCE_THRESHOLD;
sendSMS.isInsufficientBalanceError = isInsufficientBalanceError;
sendSMS.isNonBalanceFailure = isNonBalanceFailure;
sendSMS.getSMSBalance = getSMSBalance;

module.exports = sendSMS;