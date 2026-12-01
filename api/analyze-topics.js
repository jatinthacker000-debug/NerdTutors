import { getVertexAccessToken, getVertexCredentialsInfo } from './vertex-auth.js';
import {
    handleCors,
    validateInvocation,
    verifyAuth,
    sendError
} from './_security.js';

export default async function handler(req, res) {
    if (handleCors(req, res)) return;
    if (validateInvocation(req, res)) return;

    if (req.method !== "POST") {
        return sendError(res, 405, "Method not allowed. Use POST.");
    }

    // Require authentication
    const authResult = await verifyAuth(req);
    if (!authResult.authenticated) {
        return sendError(res, 401, "Unauthorized: Authentication required to analyze topics.");
    }

    let body = req.body;
    if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (_) { body = {}; }
    }

    const {
        sessionId = "",
        questions = "",
        markingScheme = "",
        subject = "General",
        classLevel = "Class 12th"
    } = body;

    if (!questions && !markingScheme) {
        return sendError(res, 400, "questions or markingScheme text is required for topic analysis.");
    }

    // Auth & Endpoint setup
    let authToken = null;
    const credsInfo = getVertexCredentialsInfo();
    try {
        authToken = await getVertexAccessToken();
    } catch (_) { }

    const rawKeys = process.env.VERTEX_API_KEY || process.env.GEMINI_API_KEY || process.env.GEMINI_API || process.env.GEMINI_KEY || "";
    const apiKey = rawKeys ? rawKeys.split(",")[0].trim() : "";

    if (!authToken && !apiKey) {
        return res.status(500).json({ error: "Missing Google Cloud Vertex AI or Gemini credentials." });
    }

    const projectId = credsInfo.projectId || process.env.GCP_PROJECT_ID || "nerd-tutors-001";
    const location = process.env.GCP_LOCATION || "global";
    const host = location === "global"
        ? "aiplatform.googleapis.com"
        : (location === "us" ? "aiplatform.us.rep.googleapis.com" : `${location}-aiplatform.googleapis.com`);

    const promptText = `You are a master CBSE Curriculum Coordinator and Exam Analyst.
Analyze the following CBSE exam question paper and marking scheme for Subject: ${subject} (${classLevel}).

--- EXAM QUESTIONS ---
${questions}

--- OFFICIAL MARKING SCHEME ---
${markingScheme}

YOUR TASK:
For EVERY individual question and leaf-level sub-part (e.g. Q1, Q2(a), Q2(b), Q5(i), Q5(ii), Q10, Q11, Q12...):
1. CRITICAL COMPLETENESS: You MUST include EVERY question present in the paper from the first to the very last (e.g. Q1, Q2, Q3, Q4, Q5, Q6, Q7, Q8, Q9, Q10, Q11, Q12...). DO NOT OMIT Question 10 or ANY question under any circumstances!
2. CANONICAL LEAF-LEVEL NUMBERING: Use canonical numbering matching the paper (e.g. "Q1", "Q2(a)", "Q2(b)", "Q10"). Never output composite parent questions like "Q2" if sub-parts (a) and (b) exist!
3. STRICT NCERT CURRICULUM MAPPING:
   - "chapter": The exact NCERT textbook chapter name. NEVER output broad subject names like "Economics", "Business Studies", or "General". Provide the actual chapter title (e.g. "Marketing", "Principles of Management", "Financial Markets", "Money and Banking", "Government Budget and the Economy", "Accounting for Partnership").
   - "topic": The specific NCERT sub-section / sub-heading INSIDE the chapter that the question tests (e.g. "Taylor's Scientific Principles", "Difference between Marketing and Selling", "Expenditure Method of GDP", "Silk Routes Link the World", "Food Travels: Spaghetti and Potatoes", "Conquest, Disease and Trade").
     * "topic" must be NARROWER than the chapter. Never repeat the chapter name or a broad section heading that covers most of the paper (e.g. do NOT give every question "The Pre-modern World").
     * Short chapters and single-chapter tests still have several sub-sections: questions about different content MUST get different topics. Only questions testing the same sub-section share a topic.
     * If the marking scheme already maps questions to topics (e.g. "Topic: ..." lines or a question-to-topic list), use exactly those topic names.
   - "subtopic": Specific nuance or concept tested (e.g. "Mental Revolution", "Place Mix", "Net Factor Income from Abroad", "Spread of smallpox in America").
   - "type": "MCQ" | "Numerical" | "Case Study" | "Theory" | "Assertion-Reason"
   - "cognitiveSkill": "Remembering" | "Understanding" | "Applying" | "Analysing" | "Evaluating"

Return STRICT JSON ONLY in this format:
{
  "subject": "${subject}",
  "classLevel": "${classLevel}",
  "totalQuestions": <number>,
  "chaptersCovered": ["<chapter 1>", "<chapter 2>"],
  "topicMap": {
    "Q1": {
      "chapter": "<Exact NCERT Chapter>",
      "topic": "<Core Topic>",
      "subtopic": "<Specific Concept>",
      "type": "MCQ",
      "cognitiveSkill": "Understanding"
    }
  },
  "curriculumSummary": "<Concise 2-sentence summary of the syllabus scope tested in this paper>"
}`;

    const isVertex = Boolean(authToken);
    let targetUrl = "";
    const headers = { "Content-Type": "application/json" };

    if (isVertex) {
        headers["Authorization"] = `Bearer ${authToken}`;
        targetUrl = `https://${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models/gemini-3.8-flash:generateContent`;
    } else {
        targetUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`;
    }

    const payload = {
        contents: [
            {
                role: "user",
                parts: [{ text: promptText }]
            }
        ],
        generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.0,
            seed: 42
        }
    };

    try {
        let response = await fetch(targetUrl, {
            method: "POST",
            headers: headers,
            body: JSON.stringify(payload)
        });

        // Failover if primary encounters error
        if (!response.ok && isVertex) {
            console.warn(`Gemini 3.8 Flash topic analysis status ${response.status}. Failing over to gemini-4-argon...`);
            const fallbackUrl = `https://${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models/gemini-4-argon:generateContent`;
            response = await fetch(fallbackUrl, {
                method: "POST",
                headers: headers,
                body: JSON.stringify(payload)
            });
        }

        if (!response.ok) {
            const errTxt = await response.text();
            return sendError(res, response.status, "Model call failed", errTxt);
        }

        const data = await response.json();
        const rawContent = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";

        let parsed = {};
        try {
            parsed = JSON.parse(rawContent.trim().replace(/^```json/i, '').replace(/```$/i, '').trim());
        } catch (e) {
            return sendError(res, 500, "Failed to parse topic analysis model JSON.", rawContent);
        }

        // Canonical Key Normalization for topicMap
        if (parsed.topicMap && typeof parsed.topicMap === 'object') {
            const canonicalMap = {};
            for (const [rawK, v] of Object.entries(parsed.topicMap)) {
                const cleanK = String(rawK).trim();
                canonicalMap[cleanK] = v;

                const matchQ = cleanK.match(/^(?:question|q)?\s*\.?\s*(\d+)(\s*\(?[a-z0-9ivxlcdm]+\)?.*)?$/i);
                if (matchQ) {
                    const num = matchQ[1];
                    const sub = matchQ[2] ? matchQ[2].trim() : '';
                    const normK = `Q${num}${sub}`;
                    canonicalMap[normK] = v;
                    canonicalMap[`Q${num}`] = canonicalMap[`Q${num}`] || v;
                    canonicalMap[num] = canonicalMap[num] || v;
                }
            }
            parsed.topicMap = canonicalMap;

            // Safety net (no extra model call): if the model still put (almost) every question under
            // one broad heading but gave specific subtopics, promote the subtopic to topic.
            const leafQs = new Map();
            for (const [k, v] of Object.entries(canonicalMap)) {
                const m = String(k).match(/^Q(\d+)/i);
                if (m && v && typeof v === 'object' && !leafQs.has(m[1])) leafQs.set(m[1], v);
            }
            const vals = Array.from(leafQs.values());
            const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            const topicSet = new Set(vals.map(v => norm(v.topic)).filter(Boolean));
            const subSet = new Set(vals.map(v => norm(v.subtopic)).filter(Boolean));
            if (vals.length >= 4 && subSet.size > topicSet.size && topicSet.size <= Math.max(1, Math.ceil(vals.length / 5))) {
                const seen = new Set();
                for (const v of Object.values(canonicalMap)) {
                    if (!v || typeof v !== 'object' || seen.has(v) || !v.subtopic) continue;
                    seen.add(v);
                    v.section = v.topic;
                    v.topic = v.subtopic;
                }
            }
        }

        return res.status(200).json({
            success: true,
            sessionId,
            analysis: parsed
        });
    } catch (err) {
        console.error("Topic analysis handler error:", err);
        return sendError(res, 500, "Internal server error", err.message);
    }
}

