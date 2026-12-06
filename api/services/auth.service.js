// ======================================================
// TRATOCORE — AUTENTICAÇÃO CENTRAL ONLINE
// ======================================================
//
// Usuários e sessões ficam no PostgreSQL. Senhas usam scrypt do Node.
// O token de sessão é aleatório; apenas o SHA-256 dele é persistido.
// Nenhum token, senha ou hash é devolvido em respostas comuns.

const crypto = require("node:crypto");
const db = require("../db");

const SESSION_COOKIE = "trato_session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const SCRYPT_KEYLEN = 64;
const MIN_PASSWORD = 12;

let schemaPromise = null;

function normalizeEmail(value) {
    return String(value || "").trim().toLowerCase();
}

function assertPassword(password) {
    if (typeof password !== "string" || password.length < MIN_PASSWORD) {
        const error = new Error(`A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`);
        error.status = 422;
        error.code = "WEAK_PASSWORD";
        throw error;
    }
}

function hashPassword(password) {
    assertPassword(password);
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
        N: 16384,
        r: 8,
        p: 1
    }).toString("hex");
    return `scrypt$16384$8$1$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
    try {
        const parts = String(stored || "").split("$");
        if (parts.length !== 6 || parts[0] !== "scrypt") return false;
        const [, n, r, p, salt, expected] = parts;
        const actual = crypto.scryptSync(String(password || ""), salt, SCRYPT_KEYLEN, {
            N: Number(n),
            r: Number(r),
            p: Number(p)
        });
        const expectedBuffer = Buffer.from(expected, "hex");
        return actual.length === expectedBuffer.length &&
            crypto.timingSafeEqual(actual, expectedBuffer);
    } catch (_) {
        return false;
    }
}

function tokenHash(token) {
    return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

async function ensureSchema() {
    if (schemaPromise) return schemaPromise;
    schemaPromise = (async () => {
        await db.query(`
            CREATE TABLE IF NOT EXISTS app_users (
                id BIGSERIAL PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role VARCHAR(20) NOT NULL DEFAULT 'admin'
                    CHECK (role IN ('admin', 'user')),
                disabled BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);
        await db.query(`
            CREATE TABLE IF NOT EXISTS app_sessions (
                id BIGSERIAL PRIMARY KEY,
                user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
                token_hash CHAR(64) NOT NULL UNIQUE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                expires_at TIMESTAMPTZ NOT NULL,
                ip TEXT,
                user_agent TEXT
            )
        `);
        await db.query(`
            CREATE INDEX IF NOT EXISTS idx_app_sessions_expiry
                ON app_sessions(expires_at)
        `);
    })().catch(error => {
        schemaPromise = null;
        throw error;
    });
    return schemaPromise;
}

async function createUser({ email, password, role = "admin" } = {}) {
    await ensureSchema();
    const normalized = normalizeEmail(email);
    if (!normalized.includes("@")) {
        const error = new Error("Informe um e-mail válido.");
        error.status = 422;
        throw error;
    }
    const hash = hashPassword(password);
    const result = await db.query(`
        INSERT INTO app_users (email, password_hash, role)
        VALUES ($1, $2, $3)
        RETURNING id, email, role, created_at
    `, [normalized, hash, role === "user" ? "user" : "admin"]);
    return result.rows[0];
}

async function findUserByEmail(email) {
    await ensureSchema();
    const result = await db.query(
        "SELECT id, email, password_hash, role, disabled FROM app_users WHERE email = $1",
        [normalizeEmail(email)]
    );
    return result.rows[0] || null;
}

async function createSession(user, { ip = "", userAgent = "" } = {}) {
    await ensureSchema();
    const token = crypto.randomBytes(32).toString("base64url");
    const hash = tokenHash(token);
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
    await db.query(`
        INSERT INTO app_sessions (user_id, token_hash, expires_at, ip, user_agent)
        VALUES ($1, $2, $3, $4, $5)
    `, [user.id, hash, expiresAt, String(ip || "").slice(0, 200), String(userAgent || "").slice(0, 500)]);
    return { token, expiresAt };
}

async function verifySession(token) {
    if (!token) return null;
    await ensureSchema();
    const result = await db.query(`
        SELECT u.id, u.email, u.role, s.expires_at
        FROM app_sessions s
        JOIN app_users u ON u.id = s.user_id
        WHERE s.token_hash = $1
          AND s.expires_at > NOW()
          AND u.disabled = FALSE
        LIMIT 1
    `, [tokenHash(token)]);
    const user = result.rows[0];
    if (!user) return null;
    await db.query(
        "UPDATE app_sessions SET last_seen_at = NOW() WHERE token_hash = $1",
        [tokenHash(token)]
    ).catch(() => {});
    return { id: user.id, email: user.email, role: user.role, expires_at: user.expires_at };
}

async function revokeSession(token) {
    if (!token) return;
    await ensureSchema();
    await db.query("DELETE FROM app_sessions WHERE token_hash = $1", [tokenHash(token)]);
}

async function login({ email, password, ip, userAgent } = {}) {
    await ensureSchema();
    const user = await findUserByEmail(email);
    if (!user || user.disabled || !verifyPassword(password, user.password_hash)) {
        const error = new Error("E-mail ou senha inválidos.");
        error.status = 401;
        throw error;
    }
    const session = await createSession(user, { ip, userAgent });
    return { user: { id: user.id, email: user.email, role: user.role }, ...session };
}

async function changePassword({ userId, currentPassword, newPassword } = {}) {
    await ensureSchema();
    assertPassword(newPassword);
    const result = await db.query(
        "SELECT id, password_hash FROM app_users WHERE id = $1 AND disabled = FALSE",
        [userId]
    );
    const user = result.rows[0];
    if (!user || !verifyPassword(currentPassword, user.password_hash)) {
        const error = new Error("Senha atual inválida.");
        error.status = 401;
        throw error;
    }
    await db.query(
        "UPDATE app_users SET password_hash = $1, updated_at = NOW() WHERE id = $2",
        [hashPassword(newPassword), userId]
    );
    await db.query("DELETE FROM app_sessions WHERE user_id = $1", [userId]);
}

async function recoverPassword({ email, recoveryToken, newPassword } = {}) {
    const expected = String(process.env.TRATO_AUTH_RECOVERY_TOKEN || "");
    if (!expected) {
        const error = new Error("Recuperação de senha não configurada no servidor.");
        error.status = 503;
        error.code = "RECOVERY_NOT_CONFIGURED";
        throw error;
    }
    const provided = String(recoveryToken || "");
    const a = Buffer.from(expected);
    const b = Buffer.from(provided);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        const error = new Error("Código de recuperação inválido.");
        error.status = 401;
        throw error;
    }
    assertPassword(newPassword);
    const user = await findUserByEmail(email);
    if (!user) {
        const error = new Error("Não foi possível recuperar esta conta.");
        error.status = 404;
        throw error;
    }
    await db.query(
        "UPDATE app_users SET password_hash = $1, updated_at = NOW() WHERE id = $2",
        [hashPassword(newPassword), user.id]
    );
    await db.query("DELETE FROM app_sessions WHERE user_id = $1", [user.id]);
}

async function bootstrapAdmin() {
    const email = normalizeEmail(process.env.TRATO_ADMIN_EMAIL);
    const hash = String(process.env.TRATO_ADMIN_PASSWORD_HASH || "").trim();
    const plain = String(process.env.TRATO_ADMIN_PASSWORD || "");
    if (!email || (!hash && !plain)) return null;

    await ensureSchema();
    const existing = await db.query("SELECT id FROM app_users ORDER BY id LIMIT 1");
    if (existing.rows.length) return null;

    const finalHash = hash || hashPassword(plain);
    if (!finalHash.startsWith("scrypt$")) {
        throw new Error("TRATO_ADMIN_PASSWORD_HASH deve estar no formato scrypt.");
    }
    const result = await db.query(`
        INSERT INTO app_users (email, password_hash, role)
        VALUES ($1, $2, 'admin')
        RETURNING id, email, role
    `, [email, finalHash]);
    return result.rows[0];
}

function parseCookies(header) {
    const cookies = {};
    for (const part of String(header || "").split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        const name = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (name) cookies[name] = decodeURIComponent(value);
    }
    return cookies;
}

function getSessionToken(req) {
    return parseCookies(req.headers?.cookie)[SESSION_COOKIE] || "";
}

module.exports = {
    SESSION_COOKIE,
    SESSION_TTL_SECONDS,
    MIN_PASSWORD,
    ensureSchema,
    createUser,
    findUserByEmail,
    hashPassword,
    verifyPassword,
    login,
    verifySession,
    revokeSession,
    changePassword,
    recoverPassword,
    bootstrapAdmin,
    getSessionToken,
    parseCookies
};
