// ============================================
// /api/teaching-notes
// Short, simple teaching notes for ONE remedial topic, written by the low-cost
// Flash model from the teacher's own marking-scheme points and the points the
// class missed. Called only when the teacher clicks "✨ Simple explanation";
// the client saves the result on the test session so it is never generated twice.
//
// Cost control:
//   - Flash model only. No fallback to the larger evaluation model.
//   - Input is trimmed (no answer sheets, no images): topic + scheme points +
//     missed points + common mistakes, capped in size.
//   - Output capped with maxOutputTokens.
// ============================================

import { getVertexAccessToken, getVertexCredentialsInfo } from './vertex-auth.js';
import { handleCors, validateInvocation, verifyAuth, sendError } from './_security.js';

const FLASH_MODEL = 'gemini-3.8-flash';
const MAX_ITEMS = 8;
const MAX_POINTS = 10;
const MAX_TEXT = 400;

const clip = (v, n = MAX_TEXT) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

export default async function handler(req, res) {
    if (handleCors(req, res)) return;
    if (validateInvocation(req, res)) return;
    if (req.method !== 'POST') return sendError(res, 405, 'Method not allowed. Use POST.');

    const authResult = await verifyAuth(req);
    if (!authResult.authenticated) return sendError(res, 401, 'Unauthorized: Authentication required.');

    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = {}; } }
    body = body || {};

    const topic = clip(body.topic, 120);
    if (!topic) return sendError(res, 400, 'topic is required.');
    const subject = clip(body.subject || 'General', 60);
    const classLevel = clip(body.classLevel || '', 30);
    const chapter = clip(body.chapter || '', 160);
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, MAX_ITEMS).map(it => ({
        qNum: clip(it.qNum, 20),
        question: clip(it.question, MAX_TEXT),
        points: (Array.isArray(it.points) ? it.points : []).slice(0, MAX_POINTS).map(p => clip(p, 200)),
        missed: (Array.isArray(it.missed) ? it.missed : []).slice(0, MAX_POINTS).map(p => clip(p, 200))
    }));
    const mistakes = (Array.isArray(body.mistakes) ? body.mistakes : []).slice(0, 6).map(m => clip(m, 200));
    if (!items.length) return sendError(res, 400, 'At least one question is required.');

    const material = items.map(it => [
        `${it.qNum}${it.question ? ': ' + it.question : ''}`,
        it.points.length ? `  Marking-scheme points:\n${it.points.map(p => `   - ${p}`).join('\n')}` : '',
        it.missed.length ? `  Points students missed most:\n${it.missed.map(p => `   - ${p}`).join('\n')}` : ''
    ].filter(Boolean).join('\n')).join('\n\n');

    const promptText = `You are an experienced CBSE ${subject} teacher (${classLevel}) preparing a short remedial class.
Topic: ${topic}${chapter ? `\nNCERT chapter: ${chapter}` : ''}

Use ONLY the material below (the official marking-scheme points). Do not add facts that are not supported by it.

${material}
${mistakes.length ? `\nCommon student mistakes:\n${mistakes.map(m => `- ${m}`).join('\n')}` : ''}

Write teaching notes the teacher can read out in class:
- "explanation": 4-6 short, simple sentences explaining the topic in plain language for a ${classLevel || 'school'} student, focusing on the points students missed.
- "keyPoints": 3-6 one-line points students must write in the exam to get full marks.
- "mistakesToAvoid": 1-3 one-line warnings based on the common mistakes (empty list if none given).
- "checkQuestions": 2-3 quick oral check questions with one-line answers.
Plain text only, no markdown.

Return STRICT JSON:
{"explanation": "<text>", "keyPoints": ["<point>"], "mistakesToAvoid": ["<line>"], "checkQuestions": [{"q": "<question>", "a": "<answer>"}]}`;

    let authToken = null;
    const credsInfo = getVertexCredentialsInfo();
    try { authToken = await getVertexAccessToken(); } catch (_) { }
    const rawKeys = process.env.VERTEX_API_KEY || process.env.GEMINI_API_KEY || process.env.GEMINI_API || process.env.GEMINI_KEY || '';
    const apiKey = rawKeys ? rawKeys.split(',')[0].trim() : '';
    if (!authToken && !apiKey) return res.status(500).json({ error: 'Missing Google Cloud Vertex AI or Gemini credentials.' });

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
        generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2,
            seed: 42,
            maxOutputTokens: 1500
        }
    };

    try {
        const response = await fetch(targetUrl, { method: 'POST', headers, body: JSON.stringify(payload) });
        if (!response.ok) {
            const errTxt = await response.text();
            return sendError(res, response.status, 'Flash model call failed', errTxt);
        }
        const data = await response.json();
        const parts = data.candidates?.[0]?.content?.parts || [];
        const rawContent = (parts.find(p => !p.thought && p.text) || parts[0] || {}).text || '{}';
        let parsed;
        try {
            parsed = JSON.parse(rawContent.trim().replace(/^```json/i, '').replace(/```$/i, '').trim());
        } catch (e) {
            return sendError(res, 500, 'Failed to parse teaching notes JSON.', rawContent);
        }
        const list = (v, n) => (Array.isArray(v) ? v : []).map(x => (typeof x === 'string' ? clip(x, 300) : x)).filter(Boolean).slice(0, n);
        const notes = {
            explanation: clip(parsed.explanation, 1500),
            keyPoints: list(parsed.keyPoints, 8),
            mistakesToAvoid: list(parsed.mistakesToAvoid, 4),
            checkQuestions: (Array.isArray(parsed.checkQuestions) ? parsed.checkQuestions : [])
                .filter(c => c && (c.q || c.question))
                .slice(0, 4)
                .map(c => ({ q: clip(c.q || c.question, 300), a: clip(c.a || c.answer, 300) })),
            model: FLASH_MODEL,
            usage: data.usageMetadata || null
        };
        return res.status(200).json({ success: true, notes });
    } catch (err) {
        console.error('Teaching notes handler error:', err);
        return sendError(res, 500, 'Internal server error', err.message);
    }
}
