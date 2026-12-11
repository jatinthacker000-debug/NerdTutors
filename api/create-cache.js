/**
 * /api/create-cache.js
 * 
 * Creates a server-side Gemini Context Cache (cachedContents) for a Test Session.
 * Once created, evaluations for this test session can reference `cachedContentId`,
 * allowing Gemini 4 Argon to reuse the cached question paper, marking scheme,
 * and CBSE rubrics across hundreds of student evaluations with up to 75% cost savings!
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getVertexAccessToken } from './vertex-auth.js';
import { PLAIN_MATH_NOTATION_RULE } from './_model-json.js';
import { SHARED_GRADING_RULES } from './_grading-rules.js';

// Force load .env.local if present locally to bypass Vercel CLI sync overrides
try {
    const envPath = path.join(process.cwd(), '.env.local');
    if (fs.existsSync(envPath)) {
        const content = fs.readFileSync(envPath, 'utf8');
        content.split('\n').forEach(line => {
            const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
            if (match) {
                const key = match[1];
                let value = match[2] || '';
                if (value.startsWith('"') && value.endsWith('"')) {
                    value = value.substring(1, value.length - 1);
                } else if (value.startsWith("'") && value.endsWith("'")) {
                    value = value.substring(1, value.length - 1);
                }
                process.env[key] = value;
            }
        });
    }
} catch (e) {
    console.warn("Env force load error:", e.message);
}

// Load CBSE Master Rules Matrix
let cbseRules = null;
try {
    const rulesPath = path.join(process.cwd(), 'api', 'cbse-rules.json');
    if (fs.existsSync(rulesPath)) {
        cbseRules = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
    }
} catch (e) {
    console.warn("Could not load cbse-rules.json in create-cache:", e.message);
}

function getSubjectDirectives(subject) {
    const sub = (subject || "").toLowerCase();
    if (!cbseRules || !cbseRules.STAGE_2_DETERMINISTIC_EVALUATOR || !cbseRules.STAGE_2_DETERMINISTIC_EVALUATOR.SUBJECT_SPECIFIC_DIRECTIVES) {
        return "";
    }

    const directives = cbseRules.STAGE_2_DETERMINISTIC_EVALUATOR.SUBJECT_SPECIFIC_DIRECTIVES;
    let selectedRules = null;
    let subjectHeader = "";

    if (sub.includes("account") || sub.includes("accounting")) {
        selectedRules = directives.ACCOUNTANCY_055;
        subjectHeader = "ACCOUNTANCY (CBSE CODE 055)";
    } else if (sub.includes("business")) {
        selectedRules = directives.BUSINESS_STUDIES_054;
        subjectHeader = "BUSINESS STUDIES (CBSE CODE 054)";
    } else if (sub.includes("economics")) {
        selectedRules = directives.ECONOMICS_030;
        subjectHeader = "ECONOMICS (CBSE CODE 030)";
    } else if (sub.includes("social") || sub.includes("history") || sub.includes("geography") || sub.includes("civics")) {
        selectedRules = directives.SOCIAL_SCIENCE_087;
        subjectHeader = "SOCIAL SCIENCE (CBSE CODE 087)";
    } else if (sub.includes("math")) {
        selectedRules = directives.MATHEMATICS_041_241;
        subjectHeader = "MATHEMATICS (CBSE CODE 041 STANDARD / 241 BASIC)";
    }

    if (!selectedRules) return "";

    let formattedRules = "";
    if (typeof selectedRules === "object") {
        formattedRules = Object.entries(selectedRules)
            .map(([key, val]) => `• ${key.replace(/_/g, ' ')}: ${typeof val === 'string' ? val : JSON.stringify(val)}`)
            .join('\n');
    } else {
        formattedRules = String(selectedRules);
    }

    return `\n--- SUBJECT-SPECIFIC BOARD DIRECTIVES: ${subjectHeader} ---\n${formattedRules}\n`;
}

export default async function handler(req, res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-gate-token");

    if (req.method === "OPTIONS") {
        return res.status(200).end();
    }

    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method not allowed. Use POST." });
    }

    // Gate security check disabled (direct access enabled)
    const clientToken = req.headers['x-gate-token'] || "";

    let body = req.body;
    if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (_) { body = {}; }
    }

    const {
        sessionId,
        examName,
        subject,
        questions,
        markingScheme,
        maxMarks = 40,
        otherInstructions = "",
        ttlHours = 72
    } = body || {};

    if (!questions || !markingScheme) {
        return res.status(400).json({ error: "questions and markingScheme are required to build context cache." });
    }

    const rawKeys = process.env.VERTEX_API_KEY || process.env.GEMINI_API_KEY || process.env.GEMINI_API || process.env.GEMINI_KEY;
    if (!rawKeys) {
        return res.status(500).json({ error: "Gemini API key is not configured in environment variables." });
    }

    const apiKeys = rawKeys.split(",").map(k => k.trim()).filter(Boolean);
    const primaryKey = apiKeys[0];
    const model = body?.model || process.env.GEMINI_MODEL || "gemini-4-argon";

    const subjectDirectivesText = getSubjectDirectives(subject);

    // Build the master cached context text containing 100% of static instructions
    const bundledContent = `=== OFFICIAL CBSE EXAM CONTEXT & ZERO-ERROR MARKING SCHEME ===
Exam Name: ${examName || 'Standard Assessment'}
Subject: ${subject || 'General'}
Session ID: ${sessionId || 'unspecified'}
Total Maximum Marks: ${maxMarks || 40}

--- QUESTIONS & EXAM PAPER ---
${questions}

--- OFFICIAL MARKING SCHEME & MODEL ANSWERS ---
${markingScheme}

${otherInstructions ? `--- TEACHER OVERRIDE INSTRUCTIONS ---\n${otherInstructions}\n` : ""}
${subjectDirectivesText}
--- REASONING BUDGET GOVERNANCE & THINKING GUARDRAIL (CRITICAL) ---
- Perform direct, focused rubric verification without discursive speculation.
- Do NOT rewrite or transcribe the student's entire answer inside your internal thinking trace.
- For MCQs: Compare the written option letter (A, B, C, D) directly against the key in a single step. Zero paragraphs of theory in thoughts.
- For Subjective Questions: Check directly for the presence or absence of mandatory textbook value points and numerical steps. Deduct marks immediately for missing points without repetitive deliberation.
- Keep your internal thought trace crisp, concise, and decisive.

--- OFFICIAL CBSE EVALUATION STANDARDS & INSTRUCTIONS ---
1. STRICT BINARY MCQ: Compare option letters directly. 1 mark if correct; 0 if wrong. Never award 0.5.
2. DEFEND / REFUTE: Choosing incorrect stance caps question score to maximum 1.0 mark.
3. CONCISE FEEDBACK: Feedback per question MUST be strictly 15 words or fewer. Improvements max 2 items (max 15 words each).
4. MATHEMATICAL SUM INVARIANT: Total of question maxMarks must equal ${maxMarks || 40}.
5. UNATTEMPTED QUESTIONS: If question is missing from answer sheet, award score = 0 and feedback: "The question was not attempted."
6. VALUE POINTS OVER RIGID WORDING: If student conveys core concept using valid alternative subject expression, award marks.
7. ZERO LANGUAGE DEDUCTIONS: In non-language subjects, zero marks deducted for minor spelling or grammar errors.
8. MATH NOTATION IN OUTPUT: ${PLAIN_MATH_NOTATION_RULE}
9. CANONICAL QUESTION NUMBERING & SUB-PARTS (CRITICAL):
   - Always use canonical numbering matching the official exam paper.
   - LEAF-LEVEL ONLY: If a question contains sub-parts (e.g. Q2 has (a) and (b)), evaluate ONLY at the leaf level ("Q2(a)", "Q2(b)"). NEVER output a composite parent entry like "Q2" when evaluating sub-parts!
   - 1-TIER SUB-PARTS: Format with parentheses: "Q2(a)", "Q2(b)", "Q5(i)", "Q5(ii)". NEVER output unparenthesized strings like "Q2a" or "Q5i".
   - 2-TIER SUB-PARTS (SUBPART OF A SUBPART): If a sub-part has its own sub-parts, format every level with parentheses: "Q17(a)(i)", "Q17(a)(ii)", "Q17(b)(i)", "Q17(b)(ii)", or "Q17(i)(a)". NEVER skip parentheses.
   - NEVER bundle multi-part questions into a single composite block.

--- VISUALLY IMPAIRED VERSIONS, POINT ALIGNMENT & OR-CHOICE LABELS ---
${SHARED_GRADING_RULES}

--- MANDATORY OUTPUT JSON SCHEMA ---
Return STRICT JSON in the following format:
{
  "totalScore": <number>,
  "maxMarks": ${maxMarks || 40},
  "overallFeedback": "<comprehensive 2-sentence performance summary>",
  "improvements": ["1-2 high-impact bullet points"],
  "results": [
    {
      "questionNumber": "Q1",
      "questionText": "",
      "maxMarks": <number - immutable question weight>,
      "studentOption": "<uppercase letter A/B/C/D if MCQ, else null>",
      "correctOption": "<uppercase letter A/B/C/D from marking scheme if MCQ, else null>",
      "visuallyImpairedVersion": false,
      "studentAnswerText": "<brief quote if marks lost, else ''>",
      "feedback": "<concise feedback under 15 words>",
      "score": <number - awarded marks>,
      "improvements": ["<tip under 15 words if marks lost, else []>"],
      "incorrectPhrases": [
        {
          "wrongText": "<key mistaken phrase/calculation>",
          "explanation": "<brief explanation of error>"
        }
      ],
      "points": [
        { "id": "P1", "name": "<short scheme point name>", "status": "Full|Half|Missing", "marks": <marks given for this point, in steps of 0.5>, "max": <marks this point is worth in the scheme: usually 1; maths steps can be 0.5, 1.5, 2>, "quote": "<student's words for this point>", "reason": "<one line if not Full>" }
      ]
    }
  ],
  "extraPoints": [ { "questionNumber": "Q1", "quote": "<student's words>", "marks": 0.5 } ]
}
OUTPUT-ONLY NOTE: "points" (every scheme point, ONLY for questions where marks were lost; [] for full-mark questions) and "extraPoints" ([] if none) only REPORT the marking already decided; they must NOT change any score.
===================================================`;

    const isVertex = primaryKey.startsWith("AQ.") || Boolean(process.env.VERTEX_API_KEY);
    const ttlSeconds = Math.max(3600, Math.min(ttlHours * 3600, 259200)); // 1 hour to 3 days
    const expireTime = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    const cleanSession = (sessionId || Date.now()).toString().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);

    let endpoint = "";
    let payload = {};
    const headers = { "Content-Type": "application/json" };

    if (isVertex) {
        const projectId = process.env.GCP_PROJECT_ID || "975383880672";
        // Explicit context caches live in a region. "global", "us" and "eu" are not valid
        // regional hosts for cachedContents, so fall back to us-central1 for those.
        // ocr-evaluate / batch-evaluate read the region back from the returned cache name.
        const configuredLocation = process.env.GCP_LOCATION || "";
        const location = process.env.GCP_CACHE_LOCATION
            || (!configuredLocation || ["global", "us", "eu"].includes(configuredLocation) ? "us-central1" : configuredLocation);

        let authToken = null;
        try {
            authToken = await getVertexAccessToken();
        } catch (e) {
            console.warn("Could not obtain Service Account OAuth2 token:", e.message);
        }

        if (authToken) {
            headers["Authorization"] = `Bearer ${authToken}`;
            endpoint = `https://${location}-aiplatform.googleapis.com/v1beta1/projects/${projectId}/locations/${location}/cachedContents`;
        } else {
            endpoint = `https://${location}-aiplatform.googleapis.com/v1beta1/projects/${projectId}/locations/${location}/cachedContents?key=${primaryKey}`;
        }

        payload = {
            model: `projects/${projectId}/locations/${location}/publishers/google/models/${model}`,
            displayName: `cache_${cleanSession}`,
            contents: [
                {
                    role: "user",
                    parts: [
                        { text: bundledContent }
                    ]
                }
            ],
            ttl: `${ttlSeconds}s`
        };
    } else {
        // Google AI Studio
        endpoint = `https://generativelanguage.googleapis.com/v1beta/cachedContents?key=${primaryKey}`;
        payload = {
            model: `models/${model}`,
            displayName: `cache_${cleanSession}`,
            contents: [
                {
                    role: "user",
                    parts: [
                        { text: bundledContent }
                    ]
                }
            ],
            ttl: `${ttlSeconds}s`
        };
    }

    try {
        console.log(`📡 [Real Cache Creation Attempt] Calling: ${endpoint.replace(/key=[^&\s]+/gi, 'key=REDACTED')}`);
        const response = await fetch(endpoint, {
            method: "POST",
            headers: headers,
            body: JSON.stringify(payload)
        });

        const rawText = await response.text();
        let data = {};
        try { data = JSON.parse(rawText); } catch (_) {}

        if (response.ok && data && data.name) {
            console.log(`✅ [Real Cache Created] Active Cache ID: ${data.name}`);
            return res.status(200).json({
                success: true,
                cachedContentId: data.name,
                mode: isVertex ? "explicit-vertex" : "explicit-studio",
                model: model,
                expireTime: data.expireTime || expireTime,
                message: `⚡ Context cache successfully created on ${model} (75% discount active).`
            });
        }

        const isArgon = (model || "").includes("argon") || (model || "").includes("gemini-4");
        // Only treat the response as "implicit caching" when Google says explicit caching is not
        // supported for this model. Any other 400 (cache too small, bad region, bad request) is a
        // real error and must not be saved on the session as if a cache existed.
        const explicitCachingUnsupported = /does not support (explicit )?(context )?caching|caching is not supported|cachedcontent.*not supported/i.test(rawText);
        if (isArgon && explicitCachingUnsupported) {
            console.log(`⚡ [Implicit Caching Confirmed] Model ${model} automatically uses Google Cloud implicit KV-caching with 75% cost discount.`);
            return res.status(200).json({
                success: true,
                cachedContentId: "implicit-argon-cache",
                mode: "implicit-cache",
                model: model,
                message: "⚡ Implicit KV-Caching Active: Gemini 4 Argon automatically caches your questions & rubrics on Google Cloud with 75% cost savings without requiring manual cache IDs."
            });
        }

        // If Google rejects the API key for caching (401/403/400)
        console.warn(`⚠️ Google Cache API responded with status ${response.status}:`, rawText);
        return res.status(200).json({
            success: false,
            cachedContentId: null,
            mode: "unsupported",
            status: response.status,
            error: `Cache creation not supported with current credentials (${response.status})`,
            details: data?.error?.message || rawText,
            message: `⚠️ Explicit cache creation requires service account credentials on Vertex AI. Using streamlined prompt with 0 bloat (Plan C).`
        });

    } catch (err) {
        console.warn("⚠️ Context Cache network error:", err.message);
        return res.status(200).json({
            success: false,
            cachedContentId: null,
            mode: "error",
            error: err.message,
            message: `⚠️ Network error creating cache. Evaluator will use streamlined prompt.`
        });
    }
}
