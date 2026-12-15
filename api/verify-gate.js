import {
    handleCors,
    validateInvocation,
    createSignedGateToken,
    findMatchingCredential,
    isGateConfigured,
    getClientIp,
    sendError
} from './_security.js';

// Failed-login throttle per client IP (in-memory, per serverless instance).
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const failedLogins = new Map();

function recentFailures(ip) {
    const now = Date.now();
    const list = (failedLogins.get(ip) || []).filter(t => now - t < FAILURE_WINDOW_MS);
    failedLogins.set(ip, list);
    return list;
}

export function resetGateLoginThrottle() {
    failedLogins.clear();
}

export default async function handler(req, res) {
    if (handleCors(req, res)) return;
    if (validateInvocation(req, res)) return;

    if (req.method !== "POST") {
        return sendError(res, 405, "Method not allowed. Use POST.");
    }

    if (!isGateConfigured()) {
        // GATE_SECRET / GATE_CREDENTIALS missing (or rejected) on the server.
        return sendError(res, 503, "Gate login is not configured on this server.");
    }

    const ip = getClientIp(req);
    const failures = recentFailures(ip);
    if (failures.length >= MAX_FAILURES) {
        const retryAfterSeconds = Math.max(1, Math.ceil((failures[0] + FAILURE_WINDOW_MS - Date.now()) / 1000));
        res.setHeader("Retry-After", retryAfterSeconds);
        return sendError(res, 429, "Too many failed login attempts. Please try again later.");
    }

    try {
        let body = req.body;
        if (typeof body === "string") {
            try { body = JSON.parse(body); } catch (_) { body = {}; }
        }

        const { username, password } = body || {};
        if (!username || !password) {
            return sendError(res, 400, "Username and password are required");
        }

        const matched = findMatchingCredential(username, password);
        if (!matched) {
            failures.push(Date.now());
            return sendError(res, 401, "Invalid username or password");
        }

        // Generate cryptographically signed HMAC token
        const token = createSignedGateToken(matched.username);
        return res.status(200).json({ success: true, token });
    } catch (error) {
        console.error("Gate verification error:", error.message);
        return sendError(res, 500, "Internal server error");
    }
}
