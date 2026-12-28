// ============================================
// TEACHER INSIGHTS PAGE
// Pick a grade (Class 10th / 12th) and subject and see:
//   A. Topic × student heatmap      — who is weak in which topic
//   B. Remedial groups              — which students to re-teach, per weak topic
//   C. Most-missed points & types   — knowledge gap vs answer-writing gap
//   D. Per-student action card      — weak topics, missed points, trend, next steps
//   E. Test-by-test comparison      — when 2+ tests are ticked: each student and topic per test
//   F. Questions students got wrong — each question (text only, no answers) + class average + who lost marks on it
//   G. Question analysis            — difficulty, strong-vs-weak separation, skipped, MCQ traps
//   H. Skipped questions by student — who leaves questions blank, and whether near the end of the paper
//   I. Marks changed by teachers    — where teachers changed the AI's marks, and in which direction
//   J. Syllabus coverage            — every NCERT chapter of a subject: tested how often, class score
//
// Everything is computed in the browser from results already loaded on the
// dashboard. No AI calls, no extra cost.
//
// Rules (same as Analytics / Question Matrix):
// - A student is identified by name, ignoring case and extra spaces.
// - Only the latest attempt per student per test is counted.
// - Colour bands (js/analysis-rules.js): Strong 75%+, Average 50–74%, Weak below 50%.
// - A student's overall % = saved marks ÷ marks available (as on the report card).
// - Topic of each question comes from the marking scheme mapping, then the
//   saved topic analysis (shared resolver in report-builder.js).
// ============================================

import { parseR14, byTopic, pointsInPart, getModelPoints, getSchemeBlock, cleanSchemeLine, esc, fmtMarks, naturalQSort, STRONG_THRESHOLD, isLeftBlank } from './report-card/report-builder.js?v=14';
import { band, bandColor } from './analytics-insights.js?v=17';
import { syllabusChapters, matchSyllabusChapter } from './syllabus.js?v=1';
import { studentKey, resultPct, toTime, resultTime, latestAttempts, overallPct, bandOf, isWeak, isStrong, WEAK_BELOW, pointMarksLost } from './analysis-rules.js?v=1';
import { mergeChoiceVariants } from './matrix-manager.js?v=284';
import { inGroup, groupOptionsHtml, groupFilterText, expectedTests } from './group-utils.js?v=4';

const SUBJECTS_BY_GRADE = {
    'Class 10th': ['Social Science', 'Mathematics'],
    'Class 12th': ['Economics', 'Business Studies', 'Accountancy']
};
const WEAK_PCT = WEAK_BELOW;  // a topic below this is "weak" for a student (shared band)
const HELP_PCT = WEAK_BELOW;  // overall below this = needs help

const state = {
    results: [],
    sessions: [],
    students: [],             // the student list, for "missed a test"
    grade: null,
    subject: 'all',
    session: 'all',
    sessionIds: [],           // tests ticked in the Tests list; empty = all tests in view
    testsOpen: false,         // Tests checkbox list kept open across re-renders
    batch: 'all',
    sortStudents: 'pct',      // 'pct' (weakest first) | 'name'
    heatView: 'chapters',     // with 2+ tests: 'chapters' (AI-matched NCERT chapters) | 'topics'
    generateNotes: null,      // async (payload) => notes   (Flash, from dashboard.js)
    saveNotes: null,          // async (sessionId, key, notes) => void
    notesOpen: null,          // topics shown in the notes panel
    notesBusy: new Set(),
    notesError: new Map(),
    model: null,
    matchTopics: null,        // async (payload) => { key: chapter }   (Flash, from dashboard.js)
    saveTopicChapters: null,  // async (sessionId, { topicKey: chapter }) => void
    topicChapter: new Map(),  // topicNoteKey(topic) -> NCERT chapter
    matchBusy: false,
    matchError: '',
    matchTried: new Set(),
    bound: false
};

// ---------- helpers ----------
const pct = (got, max) => (max > 0 ? (got / max) * 100 : null);
const pctText = (p) => (p === null || p === undefined ? '—' : `${Math.round(p)}%`);
const batchOf = (r) => r.batch || r.targetGroup || 'Both';
const qTypeOf = (max) => (max <= 1 ? 'MCQ' : `${fmtMarks(max)}-mark`);
const typeOrder = (t) => (t === 'MCQ' ? 0 : parseFloat(t) || 99);

function sessionTime(s) {
    return toTime(s && (s.examDate || s.createdAt)) || 0;
}

/** Questions and marks on the paper: the options of an internal choice count once. */
function onPaper(refs) {
    const byQ = new Map();
    [...refs].forEach(r => {
        const k = r.paperQ || `${r.testId}|${r.qNum}`;
        const options = byQ.get(k) || new Map();
        options.set(r.qNum, (options.get(r.qNum) || 0) + (Number(r.max) || 0));
        byQ.set(k, options);
    });
    return { questions: byQ.size, marks: [...byQ.values()].reduce((a, o) => a + Math.max(...o.values()), 0) };
}

// ---------- data model ----------
/**
 * Builds every aggregate the page needs from raw results + sessions.
 * Exported for unit tests.
 */
export function buildInsightsModel(results = [], sessions = [], filters = {}) {
    const sessById = new Map(sessions.map(s => [s.id, s]));
    const expected = expectedTests(results, filters.students);
    const grade = filters.grade || 'Class 10th';

    const classOf = (r) => (sessById.get(r.sessionId)?.class) || r.class || '';
    const subjectOf = (r) => (sessById.get(r.sessionId)?.subject) || r.subject || '';

    let rows = results.filter(r => classOf(r) === grade && Array.isArray(r.breakdown || r.results) && (r.breakdown || r.results).length);
    if (filters.subject && filters.subject !== 'all') rows = rows.filter(r => subjectOf(r) === filters.subject);
    if (Array.isArray(filters.sessionIds) && filters.sessionIds.length) {
        const picked = new Set(filters.sessionIds);
        rows = rows.filter(r => picked.has(r.sessionId));
    } else if (filters.session && filters.session !== 'all') rows = rows.filter(r => r.sessionId === filters.session);
    if (filters.batch && filters.batch !== 'all') rows = rows.filter(r => inGroup(batchOf(r), filters.batch));

    // Latest attempt per student per test (shared rule)
    rows = latestAttempts(rows).latest;

    const students = new Map();
    const topics = new Map();
    const types = new Map();
    const points = new Map();
    const tests = new Map();
    const qWrong = new Map(); // `${testId}|${qNum}` -> who lost marks on that question
    const qStats = new Map(); // `${testId}|${qNum}` -> every student's marks on it (question analysis)
    let hasPoints = false;
    let shortPapers = 0; // checked with "Short report": they have marks but no point list
    // Full-mark answers carry no point list (the grader writes points only where marks were lost).
    // They still count as "got every point", so "missed by 3" stays out of the whole class.
    const fullNoPoints = new Map(); // `${testId}|${qNum}` -> students with full marks and no points
    const schemePointCache = new Map();
    const schemePointName = (scheme, qNum, pid) => {
        if (!scheme) return '';
        const k = `${scheme.length}|${scheme.slice(0, 40)}|${qNum}`;
        if (!schemePointCache.has(k)) schemePointCache.set(k, new Map(getModelPoints(scheme, qNum).map(x => [x.id, x.text])));
        const t = schemePointCache.get(k).get(pid) || '';
        return t.length > 60 ? t.slice(0, 57) + '…' : t;
    };

    rows.forEach(r => {
        const session = sessById.get(r.sessionId) || null;
        const scheme = (session && session.markingScheme) || '';
        const parsed = parseR14(r, scheme, session);
        if (!parsed.questions.length) return;
        if (parsed.shortReport) shortPapers += 1;

        const testId = r.sessionId || r.sessionName || 'none';
        const testName = (session && session.name) || r.sessionName || 'Test';
        if (!tests.has(testId)) tests.set(testId, { id: testId, name: testName, subject: subjectOf(r), time: sessionTime(session) || resultTime(r), n: 0, got: 0, max: 0, results: [] });
        const tAgg = tests.get(testId);
        tAgg.results.push(r);

        const key = studentKey(r.studentName);
        if (!students.has(key)) students.set(key, { key, name: String(r.studentName || 'Student').trim(), batch: batchOf(r), got: 0, max: 0, tests: [], results: [], topics: new Map(), topicTests: new Map(), types: new Map(), missed: new Map(), halfLost: 0, missingLost: 0, skips: [], qCount: 0 });
        const st = students.get(key);

        const testPct = resultPct(r);
        st.results.push(r);
        st.tests.push({ testId, name: testName, subject: subjectOf(r), time: tAgg.time || resultTime(r), pct: testPct, score: parsed.total, max: parsed.maxTotal, resultId: r.id });
        tAgg.n += 1;

        const nQ = parsed.questions.length;
        parsed.questions.forEach((q, qi) => {
            const type = qTypeOf(q.max);
            st.got += q.score; st.max += q.max;
            tAgg.got += q.score; tAgg.max += q.max;
            const qk = `${testId}|${q.qNum}`;
            if (!q.shortReport && !q.points.length && q.score >= q.max) fullNoPoints.set(qk, (fullNoPoints.get(qk) || 0) + 1);

            // A question whose parts are on different chapters counts in each of them (its own marks only)
            byTopic(q).forEach(q => {
            // student × topic
            const sT = st.topics.get(q.topic) || { got: 0, max: 0 };
            sT.got += q.score; sT.max += q.max;
            st.topics.set(q.topic, sT);
            // student × topic × test (for the test-by-test comparison)
            const sTT = st.topicTests.get(q.topic) || new Map();
            const sTx = sTT.get(testId) || { got: 0, max: 0 };
            sTx.got += q.score; sTx.max += q.max;
            sTT.set(testId, sTx);
            st.topicTests.set(q.topic, sTT);

            // class topic
            const T = topics.get(q.topic) || { topic: q.topic, got: 0, max: 0, pages: new Set(), students: new Map(), questions: new Set(), missed: new Map(), qRefs: new Map(), byTest: new Map(), chapters: new Set(), sample: null };
            if (q.chapter) T.chapters.add(q.chapter);
            if (!T.sample) T.sample = { sessionId: r.sessionId || null, qNum: q.qNum };
            T.got += q.score; T.max += q.max;
            const tb = T.byTest.get(testId) || { got: 0, max: 0 };
            tb.got += q.score; tb.max += q.max;
            T.byTest.set(testId, tb);
            if (q.ncertPage) T.pages.add(q.ncertPage);
            T.questions.add(`${testName} ${q.qNum}`);
            const ts = T.students.get(key) || { got: 0, max: 0 };
            ts.got += q.score; ts.max += q.max;
            T.students.set(key, ts);
            topics.set(q.topic, T);

            // per-question detail for the teaching notes
            const QR = T.qRefs.get(qk) || { testId, sessionId: r.sessionId || null, testName, testTime: tAgg.time, qNum: q.qNum, max: q.max, chapter: q.chapter || '', ranges: q.ranges, possible: 0, n: 0, got: 0, points: new Map(), mistakes: new Map(), fullNoPoints: 0 };
            QR.n += 1; QR.got += q.score; QR.possible += q.max; QR.max = Math.max(QR.max, q.max);
            if (!q.shortReport && !q.points.length && q.score >= q.max) QR.fullNoPoints += 1;
            q.points.forEach(p => {
                const e = QR.points.get(p.id) || { id: p.id, name: p.name || '', full: 0, half: 0, missing: 0, reasons: new Map() };
                if (!e.name && p.name) e.name = p.name;
                e[p.status] = (e[p.status] || 0) + 1;
                if (p.status !== 'full' && p.reason) e.reasons.set(p.reason, (e.reasons.get(p.reason) || 0) + 1);
                QR.points.set(p.id, e);
            });
            (q.incorrectPhrases || []).forEach(ph => {
                const w = String((ph && ph.wrongText) || '').trim();
                if (!w) return;
                const k2 = w.toLowerCase();
                const e = QR.mistakes.get(k2) || { text: w, explanation: (ph && ph.explanation) || '', count: 0 };
                e.count += 1;
                QR.mistakes.set(k2, e);
            });
            T.qRefs.set(qk, QR);
            });

            // per-question list of students who lost marks (for "Questions students got wrong")
            const QW = qWrong.get(qk) || { testId, sessionId: r.sessionId || null, testName, testTime: tAgg.time, qNum: q.qNum, max: q.max, topic: q.topic, questionText: '', n: 0, got: 0, wrong: new Map() };
            QW.n += 1; QW.got += q.score; QW.max = Math.max(QW.max, q.max);
            if (!QW.questionText && q.questionText) QW.questionText = q.questionText;
            if (q.max > 0 && q.score < q.max - 1e-9) QW.wrong.set(key, { key, name: st.name, score: q.score, max: q.max });
            qWrong.set(qk, QW);

            // question analysis: one row per student
            const raw = (r.breakdown || r.results)[q.index] || {};
            const QA = qStats.get(qk) || { testId, testName, testTime: tAgg.time, qNum: q.qNum, max: q.max, topic: q.topic, correct: '', rows: [] };
            QA.max = Math.max(QA.max, q.max);
            const correctOpt = optLetter(raw.correctOption);
            if (correctOpt && !QA.correct) QA.correct = correctOpt;
            const blank = q.max > 0 && isLeftBlank(q);
            if (q.max > 0) QA.rows.push({ key, name: st.name, score: q.score, max: q.max, testPct, blank, opt: optLetter(q.studentOption), edit: editOf(q) });
            // skipped questions by student; pos = where the question sits in the paper (0 = first, 1 = last)
            if (q.max > 0) st.qCount += 1;
            if (blank) st.skips.push({ testId, testName, qNum: q.qNum, max: q.max, pos: nQ > 1 ? qi / (nQ - 1) : 0 });
            qStats.set(qk, QA);

            // types (student + class)
            const sTy = st.types.get(type) || { got: 0, max: 0 };
            sTy.got += q.score; sTy.max += q.max;
            st.types.set(type, sTy);
            const Ty = types.get(type) || { type, got: 0, max: 0, questions: new Set(), halfLost: 0, missingLost: 0 };
            Ty.got += q.score; Ty.max += q.max;
            Ty.questions.add(`${testId}|${q.qNum}`);
            types.set(type, Ty);

            // points
            byTopic(q).forEach(q => q.points.forEach(p => {
                hasPoints = true;
                const T = topics.get(q.topic);
                // Marks lost on this point, using the point's real value (½, 1, 2 …)
                const lost = p.status === 'full' ? 0 : pointMarksLost(p);
                if (p.status === 'half') { Ty.halfLost += lost; st.halfLost += lost; }
                if (p.status === 'missing') { Ty.missingLost += lost; st.missingLost += lost; }

                const pName = p.name || schemePointName(scheme, q.qNum, p.id);
                const label = `${p.id}${pName ? ' · ' + pName : ''}`;
                const pk = `${testId}|${q.qNum}|${p.id}`;
                const P = points.get(pk) || { test: testName, qNum: q.qNum, topic: q.topic, label, n: 0, missing: 0, half: 0 };
                if (!P.label.includes('·') && pName) P.label = label;
                P.n += 1;
                if (p.status === 'missing') P.missing += 1;
                if (p.status === 'half') P.half += 1;
                points.set(pk, P);

                if (lost > 0) {
                    const tm = T.missed.get(label) || { label: `${q.qNum} ${label}`, count: 0 };
                    tm.count += 1;
                    T.missed.set(label, tm);
                    const sm = st.missed.get(pk) || { label: `${q.qNum} ${label}`, topic: q.topic, test: testName, status: p.status, reason: p.reason || '' };
                    st.missed.set(pk, sm);
                }
            }));
        });
    });

    // The options of an internal choice (Q7(i) OR Q7(ii)) are one question of the paper, as in the
    // question matrix: paperQ is the same for all of them.
    const paperQ = new Map(); // `${testId}|${qNum}` -> `${testId}|${question on the paper}`
    tests.forEach((t, testId) => {
        const index = new Map();
        qStats.forEach(Q => { if (Q.testId === testId) index.set(Q.qNum, { qNum: Q.qNum, maxMarks: Q.max, responses: new Map(Q.rows.map(x => [x.key, {}])) }); });
        mergeChoiceVariants(index).forEach((rec, label) => rec.responses.forEach(x => paperQ.set(`${testId}|${x.originalQNum || label}`, `${testId}|${label}`)));
    });
    topics.forEach(t => t.qRefs.forEach((QR, qk) => { QR.paperQ = paperQ.get(qk) || qk; }));

    // Add the full-mark answers without points as "full" on every point of their question
    topics.forEach(t => (t.qRefs || new Map()).forEach(QR => {
        if (QR.fullNoPoints) QR.points.forEach(e => { e.full = (e.full || 0) + QR.fullNoPoints; });
    }));
    points.forEach((P, pk) => {
        const extra = fullNoPoints.get(pk.slice(0, pk.lastIndexOf('|'))) || 0;
        if (extra) P.n += extra;
    });

    // class percentages
    const topicList = [...topics.values()].map(t => ({
        ...t,
        pct: pct(t.got, t.max),
        weakStudents: [...t.students.entries()]
            .map(([k, v]) => ({ key: k, name: students.get(k)?.name || k, pct: pct(v.got, v.max), got: v.got, max: v.max }))
            .filter(s => s.pct !== null && s.pct < WEAK_PCT)
            .sort((a, b) => a.pct - b.pct),
        topMissed: [...t.missed.values()].sort((a, b) => b.count - a.count).slice(0, 2)
    })).sort((a, b) => a.pct - b.pct);

    const studentList = [...students.values()].map(s => {
        const sorted = s.tests.slice().sort((a, b) => a.time - b.time);
        const last = sorted[sorted.length - 1];
        const prev = sorted.length > 1 ? sorted[sorted.length - 2] : null;
        const weakTopics = [...s.topics.entries()].map(([topic, v]) => ({ topic, pct: pct(v.got, v.max), got: v.got, max: v.max }))
            .filter(t => t.pct !== null).sort((a, b) => a.pct - b.pct);
        return {
            ...s,
            // Overall % from the saved totals, the same figure as the report card and Students page
            pct: overallPct(s.results),
            tests: sorted,
            trend: last && prev ? last.pct - prev.pct : null,
            weakTopics,
            weakCount: weakTopics.filter(t => t.pct < WEAK_PCT).length
        };
    });

    const typeList = [...types.values()].map(t => ({ ...t, pct: pct(t.got, t.max), nQuestions: new Set([...t.questions].map(qk => paperQ.get(qk) || qk)).size }))
        .sort((a, b) => typeOrder(a.type) - typeOrder(b.type));

    const pointList = [...points.values()].map(p => ({
        ...p,
        missPct: p.n ? (p.missing / p.n) * 100 : 0,
        halfPct: p.n ? (p.half / p.n) * 100 : 0,
        lossScore: p.n ? (p.missing + 0.5 * p.half) / p.n : 0
    })).filter(p => p.missing + p.half > 0).sort((a, b) => b.lossScore - a.lossScore || naturalQSort(a.qNum, b.qNum));


    return {
        grade,
        isExpected: (testId, key) => expected(sessById.get(testId) || null, key), // was this student given the test?
        students: studentList,
        studentByKey: new Map(studentList.map(s => [s.key, s])),
        topics: topicList,
        types: typeList,
        points: pointList,
        tests: [...tests.values()].map(t => ({ ...t, pct: overallPct(t.results) })).sort((a, b) => a.time - b.time),
        wrongQuestions: [...qWrong.values()]
            .filter(q => q.wrong.size)
            .map(q => ({ ...q, wrong: [...q.wrong.values()].sort((a, b) => a.name.localeCompare(b.name)) }))
            .sort((a, b) => (a.testTime - b.testTime) || String(a.testName).localeCompare(String(b.testName))
                // most students wrong first; ties: higher share wrong, then question-paper order
                || (b.wrong.length - a.wrong.length) || (b.wrong.length / b.n - a.wrong.length / a.n) || naturalQSort(a.qNum, b.qNum)),
        questionStats: [...qStats.values()].filter(Q => Q.rows.length).map(analyseQuestion)
            .sort((a, b) => (a.testTime - b.testTime) || String(a.testName).localeCompare(String(b.testName)) || naturalQSort(a.qNum, b.qNum)),
        hasPoints,
        shortPapers,
        classPct: overallPct(rows),
        needHelp: studentList.filter(s => (s.pct !== null && s.pct < HELP_PCT) || s.weakCount >= 2)
    };
}

/** Rule-based next steps for one student (exported for tests). */
export function nextStepsFor(st, model) {
    const steps = [];
    const classType = new Map(model.types.map(t => [t.type, t.pct]));
    const topicInfo = new Map(model.topics.map(t => [t.topic, t]));

    st.weakTopics.filter(t => t.pct < WEAK_PCT).slice(0, 2).forEach(t => {
        const info = topicInfo.get(t.topic);
        const pages = info && info.pages.size ? ` (NCERT p. ${[...info.pages].join(', ')})` : '';
        steps.push(`Revise <b>${esc(t.topic)}</b>${esc(pages)} — scored ${fmtMarks(t.got)}/${fmtMarks(t.max)}.`);
    });

    const typeEntries = [...st.types.entries()].map(([type, v]) => ({ type, pct: pct(v.got, v.max) }));
    const mcq = typeEntries.find(t => t.type === 'MCQ');
    const longs = typeEntries.filter(t => t.type !== 'MCQ' && parseFloat(t.type) >= 3);
    const longGot = longs.reduce((s, t) => s + (st.types.get(t.type).got), 0);
    const longMax = longs.reduce((s, t) => s + (st.types.get(t.type).max), 0);
    const longPct = pct(longGot, longMax);
    if (longPct !== null && isWeak(longPct) && (!mcq || longPct + 15 < mcq.pct)) {
        steps.push(`Practise long answers (${longs.map(t => t.type).join(', ')}): write one clear point per mark — long answers ${pctText(longPct)} vs MCQs ${pctText(mcq ? mcq.pct : null)}.`);
    }
    const lost = st.halfLost + st.missingLost;
    if (lost >= 1 && st.halfLost / lost >= 0.4) {
        steps.push(`Explain each point, don't just name it — lost ${fmtMarks(st.halfLost)} mark(s) on half-credit points.`);
    } else if (st.missingLost >= 2) {
        steps.push(`Cover every scheme point — lost ${fmtMarks(st.missingLost)} mark(s) on points left out completely. Count points against the marks before writing.`);
    }
    if (mcq && mcq.pct !== null && isWeak(mcq.pct)) {
        const cls = classType.get('MCQ');
        steps.push(`Revise key terms and re-check MCQ options — MCQ accuracy ${pctText(mcq.pct)}${cls !== undefined && cls !== null ? ` (class ${pctText(cls)})` : ''}.`);
    }
    const sk = skipSummaryFor(st);
    if (sk.pattern === 'end') {
        steps.push(`Practise timed papers — left ${sk.count} question(s) blank near the end of the paper (${fmtMarks(sk.marks)} marks).`);
    } else if (sk.count >= 2) {
        steps.push(`Attempt every question — left ${sk.count} blank (${fmtMarks(sk.marks)} marks); even a partial answer can earn marks.`);
    }
    if (st.trend !== null && st.trend <= -10) {
        steps.push(`Score dropped ${Math.round(-st.trend)} points in the latest test — check in with the student.`);
    }
    if (!steps.length) steps.push('Strong across topics — give harder practice (case studies, HOTS questions) to stretch further.');
    return steps.slice(0, 5);
}

// ---------- rendering ----------
function cell(p) {
    if (p === null || p === undefined) return '<td class="ti-cell ti-none">—</td>';
    return `<td class="ti-cell ti-${band(p)}">${Math.round(p)}%</td>`;
}

function bar(p) {
    const v = p === null ? 0 : p;
    return `<div class="ti-bar"><div class="ti-bar-fill" style="width:${Math.max(2, v)}%;background:${bandColor(v)}"></div><span>${pctText(p)}</span></div>`;
}

function availableBatches() {
    const set = new Set(state.results.map(batchOf));
    return [...set].sort();
}

function gradeCounts() {
    const sessById = new Map(state.sessions.map(s => [s.id, s]));
    const c = { 'Class 10th': 0, 'Class 12th': 0 };
    state.results.forEach(r => {
        const cls = sessById.get(r.sessionId)?.class || r.class;
        if (c[cls] !== undefined) c[cls] += 1;
    });
    return c;
}

function renderFilters() {
    const counts = gradeCounts();
    const subjects = SUBJECTS_BY_GRADE[state.grade] || [];
    const sessList = state.sessions
        .filter(s => s.class === state.grade && (state.subject === 'all' || s.subject === state.subject))
        .sort((a, b) => sessionTime(b) - sessionTime(a));
    const inList = new Set(sessList.map(s => s.id));
    state.sessionIds = state.sessionIds.filter(id => inList.has(id));
    const picked = new Set(state.sessionIds);
    const nPicked = picked.size;
    const testsLabel = !nPicked
        ? `All tests (${sessList.length})`
        : nPicked === 1 ? (sessList.find(s => picked.has(s.id))?.name || 'Test') : `${nPicked} tests selected`;
    const dateOf = (s) => { const t = sessionTime(s); return t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''; };
    return `
        <div class="ti-filters">
            <div class="ti-grade">
                ${['Class 10th', 'Class 12th'].map(g => `<button type="button" class="ti-grade-btn ${state.grade === g ? 'active' : ''}" data-ti-grade="${g}">${g === 'Class 10th' ? '🎓 Grade 10' : '🎓 Grade 12'}<span>${counts[g]} result${counts[g] === 1 ? '' : 's'}</span></button>`).join('')}
            </div>
            <label>Subject
                <select id="tiSubject">
                    <option value="all">All subjects (${esc(state.grade)})</option>
                    ${subjects.map(s => `<option value="${esc(s)}" ${state.subject === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                </select>
            </label>
            <div class="ti-field"><span>Tests <span class="ti-field-hint">· tick one or more</span></span>
                <details class="ti-tests" id="tiTests" ${state.testsOpen ? 'open' : ''}>
                    <summary title="${esc(testsLabel)}"><span>${esc(testsLabel)}</span></summary>
                    <div class="ti-tests-menu">
                        <label class="ti-tests-all"><input type="checkbox" data-ti-test="all" ${!nPicked ? 'checked' : ''}> All tests (combined)</label>
                        ${sessList.length ? sessList.map(s => `<label><input type="checkbox" data-ti-test="${esc(s.id)}" ${picked.has(s.id) ? 'checked' : ''}><span class="ti-tests-name">${esc(s.name || 'Test')}${s.subject && state.subject === 'all' ? ' · ' + esc(s.subject) : ''}</span><span class="ti-tests-date">${esc(dateOf(s))}</span></label>`).join('') : '<div class="ti-sub" style="padding:0.4rem 0.5rem">No tests for this choice.</div>'}
                        ${nPicked ? `<button type="button" class="ti-tests-clear" data-ti-test-clear="1">Clear — show all tests</button>` : ''}
                    </div>
                </details>
            </div>
            <label>Batch
                <select id="tiBatch">
                    <option value="all">All batches</option>
                    ${groupOptionsHtml(availableBatches(), state.batch)}
                </select>
            </label>
        </div>`;
}

function renderKpis(m) {
    const weakest = m.topics[0];
    return `
        <div class="ti-kpis">
            <div class="ti-kpi"><div class="ti-kpi-l">Students</div><div class="ti-kpi-v">${m.students.length}</div><div class="ti-kpi-s">${esc(m.grade)}</div></div>
            <div class="ti-kpi"><div class="ti-kpi-l">Tests</div><div class="ti-kpi-v">${m.tests.length}</div><div class="ti-kpi-s">latest attempt each</div></div>
            <div class="ti-kpi"><div class="ti-kpi-l">Class average</div><div class="ti-kpi-v" style="color:${bandColor(m.classPct || 0)}">${pctText(m.classPct)}</div><div class="ti-kpi-s">all questions in view</div></div>
            <div class="ti-kpi"><div class="ti-kpi-l">Weakest topic</div><div class="ti-kpi-v ti-kpi-text">${weakest ? esc(weakest.topic) : '—'}</div><div class="ti-kpi-s">${weakest ? `class ${pctText(weakest.pct)}` : ''}</div></div>
            <div class="ti-kpi"><div class="ti-kpi-l">Need help</div><div class="ti-kpi-v" style="color:${m.needHelp.length ? '#ef4444' : '#10b981'}">${m.needHelp.length}</div><div class="ti-kpi-s">below ${HELP_PCT}% or 2+ weak topics</div></div>
        </div>`;
}

// ---------- test-by-test comparison (2+ tests in view) ----------
const SAME_BAND = 5; // a change of under 5 points counts as "about the same"

function deltaCell(d) {
    if (d === null || d === undefined) return '<td class="ti-num ti-sub">—</td>';
    const r = Math.round(d);
    const cls = r >= SAME_BAND ? 'up' : r <= -SAME_BAND ? 'down' : 'flat';
    const txt = r > 0 ? `▲ +${r}` : r < 0 ? `▼ −${-r}` : '● 0';
    return `<td class="ti-num"><span class="ti-delta ti-delta-${cls}">${txt}</span></td>`;
}

const sumIn = (map, ids) => ids.reduce((a, id) => { const v = map && map.get(id); if (v) { a.got += v.got; a.max += v.max; } return a; }, { got: 0, max: 0 });

/**
 * Per-student and per-chapter numbers for every test in view, in date order.
 * groupOf(topic) gives the chapter a topic belongs to (AI-matched); without it
 * each topic is its own group. Exported for tests.
 */
export function compareTests(m, groupOf = (t) => t) {
    const tests = m.tests;
    const ids = tests.map(t => t.id);
    const first = tests[0], last = tests[tests.length - 1];

    // chapter -> its topics (and which tests each topic came from)
    const groups = new Map();
    m.topics.forEach(t => {
        const g = groupOf(t.topic) || t.topic;
        const G = groups.get(g) || { name: g, members: [], topicNames: [] };
        G.members.push(t);
        G.topicNames.push({ topic: t.topic, tests: ids.map((id, i) => (t.byTest && t.byTest.has(id) ? i + 1 : 0)).filter(Boolean) });
        groups.set(g, G);
    });
    const firstLast = (pcts) => { const seen = pcts.filter(v => v !== null); return seen.length >= 2 ? seen[seen.length - 1] - seen[0] : null; };
    const groupPcts = (getMap, members) => ids.map(id => {
        const a = members.reduce((acc, t) => { const v = getMap(t) && getMap(t).get(id); if (v) { acc.got += v.got; acc.max += v.max; } return acc; }, { got: 0, max: 0 });
        return a.max > 0 ? pct(a.got, a.max) : null;
    });

    const chapters = [...groups.values()].map(G => {
        const pcts = groupPcts(t => t.byTest, G.members);
        return { chapter: G.name, topics: G.topicNames, pcts, change: firstLast(pcts) };
    }).sort((a, b) => (a.change === null) - (b.change === null) || (a.change ?? 0) - (b.change ?? 0) || a.chapter.localeCompare(b.chapter));

    const students = m.students.map(s => {
        const byTest = new Map(s.tests.map(t => [t.testId, t.pct]));
        const taken = tests.filter(t => byTest.has(t.id));
        const change = taken.length >= 2 ? byTest.get(taken[taken.length - 1].id) - byTest.get(taken[0].id) : null;
        // chapter-wise change for this student, to say WHERE they moved
        const moves = [...groups.values()].map(G => {
            const pcts = groupPcts(t => s.topicTests && s.topicTests.get(t.topic), G.members);
            return { chapter: G.name, change: firstLast(pcts) };
        }).filter(x => x.change !== null);
        const drop = moves.slice().sort((a, b) => a.change - b.change)[0];
        const gain = moves.slice().sort((a, b) => b.change - a.change)[0];
        return {
            key: s.key, name: s.name, batch: s.batch,
            pcts: tests.map(t => (byTest.has(t.id) ? byTest.get(t.id) : null)),
            change, missed: tests.filter(t => !byTest.has(t.id) && (!m.isExpected || m.isExpected(t.id, s.key))).length,
            drop: drop && drop.change <= -SAME_BAND ? drop : null,
            gain: gain && gain.change >= SAME_BAND ? gain : null
        };
    }).sort((a, b) => (a.change === null) - (b.change === null) || (a.change ?? 0) - (b.change ?? 0) || a.name.localeCompare(b.name));

    const withChange = students.filter(s => s.change !== null);
    return {
        tests, students, chapters,
        classChange: first && last && first !== last && first.pct !== null && last.pct !== null ? last.pct - first.pct : null,
        improved: withChange.filter(s => s.change >= SAME_BAND).length,
        dropped: withChange.filter(s => s.change <= -SAME_BAND).length,
        same: withChange.filter(s => Math.abs(s.change) < SAME_BAND).length,
        missedSome: students.filter(s => s.missed > 0).length
    };
}

// ---------- AI chapter matching for the comparison ----------
// topicNoteKey(topic) -> chapter. Seeded from testSessions.topicChapters, filled by /api/match-topics.
const MATCH_BATCH = 30; // small batches: short AI replies, and one failure does not lose everything

function chapterOfTopic(topic) {
    return state.topicChapter.get(topicNoteKey(topic)) || null;
}

function seedTopicChapters(sessions) {
    (sessions || []).forEach(s => {
        const tc = s && s.topicChapters;
        if (tc && typeof tc === 'object') Object.entries(tc).forEach(([k, v]) => { if (v && !state.topicChapter.has(k)) state.topicChapter.set(k, String(v)); });
    });
}

function unmatchedTopics(m) {
    return m.topics.filter(t => !chapterOfTopic(t.topic));
}

/** Starts the AI matching for topics in view that have no chapter yet (once per set of topics). */
function ensureTopicMatch(m) {
    if (!m || m.tests.length < 2 || typeof state.matchTopics !== 'function' || state.matchBusy) return;
    const todo = unmatchedTopics(m);
    if (!todo.length) return;
    const sig = todo.map(t => topicNoteKey(t.topic)).sort().join('|');
    if (state.matchTried.has(sig)) return;
    state.matchTried.add(sig);
    runTopicMatch(m, todo);
}

async function runTopicMatch(m, todo) {
    state.matchBusy = true;
    state.matchError = '';
    const sessById = new Map(state.sessions.map(s => [s.id, s]));
    const subject = state.subject !== 'all' ? state.subject : ([...new Set(m.tests.map(t => t.subject).filter(Boolean))].join(', ') || 'General');
    let lastErr = null;
    try {
        for (let i = 0; i < todo.length; i += MATCH_BATCH) {
            const batch = todo.slice(i, i + MATCH_BATCH);
            try {
                const keyOf = new Map(batch.map((t, j) => [`t${j + 1}`, t]));
                const payload = {
                    subject,
                    classLevel: m.grade,
                    // official chapter names first, so the AI files topics under them exactly
                    knownChapters: [...new Set([
                        ...[...new Set(m.tests.map(t => t.subject).filter(Boolean))].flatMap(sub => syllabusChapters(m.grade, sub).map(c => c.name)),
                        ...state.topicChapter.values()
                    ])],
                    topics: [...keyOf.entries()].map(([key, t]) => ({
                        key,
                        name: t.topic,
                        chapterHint: [...(t.chapters || [])][0] || '',
                        question: t.sample ? questionTextFor(sessById.get(t.sample.sessionId), t.sample.qNum).slice(0, 160) : ''
                    }))
                };
                const out = await state.matchTopics(payload);   // one batch failing must not stop the rest
                const perSession = new Map(); // sessionId -> { key: chapter }
                Object.entries(out || {}).forEach(([k, chapter]) => {
                    const t = keyOf.get(k);
                    if (!t || !chapter) return;
                    const tk = topicNoteKey(t.topic);
                    state.topicChapter.set(tk, chapter);
                    (t.byTest ? [...t.byTest.keys()] : []).forEach(sid => {
                        if (!sessById.has(sid)) return;
                        const o = perSession.get(sid) || {};
                        o[tk] = chapter;
                        perSession.set(sid, o);
                    });
                });
                // Save on each test so the same topic is never sent to the AI again
                perSession.forEach((map, sid) => {
                    const sess = sessById.get(sid);
                    if (sess) sess.topicChapters = { ...(sess.topicChapters || {}), ...map };
                    if (typeof state.saveTopicChapters === 'function') {
                        Promise.resolve(state.saveTopicChapters(sid, map)).catch(err => console.warn('Could not save topic chapters:', err));
                    }
                });
            } catch (err) {
                lastErr = err;
                console.warn('Topic matching batch failed:', err);
            }
        }
        const left = unmatchedTopics(m).length;
        if (lastErr && left) {
            const msg = lastErr && lastErr.message ? lastErr.message : String(lastErr);
            state.matchError = `AI could not match ${left} topic${left === 1 ? '' : 's'} (${msg}). They are shown under their own name for now.`;
        }
    } finally {
        state.matchBusy = false;
        render();
    }
}

function renderMatchStatus(m) {
    if (typeof state.matchTopics !== 'function') return '';
    const left = unmatchedTopics(m).length;
    if (state.matchBusy) return '<div class="ti-match ti-match-busy">✨ AI is reading the topics of these tests and putting each one under its NCERT chapter…</div>';
    if (state.matchError) return `<div class="ti-match ti-match-err">${esc(state.matchError)} <button type="button" class="ti-notes-btn" data-ti-match-retry="1">Try again</button></div>`;
    if (left) return `<div class="ti-match">${left} topic${left === 1 ? '' : 's'} not matched to a chapter yet. <button type="button" class="ti-notes-btn" data-ti-match-retry="1">✨ Match with AI</button></div>`;
    return '<div class="ti-match ti-match-ok">✨ Topics matched to NCERT chapters by AI, so different papers compare chapter by chapter.</div>';
}

function renderCompare(m) {
    if (m.tests.length < 2) return '';
    const c = compareTests(m, (t) => chapterOfTopic(t) || t);
    const dateOf = (t) => (t.time ? new Date(t.time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
    const head = c.tests.map((t, i) => `<th class="ti-topic-h" title="${esc(t.name)}"><span class="ti-trend-n">${i + 1}</span> ${esc(t.name)}<div class="ti-sub">${esc(dateOf(t))}</div></th>`).join('');
    const move = (x, cls) => (x ? `<span class="ti-move ti-delta-${cls}">${esc(x.chapter)} ${x.change > 0 ? '+' : '−'}${Math.abs(Math.round(x.change))}</span>` : '<span class="ti-sub">—</span>');
    const stuRows = c.students.map(s => `
        <tr>
            <td class="ti-name"><button type="button" class="ti-link" data-ti-student="${esc(s.key)}">${esc(s.name)}</button><div class="ti-sub">${esc(s.batch)}${s.missed ? ` · <span class="ti-absent">missed ${s.missed} test${s.missed === 1 ? '' : 's'}</span>` : ''}</div></td>
            ${s.pcts.map(cell).join('')}
            ${deltaCell(s.change)}
            <td class="ti-moves">${move(s.drop, 'down')}</td>
            <td class="ti-moves">${move(s.gain, 'up')}</td>
        </tr>`).join('');
    const chRows = c.chapters.map(ch => {
        const names = ch.topics.map(x => `${x.topic}${x.tests.length ? ` (${x.tests.join(', ')})` : ''}`);
        const shown = names.slice(0, 3).join(' · ') + (names.length > 3 ? ` · +${names.length - 3} more` : '');
        return `
        <tr>
            <td class="ti-name ti-chapter"><b>${esc(ch.chapter)}</b><div class="ti-sub ti-chapter-topics" title="${esc(names.join('\n'))}">${esc(shown)}</div></td>
            ${ch.pcts.map(cell).join('')}
            ${deltaCell(ch.change)}
        </tr>`;
    }).join('');
    const chip = (n, label, cls) => `<span class="ti-cmp-chip ti-delta-${cls}"><b>${n}</b> ${label}</span>`;
    return `
        <div class="ti-cmp-sum">
            ${chip(c.improved, 'improved', 'up')}
            ${chip(c.dropped, 'dropped', 'down')}
            ${chip(c.same, 'about the same', 'flat')}
            ${c.missedSome ? chip(c.missedSome, 'missed a test', 'miss') : ''}
            ${c.classChange !== null ? `<span class="ti-sub">Class average: ${c.tests.map(t => pctText(t.pct)).join(' → ')}</span>` : ''}
        </div>
        <h5 class="ti-cmp-h">Students <span class="ti-sub">biggest drop first · which chapter fell or rose the most</span></h5>
        <div class="ti-scroll">
            <table class="ti-table ti-heat ti-cmp">
                <thead><tr><th>Student</th>${head}<th>Change</th><th>Fell most in</th><th>Rose most in</th></tr></thead>
                <tbody>${stuRows}</tbody>
                <tfoot><tr><td><b>Class</b></td>${c.tests.map(t => cell(t.pct)).join('')}${deltaCell(c.classChange)}<td></td><td></td></tr></tfoot>
            </table>
        </div>
        <h5 class="ti-cmp-h">Chapters <span class="ti-sub">class marks in each test, biggest drop first</span></h5>
        ${renderMatchStatus(m)}
        <div class="ti-scroll">
            <table class="ti-table ti-heat ti-cmp">
                <thead><tr><th>Chapter <span class="ti-sub">· topics from the papers (test no.)</span></th>${head}<th>Change</th></tr></thead>
                <tbody>${chRows}</tbody>
            </table>
        </div>
        <div class="ti-legend">Change = last test taken − first test taken, in percentage points. ▲/▼ means ${SAME_BAND}+ points up or down. — means not in that test.</div>`;
}

/**
 * Column order for the weak-areas table: the chapter (or topic) with the most
 * questions in the selected tests first, then more marks, then the weaker class %.
 */
const byWeightage = (a, b) =>
    ((b.qCount || 0) - (a.qCount || 0)) ||
    ((b.marks || 0) - (a.marks || 0)) ||
    ((a.pct ?? 101) - (b.pct ?? 101)) ||
    String(a.chapter || a.topic).localeCompare(String(b.chapter || b.topic));

/**
 * Topics added up into chapters, for the chapter × student table.
 * Marks are summed (marks got ÷ marks available), never an average of %.
 * Exported for tests.
 */
export function chapterHeat(m, groupOf = (t) => t) {
    const testNo = new Map(m.tests.map((t, i) => [t.id, i + 1]));
    const chapters = new Map();
    m.topics.forEach(t => {
        const name = groupOf(t.topic) || t.topic;
        const C = chapters.get(name) || { chapter: name, got: 0, max: 0, refs: [], topics: [], questions: [] };
        C.got += t.got; C.max += t.max;
        C.topics.push(t.topic);
        [...(t.qRefs ? t.qRefs.values() : [])].forEach(q => {
            C.questions.push({ test: testNo.get(q.testId) || 0, qNum: q.qNum });
            C.refs.push(q);
        });
        chapters.set(name, C);
    });
    const list = [...chapters.values()].map(({ refs, ...C }) => ({
        ...C,
        pct: pct(C.got, C.max),
        marks: onPaper(refs).marks, // marks on the paper(s), not summed over students
        qCount: onPaper(refs).questions,
        questions: C.questions.sort((a, b) => a.test - b.test || naturalQSort(a.qNum, b.qNum))
    })).sort(byWeightage); // most questions asked first
    const byStudent = new Map(m.students.map(st => {
        const per = new Map();
        st.topics.forEach((v, topic) => {
            const name = groupOf(topic) || topic;
            const e = per.get(name) || { got: 0, max: 0 };
            e.got += v.got; e.max += v.max;
            per.set(name, e);
        });
        return [st.key, per];
    }));
    return { chapters: list, byStudent };
}

/** Chapter view when 2+ tests are in view, the teacher has not switched to topics, and the AI is not still matching. */
function useChapterView(m) {
    if (!m || m.tests.length < 2 || state.heatView !== 'chapters') return false;
    return !(state.matchBusy && unmatchedTopics(m).length);
}

function viewToggle(m) {
    if (!m || m.tests.length < 2) return '';
    const on = state.heatView === 'chapters';
    const waiting = on && state.matchBusy && unmatchedTopics(m).length;
    return `<div class="ti-viewtoggle">
        <button type="button" class="${on ? 'active' : ''}" data-ti-heatview="chapters">📚 Chapters</button>
        <button type="button" class="${!on ? 'active' : ''}" data-ti-heatview="topics">🔎 Topics</button>
        ${waiting ? '<span class="ti-sub">✨ AI is matching topics to chapters — showing topics for now…</span>' : ''}
    </div>`;
}

function renderChapterHeatmap(m, sortMode) {
    const h = chapterHeat(m, (t) => chapterOfTopic(t) || t);
    const students = m.students.slice().sort(sortMode === 'name'
        ? (a, b) => a.name.localeCompare(b.name)
        : (a, b) => (a.pct ?? 0) - (b.pct ?? 0));
    const qList = (C) => C.questions.map(q => `${q.test ? 'T' + q.test + ' ' : ''}${q.qNum}`).join(', ');
    const head = h.chapters.map(C => `<th class="ti-topic-h ti-chapter-h" title="${esc(`${C.chapter}\nQuestions: ${qList(C)}\nTopics: ${C.topics.join(' · ')}`)}">${esc(C.chapter)}<div class="ti-sub">${C.questions.length} question${C.questions.length === 1 ? '' : 's'} · ${fmtMarks(C.marks)} marks</div></th>`).join('');
    const body = students.map(s => {
        const per = h.byStudent.get(s.key) || new Map();
        return `
        <tr>
            <td class="ti-name"><button type="button" class="ti-link" data-ti-student="${esc(s.key)}">${esc(s.name)}</button><div class="ti-sub">${esc(s.batch)} · ${s.tests.length} test${s.tests.length === 1 ? '' : 's'}</div></td>
            <td class="ti-cell ti-${band(s.pct || 0)} ti-overall">${pctText(s.pct)}</td>
            ${h.chapters.map(C => {
                const v = per.get(C.chapter);
                if (!v || !v.max) return '<td class="ti-cell ti-none" title="' + esc(`${s.name} · ${C.chapter}: not in the test(s) taken`) + '">—</td>';
                const p = pct(v.got, v.max);
                return `<td class="ti-cell ti-${band(p)}" title="${esc(`${s.name} · ${C.chapter}: ${fmtMarks(v.got)}/${fmtMarks(v.max)} marks\nQuestions: ${qList(C)}`)}">${Math.round(p)}%</td>`;
            }).join('')}
        </tr>`;
    }).join('');
    return `
        <div class="ti-scroll ti-scroll-sticky">
            <table class="ti-table ti-heat ti-heat-ch">
                <thead><tr>
                    <th class="ti-sortable" data-ti-sort="name">Student${state.sortStudents === 'name' ? ' ▲' : ''}</th>
                    <th class="ti-sortable" data-ti-sort="pct">Overall${state.sortStudents === 'pct' ? ' ▲' : ''}</th>
                    ${head}
                </tr></thead>
                <tbody>${body}</tbody>
                <tfoot><tr><td><b>Class</b></td>${cell(m.classPct)}${h.chapters.map(C => cell(C.pct)).join('')}</tr></tfoot>
            </table>
        </div>
        <div class="ti-legend"><span class="ti-cell ti-good">75%+</span><span class="ti-cell ti-avg">50–74%</span><span class="ti-cell ti-weak">below 50%</span><span class="ti-cell ti-none">— not tested</span> · Chapters (matched by AI) with the most questions first · each cell adds up the marks from every question of that chapter in the selected tests<span class="ti-legend-tip"> · Hover a cell for the marks and questions · Click a name for the student's action card</span></div>`;
}

function renderHeatmap(m, sortOverride = null) {
    const sortMode = sortOverride || state.sortStudents;
    if (!m.topics.length) return '<div class="ti-empty">No topic data for this selection.</div>';
    if (useChapterView(m)) return viewToggle(m) + renderChapterHeatmap(m, sortMode);
    const toggle = viewToggle(m);
    const students = m.students.slice().sort(sortMode === 'name'
        ? (a, b) => a.name.localeCompare(b.name)
        : (a, b) => (a.pct ?? 0) - (b.pct ?? 0));
    // Columns: highest class marks first, lowest last (m.topics itself stays weakest first for the other sections)
    const cols = m.topics.map(t => {
        const p = onPaper(t.qRefs ? t.qRefs.values() : []);
        return { ...t, qCount: p.questions, marks: p.marks };
    }).sort(byWeightage);
    const head = cols.map(t => `<th class="ti-topic-h" title="${esc([...t.questions].join(', '))}">${esc(t.topic)}${t.pages.size ? `<div class="ti-sub">NCERT p. ${esc([...t.pages].join(', '))}</div>` : ''}</th>`).join('');
    const body = students.map(s => `
        <tr>
            <td class="ti-name"><button type="button" class="ti-link" data-ti-student="${esc(s.key)}">${esc(s.name)}</button><div class="ti-sub">${esc(s.batch)} · ${s.tests.length} test${s.tests.length === 1 ? '' : 's'}</div></td>
            <td class="ti-cell ti-${band(s.pct || 0)} ti-overall">${pctText(s.pct)}</td>
            ${cols.map(t => { const v = s.topics.get(t.topic); return cell(v ? pct(v.got, v.max) : null); }).join('')}
        </tr>`).join('');
    return `${toggle}
        <div class="ti-scroll ti-scroll-sticky">
            <table class="ti-table ti-heat">
                <thead><tr>
                    <th class="ti-sortable" data-ti-sort="name">Student${state.sortStudents === 'name' ? ' ▲' : ''}</th>
                    <th class="ti-sortable" data-ti-sort="pct">Overall${state.sortStudents === 'pct' ? ' ▲' : ''}</th>
                    ${head}
                </tr></thead>
                <tbody>${body}</tbody>
                <tfoot><tr><td><b>Class</b></td>${cell(m.classPct)}${cols.map(t => cell(t.pct)).join('')}</tr></tfoot>
            </table>
        </div>
        <div class="ti-legend"><span class="ti-cell ti-good">75%+</span><span class="ti-cell ti-avg">50–74%</span><span class="ti-cell ti-weak">below 50%</span><span class="ti-cell ti-none">— not tested</span> · Topics with the most questions first<span class="ti-legend-tip"> · Click a name for the student's action card</span></div>`;
}

function groupText(t) {
    const lines = [`Revision group: ${t.topic} (class ${pctText(t.pct)})${t.pages.size ? ` — NCERT p. ${[...t.pages].join(', ')}` : ''}`];
    t.weakStudents.forEach((s, i) => lines.push(`${i + 1}. ${s.name} — ${pctText(s.pct)}`));
    if (t.topMissed.length) lines.push(`Most missed: ${t.topMissed.map(x => x.label).join('; ')}`);
    return lines.join('\n');
}

/** Topics that need a remedial class: someone weak (below 50%), and the class is not strong or 2+ students are weak. */
export function remedialGroups(m) {
    return m.topics.filter(t => t.weakStudents.length && (t.pct < STRONG_THRESHOLD * 100 || t.weakStudents.length >= 2));
}

function renderGroups(m) {
    const groups = remedialGroups(m);
    if (!groups.length) return `<div class="ti-empty ti-ok">✅ No remedial groups needed — every student is at or above ${WEAK_PCT}% in every topic.</div>`;
    return `<div class="ti-groups">${groups.map((t, i) => `
        <div class="ti-group">
            <div class="ti-group-h">
                <div><b>${esc(t.topic)}</b>${t.pages.size ? `<div class="ti-sub">NCERT p. ${esc([...t.pages].join(', '))}</div>` : ''}</div>
                <span class="ti-pill ti-${band(t.pct || 0)}">class ${pctText(t.pct)}</span>
            </div>
            <ol class="ti-group-list">${t.weakStudents.map(s => `<li><button type="button" class="ti-link" data-ti-student="${esc(s.key)}">${esc(s.name)}</button> <span style="color:${bandColor(s.pct)};font-weight:700">${pctText(s.pct)}</span> <span class="ti-sub">${fmtMarks(s.got)}/${fmtMarks(s.max)}</span></li>`).join('')}</ol>
            ${t.topMissed.length ? `<div class="ti-missed"><b>Most missed:</b> ${t.topMissed.map(x => `${esc(x.label)} (${x.count})`).join('; ')}</div>` : ''}
            <div class="ti-group-actions">
                <button type="button" class="ti-notes-btn" data-ti-notes="${i}">📘 Teaching notes</button>
                <button type="button" class="ti-copy" data-ti-copy="${i}">📋 Copy list</button>
            </div>
        </div>`).join('')}</div>`;
}

function typeHint(t) {
    if (t.pct === null) return '';
    if (t.type === 'MCQ') return isWeak(t.pct) ? 'Concept-recall gap: short quizzes on key terms.' : 'MCQs are fine.';
    const lost = t.halfLost + t.missingLost;
    if (isStrong(t.pct)) return 'Answer-writing is fine here.';
    if (lost > 0 && t.halfLost / lost >= 0.5) return 'Points are named but not explained — practise "point + explanation" for each mark.';
    if (lost > 0) return 'Points are left out — practise counting points against marks before writing.';
    return 'Below target — practise full-length answers.';
}

function renderPoints(m, limit = 15) {
    const typeTable = m.types.length ? `
        <div class="ti-scroll"><table class="ti-table">
            <thead><tr><th>Question type</th><th>Questions</th><th style="width:34%">Class accuracy</th><th>What it means</th></tr></thead>
            <tbody>${m.types.map(t => `<tr><td><b>${esc(t.type)}</b></td><td>${t.nQuestions}</td><td>${bar(t.pct)}</td><td class="ti-hint">${esc(typeHint(t))}</td></tr>`).join('')}</tbody>
        </table></div>` : '';

    let pointsHtml;
    if (!m.hasPoints && m.shortPapers) {
        pointsHtml = '<div class="ti-empty">These papers were checked with a short report, which has no point-by-point data. Use a detailed report to see the most-missed points.</div>';
    } else if (!m.hasPoints) {
        pointsHtml = '<div class="ti-empty">Point-by-point data appears for tests evaluated after the R14 update (re-create the test cache before evaluating).</div>';
    } else if (!m.points.length) {
        pointsHtml = '<div class="ti-empty ti-ok">✅ No scheme points were missed.</div>';
    } else {
        pointsHtml = `
        <div class="ti-scroll"><table class="ti-table">
            <thead><tr><th>Q</th><th>Topic</th><th>Scheme point</th><th>Missing</th><th>Half</th>${m.tests.length > 1 ? '<th>Test</th>' : ''}</tr></thead>
            <tbody>${m.points.slice(0, limit).map(p => `<tr>
                <td><b>${esc(p.qNum)}</b></td><td>${esc(p.topic)}</td><td>${esc(p.label)}</td>
                <td><span class="ti-pill ti-weak">${Math.round(p.missPct)}%</span> <span class="ti-sub">${p.missing}/${p.n}</span></td>
                <td><span class="ti-pill ti-avg">${Math.round(p.halfPct)}%</span> <span class="ti-sub">${p.half}/${p.n}</span></td>
                ${m.tests.length > 1 ? `<td class="ti-sub">${esc(p.test)}</td>` : ''}
            </tr>`).join('')}</tbody>
        </table></div>`;
        if (m.shortPapers) pointsHtml += `<div class="ti-hint">${m.shortPapers} paper${m.shortPapers === 1 ? '' : 's'} checked with a short report ${m.shortPapers === 1 ? 'is' : 'are'} not counted here.</div>`;
    }
    return `<div class="ti-two">${typeTable ? `<div><h5>By question type</h5>${typeTable}</div>` : ''}<div><h5>Most-missed marking-scheme points</h5>${pointsHtml}</div></div>`;
}

function sparkline(tests) {
    if (tests.length < 2) return '';
    const w = 220, h = 52, pad = 8;
    const xs = tests.map((_, i) => pad + (i * (w - 2 * pad)) / (tests.length - 1));
    const ys = tests.map(t => h - pad - (Math.max(0, Math.min(100, t.pct)) / 100) * (h - 2 * pad));
    const path = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
    return `<svg class="ti-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Score trend">
        <path d="${path}" fill="none" stroke="#4f46e5" stroke-width="2"/>
        ${xs.map((x, i) => `<circle cx="${x.toFixed(1)}" cy="${ys[i].toFixed(1)}" r="3" fill="${bandColor(tests[i].pct)}"><title>${esc(tests[i].name)}: ${Math.round(tests[i].pct)}%</title></circle>`).join('')}
        ${xs.map((x, i) => `<text x="${x.toFixed(1)}" y="${(ys[i] > h / 2 ? ys[i] - 6 : ys[i] + 12).toFixed(1)}" text-anchor="${i === 0 ? 'start' : i === xs.length - 1 ? 'end' : 'middle'}" font-size="9" font-weight="700" fill="#334155">${i + 1}</text>`).join('')}
    </svg>`;
}

const scoreCls = (p) => ({ strong: 'ti-good', average: 'ti-avg', weak: 'ti-weak' }[bandOf(p)] || 'ti-none');
const scorePill = (p) => `<span class="ti-pill ti-score ${scoreCls(p)}">${pctText(p)}</span>`;

export function buildStudentCardHtml(st, model, { maxPoints = 10 } = {}) {
    const classType = new Map(model.types.map(t => [t.type, t.pct]));
    const topicInfo = new Map(model.topics.map(t => [t.topic, t]));
    const weak = st.weakTopics.filter(t => t.pct < WEAK_PCT);
    const strong = st.weakTopics.filter(t => isStrong(t.pct)).reverse();
    const missed = [...st.missed.values()];
    const trendTxt = st.trend === null ? '' : (st.trend >= 0 ? `<span style="color:#047857">▲ ${Math.round(st.trend)} pts</span>` : `<span style="color:#b91c1c">▼ ${Math.round(-st.trend)} pts</span>`);
    const latest = st.tests[st.tests.length - 1];
    const multiTest = model.tests.length > 1;

    return `
        <div class="ti-card-head">
            <div>
                <div class="ti-card-name">${esc(st.name)}</div>
                <div class="ti-sub">${esc(model.grade)} · ${esc(st.batch)} · ${st.tests.length} test${st.tests.length === 1 ? '' : 's'}</div>
            </div>
            <div class="ti-card-score" style="color:${bandColor(st.pct || 0)}">${pctText(st.pct)}<div class="ti-sub">${trendTxt || 'average'}</div></div>
        </div>

        <div class="ti-card-sec ti-next">
            <h5><span class="ti-ico">✅</span> Next steps</h5>
            <ol>${nextStepsFor(st, model).map(s => `<li>${s}</li>`).join('')}</ol>
        </div>

        <div class="ti-two ti-card-grid">
            <div class="ti-card-sec ti-sec-weak">
                <h5><span class="ti-ico">📉</span> Weak topics</h5>
                ${weak.length ? `<table class="ti-table ti-card-table"><thead><tr><th>Topic</th><th class="ti-num">Student</th><th class="ti-num">Marks</th><th class="ti-num">Class</th></tr></thead><tbody>
                    ${weak.map(t => { const info = topicInfo.get(t.topic); return `<tr><td>${esc(t.topic)}${info && info.pages.size ? `<div class="ti-sub">NCERT p. ${esc([...info.pages].join(', '))}</div>` : ''}</td><td class="ti-num">${scorePill(t.pct)}</td><td class="ti-num ti-marks">${fmtMarks(t.got)}/${fmtMarks(t.max)}</td><td class="ti-num ti-classval">${pctText(info ? info.pct : null)}</td></tr>`; }).join('')}
                </tbody></table>` : '<div class="ti-empty ti-ok">No weak topics.</div>'}
                ${strong.length ? `<div class="ti-strong"><div class="ti-strong-h"><span class="ti-ico">💪</span> Strong topics</div><div class="ti-strong-list">${strong.map(t => `<span class="ti-pill ti-good">${esc(t.topic)} · ${pctText(t.pct)}</span>`).join('')}</div></div>` : ''}
            </div>
            <div class="ti-card-sec ti-sec-types">
                <div class="ti-tt-types">
                    <h5><span class="ti-ico">🧩</span> Question types vs class</h5>
                    <table class="ti-table ti-card-table"><thead><tr><th>Type</th><th class="ti-num">Student</th><th class="ti-num">Class</th><th class="ti-num">Gap</th></tr></thead><tbody>
                        ${[...st.types.entries()].sort((a, b) => typeOrder(a[0]) - typeOrder(b[0])).map(([type, v]) => { const p = pct(v.got, v.max); const c = classType.get(type); const gap = (p === null || c === null || c === undefined) ? null : Math.round(p - c); return `<tr><td><b>${esc(type)}</b></td><td class="ti-num">${scorePill(p)}</td><td class="ti-num ti-classval">${pctText(c)}</td><td class="ti-num ti-gap ${gap === null ? '' : gap < 0 ? 'ti-gap-neg' : 'ti-gap-pos'}">${gap === null ? '—' : (gap > 0 ? '+' : gap < 0 ? '−' : '') + Math.abs(gap)}</td></tr>`; }).join('')}
                    </tbody></table>
                </div>
                ${st.tests.length > 1 ? `<div class="ti-tt-trend">
                    <h5><span class="ti-ico">📈</span> Trend</h5>
                    ${sparkline(st.tests)}
                    <table class="ti-table ti-card-table ti-trend-table"><tbody>${st.tests.map((t, i) => `<tr><td><span class="ti-trend-n">${i + 1}</span> ${esc(t.name)}</td><td class="ti-num">${scorePill(t.pct)}</td></tr>`).join('')}</tbody></table>
                </div>` : ''}
            </div>
        </div>

        ${missed.length ? `
        <div class="ti-card-sec ti-sec-points">
            <h5><span class="ti-ico">🔍</span> Marking-scheme points lost</h5>
            <table class="ti-table ti-card-table ti-points-table"><thead><tr><th>Point</th><th>Topic</th><th>Status</th><th>Why</th></tr></thead><tbody>
                ${missed.slice(0, maxPoints).map(p => `<tr><td>${esc(p.label)}${multiTest ? `<div class="ti-sub">${esc(p.test)}</div>` : ''}</td><td>${esc(p.topic)}</td><td><span class="ti-pill ti-${p.status === 'half' ? 'avg' : 'weak'}">${p.status === 'half' ? '½ Half' : '✗ Missing'}</span></td><td class="ti-why">${esc(p.reason)}</td></tr>`).join('')}
            </tbody></table>
            ${missed.length > maxPoints ? `<div class="ti-sub" style="margin-top:4px">+ ${missed.length - maxPoints} more point(s) — see the report card</div>` : ''}
        </div>` : ''}

        <div class="ti-card-actions no-print">
            <button type="button" class="ti-btn" data-ti-print="1">🖨️ Print / Save PDF</button>
            ${latest && latest.resultId ? `<button type="button" class="ti-btn ti-btn-light" data-ti-report="${esc(latest.resultId)}">📄 Latest report card</button>` : ''}
            <button type="button" class="ti-btn ti-btn-light" data-ti-close="1">Close</button>
        </div>`;
}

function render() {
    const root = document.getElementById('insightsRoot');
    if (!root) return;
    injectStyles();
    if (!state.grade) {
        const c = gradeCounts();
        state.grade = c['Class 12th'] > c['Class 10th'] ? 'Class 12th' : 'Class 10th';
    }
    const m = buildInsightsModel(state.results, state.sessions, state);
    state.model = m;
    ensureTopicMatch(m);

    const scope = `${state.grade}${state.subject !== 'all' ? ' · ' + state.subject : ''}${state.batch !== 'all' ? ' · Batch ' + groupFilterText(state.batch) : ''}`;
    root.innerHTML = `
        ${renderFilters()}
        ${!m.students.length ? `<div class="ti-empty">No evaluated results for ${esc(scope)} yet.</div>` : `
        <div class="ti-printbar">
            <button type="button" class="ti-btn" data-ti-printpage="class">🖨️ Print class page</button>
            <button type="button" class="ti-btn ti-btn-light" data-ti-printpage="cards">🖨️ Print class page + student cards (${m.students.length})</button>
            <button type="button" class="ti-btn ti-btn-wq" data-ti-wrongq="1" ${m.wrongQuestions.length ? '' : 'disabled'}>❌ Questions students got wrong (${m.wrongQuestions.length})</button>
            <span class="ti-sub">In the print window choose "Save as PDF" to get a file.</span>
        </div>
        ${renderKpis(m)}
        ${m.tests.length > 1 ? `
        <div class="ti-sec">
            <h4>📊 Test-by-test comparison <span class="ti-sub">${m.tests.length} tests, in date order</span></h4>
            <p class="ti-desc">How each student and each topic did in every selected test. Everything else on this page combines these tests.</p>
            ${renderCompare(m)}
        </div>` : ''}
        <div class="ti-sec">
            <h4>🔥 Where is ${esc(scope)} weak? <span class="ti-sub">${useChapterView(m) ? 'Chapter' : 'Topic'} × student</span></h4>
            <p class="ti-desc">Each cell is the student's marks in that ${useChapterView(m) ? 'chapter, across all the selected tests' : 'topic'}. Red and amber cells show exactly who needs help in what.</p>
            ${renderHeatmap(m)}
        </div>
        <div class="ti-sec">
            <h4>👥 Remedial groups <span class="ti-sub">who to re-teach, per topic</span></h4>
            <p class="ti-desc">Students below ${WEAK_PCT}% in a topic, weakest topic first — ready for a revision class. ${remedialGroups(m).length ? `<button type="button" class="ti-notes-btn ti-notes-all" data-ti-notes="all">📘 Notes for all remedial groups (${remedialGroups(m).length})</button>` : ''}</p>
            ${renderGroups(m)}
        </div>
        <div class="ti-sec">
            <h4>📚 Syllabus coverage <span class="ti-sub">${state.subject !== 'all' ? esc(state.subject) + ' · ' : ''}NCERT chapters</span></h4>
            <p class="ti-desc">Which chapters these tests have covered, how often, and how the class did, so chapters not tested yet stand out before the board exam. Marks are the marks on the question paper: an OR question counts once, and a question on two chapters is divided by its parts.</p>
            ${renderCoverage(m, state.subject)}
        </div>
        <div class="ti-sec">
            <h4>🧠 Knowledge gap or answer-writing gap?</h4>
            <p class="ti-desc">Accuracy by question type, and the marking-scheme points the class misses most.</p>
            ${renderPoints(m)}
        </div>
        <div class="ti-sec">
            <h4>🔬 Question analysis <span class="ti-sub">every question, in paper order</span></h4>
            <p class="ti-desc">How hard each question was, whether it separated strong from weak students, how many left it blank, and the wrong MCQ option most chosen.</p>
            ${renderQuestionAnalysis(m)}
        </div>
        <div class="ti-sec">
            <h4>⏭️ Skipped questions by student <span class="ti-sub">left blank, not answered wrongly</span></h4>
            <p class="ti-desc">Who leaves questions blank, how many marks that costs, and whether the blanks come at the end of the paper (time) or are spread out (didn't know).</p>
            ${renderSkipped(m)}
        </div>
        <div class="ti-sec">
            <h4>✏️ Marks changed by teachers <span class="ti-sub">after AI checking</span></h4>
            <p class="ti-desc">Questions where a teacher changed the AI's marks. If marks were mostly raised, the AI marked that question too strictly; if mostly lowered, too generously. Questions changed on many papers need a clearer marking scheme.</p>
            ${renderTeacherChanges(m)}
        </div>`}
    `;
}

function openStudentCard(key) {
    const st = state.model && state.model.studentByKey.get(key);
    if (!st) return;
    closeStudentCard();
    const overlay = document.createElement('div');
    overlay.id = 'tiCardOverlay';
    overlay.className = 'ti-overlay';
    overlay.innerHTML = `<div class="ti-card" role="dialog" aria-label="Student action card">${buildStudentCardHtml(st, state.model)}</div>`;
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay || e.target.closest('[data-ti-close]')) { closeStudentCard(); return; }
        if (e.target.closest('[data-ti-print]')) { printCard(st); return; }
        const rep = e.target.closest('[data-ti-report]');
        if (rep && typeof window.viewTestResultFromDrawer === 'function') {
            closeStudentCard();
            window.viewTestResultFromDrawer(rep.dataset.tiReport);
        }
    });
    document.body.appendChild(overlay);
}

function closeStudentCard() {
    document.getElementById('tiCardOverlay')?.remove();
}

// ---------- syllabus coverage ----------
// For one subject: every NCERT chapter of the syllabus (js/syllabus.js), how often it was
// tested in the selected tests, how many questions and marks, the class score and when it
// was last tested, so untested chapters stand out. Each question goes to a chapter by its own
// chapter tag, the AI's chapter match for its topic, or the topic name itself. The options of an
// internal choice count once, and a question on two chapters is divided by the marks of its parts.

/** Coverage of a subject's syllabus by the tests in the model (exported for tests). */
export function syllabusCoverage(m, chapters, chapterOf = () => null) {
    const rows = new Map(chapters.map(c => [c.name, { name: c.name, book: c.book, tests: new Map(), refs: [], got: 0, max: 0, topics: [], last: 0 }]));
    const unmatched = [];
    m.topics.forEach(t => {
        const left = [];
        t.qRefs.forEach(qr => {
            let hit = null;
            for (const l of [qr.chapter, chapterOf(t.topic), ...(t.chapters || []), t.topic].filter(Boolean)) { hit = matchSyllabusChapter(l, chapters); if (hit) break; }
            if (!hit) { left.push(qr); return; }
            const R = rows.get(hit.name);
            R.got += qr.got; R.max += qr.possible;
            if (!R.topics.includes(t.topic)) R.topics.push(t.topic);
            R.refs.push(qr);
            R.tests.set(qr.testId, qr.testName);
            R.last = Math.max(R.last, qr.testTime || 0);
        });
        if (left.length) unmatched.push({ topic: t.topic, marks: onPaper(left).marks });
    });
    const list = [...rows.values()].map(({ refs, ...R }) => ({ ...R, ...onPaper(refs), times: R.tests.size, pct: pct(R.got, R.max), testNames: [...R.tests.values()] }));
    const tested = list.filter(c => c.times);
    return {
        chapters: list,
        tested: tested.length,
        total: list.length,
        untested: list.filter(c => !c.times),
        unmatched: unmatched.sort((a, b) => b.marks - a.marks)
    };
}

function coverageChapterOf(topic) {
    return chapterOfTopic(topic);
}

export function renderCoverage(m, subject, { chapterOf = coverageChapterOf } = {}) {
    if (!subject || subject === 'all') return '<div class="ti-empty">Pick a subject above to see how much of its syllabus these tests have covered.</div>';
    const chapters = syllabusChapters(m.grade, subject);
    if (!chapters.length) return `<div class="ti-empty">No chapter list for ${esc(m.grade)} ${esc(subject)} yet (add it in js/syllabus.js).</div>`;
    const cov = syllabusCoverage(m, chapters, chapterOf);
    const dateOf = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
    const books = new Map();
    cov.chapters.forEach(c => { const b = books.get(c.book) || []; b.push(c); books.set(c.book, b); });
    const many = books.size > 1;
    const rows = [...books.entries()].map(([book, list]) => `
        ${many ? `<tr class="cov-book"><td colspan="5">${esc(book)} <span class="ti-sub">${list.filter(c => c.times).length} of ${list.length} tested</span></td></tr>` : ''}
        ${list.map(c => `<tr class="${c.times ? '' : 'cov-none'}">
            <td>${esc(c.name)}</td>
            <td>${c.times ? `<span title="${esc(c.testNames.join(', '))}">${c.times} test${c.times === 1 ? '' : 's'}</span>` : '<span class="ti-pill ti-weak">Not tested yet</span>'}</td>
            <td class="ti-num">${c.times ? `${c.questions} <span class="ti-sub">· ${fmtMarks(c.marks)} marks</span>` : ''}</td>
            <td class="ti-num">${c.times ? scorePill(c.pct) : ''}</td>
            <td class="ti-sub">${c.times ? esc(dateOf(c.last)) : ''}</td>
        </tr>`).join('')}`).join('');
    const share = cov.total ? Math.round((cov.tested / cov.total) * 100) : 0;
    return `
        <div class="sk-summary">
            <span><b>${cov.tested}</b> of ${cov.total} chapters tested (${share}%)</span>
            ${cov.untested.length ? `<span class="ti-pill ti-weak">${cov.untested.length} not tested yet</span>` : '<span class="ti-pill ti-good">✅ every chapter tested</span>'}
            <span class="cov-bar"><span style="width:${share}%"></span></span>
        </div>
        <div class="ti-scroll"><table class="ti-table cov-table">
            <thead><tr><th>Chapter</th><th>Tested in</th><th class="ti-num">Questions</th><th class="ti-num">Class score</th><th>Last tested</th></tr></thead>
            <tbody>${rows}</tbody>
        </table></div>
        ${cov.unmatched.length ? `<div class="ti-hint">Not placed in a chapter: ${cov.unmatched.slice(0, 8).map(u => esc(u.topic)).join(', ')}${cov.unmatched.length > 8 ? ` and ${cov.unmatched.length - 8} more` : ''}. ${m.tests.length > 1 ? 'Topics are put under chapters by AI when two or more tests are ticked.' : 'Tick two or more tests to let AI put topics under their chapters.'}</div>` : ''}`;
}

// ---------- skipped questions by student ----------
// A question is "skipped" when the student left it blank (same rule as the report card),
// not when they answered it wrongly. Where the blanks sit in the paper hints at the cause:
//   - most of them in the last quarter of the paper  -> may be running out of time
//   - spread through the paper                       -> likely did not know those answers
// The pattern needs 2+ blanks; one blank says too little.

export const SKIP_LATE_POS = 0.75;   // a blank in the last quarter of the paper is "late"
export const SKIP_LATE_SHARE = 0.6;  // this share of late blanks reads as time trouble

/** Skipped-question summary for one student (exported for tests). */
export function skipSummaryFor(st) {
    const skips = st.skips || [];
    const marks = skips.reduce((a, s) => a + s.max, 0);
    const late = skips.filter(s => s.pos >= SKIP_LATE_POS).length;
    const pattern = skips.length < 2 ? '' : late / skips.length >= SKIP_LATE_SHARE ? 'end' : 'spread';
    return { count: skips.length, of: st.qCount || 0, marks, late, pattern, skips };
}

export function skippedStudents(m) {
    return m.students
        .map(st => ({ st, s: skipSummaryFor(st) }))
        .filter(x => x.s.count)
        .sort((a, b) => b.s.count - a.s.count || b.s.marks - a.s.marks || a.st.name.localeCompare(b.st.name));
}

const PATTERN_TEXT = {
    end: ['ti-avg', '⏱️ Near the end', 'Most blanks are in the last quarter of the paper: may be running out of time.'],
    spread: ['ti-weak', '❓ Spread out', 'Blanks are spread through the paper: likely did not know these answers.']
};

export function renderSkipped(m) {
    const list = skippedStudents(m);
    if (!list.length) return '<div class="ti-empty ti-ok">✅ No student left a question blank.</div>';
    const multi = m.tests.length > 1;
    const nEnd = list.filter(x => x.s.pattern === 'end').length;
    const nSpread = list.filter(x => x.s.pattern === 'spread').length;
    return `
        <div class="sk-summary">
            <span><b>${list.length}</b> of ${m.students.length} student${m.students.length === 1 ? '' : 's'} left at least one question blank</span>
            ${nEnd ? `<span class="ti-pill ti-avg">⏱️ ${nEnd} student${nEnd === 1 ? '' : 's'} may be running out of time</span>` : ''}
            ${nSpread ? `<span class="ti-pill ti-weak">❓ ${nSpread} student${nSpread === 1 ? ' skips' : 's skip'} questions they may not know</span>` : ''}
        </div>
        <div class="ti-scroll"><table class="ti-table sk-table">
            <thead><tr><th>Student</th><th class="ti-num">Skipped</th><th class="ti-num">Marks left blank</th><th>Where in the paper</th><th>Questions left blank</th></tr></thead>
            <tbody>${list.map(({ st, s }) => {
                const p = PATTERN_TEXT[s.pattern];
                const byTest = new Map();
                s.skips.forEach(k => { const e = byTest.get(k.testId) || { name: k.testName, qs: [] }; e.qs.push(k.qNum); byTest.set(k.testId, e); });
                const qs = [...byTest.values()].map(e => `${multi ? `<span class="ti-sub">${esc(e.name)}:</span> ` : ''}${e.qs.slice().sort(naturalQSort).map(esc).join(', ')}`).join('<br>');
                return `<tr>
                    <td class="ti-name"><button type="button" class="ti-link" data-ti-student="${esc(st.key)}">${esc(st.name)}</button><div class="ti-sub">${esc(st.batch)}</div></td>
                    <td class="ti-num"><b>${s.count}</b> <span class="ti-sub">of ${s.of}</span></td>
                    <td class="ti-num">${fmtMarks(s.marks)}</td>
                    <td>${p ? `<span class="ti-pill ${p[0]}" title="${esc(p[2])}">${p[1]}</span>` : '<span class="ti-sub">—</span>'}</td>
                    <td class="sk-qs">${qs}</td>
                </tr>`; }).join('')}</tbody>
        </table></div>
        <div class="ti-hint">⏱️ Near the end: most blanks are in the last quarter of the paper, so give timed practice papers. ❓ Spread out: likely did not know those answers, so revise those topics and encourage a partial answer, which can still earn marks.</div>`;
}

// ---------- question analysis ----------
// For every question of every selected test:
//   - class score and difficulty, on the shared bands (Easy 75%+, Medium 50–74%, Hard below 50%)
//   - does it separate strong and weak students? Top ~27% of the class (by test score)
//     minus bottom ~27%, on this question, in percentage points. Needs 6+ students.
//     Negative = weak students did better: the question or its marking may be off.
//   - how many students left it blank (skipped), not just got it wrong
//   - MCQs: the wrong option most students chose (a common misconception)

export const QA_HARD_PCT = WEAK_BELOW;              // same bands as every other page
export const QA_EASY_PCT = STRONG_THRESHOLD * 100;
export const QA_MIN_STUDENTS = 6;

const optLetter = (v) => { const m = String(v || '').trim().match(/^\(?([A-Da-d])\)?(?![a-z])/); return m ? m[1].toUpperCase() : ''; };

/** Per-question statistics from the rows collected in buildInsightsModel (exported for tests). */
export function analyseQuestion(Q) {
    const rows = Q.rows;
    const n = rows.length;
    const got = rows.reduce((a, r) => a + r.score, 0);
    const max = rows.reduce((a, r) => a + r.max, 0);
    const qPct = pct(got, max);
    const difficulty = qPct === null ? '' : qPct >= QA_EASY_PCT ? 'Easy' : qPct >= QA_HARD_PCT ? 'Medium' : 'Hard';

    let separation = null, strongPct = null, weakPct = null;
    const ranked = rows.filter(r => r.testPct !== null && r.testPct !== undefined).sort((a, b) => b.testPct - a.testPct);
    if (ranked.length >= QA_MIN_STUDENTS) {
        const k = Math.max(2, Math.round(ranked.length * 0.27));
        const avg = (list) => pct(list.reduce((a, r) => a + r.score, 0), list.reduce((a, r) => a + r.max, 0)) || 0;
        strongPct = avg(ranked.slice(0, k));
        weakPct = avg(ranked.slice(-k));
        separation = strongPct - weakPct;
    }
    const separates = separation === null ? '' : separation < 0 ? 'reverse' : separation < 15 ? 'low' : separation < 30 ? 'ok' : 'good';

    const skipped = rows.filter(r => r.blank).map(r => r.name).sort((a, b) => a.localeCompare(b));

    let trap = null;
    const isMcq = Boolean(Q.correct) || rows.some(r => r.opt);
    if (isMcq) {
        const tally = new Map();
        rows.forEach(r => {
            if (!r.opt || r.score >= r.max || (Q.correct && r.opt === Q.correct)) return;
            tally.set(r.opt, (tally.get(r.opt) || 0) + 1);
        });
        const top = [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
        if (top) trap = { opt: top[0], count: top[1] };
    }
    return {
        testId: Q.testId, testName: Q.testName, testTime: Q.testTime, qNum: Q.qNum, topic: Q.topic, max: Q.max,
        n, pct: qPct, difficulty, separation, strongPct, weakPct, separates, skipped, isMcq, correct: Q.correct || '', trap,
        paperKeys: rows.map(r => r.key), editedKeys: rows.filter(r => r.edit).map(r => r.key),
        ...editStats(rows)
    };
}

/** Short "what to look at" lists for the top of the section (exported for tests). */
export function questionFlags(list) {
    const many = new Set(list.map(q => q.testId)).size > 1;
    const lbl = (q) => `${q.qNum}${many ? ` (${q.testName})` : ''}`;
    return {
        hard: list.filter(q => q.difficulty === 'Hard').sort((a, b) => a.pct - b.pct).map(q => ({ q, label: lbl(q), note: pctText(q.pct) })),
        reverse: list.filter(q => q.separates === 'reverse').sort((a, b) => a.separation - b.separation).map(q => ({ q, label: lbl(q), note: `strong ${pctText(q.strongPct)} · weak ${pctText(q.weakPct)}` })),
        skipped: list.filter(q => q.skipped.length >= Math.max(2, Math.ceil(q.n * 0.2))).sort((a, b) => b.skipped.length - a.skipped.length).map(q => ({ q, label: lbl(q), note: `${q.skipped.length} of ${q.n}` })),
        traps: list.filter(q => q.trap && q.trap.count >= Math.max(2, Math.ceil(q.n * 0.3))).sort((a, b) => b.trap.count - a.trap.count).map(q => ({ q, label: lbl(q), note: `${q.trap.count} chose (${q.trap.opt})` }))
    };
}

const SEP_TEXT = {
    good: ['ti-good', '✓ Yes'],
    ok: ['ti-avg', 'Somewhat'],
    low: ['ti-neutral', 'Hardly'],
    reverse: ['ti-weak', '⚠ Reverse']
};
const DIFF_CLS = { Easy: 'ti-good', Medium: 'ti-avg', Hard: 'ti-weak' };

function renderFlagList(title, hint, items, max = 6) {
    if (!items.length) return '';
    const shown = items.slice(0, max);
    return `<div class="qa-flag"><div class="qa-flag-h">${title}</div><div class="qa-flag-items">${shown.map(f => `<span class="qa-chip"><b>${esc(f.label)}</b> ${esc(f.note)}</span>`).join('')}${items.length > max ? `<span class="ti-sub">+${items.length - max} more</span>` : ''}</div><div class="ti-sub">${hint}</div></div>`;
}

export function renderQuestionAnalysis(m) {
    const list = m.questionStats || [];
    if (!list.length) return '<div class="ti-empty">No question data for this choice.</div>';
    const f = questionFlags(list);
    const flags = [
        renderFlagList('🧗 Hardest questions', `Class scored below ${QA_HARD_PCT}%. Re-teach these first.`, f.hard),
        renderFlagList('⚠ Check these questions', 'Weak students did better than strong ones. The question may be unclear, or the marking may be off.', f.reverse),
        renderFlagList('⏭️ Often skipped', 'Left blank by many students. Often a time-management or confidence problem, not just a knowledge gap.', f.skipped),
        renderFlagList('🪤 MCQ traps', 'Many students chose the same wrong option. Talk through why that option is wrong.', f.traps)
    ].filter(Boolean).join('');
    const tests = new Map();
    list.forEach(q => { const t = tests.get(q.testId) || { name: q.testName, qs: [] }; t.qs.push(q); tests.set(q.testId, t); });
    const many = tests.size > 1;
    const anyMcq = list.some(q => q.isMcq);
    const tables = [...tests.values()].map(t => `
        ${many ? `<h5 class="qa-test-h">${esc(t.name)}</h5>` : ''}
        <div class="ti-scroll"><table class="ti-table qa-table">
            <thead><tr><th>Q</th><th>Topic</th><th class="ti-num">Marks</th><th class="ti-num">Class score</th><th>Difficulty</th><th title="Did the strongest students score more on it than the weakest?">Separates strong &amp; weak?</th><th class="ti-num">Skipped</th>${anyMcq ? '<th>Most-chosen wrong option</th>' : ''}</tr></thead>
            <tbody>${t.qs.slice().sort((a, b) => naturalQSort(a.qNum, b.qNum)).map(q => {
                const sep = SEP_TEXT[q.separates];
                return `<tr>
                <td><b>${esc(q.qNum)}</b></td>
                <td>${esc(q.topic)}</td>
                <td class="ti-num">${fmtMarks(q.max)}</td>
                <td class="ti-num">${scorePill(q.pct)}</td>
                <td>${q.difficulty ? `<span class="ti-pill ${DIFF_CLS[q.difficulty]}">${q.difficulty}</span>` : '—'}</td>
                <td>${sep ? `<span class="ti-pill ${sep[0]}" title="Strongest students scored ${pctText(q.strongPct)} on it, weakest ${pctText(q.weakPct)}">${sep[1]}</span>` : `<span class="ti-sub" title="Needs ${QA_MIN_STUDENTS}+ students">—</span>`}</td>
                <td class="ti-num">${q.skipped.length ? `<span class="qa-skip" title="${esc(q.skipped.join(', '))}">${q.skipped.length}</span>` : '<span class="ti-sub">0</span>'}</td>
                ${anyMcq ? `<td>${q.trap ? `<b>(${esc(q.trap.opt)})</b> <span class="ti-sub">${q.trap.count} student${q.trap.count === 1 ? '' : 's'}${q.correct ? ` · correct (${esc(q.correct)})` : ''}</span>` : (q.isMcq ? '<span class="ti-sub">—</span>' : '')}</td>` : ''}
            </tr>`; }).join('')}</tbody>
        </table></div>`).join('');
    return `${flags ? `<div class="qa-flags">${flags}</div>` : '<div class="ti-empty ti-ok">✅ No problem questions: none too hard, none reversed, none often skipped.</div>'}${tables}`;
}

// ---------- marks changed by teachers ----------
// When a teacher changes a question's marks after AI checking (Test Results or Review
// Warnings), the AI's mark is kept on the question (teacherEdited.originalScore).
// Here: how often that happened, on which questions, and in which direction —
// raised most of the time = the AI marked that question too strictly; lowered = too
// generously. Questions changed on many papers need a clearer marking scheme.
// Edits to a paper's total alone keep no per-question record and are not counted.

export const TC_FLAG_SHARE = 0.3;   // changed on 30%+ of papers (and 2+) = look at its marking scheme

const editOf = (q) => {
    const te = q.teacherEdited;
    if (!te) return null;
    const from = Number(te.originalScore);
    return { from: Number.isFinite(from) ? from : null, to: q.score };
};

/** Teacher changes on one question's rows (part of analyseQuestion; exported for tests). */
export function editStats(rows) {
    const edited = rows.filter(r => r.edit);
    const known = edited.filter(r => r.edit.from !== null);
    const raised = known.filter(r => r.edit.to > r.edit.from);
    const lowered = known.filter(r => r.edit.to < r.edit.from);
    const avg = (list, f) => (list.length ? list.reduce((a, r) => a + f(r), 0) / list.length : null);
    // two-thirds or more of the changes one way decides it
    const moved = raised.length + lowered.length;
    const direction = !moved ? '' : raised.length / moved >= 2 / 3 ? 'strict' : lowered.length / moved >= 2 / 3 ? 'generous' : 'mixed';
    return {
        edits: edited.length,
        raised: raised.length,
        lowered: lowered.length,
        marksUp: raised.reduce((a, r) => a + (r.edit.to - r.edit.from), 0),
        marksDown: lowered.reduce((a, r) => a + (r.edit.from - r.edit.to), 0),
        aiAvg: avg(known, r => r.edit.from),
        teacherAvg: avg(known, r => r.edit.to),
        direction,
        editedNames: edited.map(r => r.name).sort((a, b) => a.localeCompare(b))
    };
}

/** Summary of teacher changes across the selection (exported for tests). */
export function teacherChanges(m) {
    const qs = (m.questionStats || []).filter(q => q.edits);
    const papersByTest = new Map();
    (m.questionStats || []).forEach(q => {
        const t = papersByTest.get(q.testId) || { testId: q.testId, name: q.testName, time: q.testTime, papers: new Set(), edited: new Set(), questions: 0, net: 0 };
        q.paperKeys.forEach(k => t.papers.add(k));
        q.editedKeys.forEach(k => t.edited.add(k));
        if (q.edits) { t.questions += 1; t.net += q.marksUp - q.marksDown; }
        papersByTest.set(q.testId, t);
    });
    const tests = [...papersByTest.values()].sort((a, b) => a.time - b.time)
        .map(t => ({ testId: t.testId, name: t.name, papers: t.papers.size, edited: t.edited.size, questions: t.questions, net: t.net }));
    return {
        questions: qs.slice().sort((a, b) => b.edits - a.edits || (b.edits / b.n) - (a.edits / a.n) || naturalQSort(a.qNum, b.qNum)),
        flagged: qs.filter(q => q.edits >= 2 && q.edits / q.n >= TC_FLAG_SHARE),
        tests,
        papers: tests.reduce((a, t) => a + t.papers, 0),
        papersEdited: tests.reduce((a, t) => a + t.edited, 0),
        raised: qs.reduce((a, q) => a + q.raised, 0),
        lowered: qs.reduce((a, q) => a + q.lowered, 0),
        marksUp: qs.reduce((a, q) => a + q.marksUp, 0),
        marksDown: qs.reduce((a, q) => a + q.marksDown, 0)
    };
}

const DIRECTION_TEXT = {
    strict: ['ti-avg', 'Too strict', 'Teachers mostly raised the AI\'s marks here'],
    generous: ['ti-weak', 'Too generous', 'Teachers mostly lowered the AI\'s marks here'],
    mixed: ['ti-neutral', 'Mixed', 'Teachers raised some marks and lowered others']
};

export function renderTeacherChanges(m) {
    const tc = teacherChanges(m);
    if (!tc.questions.length) return '<div class="ti-empty ti-ok">✅ No marks were changed by teachers in these tests.</div>';
    const multi = tc.tests.length > 1;
    const fmtSigned = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + fmtMarks(Math.abs(v));
    const qLbl = (q) => `${q.qNum}${multi ? ` (${q.testName})` : ''}`;
    return `
        <div class="sk-summary">
            <span>Teachers changed marks on <b>${tc.questions.length}</b> question${tc.questions.length === 1 ? '' : 's'}, in <b>${tc.papersEdited}</b> of ${tc.papers} paper${tc.papers === 1 ? '' : 's'}</span>
            ${tc.raised ? `<span class="ti-pill ti-good">▲ raised ${tc.raised}× (+${fmtMarks(tc.marksUp)} marks)</span>` : ''}
            ${tc.lowered ? `<span class="ti-pill ti-weak">▼ lowered ${tc.lowered}× (−${fmtMarks(tc.marksDown)} marks)</span>` : ''}
        </div>
        ${tc.flagged.length ? `<div class="qa-flags"><div class="qa-flag">
            <div class="qa-flag-h">📝 Look at these marking schemes</div>
            <div class="qa-flag-items">${tc.flagged.map(q => `<span class="qa-chip"><b>${esc(qLbl(q))}</b> changed on ${q.edits} of ${q.n}</span>`).join('')}</div>
            <div class="ti-sub">Teachers changed the AI's marks on ${Math.round(TC_FLAG_SHARE * 100)}%+ of papers. Make the scheme's points and their marks clearer, then re-create the test cache.</div>
        </div></div>` : ''}
        <div class="ti-scroll"><table class="ti-table">
            <thead><tr><th>Q</th><th>Topic</th>${multi ? '<th>Test</th>' : ''}<th class="ti-num">Changed on</th><th class="ti-num">AI → teacher (average)</th><th class="ti-num">Raised / lowered</th><th>AI was…</th></tr></thead>
            <tbody>${tc.questions.map(q => {
                const d = DIRECTION_TEXT[q.direction];
                return `<tr>
                <td><b>${esc(q.qNum)}</b></td>
                <td>${esc(q.topic)}</td>
                ${multi ? `<td class="ti-sub">${esc(q.testName)}</td>` : ''}
                <td class="ti-num" title="${esc(q.editedNames.join(', '))}"><b>${q.edits}</b> <span class="ti-sub">of ${q.n}</span></td>
                <td class="ti-num">${q.aiAvg === null ? '—' : `${fmtMarks(Math.round(q.aiAvg * 10) / 10)} → <b>${fmtMarks(Math.round(q.teacherAvg * 10) / 10)}</b> <span class="ti-sub">/ ${fmtMarks(q.max)}</span>`}</td>
                <td class="ti-num">${q.raised ? `<span class="tc-up">▲${q.raised}</span>` : ''} ${q.lowered ? `<span class="tc-down">▼${q.lowered}</span>` : ''}${!q.raised && !q.lowered ? '<span class="ti-sub">points only</span>' : ''}</td>
                <td>${d ? `<span class="ti-pill ${d[0]}" title="${esc(d[2])}">${d[1]}</span>` : '<span class="ti-sub">—</span>'}</td>
            </tr>`; }).join('')}</tbody>
        </table></div>
        ${multi ? `<h5 class="qa-test-h">By test</h5>
        <div class="ti-scroll"><table class="ti-table">
            <thead><tr><th>Test</th><th class="ti-num">Papers changed</th><th class="ti-num">Questions changed</th><th class="ti-num">Net marks change</th></tr></thead>
            <tbody>${tc.tests.map(t => `<tr><td>${esc(t.name)}</td><td class="ti-num">${t.edited} <span class="ti-sub">of ${t.papers}</span></td><td class="ti-num">${t.questions}</td><td class="ti-num">${t.questions ? fmtSigned(t.net) : '—'}</td></tr>`).join('')}</tbody>
        </table></div>` : ''}
        <div class="ti-hint">Hover "Changed on" for the students. Only question marks changed after AI checking are counted; a change to a paper's total alone is not recorded per question.</div>`;
}

// ---------- questions students got wrong ----------
// One entry per question where at least one student lost marks: the question text
// (from the test's question paper — never the answer or marking scheme) and the
// names of those students. Grouped by test; in each test the question most students
// got wrong comes first (ties in question-paper order).
// Filtered to one student: only that student's wrong questions, in question-paper order.

/** Students with at least one wrong question, A–Z, with how many (exported for tests). */
export function wrongQuestionStudents(m) {
    const by = new Map();
    (m.wrongQuestions || []).forEach(q => q.wrong.forEach(s => {
        const e = by.get(s.key) || { key: s.key, name: s.name, count: 0 };
        e.count += 1;
        by.set(s.key, e);
    }));
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Data for the "Questions students got wrong" list (exported for tests).
 * student: a student key to show only that student's wrong questions.
 */
export function buildWrongQuestionsData(m, sessions = [], { student = '' } = {}) {
    const sessById = new Map((sessions || []).map(s => [s.id, s]));
    const tests = new Map();
    (m.wrongQuestions || []).forEach(q => {
        const wrong = student ? q.wrong.filter(s => s.key === student) : q.wrong;
        if (!wrong.length) return;
        const session = sessById.get(q.sessionId) || null;
        const text = questionTextFor(session, q.qNum) || String(q.questionText || '').replace(/\s+/g, ' ').trim();
        const t = tests.get(q.testId) || { testId: q.testId, testName: q.testName, questions: [] };
        t.questions.push({ qNum: q.qNum, text, max: q.max, topic: q.topic, n: q.n, avg: q.n ? q.got / q.n : 0, wrong });
        tests.set(q.testId, t);
    });
    const list = [...tests.values()];
    if (student) list.forEach(t => t.questions.sort((a, b) => naturalQSort(a.qNum, b.qNum)));
    return list;
}

const qLabel = (qNum) => (/^q/i.test(String(qNum)) ? String(qNum) : `Q${qNum}`);
/** Class average on one question, e.g. "1.53 / 3 (51%)". Counts every student who took the test, blanks as 0. */
const avgText = (q) => `${fmtMarks(Math.round(q.avg * 100) / 100)} / ${fmtMarks(q.max)} (${pctText(pct(q.avg, q.max))})`;
const nQuestions = (data) => data.reduce((a, t) => a + t.questions.length, 0);

/** studentName: set when the list is filtered to one student (no names or counts per question). */
export function renderWrongQuestions(data, { print = false, studentName = '' } = {}) {
    if (!data.length) return `<div class="ti-empty ti-ok">${studentName ? `${esc(studentName)} got` : 'Every student got'} full marks on every question.</div>`;
    const many = data.length > 1;
    const nQ = nQuestions(data);
    return `${studentName ? `<h4 class="wq-student-h">${esc(studentName)} <span class="ti-sub">${nQ} question${nQ === 1 ? '' : 's'} to revise</span></h4>` : ''}`
        + data.map(t => `
        <div class="wq-test">
            ${many ? `<h4 class="wq-test-h">${esc(t.testName || 'Test')} <span class="ti-sub">${t.questions.length} question${t.questions.length === 1 ? '' : 's'}</span></h4>` : ''}
            ${t.questions.map(q => `
            <div class="wq-item">
                <div class="wq-q"><span class="wq-num">${esc(qLabel(q.qNum))}</span><span class="wq-text">${q.text ? esc(q.text) : '<span class="ti-sub">(question text not saved for this test)</span>'}</span>${studentName ? '' : `<span class="wq-count" title="${q.wrong.length} of ${q.n} students lost marks">${q.wrong.length} wrong</span>`}</div>
                ${studentName ? '' : `<div class="wq-avg" title="Average marks of all ${q.n} students who took this test">Class average: <b style="color:${bandColor(pct(q.avg, q.max))}">${avgText(q)}</b></div>`}
                <div class="wq-meta ti-sub">${fmtMarks(q.max)} mark${q.max === 1 ? '' : 's'}${q.topic ? ' · ' + esc(q.topic) : ''}${studentName ? '' : ` · ${q.wrong.length} of ${q.n} student${q.n === 1 ? '' : 's'} lost marks`}</div>
                ${studentName ? '' : `<div class="wq-names">${q.wrong.map(s => `<span class="wq-name">${esc(s.name)}</span>`).join(print ? ', ' : '')}</div>`}
            </div>`).join('')}
        </div>`).join('');
}

/** Plain-text version for copying into WhatsApp etc. (exported for tests) */
export function wrongQuestionsText(data, { studentName = '' } = {}) {
    const body = data.map(t => [
        data.length > 1 ? `*${t.testName || 'Test'}*` : '',
        ...t.questions.map(q => `${qLabel(q.qNum)}. ${q.text || '(question text not saved)'}${studentName ? '' : `\nClass average: ${avgText(q)}\n${q.wrong.length} wrong: ${q.wrong.map(s => s.name).join(', ')}`}`)
    ].filter(Boolean).join(studentName ? '\n' : '\n\n')).join('\n\n');
    return studentName ? `*${studentName}* – questions to revise\n\n${body}` : body;
}

const wq = { student: '' }; // student key picked in the panel ('' = all students)

function wrongQuestionsView() {
    const m = state.model;
    const students = wrongQuestionStudents(m);
    if (wq.student && !students.some(s => s.key === wq.student)) wq.student = '';
    const studentName = wq.student ? (students.find(s => s.key === wq.student)?.name || '') : '';
    const data = buildWrongQuestionsData(m, state.sessions, { student: wq.student });
    return { students, studentName, data };
}

function renderWrongPanel() {
    const overlay = document.getElementById('tiWrongOverlay');
    if (!overlay || !state.model) return;
    const { students, studentName, data } = wrongQuestionsView();
    const nQ = nQuestions(data);
    overlay.querySelector('#tiWrongSub').textContent = studentName
        ? `${nQ} question${nQ === 1 ? '' : 's'} · ${studentName} · question-paper order`
        : `${nQ} question${nQ === 1 ? '' : 's'} · most wrong first · students who lost any marks`;
    overlay.querySelector('#tiWrongStudent').innerHTML = `<option value="">All students (${students.length})</option>`
        + students.map(s => `<option value="${esc(s.key)}" ${s.key === wq.student ? 'selected' : ''}>${esc(s.name)} (${s.count})</option>`).join('');
    overlay.querySelector('#tiWrongBody').innerHTML = renderWrongQuestions(data, { studentName });
}

function openWrongQuestions() {
    if (!state.model) return;
    closeWrongQuestions();
    wq.student = '';
    const overlay = document.createElement('div');
    overlay.id = 'tiWrongOverlay';
    overlay.className = 'ti-overlay';
    overlay.innerHTML = `
        <div class="ti-card tn-panel" role="dialog" aria-label="Questions students got wrong">
            <div class="tn-panel-head">
                <div><b>❌ Questions students got wrong</b> <span class="ti-sub" id="tiWrongSub"></span></div>
                <div class="tn-panel-actions">
                    <button type="button" class="ti-btn" data-wq-print="1">🖨️ Print / Save PDF</button>
                    <button type="button" class="ti-btn ti-btn-light" data-wq-copy="1">📋 Copy</button>
                    <button type="button" class="ti-btn ti-btn-light" data-wq-close="1">Close</button>
                </div>
            </div>
            <label class="wq-filter">Student <select id="tiWrongStudent"></select></label>
            <div id="tiWrongBody"></div>
        </div>`;
    overlay.addEventListener('change', (e) => {
        if (e.target.id === 'tiWrongStudent') { wq.student = e.target.value; renderWrongPanel(); }
    });
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay || e.target.closest('[data-wq-close]')) { closeWrongQuestions(); return; }
        if (e.target.closest('[data-wq-print]')) { printWrongQuestions(); return; }
        const cp = e.target.closest('[data-wq-copy]');
        if (cp) {
            const { studentName, data } = wrongQuestionsView();
            const text = wrongQuestionsText(data, { studentName });
            const done = () => { cp.textContent = '✅ Copied'; setTimeout(() => { cp.textContent = '📋 Copy'; }, 1500); };
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(() => window.prompt('Copy this list:', text));
            else window.prompt('Copy this list:', text);
        }
    });
    document.body.appendChild(overlay);
    renderWrongPanel();
}

function closeWrongQuestions() {
    document.getElementById('tiWrongOverlay')?.remove();
}

/** Printable document for the wrong-questions list. Exported for tests. */
export function buildWrongQuestionsPrintHtml(data, info, { studentName = '' } = {}) {
    const title = studentName ? `Questions to Revise - ${studentName}` : 'Questions Students Got Wrong';
    return printDocShell(title,
        `<div class="tip-wq">${brandHtml(studentName ? 'Questions to Revise' : 'Questions Students Got Wrong', info)}${renderWrongQuestions(data, { print: true, studentName })}</div>`);
}

function printWrongQuestions() {
    const { studentName, data } = wrongQuestionsView();
    const info = printScopeInfo(state.model);
    const what = studentName ? `Questions to Revise - ${studentName}` : 'Questions Students Got Wrong';
    printDocument(buildWrongQuestionsPrintHtml(data, info, { studentName }), `${what} - ${info.grade}${state.subject !== 'all' ? ' ' + state.subject : ''}`);
}

// ---------- teaching notes for remedial groups ----------
// Built from the teacher's own marking scheme + how the class answered (no AI).
// Optional "✨ Simple explanation" uses the low-cost Flash model once per topic
// per test and is saved on the test session (teachingNotes.<topicKey>).

export function topicNoteKey(topic) {
    return String(topic || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'topic';
}

function questionTextFor(session, qNum) {
    if (!session) return '';
    const qs = session.questions;
    let text = '';
    if (Array.isArray(qs)) {
        const digits = String(qNum).match(/\d+/)?.[0];
        const hit = qs.find(x => x && String(x.questionNumber || x.id || x.qNo || '').replace(/\D/g, '') === digits);
        text = hit ? (hit.text || hit.question || hit.questionText || '') : '';
    } else if (typeof qs === 'string' && qs.trim()) {
        const block = getSchemeBlock(qs, qNum);
        text = block.replace(/^[#*\s>\-•\[(]*(?:Q|Question)\s*\.?\s*\d+\S*\s*/i, '').replace(/^\[[^\]]*\]\s*/, '');
    }
    text = text.replace(/\s+/g, ' ').trim();
    return text.length > 600 ? text.slice(0, 597) + '…' : text;
}

/** Everything the notes need for one remedial topic (exported for tests). */
export function buildTopicNotesData(t, sessions = []) {
    const sessById = new Map((sessions || []).map(s => [s.id, s]));
    const items = [...(t.qRefs ? t.qRefs.values() : [])]
        .sort((a, b) => (a.testTime - b.testTime) || naturalQSort(a.qNum, b.qNum))
        .map(qr => {
            const session = sessById.get(qr.sessionId) || null;
            const scheme = (session && session.markingScheme) || '';
            const model = pointsInPart(getModelPoints(scheme, qr.qNum), qr);
            const ids = [...new Set([...model.map(x => x.id), ...qr.points.keys()])].sort((a, b) => naturalQSort(a, b));
            const modelById = new Map(model.map(x => [x.id, x.text]));
            const points = ids.map(id => {
                const st = qr.points.get(id) || { full: 0, half: 0, missing: 0, name: '' };
                const text = modelById.get(id) || cleanSchemeLine(st.name || '') || id;
                const n = (st.full || 0) + (st.half || 0) + (st.missing || 0);
                const lossShare = n ? ((st.missing || 0) + 0.5 * (st.half || 0)) / n : 0;
                return { id, text, n, missing: st.missing || 0, half: st.half || 0, focus: n > 0 && lossShare >= 1 / 3 };
            });
            // Specific reasons only ("not written" adds nothing — the point list already shows who missed it)
            const generic = /^(not\s+(written|mentioned|attempted|given|stated|present)|missing|absent|no\s+answer|blank|none)\.?$/i;
            const reasonMap = new Map();
            qr.points.forEach(p => p.reasons.forEach((c, r) => {
                const txt = String(r).trim();
                if (!txt || generic.test(txt)) return;
                const k = txt.toLowerCase();
                const e = reasonMap.get(k) || { text: txt, count: 0 };
                e.count += c;
                reasonMap.set(k, e);
            }));
            const reasons = [...reasonMap.values()].sort((a, b) => b.count - a.count);
            const mistakes = [...qr.mistakes.values()].sort((a, b) => b.count - a.count);
            return {
                qNum: qr.qNum, testName: qr.testName, sessionId: qr.sessionId, max: qr.max,
                avg: qr.n ? qr.got / qr.n : 0, n: qr.n,
                question: questionTextFor(session, qr.qNum),
                points,
                reasons: reasons.slice(0, 3),
                mistakes: mistakes.slice(0, 3)
            };
        });
    const sessionIds = [...new Set(items.map(i => i.sessionId).filter(Boolean))];
    const key = topicNoteKey(t.topic);
    let ai = null;
    for (const id of sessionIds) {
        const sess = sessById.get(id);
        if (sess && sess.teachingNotes && sess.teachingNotes[key]) { ai = sess.teachingNotes[key]; break; }
    }
    const first = sessById.get(sessionIds[0]) || {};
    return {
        topic: t.topic, key, pct: t.pct, pages: [...(t.pages || [])],
        students: t.weakStudents || [],
        items, ai,
        sessionIds,
        subject: first.subject || '',
        classLevel: first.class || '',
        chapter: Array.isArray(first.chaptersCovered) ? first.chaptersCovered.slice(0, 2).join(', ') : ''
    };
}

/** Payload for /api/teaching-notes: only scheme points, missed points and mistakes (small, cheap). */
export function notesAiPayload(d) {
    return {
        topic: d.topic, subject: d.subject, classLevel: d.classLevel, chapter: d.chapter,
        items: d.items.map(it => ({
            qNum: it.qNum,
            question: it.question,
            points: it.points.map(p => p.text),
            missed: it.points.filter(p => p.missing + p.half > 0).map(p => `${p.text} (missed by ${p.missing}, half for ${p.half}, of ${p.n})`)
        })),
        mistakes: [...new Set([
            ...d.items.flatMap(it => it.reasons.map(r => r.text)),
            ...d.items.flatMap(it => it.mistakes.map(m => `${m.text}${m.explanation ? ' — ' + m.explanation : ''}`))
        ])].slice(0, 6)
    };
}

function renderAiNotes(ai) {
    return `
        <div class="tn-ai">
            <div class="tn-ai-h">✨ Simple explanation <span class="ti-sub">written by the Flash model from your marking scheme</span></div>
            ${ai.explanation ? `<p class="tn-ai-text">${esc(ai.explanation)}</p>` : ''}
            ${ai.keyPoints && ai.keyPoints.length ? `<div class="tn-sub-h">Points to write for full marks</div><ul>${ai.keyPoints.map(k => `<li>${esc(k)}</li>`).join('')}</ul>` : ''}
            ${ai.mistakesToAvoid && ai.mistakesToAvoid.length ? `<div class="tn-sub-h">Mistakes to avoid</div><ul>${ai.mistakesToAvoid.map(k => `<li>${esc(k)}</li>`).join('')}</ul>` : ''}
            ${ai.checkQuestions && ai.checkQuestions.length ? `<div class="tn-sub-h">Quick check questions</div><ol>${ai.checkQuestions.map(c => `<li><b>${esc(c.q)}</b><div class="tn-ans">Answer: ${esc(c.a)}</div></li>`).join('')}</ol>` : ''}
        </div>`;
}

/** HTML for one topic's notes. print = true hides buttons. */
export function renderTopicNotes(d, { print = false, busy = false, error = '' } = {}) {
    const items = d.items.map(it => `
        <div class="tn-q">
            <div class="tn-qh"><b>${esc(it.qNum)}</b> · ${fmtMarks(it.max)} mark${it.max === 1 ? '' : 's'} · <span class="ti-sub">${esc(it.testName)}</span> <span class="tn-avg">class average ${fmtMarks(Math.round(it.avg * 10) / 10)}/${fmtMarks(it.max)}</span></div>
            ${it.question ? `<div class="tn-question">${esc(it.question)}</div>` : ''}
            <div class="tn-sub-h">What to teach (model answer)</div>
            ${it.points.length ? `<ol class="tn-points">${it.points.map(p => `
                <li class="${p.focus ? 'tn-focus' : ''}">${esc(p.text)}${p.n ? ` <span class="tn-tag ${p.missing ? 'tn-miss' : (p.half ? 'tn-half' : 'tn-ok')}">${p.missing + p.half ? `${p.missing ? `missed by ${p.missing}` : ''}${p.missing && p.half ? ', ' : ''}${p.half ? `half marks for ${p.half}` : ''} of ${p.n}` : `all ${p.n} got it`}</span>` : ''}</li>`).join('')}</ol>`
            : '<div class="ti-empty">The marking scheme has no model answer for this question.</div>'}
            ${it.reasons.length || it.mistakes.length ? `<div class="tn-sub-h">Common mistakes</div><ul class="tn-mistakes">
                ${it.reasons.map(r => `<li>${esc(r.text)} <span class="ti-sub">(${r.count} student${r.count === 1 ? '' : 's'})</span></li>`).join('')}
                ${it.mistakes.map(m => `<li>Wrote "<b>${esc(m.text)}</b>"${m.explanation ? ` — ${esc(m.explanation)}` : ''} <span class="ti-sub">(${m.count})</span></li>`).join('')}
            </ul>` : ''}
        </div>`).join('');

    let aiBlock = '';
    if (d.ai) aiBlock = renderAiNotes(d.ai);
    else if (!print) {
        aiBlock = `<div class="tn-ai tn-ai-empty">
            <button type="button" class="ti-btn" data-ti-ai="${esc(d.key)}" ${busy ? 'disabled' : ''}>${busy ? '⏳ Writing simple explanation…' : '✨ Simple explanation (Flash)'}</button>
            <span class="ti-sub">Uses the low-cost Flash model once for this topic; saved so it is never generated again.</span>
            ${error ? `<div class="tn-err">${esc(error)}</div>` : ''}
        </div>`;
    }

    return `
        <div class="tn-topic">
            <div class="tn-head">
                <div class="tn-title">📘 ${esc(d.topic)}</div>
                <div>${d.pct !== null && d.pct !== undefined ? `<span class="ti-pill ti-${band(d.pct || 0)}">class ${pctText(d.pct)}</span>` : ''}${d.pages.length ? ` <span class="tn-ncert">NCERT p. ${esc(d.pages.join(', '))}</span>` : ''}</div>
            </div>
            ${d.students.length ? `<div class="tn-who"><b>Students for this class:</b> ${d.students.map(s => `${esc(s.name)} <span class="ti-sub">${pctText(s.pct)}</span>`).join(' · ')}</div>` : ''}
            ${aiBlock}
            ${items || '<div class="ti-empty">No questions found for this topic.</div>'}
        </div>`;
}

// ---------- top of the notes: free summary + one-click explanation for everything ----------
const ALL_KEY = '__all__';
const ALL_BATCH = 6;

/** Stable key for the overview of a set of topics (a different set gets its own overview). */
export function overviewKey(datas) {
    const str = datas.map(d => d.key).sort().join('|');
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
    return `overview_${h.toString(36)}`;
}

function findOverview(datas) {
    const key = overviewKey(datas);
    const ids = [...new Set(datas.flatMap(d => d.sessionIds))];
    for (const id of ids) {
        const sess = state.sessions.find(s => s.id === id);
        if (sess && sess.teachingNotes && sess.teachingNotes[key]) return sess.teachingNotes[key];
    }
    return null;
}

function focusLabels(d, n = 2) {
    return d.items.flatMap(it => it.points.filter(p => p.missing + p.half > 0).map(p => ({ qNum: it.qNum, text: p.text, missing: p.missing, half: p.half, n: p.n, loss: p.n ? (p.missing + 0.5 * p.half) / p.n : 0 })))
        .sort((a, b) => b.loss - a.loss)
        .slice(0, n);
}

/** Free (no-AI) summary table: one row per topic, weakest first. */
export function renderNotesSummary(datas) {
    if (!datas.length) return '';
    return `
        <div class="tn-summary">
            <div class="tn-sum-h">📋 Remedial class summary</div>
            <div class="ti-scroll"><table class="ti-table tn-sum-table">
                <thead><tr><th>Topic</th><th>Class</th><th>Students to call</th><th>Focus points (most missed)</th><th>NCERT</th></tr></thead>
                <tbody>${datas.map(d => `<tr>
                    <td><b>${esc(d.topic)}</b></td>
                    <td><span class="ti-pill ti-${band(d.pct || 0)}">${pctText(d.pct)}</span></td>
                    <td>${d.students.length ? d.students.map(s => esc(s.name)).join(', ') : '—'}</td>
                    <td>${focusLabels(d).map(f => `${esc(f.qNum)} ${esc(f.text)} <span class="ti-sub">(${f.missing ? `missed ${f.missing}` : ''}${f.missing && f.half ? ', ' : ''}${f.half ? `half ${f.half}` : ''}/${f.n})</span>`).join('<br>') || '—'}</td>
                    <td>${d.pages.length ? `p. ${esc(d.pages.join(', '))}` : '—'}</td>
                </tr>`).join('')}</tbody>
            </table></div>
        </div>`;
}

export function renderOverview(ov) {
    if (!ov) return '';
    return `
        <div class="tn-ai tn-overview">
            <div class="tn-ai-h">✨ Overview of all topics <span class="ti-sub">written by the Flash model from your marking scheme</span></div>
            ${ov.bigPicture ? `<p class="tn-ai-text">${esc(ov.bigPicture)}</p>` : ''}
            ${ov.teachingOrder && ov.teachingOrder.length ? `<div class="tn-sub-h">Teach in this order</div><ol>${ov.teachingOrder.map(x => `<li><b>${esc(x.topic)}</b>${x.why ? ` — ${esc(x.why)}` : ''}</li>`).join('')}</ol>` : ''}
            ${ov.keyPoints && ov.keyPoints.length ? `<div class="tn-sub-h">Key points for the whole class</div><ul>${ov.keyPoints.map(k => `<li>${esc(k)}</li>`).join('')}</ul>` : ''}
            ${ov.checkQuestions && ov.checkQuestions.length ? `<div class="tn-sub-h">Quick check questions</div><ol>${ov.checkQuestions.map(c => `<li><b>${esc(c.q)}</b><div class="tn-ans">Answer: ${esc(c.a)}</div></li>`).join('')}</ol>` : ''}
        </div>`;
}

function renderNotesTop(datas, { print = false } = {}) {
    const ov = datas.length >= 2 ? findOverview(datas) : null;
    const missingTopics = datas.filter(d => !d.ai).length;
    const needOverview = datas.length >= 2 && !ov;
    let button = '';
    // For a single topic its own ✨ button is enough; the top button is for 2+ topics.
    if (!print && datas.length >= 2 && (missingTopics || needOverview)) {
        const busy = state.notesBusy.has(ALL_KEY);
        const err = state.notesError.get(ALL_KEY) || '';
        const what = `all ${datas.length} topics`;
        button = `<div class="tn-ai tn-ai-empty tn-all">
            <button type="button" class="ti-btn" data-ti-ai-all="1" ${busy ? 'disabled' : ''}>${busy ? '⏳ Writing simple explanations…' : `✨ Simple explanation for ${what} (Flash)`}</button>
            <span class="ti-sub">One click writes ${datas.length >= 2 ? 'an overview at the top and ' : ''}the explanation for every topic that doesn't have one yet${missingTopics > ALL_BATCH ? ` (in ${Math.ceil(missingTopics / ALL_BATCH)} small calls)` : ' (one low-cost Flash call)'}. Saved, so it is never generated again.</span>
            ${err ? `<div class="tn-err">${esc(err)}</div>` : ''}
        </div>`;
    }
    return `<div class="tn-top">${renderNotesSummary(datas)}${button}${renderOverview(ov)}</div>`;
}

function renderNotesPanel() {
    const body = document.getElementById('tiNotesBody');
    if (!body || !state.notesOpen) return;
    const datas = state.notesOpen.map(t => buildTopicNotesData(t, state.sessions));
    body.innerHTML = datas.length ? renderNotesTop(datas) + datas.map(d =>
        renderTopicNotes(d, { busy: state.notesBusy.has(d.key) || state.notesBusy.has(ALL_KEY), error: state.notesError.get(d.key) || '' })
    ).join('') : '<div class="ti-empty">No remedial topics.</div>';
}

function saveTeachingNote(sessionId, key, notes) {
    const sess = state.sessions.find(s => s.id === sessionId);
    if (sess) sess.teachingNotes = { ...(sess.teachingNotes || {}), [key]: notes };
    if (sessionId && typeof state.saveNotes === 'function') {
        Promise.resolve(state.saveNotes(sessionId, key, notes)).catch(err => console.warn('Could not save teaching notes:', err));
    }
}

/** ONE click: overview (2+ topics) + every topic without an explanation, in as few Flash calls as possible. */
async function generateAllNotes() {
    if (state.notesBusy.has(ALL_KEY) || !state.notesOpen) return;
    if (typeof state.generateNotes !== 'function') {
        state.notesError.set(ALL_KEY, 'Simple explanation is not available here.');
        renderNotesPanel();
        return;
    }
    const datas = state.notesOpen.map(t => buildTopicNotesData(t, state.sessions));
    const missing = datas.filter(d => !d.ai && d.items.length);
    let needOverview = datas.length >= 2 && !findOverview(datas);
    if (!missing.length && !needOverview) return;

    state.notesBusy.add(ALL_KEY);
    state.notesError.delete(ALL_KEY);
    renderNotesPanel();
    const failed = [];
    try {
        const first = datas[0];
        const batches = [];
        for (let i = 0; i < missing.length; i += ALL_BATCH) batches.push(missing.slice(i, i + ALL_BATCH));
        if (!batches.length) batches.push([]);
        for (const batch of batches) {
            const payload = {
                mode: 'all',
                subject: first.subject, classLevel: first.classLevel, chapter: first.chapter,
                overviewTopics: needOverview ? datas.map(d => ({
                    topic: d.topic, pct: d.pct, students: d.students.length,
                    focus: focusLabels(d, 4).map(f => `${f.text} (missed ${f.missing}, half ${f.half} of ${f.n})`)
                })) : [],
                topics: batch.map(d => {
                    const one = notesAiPayload(d);
                    return { key: d.key, topic: d.topic, items: one.items.slice(0, 3), mistakes: one.mistakes.slice(0, 3) };
                })
            };
            const out = await state.generateNotes(payload);
            const now = new Date().toISOString();
            if (needOverview && out && out.overview) {
                const sid = datas.find(d => d.sessionIds.length)?.sessionIds[0];
                saveTeachingNote(sid, overviewKey(datas), { ...out.overview, topics: datas.map(d => d.topic), createdAt: now });
                needOverview = false;
            }
            batch.forEach(d => {
                const n = out && out.topics && out.topics[d.key];
                if (n) saveTeachingNote(d.sessionIds[0], d.key, { ...n, topic: d.topic, createdAt: now });
                else failed.push(d.topic);
            });
            renderNotesPanel();
        }
        if (failed.length) state.notesError.set(ALL_KEY, `Not written for: ${failed.join(', ')}. Use the ✨ button on that topic.`);
        else if (needOverview) state.notesError.set(ALL_KEY, 'The overview could not be written this time — try again.');
    } catch (err) {
        console.error('Teaching notes (all) failed:', err);
        state.notesError.set(ALL_KEY, `Could not write the explanations: ${err && err.message ? err.message : err}`);
    } finally {
        state.notesBusy.delete(ALL_KEY);
        renderNotesPanel();
    }
}

function openNotes(topics) {
    if (!topics || !topics.length) return;
    closeNotes();
    state.notesOpen = topics;
    const overlay = document.createElement('div');
    overlay.id = 'tiNotesOverlay';
    overlay.className = 'ti-overlay';
    overlay.innerHTML = `
        <div class="ti-card tn-panel" role="dialog" aria-label="Teaching notes">
            <div class="tn-panel-head">
                <div><b>📘 Teaching notes</b> <span class="ti-sub">${topics.length === 1 ? esc(topics[0].topic) : `${topics.length} remedial topics, weakest first`}</span></div>
                <div class="tn-panel-actions">
                    <button type="button" class="ti-btn" data-tn-print="1">🖨️ Print notes</button>
                    <button type="button" class="ti-btn ti-btn-light" data-tn-close="1">Close</button>
                </div>
            </div>
            <div id="tiNotesBody"></div>
        </div>`;
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay || e.target.closest('[data-tn-close]')) { closeNotes(); return; }
        if (e.target.closest('[data-tn-print]')) { printNotes(); return; }
        if (e.target.closest('[data-ti-ai-all]')) { generateAllNotes(); return; }
        const ai = e.target.closest('[data-ti-ai]');
        if (ai) generateAiNotes(ai.dataset.tiAi);
    });
    document.body.appendChild(overlay);
    renderNotesPanel();
}

function closeNotes() {
    document.getElementById('tiNotesOverlay')?.remove();
    state.notesOpen = null;
}

async function generateAiNotes(key) {
    const t = (state.notesOpen || []).find(x => topicNoteKey(x.topic) === key);
    if (!t || state.notesBusy.has(key)) return;
    if (typeof state.generateNotes !== 'function') {
        state.notesError.set(key, 'Simple explanation is not available here.');
        renderNotesPanel();
        return;
    }
    const d = buildTopicNotesData(t, state.sessions);
    state.notesBusy.add(key);
    state.notesError.delete(key);
    renderNotesPanel();
    try {
        const notes = await state.generateNotes(notesAiPayload(d));
        const saved = { ...notes, topic: d.topic, createdAt: new Date().toISOString() };
        const sid = d.sessionIds[0];
        const sess = state.sessions.find(s => s.id === sid);
        if (sess) sess.teachingNotes = { ...(sess.teachingNotes || {}), [key]: saved };
        if (sid && typeof state.saveNotes === 'function') {
            try { await state.saveNotes(sid, key, saved); } catch (err) { console.warn('Could not save teaching notes:', err); }
        }
    } catch (err) {
        console.error('Teaching notes failed:', err);
        state.notesError.set(key, `Could not write the explanation: ${err && err.message ? err.message : err}`);
    } finally {
        state.notesBusy.delete(key);
        renderNotesPanel();
    }
}

function printNotes() {
    const topics = state.notesOpen || [];
    if (!topics.length || !state.model) return;
    const info = printScopeInfo(state.model);
    const datas = topics.map(t => buildTopicNotesData(t, state.sessions));
    const body = `<div class="tip-notes">${brandHtml('Remedial Class · Teaching Notes', info)}${renderNotesTop(datas, { print: true })}</div>`
        + datas.map(d => `<div class="tip-notes tip-notes-next">${brandHtml('Remedial Class · Teaching Notes', info)}${renderTopicNotes(d, { print: true })}</div>`).join('');
    const title = `Teaching Notes - ${topics.length === 1 ? topics[0].topic : `${info.grade} ${topics.length} topics`}`;
    printDocument(printDocShell(title, body), title);
}

// ---------- printing ----------
// Print styling: large, dark, high-contrast text so the printout reads easily on paper.
const PRINT_CSS = `
.ti-match, .ti-viewtoggle { display: none !important; }
@page { size: A4 landscape; margin: 9mm; }
@page card { size: A4 portrait; margin: 10mm; }
*, *:before, *:after { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
html { font-size: 19px; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: 'Inter', 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; color: #0f172a; font-size: 15px; line-height: 1.45; font-feature-settings: 'tnum' 1; -webkit-font-smoothing: antialiased; }
button, select, input { font-family: inherit; }

/* header */
.tip-brand { text-align: center; border-bottom: 4px solid #1e3c72; margin-bottom: 10px; padding-bottom: 6px; break-after: avoid; }
.tip-brand h1 { margin: 0; color: #1e3c72; font-size: 28px; letter-spacing: 1px; font-weight: 800; }
.tip-brand p { margin: 3px 0 0; color: #7c2d12; font-size: 13px; letter-spacing: 2px; font-weight: 800; text-transform: uppercase; }
.tip-scope { display: flex; flex-wrap: wrap; gap: 6px 22px; justify-content: center; font-size: 15px; color: #1e293b; margin-bottom: 14px; }
.tip-scope b { color: #0f172a; }
.tip-class { page: auto; }
.tip-class .ti-sec + .ti-sec { break-before: page; }
.tip-card { page: card; break-before: page; }
.tip-card .ti-card { box-shadow: none; max-width: none; width: 100%; padding: 0; border-radius: 0; }

/* darker secondary text everywhere */
.ti-sub, .ti-kpi-s, .ti-desc, .ti-hint, .wr-muted, .ti-legend { color: #334155 !important; }
.ti-sub { font-size: 12.5px; font-weight: 500; }

/* sections */
.ti-sec { padding: 12px 14px; margin-bottom: 14px; border: 1.5px solid #cbd5e1; border-radius: 8px; break-inside: auto; }
.ti-sec h4 { font-size: 20px; margin-bottom: 4px; break-after: avoid; }
.ti-desc { font-size: 14px; margin-bottom: 8px; }

/* summary boxes */
.ti-kpis { grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
.ti-kpi { padding: 10px 12px; border: 1.5px solid #cbd5e1; }
.ti-kpi-l { font-size: 13px; color: #1e293b; }
.ti-kpi-v { font-size: 28px; }
.ti-kpi-v.ti-kpi-text { font-size: 18px; }
.ti-kpi-s { font-size: 13px; }

/* tables */
.ti-scroll { overflow: visible !important; max-height: none !important; border: 0 !important; }
.ti-heat thead th, .ti-heat tfoot td { position: static !important; box-shadow: none !important; }
.ti-table { font-size: 15px; }
.ti-table th { font-size: 14px; color: #0f172a; background: #e2e8f0; padding: 6px 8px; }
.ti-table td { padding: 6px 8px; border-bottom: 1px solid #cbd5e1; }
.ti-table tr { break-inside: avoid; }
.ti-pill { font-size: 13px; padding: 1px 8px; }

/* heatmap */
.ti-heat td, .ti-heat th { padding: 6px 6px !important; }
.ti-heat td.ti-name { position: static; font-size: 15px; }
.ti-heat td.ti-name .ti-sub { display: inline; margin-left: 6px; }
.ti-heat th.ti-topic-h { min-width: 0; max-width: none; font-size: 13.5px; }
.ti-heat .ti-sub { font-size: 12px; }
.ti-cell { font-size: 15px; }
td.ti-cell { border-width: 3px; }
.ti-legend { margin-top: 8px; font-size: 13px; gap: 8px; }
.ti-legend .ti-cell { font-size: 13px; padding: 2px 8px; }
.ti-legend-tip { display: none; }

/* remedial groups: 2 per row */
.ti-groups { display: block; font-size: 0; }
.ti-group { display: inline-flex; vertical-align: top; width: calc(50% - 8px); margin: 0 8px 10px 0; font-size: 15px; break-inside: avoid; padding: 10px 12px; gap: 5px; border-width: 1.5px; }
.ti-group-h { font-size: 17px; }
.ti-group-h .ti-sub { display: inline; margin-left: 6px; }
.ti-group-h > div { display: flex; flex-wrap: wrap; align-items: baseline; }
.ti-group-list { font-size: 15px; }
.ti-group-list li { margin-bottom: 2px; }
.ti-missed { padding: 5px 8px; font-size: 13.5px; }

/* knowledge-gap section: tables stacked full width */
.ti-two { display: block; }
.ti-two > div { margin-bottom: 12px; }
.ti-two > div:last-child, .ti-sec:last-child { margin-bottom: 0; }
h5 { font-size: 17px; margin: 0 0 6px; color: #0f172a; }
.ti-bar { height: 24px; min-width: 140px; }
.ti-bar span { font-size: 14px; top: 2px; }
.ti-hint { font-size: 14px; }

/* hide interactive bits */
.ti-link { color: #0f172a; text-decoration: none; cursor: default; }
.ti-copy, .ti-card-actions, .no-print, .ti-printbar, .ti-group-actions, .ti-notes-btn { display: none !important; }

/* student action card: portrait A4, clean report layout */
.ti-next { break-inside: avoid; }
.ti-card-sec { break-inside: auto; margin-bottom: 12px; }
.tip-card .tip-brand h1 { font-size: 24px; }
.tip-card .tip-scope { font-size: 13px; margin-bottom: 10px; }
.tip-card .ti-ico { display: none; }
.tip-card .ti-card-head { padding: 0 0 8px; margin-bottom: 12px; border-bottom: 2px solid #1e3c72; align-items: flex-end; }
.tip-card .ti-card-name { font-size: 24px; font-weight: 800; color: #0f172a; letter-spacing: -0.2px; }
.tip-card .ti-card-head .ti-sub { font-size: 13px; }
.tip-card .ti-card-score { font-size: 34px; font-weight: 800; }
.tip-card .ti-card-score .ti-sub { font-size: 12px; font-weight: 600; margin-top: 4px; }
.tip-card h5 { font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em; color: #1e3c72; margin: 0 0 6px; padding-bottom: 4px; border-bottom: 1.5px solid #cbd5e1; }
.tip-card .ti-next { padding: 10px 14px; border: 1.5px solid #c7d2fe; border-left: 5px solid #4f46e5; border-radius: 6px; background: #f5f7ff; }
.tip-card .ti-next h5 { border-bottom: none; padding-bottom: 0; color: #3730a3; }
.tip-card .ti-next ol { font-size: 14px; color: #1e1b4b; padding-left: 20px; line-height: 1.45; }
.tip-card .ti-next li { margin-bottom: 3px; }
.tip-card .ti-card-grid { display: block; }
.tip-card .ti-card-grid > div { margin-bottom: 14px; }
.tip-card .ti-sec-types { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; align-items: start; break-inside: avoid; }
.tip-card .ti-tt-trend { margin-top: 0; }
.tip-card .ti-table { font-size: 13.5px; table-layout: auto; }
.tip-card .ti-table th { font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.04em; background: #eef2f7; color: #1e293b; padding: 5px 8px; border-bottom: 1.5px solid #94a3b8; }
.tip-card .ti-table td { padding: 5px 8px; border-bottom: 1px solid #e2e8f0; line-height: 1.3; }
.tip-card .ti-table tbody tr:nth-child(even) td { background: #f8fafc; }
.tip-card .ti-card-table th.ti-num, .tip-card .ti-card-table td.ti-num { width: 1%; padding-left: 12px; padding-right: 12px; }
.tip-card .ti-table .ti-sub { font-size: 11.5px; display: block; margin-top: 1px; }
.tip-card .ti-score { font-size: 12.5px; min-width: 46px; padding: 1px 6px; }
.tip-card .ti-marks, .tip-card .ti-classval { font-size: 13px; color: #334155 !important; }
.tip-card .ti-gap { font-size: 13px; }
.tip-card .ti-strong { margin-top: 10px; font-size: 13px; }
.tip-card .ti-strong-h { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #166534; margin-bottom: 5px; }
.tip-card .ti-strong-list { gap: 5px; }
.tip-card .ti-strong .ti-pill { font-size: 12px; font-weight: 600; padding: 2px 9px; white-space: normal; border: 1px solid #bbf7d0; }
.tip-card .ti-spark { width: 100%; height: auto; max-height: 90px; margin: 2px 0 6px; }
.tip-card .ti-trend-table td { font-size: 12.5px; padding: 3px 6px; }
.tip-card .ti-points-table td:nth-child(1) { width: 30%; }
.tip-card .ti-points-table td:nth-child(2) { width: 22%; }
.tip-card .ti-points-table td:nth-child(3) { width: 1%; white-space: nowrap; }
.tip-card .ti-why { font-size: 12.5px; color: #334155; }
h5, .ti-sec h4, .tip-brand { break-after: avoid; page-break-after: avoid; }
/* teaching notes: portrait, large text */
.tip-notes { page: card; }
.tip-notes-next { break-before: page; }
.tip-notes .tn-summary { border-width: 1.5px; }
.tip-notes .tn-sum-h { font-size: 20px; }
.tip-notes .tn-sum-table td, .tip-notes .tn-sum-table th { font-size: 14px; }
.tip-notes .tn-overview { font-size: 15.5px; }
.tip-notes .tn-top .ti-scroll { overflow: visible; }
.tip-notes .tn-topic { border-width: 1.5px; border-left-width: 6px; padding: 12px 14px; }
.tip-notes .tn-title { font-size: 24px; }
.tip-notes .tn-ncert { font-size: 14px; }
.tip-notes .tn-who { font-size: 15px; }
.tip-notes .tn-qh { font-size: 17px; }
.tip-notes .tn-avg { font-size: 13px; }
.tip-notes .tn-question { font-size: 15px; }
.tip-notes .tn-sub-h { font-size: 13px; color: #1e293b; }
.tip-notes .tn-points { font-size: 16px; }
.tip-notes .tn-tag { font-size: 12px; }
.tip-notes .tn-mistakes { font-size: 15px; }
.tip-notes .tn-ai { font-size: 15.5px; border-width: 1.5px; }
.tip-notes .tn-ans { font-size: 14px; }
.tip-notes .tn-q { break-inside: auto; }
.tip-notes .tn-points li, .tip-notes .tn-ai li { break-inside: avoid; }
.tip-notes .tn-sub-h, .tip-notes .tn-qh { break-after: avoid; }
.ti-spark { break-before: avoid; page-break-before: avoid; }

/* questions students got wrong: portrait A4 */
.tip-wq { page: card; }
.tip-wq .wq-item { break-inside: avoid; padding: 8px 0; }
.tip-wq .wq-test + .wq-test { break-before: page; }
.tip-wq .wq-test-h { font-size: 19px; }
.tip-wq .wq-student-h { font-size: 22px; margin: 0 0 6px; }
.tip-wq .wq-q { font-size: 16px; }
.tip-wq .wq-count { font-size: 14px; background: #fff; color: #991b1b; border: 2px solid #991b1b; } /* readable even with "Background graphics" off */
.tip-wq .wq-names { font-size: 15px; display: block; }
.tip-wq .wq-name { background: none; border: 0; padding: 0; color: #0f172a; font-size: 15px; font-weight: 700; }
.tip-wq .wq-avg { font-size: 15px; }
.tip-wq .wq-meta, .tip-wq .wq-names, .tip-wq .wq-avg { margin-left: 0; }
`;

function printScopeInfo(m) {
    const picked = state.sessionIds.length;
    const names = m.tests.map(t => t.name || 'Test');
    return {
        grade: m.grade,
        subject: state.subject !== 'all' ? state.subject : `All subjects`,
        test: !picked ? `All tests (${m.tests.length})` : names.length <= 3 ? names.join(' + ') : `${names.length} tests`,
        batch: state.batch !== 'all' ? `Batch ${groupFilterText(state.batch)}` : 'All batches',
        date: new Date().toLocaleDateString()
    };
}

function brandHtml(subtitle, info) {
    return `<div class="tip-brand"><h1>NERD TUTORS</h1><p>${esc(subtitle)}</p></div>${info ? `
        <div class="tip-scope"><span><b>${esc(info.grade)}</b> · ${esc(info.subject)}</span><span>Test: <b>${esc(info.test)}</b></span><span>${esc(info.batch)}</span><span>Printed ${esc(info.date)}</span></div>` : ''}`;
}

function printDocShell(title, body) {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${esc(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${STYLES}${PRINT_CSS}</style></head><body>${body}</body></html>`;
}

/**
 * Full printable document for the Teacher Insights page.
 * withCards: also add one action card per student (alphabetical), one per page.
 * Exported for tests.
 */
export function buildInsightsPrintHtml(m, info, { withCards = false } = {}) {
    const scope = `${info.grade}${info.subject && !/^All/.test(info.subject) ? ' · ' + info.subject : ''}`;
    let body = `
        <div class="tip-class">
            ${brandHtml('Teacher Insights · Class Report', info)}
            ${renderKpis(m)}
            ${m.tests.length > 1 ? `<div class="ti-sec">
                <h4>📊 Test-by-test comparison <span class="ti-sub">${m.tests.length} tests, in date order</span></h4>
                ${renderCompare(m)}
            </div>` : ''}
            <div class="ti-sec">
                <h4>🔥 Where is ${esc(scope)} weak? <span class="ti-sub">${useChapterView(m) ? 'Chapter' : 'Topic'} × student · weakest students first</span></h4>
                ${renderHeatmap(m, 'pct')}
            </div>
            <div class="ti-sec">
                <h4>👥 Remedial groups <span class="ti-sub">students below ${WEAK_PCT}% in a topic, weakest topic first</span></h4>
                ${renderGroups(m)}
            </div>
            ${state.subject !== 'all' ? `<div class="ti-sec">
                <h4>📚 Syllabus coverage <span class="ti-sub">${esc(state.subject)}</span></h4>
                ${renderCoverage(m, state.subject)}
            </div>` : ''}
            <div class="ti-sec">
                <h4>🧠 Knowledge gap or answer-writing gap?</h4>
                ${renderPoints(m, 10)}
            </div>
            <div class="ti-sec">
                <h4>🔬 Question analysis</h4>
                ${renderQuestionAnalysis(m)}
            </div>
            <div class="ti-sec">
                <h4>⏭️ Skipped questions by student</h4>
                ${renderSkipped(m)}
            </div>
        </div>`;
    if (withCards) {
        m.students.slice().sort((a, b) => a.name.localeCompare(b.name)).forEach(st => {
            body += `<div class="tip-card">${brandHtml('Student Action Card', info)}<div class="ti-card">${buildStudentCardHtml(st, m, { maxPoints: 6 })}</div></div>`;
        });
    }
    return printDocShell(`Teacher Insights - ${scope}`, body);
}

/** Prints through a hidden iframe (no popup blocker); falls back to a new window. */
let titleBeforePrint = null;
let titleRestoreTimer = null;
function restoreTitle() {
    if (titleBeforePrint !== null) document.title = titleBeforePrint;
    titleBeforePrint = null;
}
function printDocument(html, title) {
    clearTimeout(titleRestoreTimer);
    if (titleBeforePrint === null) titleBeforePrint = document.title;
    const safeTitle = String(title).replace(/[\\/:*?"<>|]/g, '-');
    try {
        document.getElementById('tiPrintFrame')?.remove();
        const frame = document.createElement('iframe');
        frame.id = 'tiPrintFrame';
        frame.setAttribute('aria-hidden', 'true');
        frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
        document.body.appendChild(frame);
        const d = frame.contentWindow.document;
        d.open(); d.write(html); d.close();
        document.title = safeTitle;
        const go = () => {
            try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (_) {}
            titleRestoreTimer = setTimeout(restoreTitle, 1000);
        };
        const fonts = frame.contentWindow.document.fonts;
        const ready = fonts && fonts.ready ? Promise.race([fonts.ready, new Promise(r => setTimeout(r, 2500))]) : Promise.resolve();
        setTimeout(() => ready.then(go, go), 400);
    } catch (err) {
        console.warn('Iframe print failed, opening a window instead:', err);
        restoreTitle();
        const w = window.open('', '_blank');
        if (!w) { alert('Please allow popups to print.'); return; }
        w.document.open(); w.document.write(html); w.document.close();
        w.focus();
        setTimeout(() => { try { w.print(); } catch (_) {} }, 700);
    }
}

function printInsights(withCards) {
    const m = state.model;
    if (!m || !m.students.length) return;
    const info = printScopeInfo(m);
    const html = buildInsightsPrintHtml(m, info, { withCards });
    const scope = `${info.grade}${state.subject !== 'all' ? ' ' + state.subject : ''}`;
    printDocument(html, `Teacher Insights - ${scope}${withCards ? ' (with student cards)' : ''}`);
}

/** Printable document for one student's action card. Exported for tests. */
export function buildStudentCardPrintHtml(st, model, info) {
    return printDocShell(`Action Card - ${st.name}`,
        `<div class="tip-card" style="break-before:auto">${brandHtml('Student Action Card', info)}<div class="ti-card">${buildStudentCardHtml(st, model, { maxPoints: 6 })}</div></div>`);
}

function printCard(st) {
    const info = printScopeInfo(state.model);
    printDocument(buildStudentCardPrintHtml(st, state.model, info), `Action Card - ${st.name}`);
}

function bindListeners() {
    if (state.bound) return;
    const root = document.getElementById('insightsRoot');
    if (!root) return;
    state.bound = true;

    root.addEventListener('click', (e) => {
        const g = e.target.closest('[data-ti-grade]');
        if (g) {
            state.grade = g.dataset.tiGrade;
            state.subject = 'all';
            state.sessionIds = [];
            render();
            return;
        }
        const nb = e.target.closest('[data-ti-notes]');
        if (nb && state.model) {
            const groups = remedialGroups(state.model);
            openNotes(nb.dataset.tiNotes === 'all' ? groups : [groups[Number(nb.dataset.tiNotes)]].filter(Boolean));
            return;
        }
        if (e.target.closest('[data-ti-match-retry]') && state.model) {
            state.matchTried.clear();
            state.matchError = '';
            ensureTopicMatch(state.model);
            render();
            return;
        }
        if (e.target.closest('[data-ti-test-clear]')) { state.sessionIds = []; state.testsOpen = true; render(); return; }
        if (e.target.closest('[data-ti-wrongq]')) { openWrongQuestions(); return; }
        const pp = e.target.closest('[data-ti-printpage]');
        if (pp) { printInsights(pp.dataset.tiPrintpage === 'cards'); return; }
        const s = e.target.closest('[data-ti-sort]');
        if (s) { state.sortStudents = s.dataset.tiSort; render(); return; }
        const hv = e.target.closest('[data-ti-heatview]');
        if (hv) { state.heatView = hv.dataset.tiHeatview; render(); return; }
        const st = e.target.closest('[data-ti-student]');
        if (st) { openStudentCard(st.dataset.tiStudent); return; }
        const cp = e.target.closest('[data-ti-copy]');
        if (cp && state.model) {
            const t = remedialGroups(state.model)[Number(cp.dataset.tiCopy)];
            if (!t) return;
            const text = groupText(t);
            const done = () => { cp.textContent = '✅ Copied'; setTimeout(() => { cp.textContent = '📋 Copy list'; }, 1500); };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(done).catch(() => window.prompt('Copy this list:', text));
            } else {
                window.prompt('Copy this list:', text);
            }
        }
    });
    root.addEventListener('change', (e) => {
        if (e.target.id === 'tiSubject') { state.subject = e.target.value; state.sessionIds = []; render(); }
        const tb = e.target.closest && e.target.closest('[data-ti-test]');
        if (tb) {
            const id = tb.dataset.tiTest;
            if (id === 'all') state.sessionIds = [];
            else if (tb.checked) state.sessionIds = [...new Set([...state.sessionIds, id])];
            else state.sessionIds = state.sessionIds.filter(x => x !== id);
            state.testsOpen = true;
            render();
        }
        if (e.target.id === 'tiBatch') { state.batch = e.target.value; render(); }
    });
    // <details> 'toggle' does not bubble, so listen in the capture phase
    root.addEventListener('toggle', (e) => { if (e.target.id === 'tiTests') state.testsOpen = e.target.open; }, true);
    document.addEventListener('click', (e) => {
        const dd = document.getElementById('tiTests');
        if (dd && dd.open && e.target.isConnected && !dd.contains(e.target)) { dd.open = false; state.testsOpen = false; }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const dd = document.getElementById('tiTests');
            if (dd && dd.open) { dd.open = false; state.testsOpen = false; }
            closeStudentCard(); closeNotes(); closeWrongQuestions();
        }
    });
}

/** Entry point, called by dashboard.js when the page is shown or data refreshes. */
export function renderTeacherInsights({ results = [], sessions = [], students = [], generateNotes = null, saveNotes = null, matchTopics = null, saveTopicChapters = null } = {}) {
    state.results = results || [];
    state.sessions = sessions || [];
    state.students = students || [];
    if (generateNotes) state.generateNotes = generateNotes;
    if (saveNotes) state.saveNotes = saveNotes;
    if (matchTopics) state.matchTopics = matchTopics;
    if (saveTopicChapters) state.saveTopicChapters = saveTopicChapters;
    seedTopicChapters(state.sessions);
    bindListeners();
    render();
}

// ---------- styles ----------
const STYLES = `
.ti-filters { display: flex; flex-wrap: wrap; gap: 0.9rem; align-items: flex-end; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 1rem; margin-bottom: 1.25rem; }
.ti-filters label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.8rem; font-weight: 600; color: #475569; flex: 1; min-width: 160px; }
.ti-filters select { padding: 0.55rem; border-radius: 6px; border: 1px solid #cbd5e0; font-size: 0.9rem; background: #fff; }
.ti-grade { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.ti-field { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.8rem; font-weight: 600; color: #475569; flex: 1; min-width: 160px; position: relative; }
.ti-field-hint { font-weight: 500; color: #94a3b8; font-size: 0.7rem; }
.ti-tests > summary { list-style: none; cursor: pointer; padding: 0.55rem 2rem 0.55rem 0.55rem; border-radius: 6px; border: 1px solid #cbd5e0; font-size: 0.9rem; font-weight: 400; color: #0f172a; background: #fff; position: relative; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ti-tests > summary::-webkit-details-marker { display: none; }
.ti-tests > summary::after { content: '▾'; position: absolute; right: 0.6rem; top: 50%; transform: translateY(-50%); color: #475569; }
.ti-tests[open] > summary { border-color: #6366f1; box-shadow: 0 0 0 2px #e0e7ff; }
.ti-tests-menu { position: absolute; z-index: 30; left: 0; right: 0; top: calc(100% + 4px); min-width: 280px; max-height: 320px; overflow-y: auto; background: #fff; border: 1px solid #cbd5e0; border-radius: 8px; box-shadow: 0 10px 25px rgba(15,23,42,0.15); padding: 0.35rem; }
.ti-filters .ti-tests-menu label { display: flex; flex-direction: row; flex: none; min-width: 0; align-items: center; gap: 0.5rem; padding: 0.45rem 0.5rem; border-radius: 6px; font-weight: 500; color: #0f172a; font-size: 0.85rem; cursor: pointer; }
.ti-tests-menu label:hover { background: #eef2ff; }
.ti-tests-menu input { width: 16px; height: 16px; accent-color: #4f46e5; flex: none; }
.ti-tests-all { border-bottom: 1px solid #e2e8f0; border-radius: 6px 6px 0 0 !important; font-weight: 700 !important; }
.ti-tests-name { flex: 1; }
.ti-tests-date { color: #94a3b8; font-size: 0.75rem; white-space: nowrap; }
.ti-tests-clear { width: 100%; margin-top: 0.25rem; padding: 0.4rem; border: 0; border-top: 1px solid #e2e8f0; background: none; color: #4f46e5; font-weight: 600; font-size: 0.8rem; cursor: pointer; }
.ti-cmp-sum { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; margin-bottom: 0.75rem; }
.ti-cmp-chip { padding: 0.3rem 0.7rem; border-radius: 999px; font-size: 0.8rem; }
.ti-cmp-h { margin: 1rem 0 0.4rem; font-size: 0.95rem; color: #0f172a; }
.ti-cmp td.ti-num { text-align: center; white-space: nowrap; }
.ti-delta { display: inline-block; padding: 0.15rem 0.5rem; border-radius: 999px; font-weight: 700; font-size: 0.8rem; }
.ti-delta-up { background: #dcfce7; color: #166534; }
.ti-delta-down { background: #fee2e2; color: #991b1b; }
.ti-delta-flat { background: #f1f5f9; color: #475569; }
.ti-delta-miss { background: #fef3c7; color: #92400e; }
.ti-absent { color: #b45309; font-weight: 600; }
.ti-moves { white-space: nowrap; }
.ti-viewtoggle { display: flex; align-items: center; gap: 0.4rem; margin-bottom: 0.6rem; flex-wrap: wrap; }
.ti-viewtoggle button { padding: 0.35rem 0.8rem; border-radius: 999px; border: 1px solid #c7d2fe; background: #fff; color: #3730a3; font-weight: 600; font-size: 0.8rem; cursor: pointer; }
.ti-viewtoggle button.active { background: #4f46e5; border-color: #4f46e5; color: #fff; }
.ti-heat-ch th.ti-chapter-h { min-width: 90px; }
.ti-move { display: inline-block; padding: 0.15rem 0.5rem; border-radius: 6px; font-size: 0.78rem; font-weight: 600; }
.ti-heat td.ti-name.ti-chapter { white-space: normal; min-width: 240px; max-width: 360px; }
.ti-heat td.ti-name.ti-chapter .ti-sub { white-space: normal; display: block; margin-left: 0; font-size: 0.72rem; line-height: 1.3; }
.ti-match { font-size: 0.82rem; padding: 0.5rem 0.75rem; border-radius: 8px; background: #f1f5f9; color: #334155; margin-bottom: 0.5rem; display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
.ti-match-busy { background: #eef2ff; color: #3730a3; }
.ti-match-ok { background: #f0fdf4; color: #166534; }
.ti-match-err { background: #fef2f2; color: #991b1b; }
.ti-grade-btn { display: flex; flex-direction: column; align-items: flex-start; gap: 0.1rem; padding: 0.6rem 1.1rem; border-radius: 10px; border: 2px solid #c7d2fe; background: #fff; color: #3730a3; font-weight: 800; font-size: 1rem; cursor: pointer; }
.ti-grade-btn span { font-size: 0.7rem; font-weight: 600; color: #64748b; }
.ti-grade-btn.active { background: linear-gradient(135deg, #4f46e5, #7c3aed); border-color: #4f46e5; color: #fff; }
.ti-grade-btn.active span { color: #e0e7ff; }
.ti-group-actions { display: flex; flex-wrap: wrap; gap: 0.4rem; }
.ti-notes-btn { background: #eef2ff; border: 1px solid #c7d2fe; color: #3730a3; border-radius: 6px; padding: 0.3rem 0.65rem; font-size: 0.78rem; font-weight: 700; cursor: pointer; }
.ti-notes-all { margin-left: 0.4rem; font-size: 0.8rem; }
.tn-panel { max-width: 920px; }
.tn-top { margin-bottom: 1rem; }
.tn-summary { border: 1px solid #e2e8f0; border-radius: 10px; padding: 0.7rem 0.85rem; margin-bottom: 0.75rem; background: #fff; }
.tn-sum-h { font-weight: 800; color: #1e293b; margin-bottom: 0.4rem; }
.tn-sum-table td { font-size: 0.84rem; vertical-align: top; }
.tn-all { margin-bottom: 0.75rem; }
.tn-overview { border-width: 2px; }
.tn-panel-head { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; border-bottom: 2px solid #e2e8f0; padding-bottom: 0.6rem; margin-bottom: 0.8rem; font-size: 1.05rem; }
.tn-panel-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.ti-btn.ti-btn-wq { background: linear-gradient(135deg, #b91c1c, #dc2626); }
.ti-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.ti-neutral { background: #e2e8f0; color: #334155; }
.qa-flags { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 0.6rem; margin-bottom: 0.9rem; }
.qa-flag { border: 1px solid #e2e8f0; border-radius: 10px; padding: 0.6rem 0.75rem; background: #f8fafc; display: flex; flex-direction: column; gap: 0.35rem; }
.qa-flag-h { font-weight: 800; color: #0f172a; font-size: 0.9rem; }
.qa-flag-items { display: flex; flex-wrap: wrap; gap: 0.3rem; align-items: center; }
.qa-chip { background: #fff; border: 1px solid #cbd5e1; border-radius: 999px; padding: 0.1rem 0.55rem; font-size: 0.78rem; color: #334155; }
.qa-test-h { margin: 0.9rem 0 0.35rem; color: #1e3c72; }
.qa-skip { display: inline-block; min-width: 1.6rem; text-align: center; background: #fef3c7; color: #92400e; border-radius: 999px; font-weight: 800; font-size: 0.78rem; padding: 0.05rem 0.4rem; cursor: help; }
.sk-summary { display: flex; flex-wrap: wrap; gap: 0.5rem 0.9rem; align-items: center; font-size: 0.88rem; color: #334155; margin-bottom: 0.6rem; }
.cov-table tr.cov-none td { color: #64748b; background: #fff7f7; }
.cov-table tr.cov-book td { background: #eef2ff; color: #1e3c72; font-weight: 800; padding-top: 0.5rem; }
.cov-bar { display: inline-block; width: 140px; height: 8px; border-radius: 999px; background: #fee2e2; overflow: hidden; vertical-align: middle; }
.cov-bar span { display: block; height: 100%; background: #10b981; }
.tc-up { color: #047857; font-weight: 800; }
.tc-down { color: #b91c1c; font-weight: 800; }
.sk-qs { font-size: 0.82rem; color: #334155; }
.wq-filter { display: flex; align-items: center; gap: 0.5rem; font-size: 0.85rem; font-weight: 700; color: #334155; margin-bottom: 0.4rem; }
.wq-filter select { padding: 0.35rem 0.5rem; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 0.88rem; min-width: 14rem; }
.wq-student-h { margin: 0.4rem 0 0.2rem; color: #991b1b; font-size: 1.05rem; }
.wq-test-h { margin: 0.9rem 0 0.3rem; color: #1e3c72; font-size: 1rem; border-bottom: 2px solid #e2e8f0; padding-bottom: 0.25rem; }
.wq-item { padding: 0.65rem 0; border-bottom: 1px solid #e2e8f0; }
.wq-item:last-child { border-bottom: 0; }
.wq-q { display: flex; gap: 0.55rem; align-items: baseline; font-size: 0.95rem; color: #0f172a; line-height: 1.45; }
.wq-num { flex: 0 0 auto; font-weight: 800; color: #1e3c72; min-width: 2.6rem; }
.wq-text { flex: 1 1 auto; white-space: pre-line; }
.wq-count { flex: 0 0 auto; margin-left: auto; background: #dc2626; color: #fff; border-radius: 999px; padding: 0.1rem 0.65rem; font-size: 0.8rem; font-weight: 800; white-space: nowrap; }
.wq-meta { margin: 0.2rem 0 0.35rem 3.15rem; }
.wq-avg { margin: 0.2rem 0 0 3.15rem; font-size: 0.88rem; color: #334155; }
.wq-names { margin-left: 3.15rem; display: flex; flex-wrap: wrap; gap: 0.3rem; }
.wq-name { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; border-radius: 999px; padding: 0.1rem 0.6rem; font-size: 0.82rem; font-weight: 700; }
.tn-topic { border: 1px solid #e2e8f0; border-left: 5px solid #4f46e5; border-radius: 10px; padding: 0.85rem 1rem; margin-bottom: 1rem; }
.tn-head { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
.tn-title { font-size: 1.15rem; font-weight: 800; color: #1e293b; }
.tn-ncert { font-size: 0.8rem; font-weight: 700; color: #3730a3; background: #eef2ff; border-radius: 999px; padding: 0.05rem 0.55rem; }
.tn-who { margin: 0.45rem 0; font-size: 0.88rem; color: #334155; }
.tn-q { border-top: 1px dashed #cbd5e1; padding-top: 0.6rem; margin-top: 0.6rem; }
.tn-qh { font-size: 0.95rem; color: #1e293b; display: flex; flex-wrap: wrap; gap: 0.35rem; align-items: baseline; }
.tn-avg { margin-left: auto; font-size: 0.78rem; color: #475569; }
.tn-question { background: #f8fafc; border-radius: 6px; padding: 0.45rem 0.65rem; margin: 0.35rem 0; font-size: 0.9rem; color: #1e293b; font-style: italic; }
.tn-sub-h { font-size: 0.78rem; font-weight: 800; color: #475569; text-transform: uppercase; letter-spacing: 0.03em; margin: 0.5rem 0 0.2rem; }
.tn-points { margin: 0; padding-left: 1.4rem; font-size: 0.92rem; color: #1e293b; }
.tn-points li { margin-bottom: 0.25rem; }
.tn-points li.tn-focus { font-weight: 700; }
.tn-tag { display: inline-block; font-size: 0.72rem; font-weight: 700; border-radius: 999px; padding: 0 0.45rem; margin-left: 0.25rem; }
.tn-miss { background: #fee2e2; color: #991b1b; }
.tn-half { background: #fef3c7; color: #92400e; }
.tn-ok { background: #dcfce7; color: #166534; }
.tn-mistakes { margin: 0; padding-left: 1.2rem; font-size: 0.88rem; color: #7c2d12; }
.tn-ai { background: #f5f3ff; border: 1px solid #ddd6fe; border-radius: 8px; padding: 0.6rem 0.8rem; margin: 0.5rem 0; font-size: 0.9rem; color: #2e1065; }
.tn-ai-empty { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
.tn-ai-h { font-weight: 800; margin-bottom: 0.3rem; }
.tn-ai-text { margin: 0 0 0.3rem; line-height: 1.5; }
.tn-ai ul, .tn-ai ol { margin: 0.1rem 0 0.3rem; padding-left: 1.3rem; }
.tn-ans { color: #4c1d95; font-size: 0.85rem; }
.tn-err { width: 100%; color: #b91c1c; font-size: 0.82rem; }
.ti-printbar { display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: center; margin: -0.35rem 0 1.1rem; }
.ti-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 0.9rem; margin-bottom: 1.25rem; }
.ti-kpi { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 0.85rem 1rem; min-width: 0; }
.ti-kpi-l { font-size: 0.7rem; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.03em; }
.ti-kpi-v { font-size: 1.5rem; font-weight: 800; color: #1e293b; margin-top: 0.1rem; }
.ti-kpi-v.ti-kpi-text { font-size: 1rem; line-height: 1.3; overflow-wrap: anywhere; }
.ti-kpi-s { font-size: 0.72rem; color: #94a3b8; }
.ti-sec { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 1.15rem; margin-bottom: 1.25rem; min-width: 0; }
.ti-sec h4 { margin: 0 0 0.2rem; color: #1e293b; font-size: 1.05rem; display: flex; gap: 0.45rem; align-items: baseline; flex-wrap: wrap; }
.ti-desc { margin: 0 0 0.85rem; color: #64748b; font-size: 0.82rem; }
.ti-sub { color: #94a3b8; font-size: 0.72rem; font-weight: 500; }
h5 { margin: 0 0 0.45rem; font-size: 0.88rem; color: #334155; }
.ti-scroll { overflow-x: auto; max-width: 100%; }
.ti-table { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
.ti-table th { text-align: left; background: #f1f5f9; color: #475569; font-weight: 700; padding: 0.45rem 0.55rem; border-bottom: 1px solid #e2e8f0; white-space: nowrap; }
.ti-table td { padding: 0.4rem 0.55rem; border-bottom: 1px solid #f1f5f9; vertical-align: middle; }
.ti-heat th.ti-topic-h { white-space: normal; min-width: 90px; max-width: 140px; text-align: center; font-size: 0.76rem; line-height: 1.25; }
.ti-heat td.ti-name { white-space: nowrap; position: sticky; left: 0; background: #fff; z-index: 1; }
/* Student × topic/chapter heatmaps: header row and Student column stay visible while scrolling */
.ti-scroll-sticky { max-height: 75vh; overflow: auto; border: 1px solid #e2e8f0; border-radius: 8px; }
.ti-scroll-sticky .ti-heat thead th { position: sticky; top: 0; z-index: 2; background: #f1f5f9; box-shadow: inset 0 -1px 0 #cbd5e1; }
.ti-scroll-sticky .ti-heat thead th:first-child { left: 0; z-index: 4; }
.ti-scroll-sticky .ti-heat td.ti-name { z-index: 3; box-shadow: inset -1px 0 0 #e2e8f0; }
.ti-scroll-sticky .ti-heat tfoot td:first-child { position: sticky; left: 0; z-index: 3; background: #f8fafc; }
.ti-heat tfoot td { background: #f8fafc; font-weight: 800; border-top: 2px solid #e2e8f0; }
.ti-sortable { cursor: pointer; user-select: none; }
.ti-cell { text-align: center; font-weight: 700; font-size: 0.8rem; border-radius: 4px; }
td.ti-cell { border: 2px solid #fff; }
.ti-good { background: #dcfce7; color: #166534; }
.ti-avg { background: #fef3c7; color: #92400e; }
.ti-weak { background: #fee2e2; color: #991b1b; }
.ti-none { background: #f8fafc; color: #cbd5e1; font-weight: 500; }
.ti-overall { outline: 1px solid #e2e8f0; }
.ti-legend { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; margin-top: 0.6rem; font-size: 0.74rem; color: #64748b; }
.ti-legend .ti-cell { padding: 0.1rem 0.45rem; }
.ti-link { background: none; border: none; padding: 0; color: #4338ca; font-weight: 700; cursor: pointer; text-align: left; font-size: inherit; text-decoration: underline; text-decoration-color: #c7d2fe; text-underline-offset: 3px; }
.ti-pill { display: inline-block; padding: 0.05rem 0.5rem; border-radius: 999px; font-size: 0.74rem; font-weight: 700; white-space: nowrap; }
.ti-groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 0.9rem; }
.ti-group { border: 1px solid #e2e8f0; border-left: 4px solid #f59e0b; border-radius: 10px; padding: 0.8rem 0.9rem; background: #fffdf7; display: flex; flex-direction: column; gap: 0.45rem; min-width: 0; }
.ti-group-h { display: flex; justify-content: space-between; gap: 0.5rem; align-items: flex-start; }
.ti-group-list { margin: 0; padding-left: 1.2rem; font-size: 0.86rem; }
.ti-group-list li { margin-bottom: 0.2rem; }
.ti-missed { font-size: 0.78rem; color: #7c2d12; background: #fff7ed; border-radius: 6px; padding: 0.35rem 0.5rem; }
.ti-copy { align-self: flex-start; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 6px; padding: 0.3rem 0.65rem; font-size: 0.78rem; font-weight: 600; cursor: pointer; color: #334155; }
.ti-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 1.1rem; }
.ti-two > div { min-width: 0; }
.ti-bar { position: relative; min-width: 90px; background: #f1f5f9; border-radius: 6px; height: 20px; overflow: hidden; }
.ti-bar-fill { height: 100%; border-radius: 6px; }
.ti-bar span { position: absolute; left: 8px; top: 1px; font-size: 0.76rem; font-weight: 800; color: #1e293b; }
.ti-hint { font-size: 0.78rem; color: #475569; }
.ti-empty { color: #64748b; font-size: 0.88rem; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 0.9rem 1rem; }
.ti-ok { color: #166534; background: #f0fdf4; border-color: #bbf7d0; }
.ti-overlay { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.55); z-index: 10000; display: flex; align-items: flex-start; justify-content: center; padding: 3vh 1rem; overflow-y: auto; }
.ti-card { background: #fff; border-radius: 14px; width: 100%; max-width: 860px; padding: 1.2rem 1.3rem; box-shadow: 0 20px 50px rgba(0,0,0,0.25); }
.ti-card-head { display: flex; justify-content: space-between; align-items: center; gap: 1rem; border-bottom: 2px solid #e2e8f0; padding-bottom: 0.6rem; margin-bottom: 0.8rem; }
.ti-card-name { font-size: 1.3rem; font-weight: 800; color: #1e293b; }
.ti-card-score { font-size: 1.8rem; font-weight: 900; text-align: right; line-height: 1; }
.ti-card-sec { margin-bottom: 0.9rem; min-width: 0; }
.ti-next { background: #eef2ff; border: 1px solid #c7d2fe; border-radius: 10px; padding: 0.7rem 0.9rem; }
.ti-next ol { margin: 0; padding-left: 1.2rem; font-size: 0.88rem; color: #312e81; }
.ti-next li { margin-bottom: 0.25rem; }
.ti-strong { margin-top: 0.6rem; font-size: 0.8rem; }
.ti-strong-h { font-weight: 700; color: #334155; margin-bottom: 0.3rem; }
.ti-strong-list { display: flex; flex-wrap: wrap; gap: 0.3rem; }
.ti-card-table th.ti-num, .ti-card-table td.ti-num { text-align: center; white-space: nowrap; width: 1%; }
.ti-card-table td { vertical-align: top; }
.ti-score { min-width: 3.1em; text-align: center; }
.ti-marks, .ti-classval { color: #475569; font-size: 0.8rem; }
.ti-gap { font-weight: 800; font-size: 0.8rem; }
.ti-gap-neg { color: #b91c1c; }
.ti-gap-pos { color: #047857; }
.ti-tt-trend { margin-top: 0.85rem; }
.ti-trend-table td { padding: 0.25rem 0.5rem; font-size: 0.8rem; }
.ti-trend-n { display: inline-block; min-width: 1.3em; height: 1.3em; line-height: 1.3em; text-align: center; border-radius: 50%; background: #e0e7ff; color: #3730a3; font-size: 0.72rem; font-weight: 800; margin-right: 0.3rem; }
.ti-why { color: #475569; font-size: 0.8rem; }
.ti-spark { display: block; margin: 0.2rem 0; }
.ti-card-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; justify-content: flex-end; border-top: 1px solid #e2e8f0; padding-top: 0.8rem; }
.ti-btn { background: linear-gradient(135deg, #1e3c72, #2a5298); color: #fff; border: none; border-radius: 7px; padding: 0.5rem 1rem; font-weight: 700; cursor: pointer; font-size: 0.86rem; }
.ti-btn-light { background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; }
@media (max-width: 640px) {
    .ti-grade-btn { flex: 1; }
    .ti-filters label, .ti-field { min-width: 100%; }
    .ti-two { grid-template-columns: 1fr; }
    .ti-card { padding: 0.9rem; }
    .ti-card-name { font-size: 1.1rem; }
}
`;

function injectStyles() {
    if (document.getElementById('tiStyles')) return;
    const style = document.createElement('style');
    style.id = 'tiStyles';
    style.textContent = STYLES;
    document.head.appendChild(style);
}
