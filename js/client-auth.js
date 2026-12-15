/**
 * js/client-auth.js
 * Centralized authentication header and endpoint resolver for all NerdTutors frontend API calls.
 *
 * The server accepts only:
 *   - a Firebase ID token (Authorization: Bearer <token>), admin when the verified email is an admin email
 *   - an HMAC-signed gate token issued by /api/verify-gate (X-Gate-Token)
 * No credentials are hardcoded here.
 */

import { auth } from '../firebase-config.js';
import {
    onAuthStateChanged,
    signInAnonymously
} from "https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js";

export function getApiBaseUrl() {
    if (typeof window === 'undefined') return '';
    // If running on VS Code Live Server (port 5500/5501) where no Node backend exists,
    // route API calls to the live production serverless backend
    if (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') {
        if (window.location.port === '5500' || window.location.port === '5501' || window.location.port === '8080') {
            return 'https://nerd-tutors-two.vercel.app';
        }
    }
    return '';
}

export function apiUrl(endpoint) {
    const base = getApiBaseUrl();
    const clean = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    return `${base}${clean}`;
}

// Remove values that older builds stored automatically (hardcoded credentials, spoofable email, stale ID tokens).
function clearLegacyAuthStorage() {
    try {
        localStorage.removeItem('admin_email');
        localStorage.removeItem('firebase_id_token');
        const gate = localStorage.getItem('gate_token');
        if (gate && !isSignedGateToken(gate)) localStorage.removeItem('gate_token');
    } catch (_) {}
}

/** True for the signed JSON gate token format issued by /api/verify-gate. */
function isSignedGateToken(token) {
    try {
        const data = JSON.parse(atob(token));
        return Boolean(data && typeof data.u === 'string' && typeof data.sig === 'string');
    } catch (_) {
        return false;
    }
}

let authReadyPromise = null;
/** Resolves once Firebase has restored any saved session (currentUser is null until then). */
function waitForAuthReady() {
    if (!authReadyPromise) {
        authReadyPromise = new Promise((resolve) => {
            const unsubscribe = onAuthStateChanged(auth, (user) => {
                unsubscribe();
                resolve(user);
            }, () => resolve(null));
        });
    }
    return authReadyPromise;
}

/**
 * Builds request headers for NerdTutors API calls.
 * @param {object} extraHeaders  Headers to merge in.
 * @param {object} [options]
 * @param {boolean} [options.allowAnonymous=false]  Sign in anonymously when nobody is signed in
 *   (student-facing pages). Anonymous users are authenticated but rate limited.
 */
export async function getNerdAuthHeaders(extraHeaders = {}, { allowAnonymous = false } = {}) {
    clearLegacyAuthStorage();

    const headers = {
        'Content-Type': 'application/json',
        ...extraHeaders
    };

    // Signed moderator gate token, if this browser has one.
    try {
        const gateToken = localStorage.getItem('gate_token');
        if (gateToken) headers['X-Gate-Token'] = gateToken;
    } catch (_) {}

    // Firebase ID token for the signed-in user (refreshed automatically by the SDK).
    try {
        await waitForAuthReady();
        let user = auth.currentUser;
        if (!user && allowAnonymous && !headers['X-Gate-Token']) {
            user = (await signInAnonymously(auth)).user;
        }
        if (user) {
            const idToken = await user.getIdToken();
            if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
        }
    } catch (err) {
        console.warn('Could not get Firebase ID token for API call:', err?.message || err);
    }

    return headers;
}

if (typeof window !== 'undefined') {
    window.getNerdAuthHeaders = getNerdAuthHeaders;
    window.apiUrl = apiUrl;
}
