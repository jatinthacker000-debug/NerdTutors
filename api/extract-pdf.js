import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
    handleCors,
    validateInvocation,
    verifyAuth,
    sendError
} from './_security.js';
import { getVertexAccessToken } from './vertex-auth.js';
import { vertexHostForLocation } from './_model-json.js';

const GATE_SECRET = process.env.GATE_SECRET || 'nt_gate_hmac_secret_2026_super_secure';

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
    console.warn("Env force load error in extract-pdf:", e.message);
}

const DEFAULT_CREDENTIALS = [
    { username: 'nerd_tutor_alpha', password: 'nt_pass_alpha2026' },
    { username: 'nerd_tutor_beta', password: 'nt_pass_beta2026' },
    { username: 'nerd_tutor_gamma', password: 'nt_pass_gamma2026' },
    { username: 'nerd_tutor_delta', password: 'nt_pass_delta2026' },
    { username: 'nerd_tutor_epsilon', password: 'nt_pass_epsilon2026' }
];

function getCredentials() {
    if (process.env.GATE_CREDENTIALS) {
        try {
            return process.env.GATE_CREDENTIALS.split(',').map(pair => {
                const parts = pair.split(':');
                return {
                    username: parts[0]?.trim(),
                    password: parts[1]?.trim()
                };
            }).filter(c => c.username && c.password);
        } catch (e) {
            console.error("Failed to parse GATE_CREDENTIALS in extract-pdf:", e);
        }
    }
    return DEFAULT_CREDENTIALS;
}

export default async function handler(req, res) {
    if (handleCors(req, res)) return;
    if (validateInvocation(req, res)) return;

    if (req.method !== "POST" && req.method !== "GET") {
        return sendError(res, 405, "Method not allowed. Use GET or POST.");
    }

    // ===== Parse Body =====
    let body = req.body || {};
    if (typeof body === "string") {
        try {
            body = JSON.parse(body);
        } catch (e) {
            return sendError(res, 400, "Invalid JSON body");
        }
    }

    // ===== Fast Diagnostic Self-Test Mode =====
    if (body.action === 'self-test' || body.mode === 'test') {
        const rawKeys = process.env.GEMINI_API_KEY || process.env.GEMINI_API || process.env.GEMINI_KEY;
        const hasKeys = Boolean(rawKeys && rawKeys.trim().length > 0);
        return res.status(200).json({
            success: true,
            status: "online",
            message: "PDF Extraction AI Engine is operational",
            geminiConfigured: hasKeys,
            timestamp: new Date().toISOString()
        });
    }

    // Require authentication for PDF extraction
    const authResult = await verifyAuth(req);
    if (!authResult.authenticated) {
        return sendError(res, 401, "Unauthorized: Authentication required to extract PDF documents.");
    }


    // ===== Extract API Keys =====
    let apiKeys = [];
    const rawKeys = process.env.VERTEX_API_KEY || process.env.GEMINI_API_KEY || process.env.GEMINI_API || process.env.GEMINI_KEY;
    if (rawKeys) {
        apiKeys = apiKeys.concat(rawKeys.split(",").map(k => k.trim()).filter(Boolean));
    }
    const secondaryKeys = [
        process.env.GEMINI_API_KEY_2,
        process.env.GEMINI_API_KEY_3,
        process.env.GEMINI_API_KEY_4
    ];
    secondaryKeys.forEach(k => {
        if (k) apiKeys.push(k.trim());
    });

    if (apiKeys.length === 0) {
        return res.status(500).json({ error: "Gemini API key missing in environment variables" });
    }

    const {
        pdfBase64,
        pageImages,      // optional: JPEG page images (base64) for one group of pages
        pageRange,       // optional: { from, to, total } for that group
        extractType = 'questions', // 'questions' or 'markingScheme'
        examName = '',
        examSet = '',
        subject = ''
    } = body;

    const stripPrefix = (b64) => (String(b64 || '').includes('base64,') ? String(b64).split('base64,')[1] : String(b64 || ''));
    const usingPageImages = Array.isArray(pageImages) && pageImages.length > 0;
    if (!pdfBase64 && !usingPageImages) {
        return res.status(400).json({ error: "Missing pdfBase64 or pageImages in payload." });
    }
    if (usingPageImages && pageImages.length > 6) {
        return res.status(400).json({ error: "Send at most 6 page images per request." });
    }

    // Clean base64 string if it contains data URI prefix
    const cleanBase64 = usingPageImages ? pageImages.map(stripPrefix).join('') : stripPrefix(pdfBase64);
    const fileParts = usingPageImages
        ? pageImages.map(img => ({ inlineData: { mimeType: "image/jpeg", data: stripPrefix(img) } }))
        : [{ inlineData: { mimeType: "application/pdf", data: cleanBase64 } }];
    const from = Number(pageRange?.from) || 1;
    const to = Number(pageRange?.to) || from;
    const total = Number(pageRange?.total) || to;
    const partNote = usingPageImages
        ? `\n\nPAGE GROUP: The attached images are pages ${from} to ${to} of a ${total}-page document, in order. Transcribe ONLY these pages; other pages are transcribed separately and the results are joined. If the first lines on page ${from} continue a question from an earlier page, write them first, without a question number. If the last question continues on a later page, stop where page ${to} ends. Do not add any note that the text is partial.`
        : '';

    console.log(`📑 [Extract-PDF API] Processing PDF extraction: type=${extractType}, set=${examSet || 'standard'}, length=${cleanBase64.length} bytes`);

    // Build the specialized prompt based on extraction target
    let systemInstruction = "";
    if (extractType === 'markingScheme') {
        systemInstruction = `You are an expert academic board examiner extracting a formal Marking Scheme / Answer Key from an exam document PDF.
The input PDF may be digital, scanned, or photographed.

YOUR OBJECTIVE:
Extract the full answer key / marking scheme guidelines cleanly, question-by-question.

RULES:
1. Maintain exact Question Numbering: Format each question with a bold header, e.g.:
   Q1. [Correct Option Letter & Text]
   Q2. ...
2. For MCQs: Explicitly specify the correct option letter (A, B, C, or D) followed by the text of the option and mark awarded (e.g. "Q1. Option (B) - Shift to the right. [1 Mark]").
3. For Subjective / Long Answer Questions:
   - Extract the point-wise model answer.
   - Extract the specific mark distribution rubric (e.g., "1 Mark for Definition + 2 Marks for Diagram + 1 Mark for Explanation = 4 Marks Total").
4. If there are distinct sections (Section A, Section B, etc.), include section headers clearly.
5. If there are Case Studies or sub-questions (e.g., Q34.1, Q34.2), retain their hierarchical numbering.
6. Keep the marks written beside each step or group of steps exactly where they are (e.g. "... = 22338 [½ mark]"), so step-wise marking is not lost.
7. FIGURES AND DIAGRAMS: If the scheme contains a figure, graph or table drawn as a picture, describe it in one line starting "[Figure: ...]" with every label, length, angle and value it shows.
8. Maths notation: write maths in plain Unicode text (√, ², ³, ×, ÷, π, θ, ∠, △, ≠, ≤, ≥, fractions as a/b). Never use LaTeX or $ signs.
9. Do NOT add unnecessary conversational preamble. Return only the cleanly formatted, structured marking scheme markdown text.`;
    } else {
        // 'questions' extraction
        systemInstruction = `You are an expert academic board examiner extracting an Examination Question Paper from a PDF document.
The input PDF may be a digital board exam paper or a scanned paper with multiple columns, tables, or complex formatting.

YOUR OBJECTIVE:
Extract every exam question cleanly and accurately into standardized academic text.

RULES:
1. Fix Multi-Column Layouts: If the PDF has 2 or more columns, read down the column hierarchy correctly. Do NOT merge separate questions from different columns into one sentence.
2. Maintain Exact Question Numbers:
   Format each question as:
   Q1. [Question text...] [Marks]
   Q2. [Question text...] [Marks]
3. Section Headers: Extract and clearly preserve all section titles and instructions (e.g. "### SECTION A: 20 Multiple Choice Questions (1 Mark each)").
4. MCQ Formatting: Ensure all multiple-choice options (A, B, C, D) are neatly listed on separate lines below the question statement:
   Q3. Which of the following is not a function of the Central Bank? [1 Mark]
   (A) Currency issuance
   (B) Accepting deposits from the general public
   (C) Banker to the government
   (D) Lender of last resort
5. Case Studies / Data Tables:
   - If a question refers to a passage, extract the passage header clearly.
   - For sub-questions, use numbering like Q34.1, Q34.2, Q34.3.
   - If tables exist, format them as clean Markdown tables.
6. Marks Allocation: Always extract the marks weight for each question (e.g., [1 Mark], [3 Marks], [5 Marks], [6 Marks]).
7. Do NOT omit any question. Extract all questions from the first to the last page.
8. FIGURES, DIAGRAMS AND GRAPHS (CRITICAL): The paper is read later as text only, so every figure must be turned into words. Directly below the question that uses a figure, add one line starting "[Figure: ...]" that states everything printed in it: the shape and its vertex labels, every length, angle and other value with its unit, which points lie on which lines or circles, right-angle marks, tangents, parallel marks, axes, scales and plotted points. Example: "[Figure: Right triangle ABC, right angle at C; AB = 25 cm, AC = 24 cm, BC = 7 cm; a circle with centre O touches AB at F, AC at E and BC at D; radius r.]" Never write "see figure" without the description.
9. Maths notation: write maths in plain Unicode text (√, ², ³, ×, ÷, π, θ, ∠, △, ≠, ≤, ≥, fractions as a/b). Never use LaTeX or $ signs.
10. Do NOT add conversational pleasantries. Return only the complete, structured question paper text.`;
    }

    const requestPayload = {
        contents: [
            {
                role: "user",
                parts: [
                    ...fileParts,
                    {
                        text: `${systemInstruction}\n\nExam Information:\nExam Name: ${examName || 'Unspecified'}\nExam Set: ${examSet || 'Standard'}\nSubject: ${subject || 'General'}${partNote}\n\nPlease extract and structure the content of the attached ${usingPageImages ? 'pages' : 'PDF document'} now.`
                    }
                ]
            }
        ],
        generationConfig: {
            temperature: 0.1,
            mediaResolution: "MEDIA_RESOLUTION_HIGH",
            thinkingConfig: {
                thinkingBudget: Number(process.env.THINKING_BUDGET || 512)
            }
        }
    };

    // Same model choice, region and sign-in as the grader (api/ocr-evaluate.js), which works in production.
    const PRIMARY_MODEL = process.env.GEMINI_MODEL && process.env.GEMINI_MODEL !== "gemini-3.8-flash" ? process.env.GEMINI_MODEL : "gemini-4-argon";
    const BACKUP_MODEL = process.env.GEMINI_BACKUP_MODEL || (PRIMARY_MODEL !== "gemini-3.8-flash" ? "gemini-3.8-flash" : "gemini-2.5-flash");
    const projectId = process.env.GCP_PROJECT_ID || "975383880672";
    const location = process.env.GCP_LOCATION || "global";
    const host = vertexHostForLocation(location);
    let authToken = null;
    try { authToken = await getVertexAccessToken(); } catch (_) { }

    // Reading a paper is transcription, not reasoning: keep thinking low.
    // The function limit is 60 s; long papers are sent in page groups by the browser.
    const TIME_BUDGET_MS = Number(process.env.EXTRACT_TIME_BUDGET_MS || 56000);
    function configFor(modelName) {
        const cfg = { temperature: 0.1, mediaResolution: "MEDIA_RESOLUTION_MEDIUM" };
        if (modelName.includes("argon") || modelName.includes("gemini-4")) {
            cfg.thinkingConfig = { thinkingLevel: "low" };
        } else {
            cfg.thinkingConfig = { thinkingBudget: 256 };
        }
        return cfg;
    }

    const attempts = [];
    [PRIMARY_MODEL, BACKUP_MODEL].forEach(m => {
        // Like the grader: with a service-account token, use only the token (the API keys
        // can be blocked for Vertex); without one, fall back to the API keys.
        if (authToken) attempts.push({ model: m, apiKey: null });
        else apiKeys.forEach(k => attempts.push({ model: m, apiKey: k }));
    });
    const startedAt = Date.now();
    let lastError = null;
    const attemptErrors = [];

    for (let attempt = 0; attempt < attempts.length; attempt++) {
        const { model: MODEL_NAME, apiKey } = attempts[attempt];
        const leftMs = TIME_BUDGET_MS - (Date.now() - startedAt);
        if (leftMs < 10000) break;
        // Keep 20 s for the backup model when the primary model is being tried.
        const remainingMs = MODEL_NAME === PRIMARY_MODEL && leftMs > 40000 ? leftMs - 20000 : leftMs;
        requestPayload.generationConfig = configFor(MODEL_NAME);
        const isVertex = !apiKey || apiKey.startsWith("AQ.") || Boolean(process.env.VERTEX_API_KEY);
        const vertexUrl = `https://${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models/${MODEL_NAME}:generateContent`;
        const apiUrl = !apiKey
            ? vertexUrl
            : isVertex
                ? `${vertexUrl}?key=${apiKey}`
                : `https://generativelanguage.googleapis.com/v1beta/models/${MODEL_NAME}:generateContent?key=${apiKey}`;
        const fetchHeaders = { "Content-Type": "application/json" };
        if (!apiKey) fetchHeaders["Authorization"] = `Bearer ${authToken}`;

        try {
            console.log(`📡 [Extract-PDF] Calling ${MODEL_NAME} (${isVertex ? 'Vertex AI' : 'Gemini'}) attempt ${attempt + 1}/${attempts.length}...`);
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), remainingMs);

            const response = await fetch(apiUrl, {
                method: "POST",
                headers: fetchHeaders,
                body: JSON.stringify(requestPayload),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (!response.ok) {
                const errText = await response.text();
                const sanitizedErr = errText.replace(/key=[^&\s]+/gi, 'key=REDACTED');
                console.warn(`⚠️ [Extract-PDF] ${MODEL_NAME} attempt ${attempt + 1} failed (${response.status}):`, sanitizedErr.substring(0, 150));
                let shortMsg = sanitizedErr;
                try { shortMsg = JSON.parse(sanitizedErr)?.error?.message || sanitizedErr; } catch (_) { }
                lastError = new Error(`${MODEL_NAME} ${authToken && !apiKey ? '(token)' : '(API key)'} error ${response.status}: ${String(shortMsg).substring(0, 200)}`);
                attemptErrors.push(lastError.message);
                continue;
            }

            const data = await response.json();
            const extractedText = (data?.candidates?.[0]?.content?.parts || [])
                .filter(p => p && typeof p.text === "string" && !p.thought)
                .map(p => p.text)
                .join("");

            if (!extractedText || extractedText.trim().length === 0) {
                throw new Error(`${MODEL_NAME} returned no text (finishReason: ${data?.candidates?.[0]?.finishReason || "none"}).`);
            }

            // Programmatic Quality Analysis of Extracted Content
            const detectedQuestions = extractedText.match(/(?:Q(?:uestion)?\.?\s*(\d+)|\b(\d+)\.\s+|Section\s+[A-E])/gim) || [];
            const detectedSections = (extractedText.match(/Section\s+[A-E]/gi) || []).filter((v, i, a) => a.indexOf(v) === i);
            const questionCount = (extractedText.match(/(?:^|\n)\s*(?:Q\.?\s*(\d+)|\b(\d+)\.)/gim) || []).length;
            const charCount = extractedText.length;

            let quality = "High";
            if (questionCount === 0 || charCount < 150) {
                quality = "Low";
            } else if (questionCount < 5) {
                quality = "Medium";
            }

            console.log(`✅ [Extract-PDF] Success! Questions: ~${questionCount}, Chars: ${charCount}, Quality: ${quality}`);

            return res.status(200).json({
                success: true,
                extractedText: extractedText.trim(),
                questionCount: questionCount || detectedQuestions.length,
                detectedSections: detectedSections,
                characterCount: charCount,
                quality: quality,
                modelUsed: MODEL_NAME,
                extractType: extractType,
                examSet: examSet
            });

        } catch (err) {
            const sanitizedCatch = err.name === 'AbortError' ? `${MODEL_NAME} took too long and was stopped` : err.message ? err.message.replace(/key=[^&\s]+/gi, 'key=REDACTED') : 'Unknown error';
            console.error(`❌ [Extract-PDF] Attempt ${attempt + 1} threw error:`, sanitizedCatch);
            lastError = new Error(`${MODEL_NAME} ${!apiKey ? '(token)' : '(API key)'}: ${sanitizedCatch}`);
            attemptErrors.push(lastError.message);
        }
    }

    const safeDetails = (attemptErrors.length ? attemptErrors.join(" | ") : (lastError?.message || (authToken ? "Ran out of time before the AI answered" : "No Vertex service-account token and no API key could be used")))
        .replace(/key=[a-zA-Z0-9_\-\.]+/gi, 'key=[REDACTED]')
        .replace(/AQ\.[a-zA-Z0-9_\-]+/gi, '[REDACTED_API_KEY]')
        .replace(/AIza[a-zA-Z0-9_\-]+/gi, '[REDACTED_API_KEY]');

    return sendError(res, 500, "AI Vision could not read the PDF", safeDetails);
}

