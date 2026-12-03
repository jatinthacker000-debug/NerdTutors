// ============================================
// /api/teaching-notes
// Short, simple teaching notes for remedial classes, written by the low-cost
// Flash model from the teacher's own marking-scheme points and the points the
// class missed. Called only when the teacher clicks a ✨ button; the client
// saves the result on the test session so it is never generated twice.
//
// Modes:
//   (default) "topic": notes for ONE topic
//   "all":   ONE call that returns an overview of all weak topics (optional)
//            plus notes for every topic sent (the client sends only topics that
//            don't have notes yet, at most MAX_TOPICS_ALL per call)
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
const MAX_ITEMS = 8;            // questions per topic (single-topic mode)
const MAX_ITEMS_ALL = 3;        // questions per topic in "all" mode
const MAX_POINTS = 10;
const MAX_TOPICS_ALL = 6;
const MAX_TEXT = 400;

const clip = (v, n = MAX_TEXT) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

function cleanItems(items, maxItems, maxPoints) {
    return (Array.isArray(items) ? items : []).slice(0, maxItems).map(it => ({
        qNum: clip(it && it.qNum, 20),
        question: clip(it && it.question, MAX_TEXT),
        points: (Array.isArray(it && it.points) ? it.points : []).slice(0, maxPoints).map(p => clip(p, 200)),
        missed: (Array.isArray(it && it.missed) ? it.missed : []).slice(0, maxPoints).map(p => clip(p, 200))
    }));
}

function materialText(items) {
    return items.map(it => [
        `${it.qNum}${it.question ? ': ' + it.question : ''}`,
        it.points.length ? `  Marking-scheme points:\n${it.points.map(p => `   - ${p}`).join('\n')}` : '',
        it.missed.length ? `  Points students missed most:\n${it.missed.map(p => `   - ${p}`).join('\n')}` : ''
    ].filter(Boolean).join('\n')).join('\n\n');
}

const list = (v, n) => (Array.isArray(v) ? v : []).map(x => (typeof x === 'string' ? clip(x, 300) : '')).filter(Boolean).slice(0, n);
const checks = (v, n) => (Array.isArray(v) ? v : [])
    .filter(c => c && (c.q || c.question))
    .slice(0, n)
    .map(c => ({ q: clip(c.q || c.question, 300), a: clip(c.a || c.answer, 300) }));

function cleanTopicNotes(parsed) {
    return {
        explanation: clip(parsed && parsed.explanation, 1500),
        keyPoints: list(parsed && parsed.keyPoints, 8),
        mistakesToAvoid: list(parsed && parsed.mistakesToAvoid, 4),
        checkQuestions: checks(parsed && parsed.checkQuestions, 4),
        model: FLASH_MODEL
    };
}

async function callFlash(promptText, maxOutputTokens) {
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
    const parts = data.candidates?.[0]?.content?.parts || [];
    const rawContent = (parts.find(p => !p.thought && p.text) || parts[0] || {}).text || '{}';
    try {
        return { parsed: JSON.parse(rawContent.trim().replace(/^```json/i, '').replace(/```$/i, '').trim()), usage: data.usageMetadata || null };
    } catch (e) {
        return { status: 500, error: 'Failed to parse teaching notes JSON.', details: rawContent };
    }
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
    const chapter = clip(body.chapter || '', 160);

    try {
        // ---------- "all": overview + every missing topic in ONE call ----------
        if (body.mode === 'all') {
            const topics = (Array.isArray(body.topics) ? body.topics : []).slice(0, MAX_TOPICS_ALL).map(t => ({
                key: clip(t && t.key, 64),
                topic: clip(t && t.topic, 120),
                items: cleanItems(t && t.items, MAX_ITEMS_ALL, 8),
                mistakes: (Array.isArray(t && t.mistakes) ? t.mistakes : []).slice(0, 3).map(m => clip(m, 200))
            })).filter(t => t.key && t.topic && t.items.length);
            const overviewTopics = (Array.isArray(body.overviewTopics) ? body.overviewTopics : []).slice(0, 8).map(o => ({
                topic: clip(o && o.topic, 120),
                pct: Number.isFinite(Number(o && o.pct)) ? Math.round(Number(o.pct)) : null,
                students: Number(o && o.students) || 0,
                focus: (Array.isArray(o && o.focus) ? o.focus : []).slice(0, 4).map(f => clip(f, 200))
            })).filter(o => o.topic);
            const wantOverview = overviewTopics.length >= 2;
            if (!topics.length && !wantOverview) return sendError(res, 400, 'Nothing to write: send topics and/or at least 2 overviewTopics.');

            const overviewBlock = wantOverview ? `
PART A — OVERVIEW of all weak topics (for the top of the notes):
${overviewTopics.map(o => `- ${o.topic}: class ${o.pct === null ? '?' : o.pct + '%'}, ${o.students} student(s) below 60%${o.focus.length ? `; most-missed points: ${o.focus.join('; ')}` : ''}`).join('\n')}
` : '';
            const topicsBlock = topics.length ? `
PART B — MATERIAL for each topic (official marking-scheme points):
${topics.map(t => `### [${t.key}] ${t.topic}\n${materialText(t.items)}${t.mistakes.length ? `\n  Common mistakes:\n${t.mistakes.map(m => `   - ${m}`).join('\n')}` : ''}`).join('\n\n')}
` : '';

            const promptText = `You are an experienced CBSE ${subject} teacher (${classLevel}) preparing a remedial class.${chapter ? `\nNCERT chapter: ${chapter}` : ''}
Use ONLY the material below (the official marking-scheme points and the class's results). Do not add facts that are not supported by it. Plain text only, no markdown.
${overviewBlock}${topicsBlock}
Return STRICT JSON:
{
  "overview": ${wantOverview ? `{
    "bigPicture": "<4-6 short, simple sentences linking these topics so students see the whole picture>",
    "teachingOrder": [{"topic": "<topic name exactly as given>", "why": "<one line>"}],
    "keyPoints": ["<4-8 one-line points students must remember>"],
    "checkQuestions": [{"q": "<quick oral question>", "a": "<one-line answer>"}]
  }` : 'null'},
  "topics": [${topics.length ? `
    {"key": "<the [key] given for the topic>", "explanation": "<4-6 simple sentences focusing on the missed points>", "keyPoints": ["<3-6 points to write for full marks>"], "mistakesToAvoid": ["<0-3 one-line warnings>"], "checkQuestions": [{"q": "<question>", "a": "<answer>"}]}
  ` : ''}]
}
${topics.length ? `Write one entry in "topics" for EACH of these keys: ${topics.map(t => t.key).join(', ')}.` : ''}`;

            const maxOut = Math.min(6000, 1500 + 600 * topics.length);
            const out = await callFlash(promptText, maxOut);
            if (out.error) return sendError(res, out.status || 500, out.error, out.details);
            const p = out.parsed || {};

            let overview = null;
            if (wantOverview && p.overview && typeof p.overview === 'object') {
                overview = {
                    bigPicture: clip(p.overview.bigPicture, 1500),
                    teachingOrder: (Array.isArray(p.overview.teachingOrder) ? p.overview.teachingOrder : [])
                        .filter(x => x && x.topic).slice(0, 8).map(x => ({ topic: clip(x.topic, 120), why: clip(x.why, 200) })),
                    keyPoints: list(p.overview.keyPoints, 8),
                    checkQuestions: checks(p.overview.checkQuestions, 4),
                    model: FLASH_MODEL
                };
                if (!overview.bigPicture && !overview.keyPoints.length) overview = null;
            }
            const wanted = new Set(topics.map(t => t.key));
            const topicNotes = {};
            (Array.isArray(p.topics) ? p.topics : []).forEach(t => {
                const key = clip(t && t.key, 64);
                if (!wanted.has(key) || topicNotes[key]) return;
                const n = cleanTopicNotes(t);
                if (n.explanation || n.keyPoints.length) topicNotes[key] = n;
            });
            return res.status(200).json({ success: true, overview, topics: topicNotes, usage: out.usage });
        }

        // ---------- default: one topic ----------
        const topic = clip(body.topic, 120);
        if (!topic) return sendError(res, 400, 'topic is required.');
        const items = cleanItems(body.items, MAX_ITEMS, MAX_POINTS);
        const mistakes = (Array.isArray(body.mistakes) ? body.mistakes : []).slice(0, 6).map(m => clip(m, 200));
        if (!items.length) return sendError(res, 400, 'At least one question is required.');

        const promptText = `You are an experienced CBSE ${subject} teacher (${classLevel}) preparing a short remedial class.
Topic: ${topic}${chapter ? `\nNCERT chapter: ${chapter}` : ''}

Use ONLY the material below (the official marking-scheme points). Do not add facts that are not supported by it.

${materialText(items)}
${mistakes.length ? `\nCommon student mistakes:\n${mistakes.map(m => `- ${m}`).join('\n')}` : ''}

Write teaching notes the teacher can read out in class:
- "explanation": 4-6 short, simple sentences explaining the topic in plain language for a ${classLevel || 'school'} student, focusing on the points students missed.
- "keyPoints": 3-6 one-line points students must write in the exam to get full marks.
- "mistakesToAvoid": 1-3 one-line warnings based on the common mistakes (empty list if none given).
- "checkQuestions": 2-3 quick oral check questions with one-line answers.
Plain text only, no markdown.

Return STRICT JSON:
{"explanation": "<text>", "keyPoints": ["<point>"], "mistakesToAvoid": ["<line>"], "checkQuestions": [{"q": "<question>", "a": "<answer>"}]}`;

        const out = await callFlash(promptText, 1500);
        if (out.error) return sendError(res, out.status || 500, out.error, out.details);
        return res.status(200).json({ success: true, notes: { ...cleanTopicNotes(out.parsed), usage: out.usage } });
    } catch (err) {
        console.error('Teaching notes handler error:', err);
        return sendError(res, 500, 'Internal server error', err.message);
    }
}
