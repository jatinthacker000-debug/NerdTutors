/**
 * api/_security.js
 * 
 * Shared Security Core for NerdTutors Serverless Functions.
 * Zero-dependency Node.js ES module providing:
 * - CORS origin whitelist (strictly https://nerd-tutors-two.vercel.app in production, localhost in non-production)
 * - Anti-abuse invocation guards (Origin/Referer checking)
 * - Cryptographic Token Verification:
 *     - Firebase Auth ID tokens (RS256 via Google X.509 certs / tokeninfo)
 *     - Gate Tokens (HMAC-SHA256 signature verification)
 * - Strict Admin Role Resolution: a verified Firebase ID token whose verified email is in the admin list,
 *   or a valid HMAC-signed gate token. Unverified headers (e.g. X-User-Email) never grant access.
 * - Gate secrets and credentials come ONLY from environment variables (GATE_SECRET, GATE_CREDENTIALS).
 *   In production, gate login is disabled (fail closed) until both are configured.
 * - Dual-Key (IP + UID) Sliding Window Rate Limiting (3/min, daily quota check, immediate zero-limit bypass for admins)
 * - Error Sanitization (Zero API key or stack trace leakage)
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// ---------------------------------------------------------------------------
// 1. Environment Loading (.env.local for local development)
// ---------------------------------------------------------------------------
try {
    const envPath = path.join(process.cwd(), '.env.local');
    if (fs.existsSync(envPath)) {
        const content = fs.readFileSync(envPath, 'utf8');
        content.split('\n').forEach(line => {
            const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
            if (match) {
                const key = match[1];
                let value = match[2] || '';
                if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
                    value = value.substring(1, value.length - 1);
                }
                if (!process.env[key]) {
                    process.env[key] = value;
                }
            }
        });
    }
} catch (_) {}

// ---------------------------------------------------------------------------
// 2. Constants & Config
// ---------------------------------------------------------------------------
export const PRODUCTION_ORIGIN = 'https://nerd-tutors-two.vercel.app';
export const DEPRECATED_ORIGIN = 'https://nerd-tutors.vercel.app';

export const HARDCODED_ADMIN_EMAILS = Object.freeze([
    'kaushtubh457@gmail.com',
    'jatinthacker000@gmail.com',
    'pathak.amitkumar@hrjohnsonindia.com'
]);

// Firebase project whose ID tokens are accepted (the `aud` claim). Not a secret.
export const DEFAULT_FIREBASE_PROJECT_ID = 'nerd-tutors-001';

export function getFirebaseProjectId() {
    return (process.env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
}

export function isProductionEnv() {
    return process.env.NODE_ENV === 'production'
        || process.env.VERCEL_ENV === 'production'
        || process.env.VERCEL_ENV === 'preview';
}

// SHA-256 hashes of gate secrets/passwords that were once committed to this
// repository. They are public, so they are refused in production even if
// someone copies them into the environment variables.
const LEAKED_SECRET_HASHES = new Set([
    '92ed32ceda74cdf0bc276964da2ffc91d44230dde1341ae980dee440b8b96aad', // old GATE_SECRET default
    '32c13cfb5b0cc92737d08627f0d9f2414d57a7bd4c3136cca7da19fb71efeeb1', // old default gate passwords (x5)
    'c72f31f62772741171a69ebe85a67f64f7c2400e542bcaabe948aab3eacb0907',
    '8afe598c8ad78aa8304fbc63c16a0524fabdf09e8bae9241ac15aaa036413f2a',
    'e658416dd63f9c80fd6a99c7abd3e03664050f2da7e1bc566298a04022462b47',
    'b997dddc2c3c7dfed06517c58ca582642eb39e11a554c300f3bd6598d4da8771'
]);

function sha256Hex(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function isLeakedSecret(value) {
    return LEAKED_SECRET_HASHES.has(sha256Hex(value));
}

const warnedOnce = new Set();
function warnOnce(key, message) {
    if (warnedOnce.has(key)) return;
    warnedOnce.add(key);
    console.error(message);
}

const MIN_GATE_SECRET_LENGTH = 32;
let devFallbackSecret = null;

/**
 * Returns the HMAC secret for gate tokens, or null when gate tokens are disabled.
 * Production: GATE_SECRET must be set, at least 32 characters, and not a leaked value.
 * Development: a random per-process secret is used when GATE_SECRET is unset.
 */
export function getGateSecret() {
    const secret = (process.env.GATE_SECRET || '').trim();
    if (isProductionEnv()) {
        if (!secret) {
            warnOnce('secret-missing', '[security] GATE_SECRET is not set. Gate tokens are disabled.');
            return null;
        }
        if (secret.length < MIN_GATE_SECRET_LENGTH) {
            warnOnce('secret-short', `[security] GATE_SECRET is shorter than ${MIN_GATE_SECRET_LENGTH} characters. Gate tokens are disabled.`);
            return null;
        }
        if (isLeakedSecret(secret)) {
            warnOnce('secret-leaked', '[security] GATE_SECRET is a value that was published in the repository. Gate tokens are disabled until it is changed.');
            return null;
        }
        return secret;
    }
    if (secret) return secret;
    if (!devFallbackSecret) {
        devFallbackSecret = crypto.randomBytes(32).toString('hex');
        warnOnce('secret-dev', '[security] GATE_SECRET not set: using a random per-process secret (development only).');
    }
    return devFallbackSecret;
}

export function getAdminEmails() {
    const list = [...HARDCODED_ADMIN_EMAILS];
    if (process.env.ADMIN_EMAILS) {
        process.env.ADMIN_EMAILS.split(',').forEach(e => {
            const clean = e.trim().toLowerCase();
            if (clean && !list.includes(clean)) list.push(clean);
        });
    }
    return list;
}

export function getAllowedOrigins() {
    const isProd = process.env.NODE_ENV === 'production';
    if (isProd) {
        return [PRODUCTION_ORIGIN];
    }
    return [
        PRODUCTION_ORIGIN,
        'http://localhost:3000',
        'http://localhost:5000',
        'http://localhost:5500',
        'http://localhost:5501',
        'http://127.0.0.1:3000',
        'http://127.0.0.1:5000',
        'http://127.0.0.1:5500',
        'http://127.0.0.1:5501'
    ];
}

// ---------------------------------------------------------------------------
// 3. Error Sanitization & Safe Response Utility
// ---------------------------------------------------------------------------
export function sanitizeString(str) {
    if (typeof str !== 'string') return str;
    return str
        .replace(/AIza[0-9A-Za-z-_]{35}/g, '[REDACTED_API_KEY]')
        .replace(/key=[a-zA-Z0-9_\-\.]+/gi, 'key=[REDACTED_API_KEY]')
        .replace(/AQ\.[a-zA-Z0-9_\-]+/g, '[REDACTED_API_KEY]')
        .replace(/Bearer\s+[a-zA-Z0-9_\-\.]+/gi, 'Bearer [REDACTED]')
        .replace(/-----BEGIN[ A-Z0-9_-]+CERTIFICATE-----[^\-]+-----END[ A-Z0-9_-]+CERTIFICATE-----/gi, '[REDACTED_CERT]')
        .replace(/-----BEGIN[ A-Z0-9_-]+PRIVATE KEY-----[^\-]+-----END[ A-Z0-9_-]+PRIVATE KEY-----/gi, '[REDACTED_PRIVATE_KEY]');
}

export function sendError(res, statusCode, message, details = null) {
    const cleanMessage = sanitizeString(message || 'An error occurred');
    const responsePayload = {
        error: cleanMessage
    };
    if (details !== null && details !== undefined) {
        if (typeof details === 'string') {
            responsePayload.details = sanitizeString(details);
        } else if (typeof details === 'object') {
            try {
                responsePayload.details = JSON.parse(sanitizeString(JSON.stringify(details)));
            } catch (_) {
                responsePayload.details = sanitizeString(String(details));
            }
        } else {
            responsePayload.details = details;
        }
    }
    return res.status(statusCode).json(responsePayload);
}

// ---------------------------------------------------------------------------
// 4. CORS Handler & Invocation Validation
// ---------------------------------------------------------------------------
export function handleCors(req, res) {
    // Security headers on all responses
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');

    const origin = req.headers.origin;
    const allowedOrigins = getAllowedOrigins();

    if (origin) {
        if (allowedOrigins.includes(origin)) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS, DELETE');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-gate-token');
            res.setHeader('Access-Control-Allow-Credentials', 'true');
        } else {
            // Origin explicitly rejected (untrusted or deprecated domain like nerd-tutors.vercel.app)
            if (req.method === 'OPTIONS') {
                res.status(403).json({ error: `CORS origin forbidden: ${origin}` });
                return true;
            }
            sendError(res, 403, `CORS origin forbidden: ${origin}`);
            return true;
        }
    }

    if (req.method === 'OPTIONS') {
        res.status(204).end();
        return true;
    }

    return false;
}

export function validateInvocation(req, res) {
    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const allowedOrigins = getAllowedOrigins();

    // 1. If Origin header is provided, it MUST be allowed
    if (origin && !allowedOrigins.includes(origin)) {
        sendError(res, 403, 'Forbidden: Direct invocation not allowed from untrusted origin');
        return true;
    }

    // 2. If Referer header is provided, its origin MUST be allowed
    if (referer) {
        try {
            const refererUrl = new URL(referer);
            if (!allowedOrigins.includes(refererUrl.origin)) {
                sendError(res, 403, 'Forbidden: Direct invocation not allowed from untrusted referer');
                return true;
            }
        } catch (_) {
            sendError(res, 403, 'Forbidden: Malformed referer header');
            return true;
        }
    }

    // 3. Direct bot / curl invocation check in production
    // If neither origin nor referer is supplied in production, allow ONLY if caller carries authorization
    if (!origin && !referer && process.env.NODE_ENV === 'production') {
        const hasAuth = Boolean(req.headers.authorization || req.headers['x-gate-token']);
        if (!hasAuth) {
            sendError(res, 403, 'Forbidden: Direct external invocation outside authenticated frontend evaluation workflow is prohibited');
            return true;
        }
    }

    return false;
}

// ---------------------------------------------------------------------------
// 5. Gate Credentials Loading & HMAC Token Management
// ---------------------------------------------------------------------------
// Credentials come from two places only:
//   1. GATE_CREDENTIALS env var ("user1:pass1,user2:pass2"). This is the source of truth.
//   2. A runtime credentials file written by /api/manage-gate (admin-only).
// There are NO built-in default credentials.

export function getGateCredentialsFilePath() {
    const primaryPath = path.join(process.cwd(), 'api', 'gate-credentials.json');
    if (fs.existsSync(primaryPath)) return primaryPath;
    const rootPath = path.join(process.cwd(), 'gate-credentials.json');
    if (fs.existsSync(rootPath)) return rootPath;
    return path.join('/tmp', 'gate-credentials.json');
}

export function getEnvCredentials() {
    const raw = process.env.GATE_CREDENTIALS || '';
    const creds = [];
    raw.split(',').forEach(pair => {
        const sep = pair.indexOf(':');
        if (sep <= 0) return;
        const u = pair.slice(0, sep).trim();
        const p = pair.slice(sep + 1).trim();
        if (!u || !p) return;
        if (isProductionEnv() && isLeakedSecret(p)) {
            warnOnce(`leaked-pass-${u}`, `[security] GATE_CREDENTIALS entry "${u}" uses a password that was published in the repository. It is ignored until changed.`);
            return;
        }
        if (creds.some(c => c.username.toLowerCase() === u.toLowerCase())) return;
        creds.push({ id: `gate_env_${u}`, username: u, password: p, label: 'Environment Moderator Key', role: 'env' });
    });
    if (creds.length === 0 && isProductionEnv()) {
        warnOnce('creds-missing', '[security] GATE_CREDENTIALS is not set (or has no usable entries). Gate login is disabled.');
    }
    return creds;
}

export function getFileCredentials() {
    try {
        const filePath = getGateCredentialsFilePath();
        if (!fs.existsSync(filePath)) return [];
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!Array.isArray(data)) return [];
        return data.filter(item => item && typeof item.username === 'string' && typeof item.password === 'string'
            && item.username.trim() && item.password.trim()
            && !(isProductionEnv() && isLeakedSecret(item.password)));
    } catch (_) {
        return [];
    }
}

export function getRegisteredCredentials() {
    // Environment credentials override file credentials with the same username.
    const envCreds = getEnvCredentials();
    const fileCreds = getFileCredentials().filter(
        f => !envCreds.some(e => e.username.toLowerCase() === f.username.toLowerCase())
    );
    return [...envCreds, ...fileCreds];
}

function safeEqualStrings(a, b) {
    const ab = Buffer.from(String(a), 'utf8');
    const bb = Buffer.from(String(b), 'utf8');
    if (ab.length !== bb.length) {
        crypto.timingSafeEqual(ab, ab); // keep timing similar
        return false;
    }
    return crypto.timingSafeEqual(ab, bb);
}

/** Returns the matching credential for username/password, or null. */
export function findMatchingCredential(username, password) {
    const u = String(username || '').trim();
    const p = String(password || '').trim();
    if (!u || !p) return null;
    let match = null;
    for (const c of getRegisteredCredentials()) {
        const userOk = c.username === u;
        const passOk = safeEqualStrings(c.password, p);
        if (userOk && passOk && !match) match = c;
    }
    return match;
}

function isRegisteredUsername(username) {
    return getRegisteredCredentials().some(c => c.username === username);
}

export function isGateConfigured() {
    return Boolean(getGateSecret()) && getRegisteredCredentials().length > 0;
}

export function createSignedGateToken(username, options = {}) {
    const secret = getGateSecret();
    if (!secret) {
        throw new Error('Gate tokens are disabled: GATE_SECRET is not configured.');
    }
    const cleanUser = String(username || '').trim();
    if (!cleanUser) throw new Error('Username is required to sign a gate token.');
    if (options.permanent || options.permanent === undefined) {
        const payload = `${cleanUser}:permanent`;
        const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
        return Buffer.from(JSON.stringify({ u: cleanUser, permanent: true, sig: signature })).toString('base64');
    }
    const exp = options.exp || (Date.now() + (options.ttlMs || 43200000)); // default 12h
    const payload = `${cleanUser}:${exp}`;
    const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    return Buffer.from(JSON.stringify({ u: cleanUser, exp, sig: signature })).toString('base64');
}

/**
 * Verifies an HMAC-signed gate token. Only the signed JSON format is accepted;
 * plain base64 "username:password" tokens are rejected. The username must still
 * be a registered credential, so removing a credential revokes its tokens.
 */
export function verifyGateToken(tokenStr) {
    if (!tokenStr || typeof tokenStr !== 'string') return null;
    const secret = getGateSecret();
    if (!secret) return null;
    try {
        const cleanToken = tokenStr.replace(/^Gate\s+/i, '').replace(/^Bearer\s+/i, '').trim();
        if (!cleanToken || cleanToken.length > 4096) return null;
        const raw = Buffer.from(cleanToken, 'base64').toString('utf8');
        if (!raw.startsWith('{') || !raw.endsWith('}')) return null;

        const data = JSON.parse(raw);
        if (!data || typeof data.u !== 'string' || !data.u || typeof data.sig !== 'string') return null;
        if (!/^[0-9a-f]{64}$/i.test(data.sig)) return null;

        let payload;
        if (data.permanent === true) {
            payload = `${data.u}:permanent`;
        } else if (Number.isFinite(data.exp)) {
            if (Date.now() > data.exp) return null; // Expired
            payload = `${data.u}:${data.exp}`;
        } else {
            return null;
        }

        const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
        const sigBuf = Buffer.from(data.sig, 'hex');
        const expBuf = Buffer.from(expected, 'hex');
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;

        if (!isRegisteredUsername(data.u)) return null; // credential revoked or not configured

        return {
            username: data.u,
            permanent: data.permanent === true,
            exp: data.permanent === true ? null : data.exp
        };
    } catch (_) {
        return null;
    }
}

// ---------------------------------------------------------------------------
// 6. Firebase ID Token Verification (RS256 against Google's securetoken certs)
// ---------------------------------------------------------------------------
// Follows https://firebase.google.com/docs/auth/admin/verify-id-tokens:
// alg RS256, kid in Google's published certs, aud = project ID,
// iss = https://securetoken.google.com/<project ID>, non-empty sub, exp in the future,
// iat and auth_time in the past. There is no unverified fallback: if the certs
// cannot be fetched, the token is rejected.
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const CERT_CACHE_MS = 3600000;
const CERT_REFETCH_MIN_INTERVAL_MS = 60000;
const CLOCK_SKEW_SECONDS = 60;
let cachedGoogleCerts = null;
let googleCertsFetchedAt = 0;
let googleCertsLastAttemptAt = 0;

export function resetFirebaseCertCache() {
    cachedGoogleCerts = null;
    googleCertsFetchedAt = 0;
    googleCertsLastAttemptAt = 0;
}

async function getGoogleX509Cert(kid) {
    const now = Date.now();
    const stale = !cachedGoogleCerts || (now - googleCertsFetchedAt > CERT_CACHE_MS);
    const unknownKid = cachedGoogleCerts && !cachedGoogleCerts[kid];
    // Unknown kids may mean Google rotated keys; refetch, but not more than once a minute.
    if (stale || (unknownKid && now - googleCertsLastAttemptAt > CERT_REFETCH_MIN_INTERVAL_MS)) {
        googleCertsLastAttemptAt = now;
        try {
            const res = await fetch(GOOGLE_CERTS_URL);
            if (res.ok) {
                cachedGoogleCerts = await res.json();
                googleCertsFetchedAt = now;
            }
        } catch (e) {
            console.warn('Failed to fetch Google X.509 certs:', e.message);
        }
    }
    return cachedGoogleCerts && Object.prototype.hasOwnProperty.call(cachedGoogleCerts, kid)
        ? cachedGoogleCerts[kid]
        : null;
}

export async function verifyFirebaseIdToken(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.trim().split('.');
    if (parts.length !== 3) return null;

    let header, payload;
    try {
        header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch (_) {
        return null;
    }
    if (!header || !payload || typeof payload !== 'object') return null;

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
        return null;
    }

    const projectId = getFirebaseProjectId();
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) return null;

    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < now) return null;
    if (typeof payload.iat !== 'number' || payload.iat - CLOCK_SKEW_SECONDS > now) return null;
    if (payload.auth_time !== undefined
        && (typeof payload.auth_time !== 'number' || payload.auth_time - CLOCK_SKEW_SECONDS > now)) {
        return null;
    }

    const cert = await getGoogleX509Cert(header.kid);
    if (!cert) return null;

    try {
        const verifier = crypto.createVerify('RSA-SHA256');
        verifier.update(`${parts[0]}.${parts[1]}`);
        if (!verifier.verify(cert, parts[2], 'base64url')) return null;
    } catch (_) {
        return null;
    }

    return {
        uid: payload.sub,
        email: typeof payload.email === 'string' ? payload.email : '',
        emailVerified: payload.email_verified === true,
        isAnonymous: payload.firebase?.sign_in_provider === 'anonymous',
        claims: payload
    };
}

// ---------------------------------------------------------------------------
// 7. Role & Identity Verification (Strict Admin Resolution)
// ---------------------------------------------------------------------------
/**
 * Decides admin status for a server-built user object (from verifyAuth) or a
 * plain email string. Never pass client-supplied values here directly.
 */
export function checkIsAdmin(userOrEmail) {
    if (!userOrEmail) return false;

    if (typeof userOrEmail === 'object') {
        if (userOrEmail.isAdmin === true) return true;
        if (userOrEmail.authType === 'gate') return true;
        // A Firebase user is admin only if Google verified the email address.
        if (userOrEmail.emailVerified === false) return false;
        if (userOrEmail.email) {
            const cleanEmail = String(userOrEmail.email).toLowerCase().trim();
            return getAdminEmails().includes(cleanEmail);
        }
        return false;
    }

    if (typeof userOrEmail === 'string') {
        const cleanEmail = userOrEmail.toLowerCase().trim();
        return getAdminEmails().includes(cleanEmail);
    }

    return false;
}

function gateUserFrom(gateUser) {
    return {
        uid: `gate_${gateUser.username}`,
        email: `${gateUser.username}@nerdtutors.gate`,
        username: gateUser.username,
        isAdmin: true,
        authType: 'gate'
    };
}

/**
 * Authenticates a request. Accepted credentials, in order:
 *   1. X-Gate-Token header or "Authorization: Gate <token>" with an HMAC-signed gate token
 *   2. "Authorization: Bearer <token>" with an HMAC-signed gate token
 *   3. "Authorization: Bearer <Firebase ID token>" (admin only if the verified email is in the admin list)
 * Nothing else (e.g. an X-User-Email header) grants access.
 */
export async function verifyAuth(req) {
    const authHeader = String(req.headers?.authorization || '');
    const gateHeader = String(req.headers?.['x-gate-token'] || '');

    // 1. Gate token (X-Gate-Token or Authorization: Gate <token>)
    const gateCandidate = gateHeader || (/^Gate\s+/i.test(authHeader) ? authHeader.replace(/^Gate\s+/i, '').trim() : null);
    if (gateCandidate) {
        const gateUser = verifyGateToken(gateCandidate);
        if (gateUser) {
            return { authenticated: true, user: gateUserFrom(gateUser) };
        }
    }

    // 2/3. Bearer token: signed gate token or Firebase ID token
    const bearerToken = /^Bearer\s+/i.test(authHeader) ? authHeader.replace(/^Bearer\s+/i, '').trim() : null;
    if (bearerToken) {
        const asGate = verifyGateToken(bearerToken);
        if (asGate) {
            return { authenticated: true, user: gateUserFrom(asGate) };
        }

        const firebaseUser = await verifyFirebaseIdToken(bearerToken);
        if (firebaseUser) {
            const user = {
                uid: firebaseUser.uid,
                email: firebaseUser.email,
                emailVerified: firebaseUser.emailVerified,
                isAnonymous: firebaseUser.isAnonymous,
                authType: 'firebase'
            };
            user.isAdmin = checkIsAdmin({ ...user, isAdmin: false });
            return { authenticated: true, user };
        }
    }

    return {
        authenticated: false,
        user: null,
        error: 'Missing or invalid authentication token'
    };
}

// ---------------------------------------------------------------------------
// 8. Tiered Rate Limiting (Dual-Key IP + UID Sliding Window)
// ---------------------------------------------------------------------------
const minuteWindowMap = new Map();
const dailyQuotaMap = new Map();

export function getClientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
        return forwarded.split(',')[0].trim();
    }
    return req.headers['x-real-ip'] || req.socket?.remoteAddress || '127.0.0.1';
}

function getSecondsUntilMidnight() {
    const now = new Date();
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    return Math.max(1, Math.floor((midnight.getTime() - now.getTime()) / 1000));
}

export function resetRateLimits() {
    minuteWindowMap.clear();
    dailyQuotaMap.clear();
}

export function checkRateLimit(req, user) {
    // 1. Admin Bypass: Verified admins receive 100% unlimited evaluations with zero throttling
    if (user && (user.isAdmin || checkIsAdmin(user))) {
        return {
            allowed: true,
            isAdmin: true,
            remainingMinute: Infinity,
            retryAfterSeconds: 0
        };
    }

    const MAX_PER_MINUTE = Number(process.env.RATE_LIMIT_PER_MINUTE) || 3;
    const MAX_PER_DAY = Number(process.env.RATE_LIMIT_PER_DAY) || 25;

    const ip = getClientIp(req);
    const uid = user?.uid || (user?.email ? `email:${user.email}` : 'anonymous');

    const ipKey = `ip:${ip}`;
    const uidKey = `uid:${uid}`;
    const today = new Date().toISOString().slice(0, 10);

    // 2. Daily Quota Check (IP & UID)
    const ipDaily = dailyQuotaMap.get(ipKey) || { date: today, count: 0 };
    if (ipDaily.date !== today) { ipDaily.date = today; ipDaily.count = 0; }
    if (ipDaily.count >= MAX_PER_DAY) {
        return {
            allowed: false,
            isAdmin: false,
            remainingMinute: 0,
            retryAfterSeconds: getSecondsUntilMidnight(),
            message: `Daily evaluation quota exceeded (maximum ${MAX_PER_DAY} evaluations per day for students). Please try again tomorrow or contact an administrator.`
        };
    }

    const uidDaily = dailyQuotaMap.get(uidKey) || { date: today, count: 0 };
    if (uidDaily.date !== today) { uidDaily.date = today; uidDaily.count = 0; }
    if (uidDaily.count >= MAX_PER_DAY) {
        return {
            allowed: false,
            isAdmin: false,
            remainingMinute: 0,
            retryAfterSeconds: getSecondsUntilMidnight(),
            message: `Daily evaluation quota exceeded (maximum ${MAX_PER_DAY} evaluations per day for students). Please try again tomorrow or contact an administrator.`
        };
    }

    // 3. Sliding Window Burst Protection (Rolling 60 seconds)
    const now = Date.now();
    const windowStart = now - 60000;

    let ipTimestamps = minuteWindowMap.get(ipKey) || [];
    ipTimestamps = ipTimestamps.filter(t => t > windowStart);
    minuteWindowMap.set(ipKey, ipTimestamps);

    let uidTimestamps = minuteWindowMap.get(uidKey) || [];
    uidTimestamps = uidTimestamps.filter(t => t > windowStart);
    minuteWindowMap.set(uidKey, uidTimestamps);

    if (ipTimestamps.length >= MAX_PER_MINUTE) {
        const oldest = ipTimestamps[0];
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60000 - now) / 1000));
        return {
            allowed: false,
            isAdmin: false,
            remainingMinute: 0,
            retryAfterSeconds,
            message: `Rate limit exceeded. Students are permitted a maximum of ${MAX_PER_MINUTE} evaluations per minute. Please wait ${retryAfterSeconds} seconds before submitting again.`
        };
    }

    if (uidTimestamps.length >= MAX_PER_MINUTE) {
        const oldest = uidTimestamps[0];
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60000 - now) / 1000));
        return {
            allowed: false,
            isAdmin: false,
            remainingMinute: 0,
            retryAfterSeconds,
            message: `Rate limit exceeded. Students are permitted a maximum of ${MAX_PER_MINUTE} evaluations per minute. Please wait ${retryAfterSeconds} seconds before submitting again.`
        };
    }

    // Allowed: record hit
    ipTimestamps.push(now);
    uidTimestamps.push(now);
    ipDaily.count++;
    uidDaily.count++;
    dailyQuotaMap.set(ipKey, ipDaily);
    dailyQuotaMap.set(uidKey, uidDaily);

    const remainingMinute = Math.max(0, MAX_PER_MINUTE - Math.max(ipTimestamps.length, uidTimestamps.length));

    return {
        allowed: true,
        isAdmin: false,
        remainingMinute,
        retryAfterSeconds: 0
    };
}
