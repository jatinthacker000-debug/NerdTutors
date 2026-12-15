// ============================================
// /api/match-topics
// Teacher Insights → Test-by-test comparison.
// Different papers name the same topic differently (often the topic name is
// the question itself: "Importance of planning (case: Prachi)…"). The low-cost
// Flash model puts every topic under its NCERT chapter so two or more tests can
// be compared chapter by chapter.
//
// Input:  { subject, classLevel, knownChapters: [names already in use],
//           topics: [{ key, name, chapterHint?, question? }] }
// Output: { success, topics: { [key]: chapter } }
//
// Cost control: Flash only, short input (topic names + one clipped question
// line), output capped. The client saves the result on each test session so a
// topic is matched once, ever.
// ============================================

import { handleCors, validateInvocation, verifyAuth, sendError } from './_security.js';
import { callFlash } from './_flash.js';

const MAX_TOPICS = 60;
// Flash is a thinking model: its reasoning counts against maxOutputTokens, so the cap is
// generous (only tokens actually used are billed). A tight cap cut long labels off mid-JSON.
const MAX_OUTPUT_TOKENS = 8192;
const clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

/** Complete key/chapter pairs from a JSON reply that may be cut off. Exported for tests. */
export function salvagePairs(text) {
    const out = [];
    const re = /\{\s*"key"\s*:\s*"((?:[^"\\]|\\.)*)"\s*,\s*"chapter"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}/g;
    let m;
    while ((m = re.exec(String(text || '')))) {
        try { out.push([JSON.parse(`"${m[1]}"`), JSON.parse(`"${m[2]}"`)]); } catch (_) { }
    }
    return out;
}

export default async function handler(req, res) {
    if (handleCors(req, res)) return;
    if (validateInvocation(req, res)) return;
    if (req.method !== 'POST') return sendError(res, 405, 'Method not allowed. Use POST.');

    const authResult = await verifyAuth(req);
    if (!authResult.authenticated) return sendError(res, 401, 'Unauthorized: Authentication required.');

    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = {}; } }
    body = body || {};

    const subject = clip(body.subject || 'General', 60);
    const classLevel = clip(body.classLevel || '', 30);
    const known = (Array.isArray(body.knownChapters) ? body.knownChapters : []).map(c => clip(c, 80)).filter(Boolean).slice(0, 40);
    const topics = (Array.isArray(body.topics) ? body.topics : []).slice(0, MAX_TOPICS).map(t => ({
        key: clip(t && t.key, 64),
        name: clip(t && t.name, 200),
        chapterHint: clip(t && t.chapterHint, 80),
        question: clip(t && t.question, 160)
    })).filter(t => t.key && t.name);
    if (!topics.length) return sendError(res, 400, 'topics is required.');

    const promptText = `You are a CBSE ${subject} teacher${classLevel ? ` (${classLevel})` : ''}.
Below are topic labels taken from different test papers. The same idea is often labelled differently, and some labels are really the question text.
For EACH label, give the official NCERT ${subject}${classLevel ? ` ${classLevel}` : ''} chapter it belongs to, so the tests can be compared chapter by chapter.

Rules:
- Use the official NCERT chapter name, short, without "Chapter 6:" numbering (e.g. "Staffing", "Principles of Management").
- Spell a chapter the same way every time.${known.length ? `\n- These chapter names are already in use; reuse them exactly when they fit: ${known.join('; ')}` : ''}
- If a label is a mix of chapters or cannot be placed (e.g. "MCQs", "General"), use "Mixed / other".
- The hint and question, when given, help you decide.

Labels:
${topics.map(t => `[${t.key}] ${t.name}${t.chapterHint ? ` | hint: ${t.chapterHint}` : ''}${t.question ? ` | question: ${t.question}` : ''}`).join('\n')}

Return STRICT JSON: {"topics": [{"key": "<the [key]>", "chapter": "<chapter name>"}]} with one entry for every key.`;

    try {
        const out = await callFlash(promptText, MAX_OUTPUT_TOKENS);
        const wanted = new Set(topics.map(t => t.key));
        const result = {};
        const take = (key, chapter) => {
            key = clip(key, 64); chapter = clip(chapter, 80);
            if (wanted.has(key) && chapter && !result[key]) result[key] = chapter;
        };
        if (out.error) {
            // Keep every complete {"key": ..., "chapter": ...} pair from a reply that was cut off
            salvagePairs(out.details).forEach(([k, c]) => take(k, c));
            if (!Object.keys(result).length) return sendError(res, out.status || 500, out.error, String(out.details || '').slice(0, 500));
        } else {
            (Array.isArray(out.parsed && out.parsed.topics) ? out.parsed.topics : []).forEach(t => take(t && t.key, t && t.chapter));
        }
        return res.status(200).json({ success: true, topics: result, partial: Object.keys(result).length < wanted.size, usage: out.usage || null });
    } catch (err) {
        console.error('Match topics handler error:', err);
        return sendError(res, 500, 'Internal server error', err.message);
    }
}
