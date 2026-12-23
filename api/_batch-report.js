// Report styles for Bundle (batch) evaluation, plus the real token cost of a finished batch.
//   detailed: every field (points, quotes, mistakes, tips, summary)
//   short:    marks and one line per question on why marks were lost (much less paid output)

import { VISUALLY_IMPAIRED_RULE, INTERNAL_CHOICE_LABEL_RULE } from './_grading-rules.js';

export const REPORT_STYLES = Object.freeze({ DETAILED: 'detailed', SHORT: 'short' });

/** Anything other than an explicit "short" means the detailed report. */
export function normalizeReportStyle(v) {
    return String(v || '').trim().toLowerCase() === REPORT_STYLES.SHORT ? REPORT_STYLES.SHORT : REPORT_STYLES.DETAILED;
}

export const SHORT_REPORT_RULE = `SHORT REPORT: Mark exactly as strictly and as carefully as for a detailed report, checking every step and value point of the marking scheme. Only the written report is shorter. This replaces any other output schema or feedback instruction, including one in a cached prompt. For each question write only these fields:
   - Every question: "questionNumber", "score", "maxMarks".
   - MCQ / Assertion-Reason questions: also "studentOption" and "correctOption" (letters A-D). Write no "feedback" for them.
   - Other questions where marks were lost (score < maxMarks): also "feedback": which scheme point is missing or wrong, in words the student understands (no point numbers such as P1), max 15 words.
   - Questions where the student wrote nothing at all: also "attempted": false.
   - Only if the student answered the visually impaired version: also "visuallyImpairedVersion": true. Otherwise leave that field out.
   Write no other fields: no points, quotes, tips, praise or summary.`;

// The short report leaves the flag out unless it is true, so drop the "otherwise set false" part.
export const SHORT_GRADING_RULES = `${VISUALLY_IMPAIRED_RULE.replace(' Otherwise set "visuallyImpairedVersion": false.', '')}
${INTERNAL_CHOICE_LABEL_RULE}`;

export function shortOutputSchema(maxMarks) {
    return `Return STRICT JSON on one line, without extra spaces or line breaks:
{"studentName":"<exact student name from prompt>","results":[{"questionNumber":"Q1","score":1,"maxMarks":1,"studentOption":"B","correctOption":"B"},{"questionNumber":"Q2","score":3,"maxMarks":3},{"questionNumber":"Q3","score":1.5,"maxMarks":3,"feedback":"<why marks were lost, max 15 words>"},{"questionNumber":"Q4","score":0,"maxMarks":2,"attempted":false}],"totalScore":<number>,"totalMaxMarks":${maxMarks}}
The entries above only show the format; use the real questions and marks of this paper.`;
}

const NOT_ATTEMPTED_RE = /^\s*(?:the\s+question\s+was\s+)?(?:not\s+attempted|unattempted)\b/i;
const optionLetter = (v) => {
    const m = String(v ?? '').trim().toUpperCase().match(/^\(?([A-D])\)?$/);
    return m ? m[1] : null;
};

/**
 * Gives a short-report question the same fields as a detailed one, so every page can read it.
 * "attempted" tells blank answers from wrong ones (a short report has no quote to tell them apart).
 */
export function fillShortQuestion(q) {
    const score = Number(q.score) || 0;
    const lost = score < Number(q.maxMarks);
    const studentOption = optionLetter(q.studentOption);
    const correctOption = optionLetter(q.correctOption);
    const saidBlank = q.attempted === false || String(q.attempted).toLowerCase() === 'false' || NOT_ATTEMPTED_RE.test(q.feedback || '');
    const attempted = score > 0 || Boolean(studentOption) || !saidBlank;

    let feedback = lost ? String(q.feedback || '').trim() : '';
    if (lost && !feedback) {
        if (!attempted) feedback = 'Not attempted.';
        else if (studentOption && correctOption) feedback = `Chose (${studentOption}); correct answer is (${correctOption}).`;
        else if (correctOption) feedback = `Wrong answer; correct answer is (${correctOption}).`;
    }
    Object.assign(q, {
        studentOption,
        correctOption,
        attempted,
        feedback,
        visuallyImpairedVersion: q.visuallyImpairedVersion === true || q.visuallyImpairedVersion === 'true',
        improvements: [],
        studentAnswerText: '',
        incorrectPhrases: [],
        points: []
    });
    return q;
}

// Google list price in INR per 1M tokens (same rates as api/ocr-evaluate.js). Batch jobs pay half
// for input and output; cached input already has its own discount and is not halved again.
const RATES = {
    argon: { input: 383.955, cached: 95.988, output: 1919.775 },
    flash: { input: 143.983, cached: 14.398, output: 575.932 }
};
const BATCH_FACTOR = 0.5;

/** Token totals and estimated cost of a whole batch, or null when Google returned no usage data. */
export function summarizeBatchUsage(responses = [], model = '') {
    const u = { papers: 0, inputTokens: 0, cachedTokens: 0, reportTokens: 0, thinkingTokens: 0 };
    responses.forEach(item => {
        const m = item?.response?.usageMetadata;
        if (!m) return;
        u.papers += 1;
        u.inputTokens += Number(m.promptTokenCount) || 0;
        u.cachedTokens += Number(m.cachedContentTokenCount) || 0;
        u.reportTokens += Number(m.candidatesTokenCount) || 0;
        u.thinkingTokens += Number(m.thoughtsTokenCount) || 0;
    });
    if (!u.papers) return null;

    const rate = /flash/i.test(model) ? RATES.flash : RATES.argon;
    const fresh = Math.max(0, u.inputTokens - u.cachedTokens);
    const inr = (tokens, perMillion) => (tokens * perMillion) / 1e6;
    const inputInr = inr(fresh, rate.input) * BATCH_FACTOR + inr(u.cachedTokens, rate.cached);
    const reportInr = inr(u.reportTokens, rate.output) * BATCH_FACTOR;
    const thinkingInr = inr(u.thinkingTokens, rate.output) * BATCH_FACTOR;
    const round = (n) => Math.round(n * 100) / 100;
    return {
        ...u,
        inputInr: round(inputInr),
        reportInr: round(reportInr),
        thinkingInr: round(thinkingInr),
        totalInr: round(inputInr + reportInr + thinkingInr),
        perPaperInr: round((inputInr + reportInr + thinkingInr) / u.papers)
    };
}
