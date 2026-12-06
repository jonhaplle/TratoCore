const express = require("express");
const auth = require("../services/auth.service");

const router = express.Router();
const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;

function clientIp(req) {
    return String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
}

function blocked(key) {
    const item = attempts.get(key);
    if (!item) return false;
    if (Date.now() - item.first > WINDOW_MS) {
        attempts.delete(key);
        return false;
    }
    return item.count >= MAX_ATTEMPTS;
}

function failAttempt(key) {
    const item = attempts.get(key);
    if (!item || Date.now() - item.first > WINDOW_MS) {
        attempts.set(key, { first: Date.now(), count: 1 });
    } else {
        item.count += 1;
    }
}

function clearAttempts(key) {
    attempts.delete(key);
}

function cookie(req, token, maxAge = auth.SESSION_TTL_SECONDS) {
    const secure = req.secure || process.env.NODE_ENV === "production";
    return [
        `${auth.SESSION_COOKIE}=${encodeURIComponent(token)}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${maxAge}`,
        ...(secure ? ["Secure"] : [])
    ].join("; ");
}

function publicUser(user) {
    return user ? { id: user.id, email: user.email, role: user.role } : null;
}

router.post("/login", async (req, res) => {
    const email = String(req.body?.email || "").trim();
    const password = String(req.body?.password || "");
    const key = `${clientIp(req)}:${email.toLowerCase()}`;

    if (blocked(key)) {
        return res.status(429).json({
            success: false,
            code: "TOO_MANY_ATTEMPTS",
            error: "Muitas tentativas. Aguarde antes de tentar novamente."
        });
    }

    try {
        const result = await auth.login({
            email,
            password,
            ip: clientIp(req),
            userAgent: req.headers["user-agent"] || ""
        });
        clearAttempts(key);
        res.set("Set-Cookie", cookie(req, result.token));
        res.set("Cache-Control", "no-store");
        return res.json({ success: true, user: publicUser(result.user) });
    } catch (error) {
        failAttempt(key);
        return res.status(error.status || 401).json({
            success: false,
            code: error.code || "LOGIN_FAILED",
            error: error.status === 503 ? error.message : "E-mail ou senha inválidos."
        });
    }
});

router.post("/logout", async (req, res) => {
    try {
        const token = auth.getSessionToken(req);
        await auth.revokeSession(token);
    } catch (_) {
        // Logout não revela se a sessão existia.
    }
    res.set("Set-Cookie", cookie(req, "", 0));
    res.set("Cache-Control", "no-store");
    return res.json({ success: true });
});

router.get("/me", async (req, res) => {
    try {
        const user = await auth.verifySession(auth.getSessionToken(req));
        if (!user) {
            return res.status(401).json({ success: false, code: "UNAUTHORIZED" });
        }
        res.set("Cache-Control", "no-store");
        return res.json({ success: true, user: publicUser(user) });
    } catch (_) {
        return res.status(503).json({ success: false, code: "AUTH_UNAVAILABLE" });
    }
});

router.post("/change-password", async (req, res) => {
    try {
        const session = await auth.verifySession(auth.getSessionToken(req));
        if (!session) {
            return res.status(401).json({ success: false, code: "UNAUTHORIZED" });
        }
        await auth.changePassword({
            userId: session.id,
            currentPassword: req.body?.currentPassword,
            newPassword: req.body?.newPassword
        });
        res.set("Set-Cookie", cookie(req, "", 0));
        return res.json({ success: true, message: "Senha alterada. Entre novamente." });
    } catch (error) {
        return res.status(error.status || 422).json({
            success: false,
            code: error.code || "PASSWORD_CHANGE_FAILED",
            error: error.message
        });
    }
});

router.post("/recover", async (req, res) => {
    try {
        await auth.recoverPassword({
            email: req.body?.email,
            recoveryToken: req.body?.recoveryToken,
            newPassword: req.body?.newPassword
        });
        return res.json({ success: true, message: "Senha redefinida." });
    } catch (error) {
        return res.status(error.status || 422).json({
            success: false,
            code: error.code || "RECOVERY_FAILED",
            error: error.message
        });
    }
});

router.post("/bootstrap", async (req, res) => {
    const expected = String(process.env.TRATO_AUTH_SETUP_TOKEN || "");
    const provided = String(req.get("x-trato-setup-token") || "");
    if (!expected || expected.length !== provided.length ||
        !require("node:crypto").timingSafeEqual(Buffer.from(expected), Buffer.from(provided))) {
        return res.status(401).json({ success: false, code: "UNAUTHORIZED" });
    }

    try {
        const user = await auth.createUser({
            email: req.body?.email,
            password: req.body?.password,
            role: "admin"
        });
        return res.status(201).json({ success: true, user: publicUser(user) });
    } catch (error) {
        return res.status(error.status || 422).json({
            success: false,
            code: error.code || "BOOTSTRAP_FAILED",
            error: error.message
        });
    }
});

module.exports = { router, publicUser, cookie };
