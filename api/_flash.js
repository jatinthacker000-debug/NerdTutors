// ============================================
// Shared low-cost Flash model call (JSON out). Used by /api/teaching-notes
// and /api/match-topics. Files starting with "_" are not API routes.
// ============================================

import { getVertexAccessToken, getVertexCredentialsInfo } from './vertex-auth.js';

export const FLASH_MODEL = 'gemini-3.8-flash';

export async function callFlash(promptText, maxOutputTokens) {
    let authToken = null;
    const credsInfo = getVertexCredentialsInfo();
    try { authToken = await getVertexAccessToken(); } catch (_) { }
    const rawKeys = process.env.VERTEX_API_KEY || process.env.GEMINI_API_KEY || process.env.GEMINI_API || process.env.GEMINI_KEY || '';
    const apiKey = rawKeys ? rawKeys.split(',')[0].trim() : '';
    if (!authToken && !apiKey) return { status: 500, error: 'Missing Google Cloud Vertex AI or Gemini credentials.' };

    const projectId = credsInfo.projectId || process.env.GCP_PROJECT_ID || 'nerd-tutors-001';
    const location = process.env.GCP_LOCATION || 'global';
    const host = location === 'global'
        ? 'aiplatform.googleapis.com'
        : (location === 'us' ? 'aiplatform.us.rep.googleapis.com' : `${location}-aiplatform.googleapis.com`);

    const headers = { 'Content-Type': 'application/json' };
    let targetUrl;
    if (authToken) {
        headers['Authorization'] = `Bearer ${authToken}`;
        targetUrl = `https://${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models/${FLASH_MODEL}:generateContent`;
    } else {
        targetUrl = `https://generativelanguage.googleapis.com/v1beta/models/${FLASH_MODEL}:generateContent?key=${apiKey}`;
    }

    const payload = {
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2, seed: 42, maxOutputTokens }
    };

    const response = await fetch(targetUrl, { method: 'POST', headers, body: JSON.stringify(payload) });
    if (!response.ok) {
        const errTxt = await response.text();
        return { status: response.status, error: 'Flash model call failed', details: errTxt };
    }
    const data = await response.json();
    const cand = data.candidates?.[0] || {};
    const parts = cand.content?.parts || [];
    const rawContent = (parts.find(p => !p.thought && p.text) || parts[0] || {}).text || '{}';
    const finishReason = cand.finishReason || '';
    const parsed = parseJsonLoose(rawContent);
    if (parsed !== undefined) return { parsed, usage: data.usageMetadata || null, finishReason };
    return {
        status: 500,
        // MAX_TOKENS = the reply was cut off before the JSON was finished
        error: finishReason === 'MAX_TOKENS' ? 'The AI reply was cut off before it finished.' : 'Could not read the AI reply (not valid JSON).',
        details: rawContent,
        finishReason
    };
}

/** JSON.parse that tolerates ```json fences and text around the object. Returns undefined if it cannot parse. */
export function parseJsonLoose(text) {
    const t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    try { return JSON.parse(t); } catch (_) { /* try the outermost object */ }
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (_) { } }
    return undefined;
}
