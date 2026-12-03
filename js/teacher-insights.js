// ============================================
// TEACHER INSIGHTS PAGE
// Pick a grade (Class 10th / 12th) and subject and see:
//   A. Topic × student heatmap      — who is weak in which topic
//   B. Remedial groups              — which students to re-teach, per weak topic
//   C. Most-missed points & types   — knowledge gap vs answer-writing gap
//   D. Per-student action card      — weak topics, missed points, trend, next steps
//
// Everything is computed in the browser from results already loaded on the
// dashboard. No AI calls, no extra cost.
//
// Rules (same as Analytics / Question Matrix):
// - A student is identified by name, ignoring case and extra spaces.
// - Only the latest attempt per student per test is counted.
// - Colour bands: > 60% good, 31–60% average, ≤ 30% weak.
// - Topic of each question comes from the marking scheme mapping, then the
//   saved topic analysis (shared resolver in report-builder.js).
// ============================================

import { parseR14, getModelPoints, esc, fmtMarks, naturalQSort, STRONG_THRESHOLD } from './report-card/report-builder.js?v=4';
import { studentKey, resultPct, toTime, band, bandColor } from './analytics-insights.js?v=5';

const SUBJECTS_BY_GRADE = {
    'Class 10th': ['Social Science'],
    'Class 12th': ['Economics', 'Business Studies', 'Accountancy']
};
const WEAK_PCT = 60;          // a topic below this is "weak" for a student
const HELP_PCT = 50;          // overall below this = needs help

const state = {
    results: [],
    sessions: [],
    grade: null,
    subject: 'all',
    session: 'all',
    batch: 'all',
    sortStudents: 'pct',      // 'pct' (weakest first) | 'name'
    model: null,
    bound: false
};

// ---------- helpers ----------
const pct = (got, max) => (max > 0 ? (got / max) * 100 : null);
const pctText = (p) => (p === null || p === undefined ? '—' : `${Math.round(p)}%`);
const batchOf = (r) => r.batch || r.targetGroup || 'Both';
const resultTime = (r) => toTime(r.submittedAt || r.createdAt);
const qTypeOf = (max) => (max <= 1 ? 'MCQ' : `${fmtMarks(max)}-mark`);
const typeOrder = (t) => (t === 'MCQ' ? 0 : parseFloat(t) || 99);

function sessionTime(s) {
    return toTime(s && (s.examDate || s.createdAt)) || 0;
}

// ---------- data model ----------
/**
 * Builds every aggregate the page needs from raw results + sessions.
 * Exported for unit tests.
 */
export function buildInsightsModel(results = [], sessions = [], filters = {}) {
    const sessById = new Map(sessions.map(s => [s.id, s]));
    const grade = filters.grade || 'Class 10th';

    const classOf = (r) => (sessById.get(r.sessionId)?.class) || r.class || '';
    const subjectOf = (r) => (sessById.get(r.sessionId)?.subject) || r.subject || '';

    let rows = results.filter(r => classOf(r) === grade && Array.isArray(r.breakdown || r.results) && (r.breakdown || r.results).length);
    if (filters.subject && filters.subject !== 'all') rows = rows.filter(r => subjectOf(r) === filters.subject);
    if (filters.session && filters.session !== 'all') rows = rows.filter(r => r.sessionId === filters.session);
    if (filters.batch && filters.batch !== 'all') rows = rows.filter(r => batchOf(r) === filters.batch);

    // Latest attempt per student per test
    const latest = new Map();
    rows.forEach(r => {
        const k = `${studentKey(r.studentName)}|${r.sessionId || r.sessionName || 'none'}`;
        const prev = latest.get(k);
        if (!prev || resultTime(r) > resultTime(prev)) latest.set(k, r);
    });
    rows = [...latest.values()];

    const students = new Map();
    const topics = new Map();
    const types = new Map();
    const points = new Map();
    const tests = new Map();
    let hasPoints = false;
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

        const testId = r.sessionId || r.sessionName || 'none';
        const testName = (session && session.name) || r.sessionName || 'Test';
        if (!tests.has(testId)) tests.set(testId, { id: testId, name: testName, subject: subjectOf(r), time: sessionTime(session) || resultTime(r), n: 0, got: 0, max: 0 });
        const tAgg = tests.get(testId);

        const key = studentKey(r.studentName);
        if (!students.has(key)) students.set(key, { key, name: String(r.studentName || 'Student').trim(), batch: batchOf(r), got: 0, max: 0, tests: [], topics: new Map(), types: new Map(), missed: new Map(), halfLost: 0, missingLost: 0 });
        const st = students.get(key);

        const testPct = resultPct(r);
        st.tests.push({ testId, name: testName, subject: subjectOf(r), time: tAgg.time || resultTime(r), pct: testPct, score: parsed.total, max: parsed.maxTotal, resultId: r.id });
        tAgg.n += 1;

        parsed.questions.forEach(q => {
            const type = qTypeOf(q.max);
            st.got += q.score; st.max += q.max;
            tAgg.got += q.score; tAgg.max += q.max;

            // student × topic
            const sT = st.topics.get(q.topic) || { got: 0, max: 0 };
            sT.got += q.score; sT.max += q.max;
            st.topics.set(q.topic, sT);

            // class topic
            const T = topics.get(q.topic) || { topic: q.topic, got: 0, max: 0, pages: new Set(), students: new Map(), questions: new Set(), missed: new Map() };
            T.got += q.score; T.max += q.max;
            if (q.ncertPage) T.pages.add(q.ncertPage);
            T.questions.add(`${testName} ${q.qNum}`);
            const ts = T.students.get(key) || { got: 0, max: 0 };
            ts.got += q.score; ts.max += q.max;
            T.students.set(key, ts);
            topics.set(q.topic, T);

            // types (student + class)
            const sTy = st.types.get(type) || { got: 0, max: 0 };
            sTy.got += q.score; sTy.max += q.max;
            st.types.set(type, sTy);
            const Ty = types.get(type) || { type, got: 0, max: 0, questions: new Set(), halfLost: 0, missingLost: 0 };
            Ty.got += q.score; Ty.max += q.max;
            Ty.questions.add(`${testId}|${q.qNum}`);
            types.set(type, Ty);

            // points
            q.points.forEach(p => {
                hasPoints = true;
                const lost = p.status === 'half' ? 0.5 : (p.status === 'missing' ? 1 : 0);
                if (p.status === 'half') { Ty.halfLost += 0.5; st.halfLost += 0.5; }
                if (p.status === 'missing') { Ty.missingLost += 1; st.missingLost += 1; }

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
            });
        });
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
            pct: pct(s.got, s.max),
            tests: sorted,
            trend: last && prev ? last.pct - prev.pct : null,
            weakTopics,
            weakCount: weakTopics.filter(t => t.pct < WEAK_PCT).length
        };
    });

    const typeList = [...types.values()].map(t => ({ ...t, pct: pct(t.got, t.max), nQuestions: t.questions.size }))
        .sort((a, b) => typeOrder(a.type) - typeOrder(b.type));

    const pointList = [...points.values()].map(p => ({
        ...p,
        missPct: p.n ? (p.missing / p.n) * 100 : 0,
        halfPct: p.n ? (p.half / p.n) * 100 : 0,
        lossScore: p.n ? (p.missing + 0.5 * p.half) / p.n : 0
    })).filter(p => p.missing + p.half > 0).sort((a, b) => b.lossScore - a.lossScore || naturalQSort(a.qNum, b.qNum));

    const classGot = studentList.reduce((s, x) => s + x.got, 0);
    const classMax = studentList.reduce((s, x) => s + x.max, 0);

    return {
        grade,
        students: studentList,
        studentByKey: new Map(studentList.map(s => [s.key, s])),
        topics: topicList,
        types: typeList,
        points: pointList,
        tests: [...tests.values()].sort((a, b) => a.time - b.time),
        hasPoints,
        classPct: pct(classGot, classMax),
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
    if (longPct !== null && longPct < 60 && (!mcq || longPct + 15 < mcq.pct)) {
        steps.push(`Practise long answers (${longs.map(t => t.type).join(', ')}): write one clear point per mark — long answers ${pctText(longPct)} vs MCQs ${pctText(mcq ? mcq.pct : null)}.`);
    }
    const lost = st.halfLost + st.missingLost;
    if (lost >= 1 && st.halfLost / lost >= 0.4) {
        steps.push(`Explain each point, don't just name it — lost ${fmtMarks(st.halfLost)} mark(s) on half-credit points.`);
    } else if (st.missingLost >= 2) {
        steps.push(`Cover every scheme point — ${fmtMarks(st.missingLost)} point(s) were left out completely. Count points against the marks before writing.`);
    }
    if (mcq && mcq.pct !== null && mcq.pct < 70) {
        const cls = classType.get('MCQ');
        steps.push(`Revise key terms and re-check MCQ options — MCQ accuracy ${pctText(mcq.pct)}${cls !== undefined && cls !== null ? ` (class ${pctText(cls)})` : ''}.`);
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
    if (state.session !== 'all' && !sessList.some(s => s.id === state.session)) state.session = 'all';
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
            <label>Tests
                <select id="tiSession">
                    <option value="all">All tests (combined)</option>
                    ${sessList.map(s => `<option value="${esc(s.id)}" ${state.session === s.id ? 'selected' : ''}>${esc(s.name || 'Test')}${s.subject ? ' · ' + esc(s.subject) : ''}</option>`).join('')}
                </select>
            </label>
            <label>Batch
                <select id="tiBatch">
                    <option value="all">All batches</option>
                    ${availableBatches().map(b => `<option value="${esc(b)}" ${state.batch === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}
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

function renderHeatmap(m, sortOverride = null) {
    const sortMode = sortOverride || state.sortStudents;
    if (!m.topics.length) return '<div class="ti-empty">No topic data for this selection.</div>';
    const students = m.students.slice().sort(sortMode === 'name'
        ? (a, b) => a.name.localeCompare(b.name)
        : (a, b) => (a.pct ?? 0) - (b.pct ?? 0));
    const head = m.topics.map(t => `<th class="ti-topic-h" title="${esc([...t.questions].join(', '))}">${esc(t.topic)}${t.pages.size ? `<div class="ti-sub">NCERT p. ${esc([...t.pages].join(', '))}</div>` : ''}</th>`).join('');
    const body = students.map(s => `
        <tr>
            <td class="ti-name"><button type="button" class="ti-link" data-ti-student="${esc(s.key)}">${esc(s.name)}</button><div class="ti-sub">${esc(s.batch)} · ${s.tests.length} test${s.tests.length === 1 ? '' : 's'}</div></td>
            <td class="ti-cell ti-${band(s.pct || 0)} ti-overall">${pctText(s.pct)}</td>
            ${m.topics.map(t => { const v = s.topics.get(t.topic); return cell(v ? pct(v.got, v.max) : null); }).join('')}
        </tr>`).join('');
    return `
        <div class="ti-scroll">
            <table class="ti-table ti-heat">
                <thead><tr>
                    <th class="ti-sortable" data-ti-sort="name">Student${state.sortStudents === 'name' ? ' ▲' : ''}</th>
                    <th class="ti-sortable" data-ti-sort="pct">Overall${state.sortStudents === 'pct' ? ' ▲' : ''}</th>
                    ${head}
                </tr></thead>
                <tbody>${body}</tbody>
                <tfoot><tr><td><b>Class</b></td>${cell(m.classPct)}${m.topics.map(t => cell(t.pct)).join('')}</tr></tfoot>
            </table>
        </div>
        <div class="ti-legend"><span class="ti-cell ti-good">&gt; 60%</span><span class="ti-cell ti-avg">31–60%</span><span class="ti-cell ti-weak">≤ 30%</span><span class="ti-cell ti-none">— not tested</span> · Topics sorted weakest first<span class="ti-legend-tip"> · Click a name for the student's action card</span></div>`;
}

function groupText(t) {
    const lines = [`Revision group: ${t.topic} (class ${pctText(t.pct)})${t.pages.size ? ` — NCERT p. ${[...t.pages].join(', ')}` : ''}`];
    t.weakStudents.forEach((s, i) => lines.push(`${i + 1}. ${s.name} — ${pctText(s.pct)}`));
    if (t.topMissed.length) lines.push(`Most missed: ${t.topMissed.map(x => x.label).join('; ')}`);
    return lines.join('\n');
}

function renderGroups(m) {
    const groups = m.topics.filter(t => t.weakStudents.length && (t.pct < STRONG_THRESHOLD * 100 || t.weakStudents.length >= 2));
    if (!groups.length) return '<div class="ti-empty ti-ok">✅ No remedial groups needed — every student is at or above 60% in every topic.</div>';
    return `<div class="ti-groups">${groups.map((t, i) => `
        <div class="ti-group">
            <div class="ti-group-h">
                <div><b>${esc(t.topic)}</b>${t.pages.size ? `<div class="ti-sub">NCERT p. ${esc([...t.pages].join(', '))}</div>` : ''}</div>
                <span class="ti-pill ti-${band(t.pct || 0)}">class ${pctText(t.pct)}</span>
            </div>
            <ol class="ti-group-list">${t.weakStudents.map(s => `<li><button type="button" class="ti-link" data-ti-student="${esc(s.key)}">${esc(s.name)}</button> <span style="color:${bandColor(s.pct)};font-weight:700">${pctText(s.pct)}</span> <span class="ti-sub">${fmtMarks(s.got)}/${fmtMarks(s.max)}</span></li>`).join('')}</ol>
            ${t.topMissed.length ? `<div class="ti-missed"><b>Most missed:</b> ${t.topMissed.map(x => `${esc(x.label)} (${x.count})`).join('; ')}</div>` : ''}
            <button type="button" class="ti-copy" data-ti-copy="${i}">📋 Copy list</button>
        </div>`).join('')}</div>`;
}

function typeHint(t) {
    if (t.pct === null) return '';
    if (t.type === 'MCQ') return t.pct < 70 ? 'Concept-recall gap: short quizzes on key terms.' : 'MCQs are fine.';
    const lost = t.halfLost + t.missingLost;
    if (t.pct >= 75) return 'Answer-writing is fine here.';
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
    if (!m.hasPoints) {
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
    }
    return `<div class="ti-two">${typeTable ? `<div><h5>By question type</h5>${typeTable}</div>` : ''}<div><h5>Most-missed marking-scheme points</h5>${pointsHtml}</div></div>`;
}

function sparkline(tests) {
    if (tests.length < 2) return '';
    const w = 220, h = 46, pad = 5;
    const xs = tests.map((_, i) => pad + (i * (w - 2 * pad)) / (tests.length - 1));
    const ys = tests.map(t => h - pad - (Math.max(0, Math.min(100, t.pct)) / 100) * (h - 2 * pad));
    const path = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
    return `<svg class="ti-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Score trend">
        <path d="${path}" fill="none" stroke="#4f46e5" stroke-width="2"/>
        ${xs.map((x, i) => `<circle cx="${x.toFixed(1)}" cy="${ys[i].toFixed(1)}" r="3" fill="${bandColor(tests[i].pct)}"><title>${esc(tests[i].name)}: ${Math.round(tests[i].pct)}%</title></circle>`).join('')}
    </svg>`;
}

export function buildStudentCardHtml(st, model, { maxPoints = 10 } = {}) {
    const classType = new Map(model.types.map(t => [t.type, t.pct]));
    const topicInfo = new Map(model.topics.map(t => [t.topic, t]));
    const weak = st.weakTopics.filter(t => t.pct < WEAK_PCT);
    const strong = st.weakTopics.filter(t => t.pct >= WEAK_PCT).reverse();
    const missed = [...st.missed.values()];
    const trendTxt = st.trend === null ? '' : (st.trend >= 0 ? `<span style="color:#10b981">▲ ${Math.round(st.trend)} pts</span>` : `<span style="color:#ef4444">▼ ${Math.round(-st.trend)} pts</span>`);
    const latest = st.tests[st.tests.length - 1];

    return `
        <div class="ti-card-head">
            <div>
                <div class="ti-card-name">${esc(st.name)}</div>
                <div class="ti-sub">${esc(model.grade)} · ${esc(st.batch)} · ${st.tests.length} test${st.tests.length === 1 ? '' : 's'}</div>
            </div>
            <div class="ti-card-score" style="color:${bandColor(st.pct || 0)}">${pctText(st.pct)}<div class="ti-sub">${trendTxt || 'average'}</div></div>
        </div>

        <div class="ti-card-sec ti-next">
            <h5>✅ Next steps</h5>
            <ol>${nextStepsFor(st, model).map(s => `<li>${s}</li>`).join('')}</ol>
        </div>

        <div class="ti-two">
            <div class="ti-card-sec">
                <h5>📉 Weak topics</h5>
                ${weak.length ? `<table class="ti-table"><thead><tr><th>Topic</th><th>Student</th><th>Class</th></tr></thead><tbody>
                    ${weak.map(t => { const info = topicInfo.get(t.topic); return `<tr><td>${esc(t.topic)}${info && info.pages.size ? `<div class="ti-sub">NCERT p. ${esc([...info.pages].join(', '))}</div>` : ''}</td><td><b style="color:${bandColor(t.pct)}">${pctText(t.pct)}</b> <span class="ti-sub">${fmtMarks(t.got)}/${fmtMarks(t.max)}</span></td><td class="ti-sub">${pctText(info ? info.pct : null)}</td></tr>`; }).join('')}
                </tbody></table>` : '<div class="ti-empty ti-ok">No weak topics.</div>'}
                ${strong.length ? `<div class="ti-strong"><b>Strong:</b> ${strong.map(t => `<span class="ti-pill ti-good">${esc(t.topic)} ${pctText(t.pct)}</span>`).join(' ')}</div>` : ''}
            </div>
            <div class="ti-card-sec">
                <h5>🧩 Question types vs class</h5>
                <table class="ti-table"><thead><tr><th>Type</th><th>Student</th><th>Class</th></tr></thead><tbody>
                    ${[...st.types.entries()].sort((a, b) => typeOrder(a[0]) - typeOrder(b[0])).map(([type, v]) => { const p = pct(v.got, v.max); const c = classType.get(type); return `<tr><td>${esc(type)}</td><td><b style="color:${bandColor(p || 0)}">${pctText(p)}</b></td><td class="ti-sub">${pctText(c)}</td></tr>`; }).join('')}
                </tbody></table>
                ${st.tests.length > 1 ? `<h5 style="margin-top:0.75rem">📈 Trend</h5>${sparkline(st.tests)}<div class="ti-sub">${st.tests.map(t => `${esc(t.name)}: ${Math.round(t.pct)}%`).join(' · ')}</div>` : ''}
            </div>
        </div>

        ${missed.length ? `
        <div class="ti-card-sec">
            <h5>🔍 Marking-scheme points lost</h5>
            <table class="ti-table"><thead><tr><th>Point</th><th>Topic</th><th>Status</th><th>Why</th></tr></thead><tbody>
                ${missed.slice(0, maxPoints).map(p => `<tr><td>${esc(p.label)}${model.tests.length > 1 ? `<div class="ti-sub">${esc(p.test)}</div>` : ''}</td><td>${esc(p.topic)}</td><td><span class="ti-pill ti-${p.status === 'half' ? 'avg' : 'weak'}">${p.status === 'half' ? '½ Half' : '✗ Missing'}</span></td><td class="ti-sub">${esc(p.reason)}</td></tr>`).join('')}
            </tbody></table>
            ${missed.length > maxPoints ? `<div class="ti-sub">+ ${missed.length - maxPoints} more point(s) — see the report card</div>` : ''}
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

    const scope = `${state.grade}${state.subject !== 'all' ? ' · ' + state.subject : ''}${state.batch !== 'all' ? ' · Batch ' + state.batch : ''}`;
    root.innerHTML = `
        ${renderFilters()}
        ${!m.students.length ? `<div class="ti-empty">No evaluated results for ${esc(scope)} yet.</div>` : `
        <div class="ti-printbar">
            <button type="button" class="ti-btn" data-ti-printpage="class">🖨️ Print class page</button>
            <button type="button" class="ti-btn ti-btn-light" data-ti-printpage="cards">🖨️ Print class page + student cards (${m.students.length})</button>
            <span class="ti-sub">In the print window choose "Save as PDF" to get a file.</span>
        </div>
        ${renderKpis(m)}
        <div class="ti-sec">
            <h4>🔥 Where is ${esc(scope)} weak? <span class="ti-sub">Topic × student</span></h4>
            <p class="ti-desc">Each cell is the student's marks in that topic. Red and amber cells show exactly who needs help in what.</p>
            ${renderHeatmap(m)}
        </div>
        <div class="ti-sec">
            <h4>👥 Remedial groups <span class="ti-sub">who to re-teach, per topic</span></h4>
            <p class="ti-desc">Students below ${WEAK_PCT}% in a topic, weakest topic first — ready for a revision class.</p>
            ${renderGroups(m)}
        </div>
        <div class="ti-sec">
            <h4>🧠 Knowledge gap or answer-writing gap?</h4>
            <p class="ti-desc">Accuracy by question type, and the marking-scheme points the class misses most.</p>
            ${renderPoints(m)}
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

// ---------- printing ----------
// Print styling: large, dark, high-contrast text so the printout reads easily on paper.
const PRINT_CSS = `
@page { size: A4 landscape; margin: 9mm; }
@page card { size: A4 portrait; margin: 10mm; }
*, *:before, *:after { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
html { font-size: 19px; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: 'Poppins', 'Segoe UI', Tahoma, Arial, sans-serif; color: #0f172a; font-size: 15px; line-height: 1.4; }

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
.ti-scroll { overflow: visible !important; }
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
.ti-copy, .ti-card-actions, .no-print, .ti-printbar { display: none !important; }

/* student action card: one column, big text */
.ti-next { break-inside: avoid; }
.ti-card-sec { break-inside: auto; margin-bottom: 12px; }
.tip-card .ti-card-head { padding-bottom: 8px; margin-bottom: 10px; border-bottom-width: 3px; }
.tip-card .ti-card-name { font-size: 26px; }
.tip-card .ti-card-score { font-size: 34px; }
.tip-card .ti-next { padding: 10px 14px; border-width: 1.5px; }
.tip-card .ti-next ol { font-size: 16px; color: #1e1b4b; }
.tip-card .ti-next li { margin-bottom: 5px; }
.tip-card h5 { font-size: 18px; margin-bottom: 6px; }
.tip-card .ti-two { display: block; }
.tip-card .ti-table { font-size: 15px; }
.tip-card .ti-table th, .tip-card .ti-table td { padding: 5px 8px; }
.tip-card .ti-strong { font-size: 14px; margin-top: 8px; }
.tip-card .ti-spark { width: 320px; height: 66px; }
h5, .ti-sec h4, .tip-brand { break-after: avoid; page-break-after: avoid; }
.ti-spark { break-before: avoid; page-break-before: avoid; }
`;

function printScopeInfo(m) {
    const sess = state.session !== 'all' ? state.sessions.find(s => s.id === state.session) : null;
    return {
        grade: m.grade,
        subject: state.subject !== 'all' ? state.subject : `All subjects`,
        test: sess ? (sess.name || 'Test') : `All tests (${m.tests.length})`,
        batch: state.batch !== 'all' ? `Batch ${state.batch}` : 'All batches',
        date: new Date().toLocaleDateString()
    };
}

function brandHtml(subtitle, info) {
    return `<div class="tip-brand"><h1>NERD TUTORS</h1><p>${esc(subtitle)}</p></div>${info ? `
        <div class="tip-scope"><span><b>${esc(info.grade)}</b> · ${esc(info.subject)}</span><span>Test: <b>${esc(info.test)}</b></span><span>${esc(info.batch)}</span><span>Printed ${esc(info.date)}</span></div>` : ''}`;
}

function printDocShell(title, body) {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${esc(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet">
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
            <div class="ti-sec">
                <h4>🔥 Where is ${esc(scope)} weak? <span class="ti-sub">Topic × student · weakest students first</span></h4>
                ${renderHeatmap(m, 'pct')}
            </div>
            <div class="ti-sec">
                <h4>👥 Remedial groups <span class="ti-sub">students below ${WEAK_PCT}% in a topic, weakest topic first</span></h4>
                ${renderGroups(m)}
            </div>
            <div class="ti-sec">
                <h4>🧠 Knowledge gap or answer-writing gap?</h4>
                ${renderPoints(m, 10)}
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

function printCard(st) {
    const info = printScopeInfo(state.model);
    const html = printDocShell(`Action Card - ${st.name}`,
        `<div class="tip-card" style="break-before:auto">${brandHtml('Student Action Card', info)}<div class="ti-card">${buildStudentCardHtml(st, state.model, { maxPoints: 6 })}</div></div>`);
    printDocument(html, `Action Card - ${st.name}`);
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
            state.session = 'all';
            render();
            return;
        }
        const pp = e.target.closest('[data-ti-printpage]');
        if (pp) { printInsights(pp.dataset.tiPrintpage === 'cards'); return; }
        const s = e.target.closest('[data-ti-sort]');
        if (s) { state.sortStudents = s.dataset.tiSort; render(); return; }
        const st = e.target.closest('[data-ti-student]');
        if (st) { openStudentCard(st.dataset.tiStudent); return; }
        const cp = e.target.closest('[data-ti-copy]');
        if (cp && state.model) {
            const groups = state.model.topics.filter(t => t.weakStudents.length && (t.pct < STRONG_THRESHOLD * 100 || t.weakStudents.length >= 2));
            const t = groups[Number(cp.dataset.tiCopy)];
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
        if (e.target.id === 'tiSubject') { state.subject = e.target.value; state.session = 'all'; render(); }
        if (e.target.id === 'tiSession') { state.session = e.target.value; render(); }
        if (e.target.id === 'tiBatch') { state.batch = e.target.value; render(); }
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeStudentCard(); });
}

/** Entry point, called by dashboard.js when the page is shown or data refreshes. */
export function renderTeacherInsights({ results = [], sessions = [] } = {}) {
    state.results = results || [];
    state.sessions = sessions || [];
    bindListeners();
    render();
}

// ---------- styles ----------
const STYLES = `
.ti-filters { display: flex; flex-wrap: wrap; gap: 0.9rem; align-items: flex-end; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 1rem; margin-bottom: 1.25rem; }
.ti-filters label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.8rem; font-weight: 600; color: #475569; flex: 1; min-width: 160px; }
.ti-filters select { padding: 0.55rem; border-radius: 6px; border: 1px solid #cbd5e0; font-size: 0.9rem; background: #fff; }
.ti-grade { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.ti-grade-btn { display: flex; flex-direction: column; align-items: flex-start; gap: 0.1rem; padding: 0.6rem 1.1rem; border-radius: 10px; border: 2px solid #c7d2fe; background: #fff; color: #3730a3; font-weight: 800; font-size: 1rem; cursor: pointer; }
.ti-grade-btn span { font-size: 0.7rem; font-weight: 600; color: #64748b; }
.ti-grade-btn.active { background: linear-gradient(135deg, #4f46e5, #7c3aed); border-color: #4f46e5; color: #fff; }
.ti-grade-btn.active span { color: #e0e7ff; }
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
.ti-strong { margin-top: 0.5rem; font-size: 0.8rem; display: flex; flex-wrap: wrap; gap: 0.3rem; align-items: center; }
.ti-spark { display: block; margin: 0.2rem 0; }
.ti-card-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; justify-content: flex-end; border-top: 1px solid #e2e8f0; padding-top: 0.8rem; }
.ti-btn { background: linear-gradient(135deg, #1e3c72, #2a5298); color: #fff; border: none; border-radius: 7px; padding: 0.5rem 1rem; font-weight: 700; cursor: pointer; font-size: 0.86rem; }
.ti-btn-light { background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; }
@media (max-width: 640px) {
    .ti-grade-btn { flex: 1; }
    .ti-filters label { min-width: 100%; }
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
