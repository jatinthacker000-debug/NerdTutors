/**
 * The rules every dashboard page uses to analyse results, kept in one place so
 * the Students page, Analytics, Teacher Insights (remedial groups), the Weakness
 * Report, the Question Matrix and the report card always agree.
 *
 *  - A student is identified by name, ignoring capital letters and extra spaces.
 *  - Only the latest attempt per student per test counts (re-running a bundle
 *    or submitting twice saves a second result; the older one is ignored).
 *  - A result's % is its saved total ÷ the test's maximum marks (what the report card shows).
 *  - A student's overall % is all their marks ÷ all the marks available, over their latest attempts.
 *  - Bands: Weak below 50%, Average 50% to under 75%, Strong 75% and above.
 *    The same bands apply to a student, a topic and a question.
 */

export const WEAK_BELOW = 50;
export const STRONG_FROM = 75;

export const BAND_COLOR = { weak: '#ef4444', average: '#f59e0b', strong: '#10b981', none: '#94a3b8' };
export const BAND_LABEL = {
    weak: 'Weak (below 50%)',
    average: 'Average (50–74%)',
    strong: 'Strong (75%+)'
};

/** 'weak' | 'average' | 'strong' | 'none' for a percentage (0–100). */
export function bandOf(pct) {
    if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return 'none';
    const p = Number(pct);
    if (p < WEAK_BELOW) return 'weak';
    if (p < STRONG_FROM) return 'average';
    return 'strong';
}

export const isWeak = (pct) => bandOf(pct) === 'weak';
export const isStrong = (pct) => bandOf(pct) === 'strong';

// ---------- students ----------

/** "  Amit   Pathak " and "amit pathak" are the same student. */
export function studentKey(name) {
    return String(name || 'Anonymous').trim().toLowerCase().replace(/\s+/g, ' ');
}

// ---------- dates ----------

export function toTime(v) {
    if (!v) return 0;
    if (v instanceof Date) return v.getTime() || 0;
    if (typeof v.toDate === 'function') return v.toDate().getTime();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : 0;
}

export function resultTime(r) {
    return r && r._noDate ? 0 : toTime(r && (r.submittedAt || r.createdAt));
}

// ---------- marks ----------

function num(v) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
}

/** Saved marks of a result: { score, max } or null when unknown. */
export function resultMarks(r) {
    if (!r) return null;
    const s = num(r.score), m = num(r.maxMarks);
    if (s !== null && m) return { score: s, max: m };
    if (typeof r.totalScore === 'string' && r.totalScore.includes('/')) {
        const [a, b] = r.totalScore.split('/').map(x => num(x));
        if (a !== null && b) return { score: a, max: b };
    }
    if (num(r.totalScore) !== null && m) return { score: num(r.totalScore), max: m };
    return null;
}

/** A result's % (0–100): saved total ÷ maximum marks, as on the report card. */
export function resultPct(r) {
    const mk = resultMarks(r);
    if (mk) return Math.max(0, Math.min(100, (mk.score / mk.max) * 100));
    return num(r && r.percentage) ?? 0;
}

/** A student's overall % over several results: all marks ÷ all marks available. */
export function overallPct(results) {
    let got = 0, max = 0, pctSum = 0, pctN = 0;
    (results || []).forEach(r => {
        const mk = resultMarks(r);
        if (mk) { got += mk.score; max += mk.max; }
        else { pctSum += resultPct(r); pctN += 1; }
    });
    if (max > 0 && !pctN) return Math.max(0, Math.min(100, (got / max) * 100));
    if (max > 0) {
        // Mix of marked results and %-only quiz results: weigh each %-only result as 100 marks
        return Math.max(0, Math.min(100, (got + pctSum) / (max + pctN * 100) * 100));
    }
    return pctN ? pctSum / pctN : null;
}

// ---------- tests & attempts ----------

export function testTypeOf(r) {
    if (r.testType === 'mcq') return 'mcq';
    if (r.testType === 'ocr' || r.sessionId || Array.isArray(r.breakdown) || r.isBatchEvaluated) return 'ocr';
    return 'text';
}

/** Which test a result belongs to. */
export function testKeyOf(r) {
    return r.sessionId ? `s:${r.sessionId}` : `x:${testTypeOf(r)}:${r.sessionName || r.testName || ''}`;
}

/**
 * Keep only the latest attempt per student per test.
 * Returns { latest: [...], superseded: Set } (superseded = the older attempts).
 */
export function latestAttempts(results) {
    const latest = new Map();
    (results || []).forEach(r => {
        const key = `${studentKey(r.studentName)}|${testKeyOf(r)}`;
        const prev = latest.get(key);
        if (!prev || resultTime(r) > resultTime(prev) || (resultTime(r) === resultTime(prev) && String(r.id || '') > String(prev.id || ''))) latest.set(key, r);
    });
    const kept = new Set(latest.values());
    return { latest: (results || []).filter(r => kept.has(r)), superseded: new Set((results || []).filter(r => !kept.has(r))) };
}

// ---------- marking-scheme points ----------

/** Marks a student lost on one marking-scheme point (uses the point's real value). */
export function pointMarksLost(p) {
    if (!p) return 0;
    const max = num(p.max);
    // The report card's parser fills in a default mark when the AI gave none (marksGiven: false)
    const marks = p.marksGiven === false ? null : num(p.marks);
    if (max !== null && max > 0 && marks !== null) return Math.max(0, max - marks);
    const worth = max !== null && max > 0 ? max : 1;
    if (p.status === 'missing') return worth;
    if (p.status === 'half') return worth / 2;
    return 0;
}
