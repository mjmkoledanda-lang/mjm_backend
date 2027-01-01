const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const axios = require("axios");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test-jwt-refresh-secret";
process.env.NOTIFY_USER_ID = "test-user";
process.env.NOTIFY_API_KEY = "test-key";
process.env.NOTIFY_SENDER_ID = "MJM";

const User = require("../models/User");
const ActivityLog = require("../models/ActivityLog");
const authController = require("../controllers/authController");

function createMockUserStore(initialUsers = []) {
    const users = initialUsers.map((u) => {
        const record = { ...u };
        record.save = async () => record;
        return record;
    });

    User.findOne = async (filter = {}) => {
        if (filter.email !== undefined) {
            return users.find((u) => u.email === filter.email) || null;
        }
        return null;
    };

    User.findById = async (id) => {
        return users.find((u) => String(u._id) === String(id)) || null;
    };

    return users;
}

function invoke(handler, { body = {}, params = {}, cookies = {}, headers = {}, user = null } = {}) {
    return new Promise((resolve, reject) => {
        const resState = { statusCode: 200, body: null, cookies: {} };
        const req = {
            body,
            params,
            cookies,
            headers,
            user
        };
        const res = {
            status(code) {
                resState.statusCode = code;
                return res;
            },
            cookie(name, val, opts) {
                resState.cookies[name] = { val, opts };
                return res;
            },
            json(payload) {
                resState.body = payload;
                resolve(resState);
                return res;
            }
        };
        Promise.resolve(handler(req, res)).catch(reject);
    });
}

describe("Admin Login OTP Fallback on Insufficient SMS Balance", () => {
    const origAxiosGet = axios.get;
    const origUserFindOne = User.findOne;
    const origUserFindById = User.findById;
    const origActivityCreate = ActivityLog.create;

    let users;
    let passwordHash;
    let sentMessages;
    let activityLogs;

    beforeEach(async () => {
        passwordHash = await bcrypt.hash("AdminPass123!", 4);
        sentMessages = [];
        activityLogs = [];

        ActivityLog.create = async (entry) => {
            activityLogs.push(entry);
            return entry;
        };

        users = createMockUserStore([
            {
                _id: "u1",
                name: "Ultra Admin",
                email: "ultra@mjmk.lk",
                password: passwordHash,
                role: "ultrasuperadmin",
                phone: "94771111111",
                isSuspended: false,
                otpAttempts: 0
            },
            {
                _id: "u2",
                name: "Super Admin",
                email: "super@mjmk.lk",
                password: passwordHash,
                role: "superadmin",
                phone: "94772222222",
                isSuspended: false,
                otpAttempts: 0
            },
            {
                _id: "u3",
                name: "Standard Admin",
                email: "admin@mjmk.lk",
                password: passwordHash,
                role: "admin",
                phone: "94773333333",
                isSuspended: false,
                otpAttempts: 0
            },
            {
                _id: "u4",
                name: "Cashier Admin",
                email: "cashier@mjmk.lk",
                password: passwordHash,
                role: "cashier",
                phone: "94774444444",
                isSuspended: false,
                otpAttempts: 0
            },
            {
                _id: "u5",
                name: "No Phone Admin",
                email: "nophone@mjmk.lk",
                password: passwordHash,
                role: "admin",
                phone: "",
                isSuspended: false,
                otpAttempts: 0
            },
            {
                _id: "u6",
                name: "Suspended Admin",
                email: "suspended@mjmk.lk",
                password: passwordHash,
                role: "admin",
                phone: "94776666666",
                isSuspended: true,
                otpAttempts: 0
            }
        ]);
    });

    afterEach(() => {
        axios.get = origAxiosGet;
        User.findOne = origUserFindOne;
        User.findById = origUserFindById;
        ActivityLog.create = origActivityCreate;
    });

    it("1. Uses random SMS OTP and rejects 123456 when SMS balance is sufficient", async () => {
        axios.get = async (url, config) => {
            if (url.endsWith("/send")) {
                sentMessages.push(config.params);
                return { data: { status: "success", data: "Sent" } };
            }
            throw new Error("Unexpected URL: " + url);
        };

        const loginRes = await invoke(authController.loginUser, {
            body: { email: "admin@mjmk.lk", password: "AdminPass123!" }
        });

        assert.equal(loginRes.statusCode, 200);
        assert.equal(loginRes.body.otpRequired, true);
        assert.equal(loginRes.body.lowBalanceFallback, false);
        assert.equal(sentMessages.length, 1);

        const adminDoc = users.find((u) => u.email === "admin@mjmk.lk");
        assert.match(adminDoc.loginOtp, /^\d{6}$/);

        if (adminDoc.loginOtp !== "123456") {
            const badVerify = await invoke(authController.verifyLoginOTP, {
                body: { email: "admin@mjmk.lk", otp: "123456" }
            });
            assert.equal(badVerify.statusCode, 400);
        }

        const okVerify = await invoke(authController.verifyLoginOTP, {
            body: { email: "admin@mjmk.lk", otp: adminDoc.loginOtp }
        });
        assert.equal(okVerify.statusCode, 200);
        assert.ok(okVerify.body.accessToken);
        assert.equal(okVerify.body.role, "admin");
    });

    it("2. Uses OTP 123456 and allows all admin roles to login when Notify.lk reports insufficient balance", async () => {
        axios.get = async (url) => {
            if (url.endsWith("/send")) {
                return {
                    data: {
                        status: "error",
                        message: "Insufficient account balance to send SMS"
                    }
                };
            }
            throw new Error("Unexpected URL: " + url);
        };

        const adminAccounts = [
            { email: "ultra@mjmk.lk", role: "ultrasuperadmin" },
            { email: "super@mjmk.lk", role: "superadmin" },
            { email: "admin@mjmk.lk", role: "admin" },
            { email: "cashier@mjmk.lk", role: "cashier" }
        ];

        for (const acc of adminAccounts) {
            const loginRes = await invoke(authController.loginUser, {
                body: { email: acc.email, password: "AdminPass123!" }
            });
            assert.equal(loginRes.statusCode, 200);
            assert.equal(loginRes.body.otpRequired, true);
            assert.equal(loginRes.body.lowBalanceFallback, true);
            assert.ok(!loginRes.body.message.includes("123456"));

            const verifyRes = await invoke(authController.verifyLoginOTP, {
                body: { email: acc.email, otp: "123456" }
            });
            assert.equal(verifyRes.statusCode, 200);
            assert.ok(verifyRes.body.accessToken);
            assert.equal(verifyRes.body.role, acc.role);
        }
    });

    it("3. Falls back to 123456 when /send returns generic error and /status confirms low balance", async () => {
        let statusChecks = 0;
        axios.get = async (url) => {
            if (url.endsWith("/send")) {
                const err = new Error("Request failed with status code 400");
                err.response = { status: 400, data: { status: "failed", message: "SMS failed" } };
                throw err;
            }
            if (url.endsWith("/status")) {
                statusChecks++;
                return {
                    data: {
                        status: "success",
                        data: { active: true, acc_balance: 0.4 }
                    }
                };
            }
            throw new Error("Unexpected URL: " + url);
        };

        const loginRes = await invoke(authController.loginUser, {
            body: { email: "super@mjmk.lk", password: "AdminPass123!" }
        });

        assert.equal(statusChecks, 1);
        assert.equal(loginRes.statusCode, 200);
        assert.equal(loginRes.body.lowBalanceFallback, true);

        const verifyRes = await invoke(authController.verifyLoginOTP, {
            body: { email: "super@mjmk.lk", otp: "123456" }
        });
        assert.equal(verifyRes.statusCode, 200);
        assert.equal(verifyRes.body.role, "superadmin");
    });

    it("4. Supports 123456 fallback in setupPhoneAndSendOTP and resendLoginOTP when balance is low", async () => {
        axios.get = async (url) => {
            if (url.endsWith("/send")) {
                const err = new Error("Payment Required");
                err.response = { status: 402, data: { status: "error", message: "Low credit" } };
                throw err;
            }
            throw new Error("Unexpected URL: " + url);
        };

        const setupRes = await invoke(authController.setupPhoneAndSendOTP, {
            body: {
                email: "nophone@mjmk.lk",
                password: "AdminPass123!",
                phone: "0775555555"
            }
        });
        assert.equal(setupRes.statusCode, 200);
        assert.equal(setupRes.body.lowBalanceFallback, true);

        const resendRes = await invoke(authController.resendLoginOTP, {
            body: { email: "nophone@mjmk.lk" }
        });
        assert.equal(resendRes.statusCode, 200);
        assert.equal(resendRes.body.lowBalanceFallback, true);

        const verifyRes = await invoke(authController.verifyLoginOTP, {
            body: { email: "nophone@mjmk.lk", otp: "123456" }
        });
        assert.equal(verifyRes.statusCode, 200);
        assert.equal(verifyRes.body.role, "admin");
    });

    it("5. Does NOT activate 123456 for network outages or healthy balance errors, and restores random OTP once balance recovers", async () => {
        // Network outage (no gateway response) must NOT enable 123456
        axios.get = async () => {
            const err = new Error("connect ETIMEDOUT");
            err.code = "ETIMEDOUT";
            throw err;
        };

        const netFailRes = await invoke(authController.loginUser, {
            body: { email: "admin@mjmk.lk", password: "AdminPass123!" }
        });
        assert.equal(netFailRes.statusCode, 200);
        assert.equal(netFailRes.body.lowBalanceFallback, false);

        const adminDoc = users.find((u) => u.email === "admin@mjmk.lk");
        if (adminDoc.loginOtp !== "123456") {
            const denyFallback = await invoke(authController.verifyLoginOTP, {
                body: { email: "admin@mjmk.lk", otp: "123456" }
            });
            assert.equal(denyFallback.statusCode, 400);
        }

        // Balance is healthy (acc_balance = 500) even though /send errored -> must NOT enable 123456
        axios.get = async (url) => {
            if (url.endsWith("/send")) {
                return { data: { status: "error", message: "Gateway busy" } };
            }
            if (url.endsWith("/status")) {
                return { data: { status: "success", data: { active: true, acc_balance: 500 } } };
            }
            throw new Error("Unexpected URL: " + url);
        };

        const healthyFailRes = await invoke(authController.loginUser, {
            body: { email: "admin@mjmk.lk", password: "AdminPass123!" }
        });
        assert.equal(healthyFailRes.body.lowBalanceFallback, false);

        // Once balance is topped up and SMS succeeds, 123456 no longer works
        axios.get = async (url, config) => {
            if (url.endsWith("/send")) {
                sentMessages.push(config.params);
                return { data: { status: "success", data: "Sent" } };
            }
            throw new Error("Unexpected URL: " + url);
        };

        const recoveredRes = await invoke(authController.loginUser, {
            body: { email: "admin@mjmk.lk", password: "AdminPass123!" }
        });
        assert.equal(recoveredRes.body.lowBalanceFallback, false);
        assert.equal(sentMessages.length, 1);
    });

    it("6. Still blocks suspended admins even when SMS balance is low", async () => {
        axios.get = async () => ({
            data: { status: "error", message: "Insufficient balance" }
        });

        const suspendedRes = await invoke(authController.loginUser, {
            body: { email: "suspended@mjmk.lk", password: "AdminPass123!" }
        });
        assert.equal(suspendedRes.statusCode, 403);
    });
});
