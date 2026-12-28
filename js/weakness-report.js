// ============================================
// STUDENT WEAKNESS REPORT
// Pick tests and students, then print ONE page per student that says:
//   1. Score vs class average
//   2. Topics where a whole answer was wrong (0 marks), with every
//      marking-scheme point the answer needed
//   3. Topics where answers were only partly right: topic names only
//   3. One or two answer-writing habits to fix
//   4. What they did well
//   5. A short 3-step plan before the next test
//
// Everything is worked out in the browser from results already loaded on the
// dashboard. No AI calls. Same rules as Teacher Insights:
// - A student is identified by name, ignoring case and extra spaces.
// - Only the latest attempt per student per test is counted.
// - Shared rules (js/analysis-rules.js): overall % = saved marks ÷ marks available;
//   Strong 75%+, Average 50–74%, Weak below 50%.
// ============================================

import { parseR14, byTopic, pointsInPart, getModelPoints, getQuestionTopic, esc, fmtMarks, naturalQSort } from './report-card/report-builder.js?v=14';
import { studentKey, resultPct, toTime, resultTime, resultMarks, latestAttempts, overallPct, bandOf, isWeak, isStrong, pointMarksLost } from './analysis-rules.js?v=1';
import { inGroup, groupOptionsHtml } from './group-utils.js?v=4';


const state = {
    results: [],
    sessions: [],
    grade: null,
    subject: 'all',
    batch: 'all',
    tests: new Set(),       // selected session ids
    students: new Set(),    // selected student keys
    search: '',
    preview: null,          // student key shown in the preview
    bound: false
};

// ---------- helpers ----------
const pct = (got, max) => (max > 0 ? (got / max) * 100 : null);
const pctText = (p) => (p === null || p === undefined ? '—' : `${Math.round(p)}%`);
const batchOf = (r) => r.batch || r.targetGroup || 'Both';
const sessionTime = (s) => toTime(s && (s.examDate || s.createdAt)) || 0;
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const band = (p) => ({ strong: 'good', average: 'avg', weak: 'weak' }[bandOf(p)] || 'none');

function sessById() { return new Map(state.sessions.map(s => [s.id, s])); }
function classOf(r, map) { return (map.get(r.sessionId)?.class) || r.class || ''; }
function subjectOf(r, map) { return (map.get(r.sessionId)?.subject) || r.subject || ''; }

/** Tests (sessions) that have results for the current grade / subject, newest first. */
function availableTests() {
    const map = sessById();
    const byId = new Map();
    state.results.forEach(r => {
        if (!r.sessionId || classOf(r, map) !== state.grade) return;
        if (state.subject !== 'all' && subjectOf(r, map) !== state.subject) return;
        const s = map.get(r.sessionId);
        const t = byId.get(r.sessionId) || { id: r.sessionId, name: (s && s.name) || r.sessionName || 'Test', subject: subjectOf(r, map), time: sessionTime(s) || resultTime(r), n: 0 };
        t.n += 1;
        byId.set(r.sessionId, t);
    });
    return [...byId.values()].sort((a, b) => b.time - a.time);
}

function gradesWithCounts() {
    const map = sessById();
    const c = new Map();
    state.results.forEach(r => { const g = classOf(r, map); if (g) c.set(g, (c.get(g) || 0) + 1); });
    return c;
}

function subjectsForGrade() {
    const map = sessById();
    const set = new Set();
    state.results.forEach(r => { if (classOf(r, map) === state.grade) { const s = subjectOf(r, map); if (s) set.add(s); } });
    return [...set].sort();
}

/** Latest attempt per student per selected test. */
function selectedRows() {
    const map = sessById();
    const rows = state.results.filter(r => {
        if (!state.tests.has(r.sessionId)) return false;
        if (classOf(r, map) !== state.grade) return false;
        if (!inGroup(batchOf(r), state.batch)) return false;
        const items = r.breakdown || r.results;
        return Array.isArray(items) && items.length > 0;
    });
    return latestAttempts(rows).latest;
}

// ---------- data model ----------
/**
 * Builds per-student weakness data for the given rows (one result per student per test).
 * Exported for tests.
 */
export function buildWeaknessModel(rows, sessions) {
    const map = new Map((sessions || []).map(s => [s.id, s]));
    const students = new Map();
    const classTopic = new Map();   // topic -> {got,max}
    const classTest = new Map();    // testId -> {got,max}
    const schemeCache = new Map();
    const schemeText = (scheme, qNum, pid) => {
        if (!scheme) return '';
        const k = `${scheme.length}|${scheme.slice(0, 40)}|${qNum}`;
        if (!schemeCache.has(k)) schemeCache.set(k, new Map(getModelPoints(scheme, qNum).map(x => [x.id, x.text])));
        return schemeCache.get(k).get(pid) || '';
    };

    rows.forEach(r => {
        const session = map.get(r.sessionId) || null;
        const scheme = (session && session.markingScheme) || '';
        const parsed = parseR14(r, scheme, session);
        if (!parsed.questions.length) return;
        const testName = (session && session.name) || r.sessionName || 'Test';
        const subject = (session && session.subject) || r.subject || '';
        const sessChapter = (session && (session.chapter || session.chapterName)) || '';
        const testTime = sessionTime(session) || resultTime(r);

        const key = studentKey(r.studentName);
        if (!students.has(key)) {
            students.set(key, { key, name: String(r.studentName || 'Student').trim(), batch: batchOf(r), got: 0, max: 0, tests: [], results: [], topics: new Map(), mcq: { got: 0, max: 0 }, long: { got: 0, max: 0 }, halfLost: 0, missingLost: 0 });
        }
        const st = students.get(key);
        st.tests.push({ id: r.sessionId, name: testName, time: testTime, pct: resultPct(r), score: parsed.total, max: parsed.maxTotal });
        st.results.push(r);

        // Class figures per test use the saved totals, like the student's own %
        const cT = classTest.get(r.sessionId) || { got: 0, max: 0, results: [] };
        cT.results.push(r);

        parsed.questions.forEach(q => {
            st.got += q.score; st.max += q.max;
            if (q.max <= 1) { st.mcq.got += q.score; st.mcq.max += q.max; }
            else if (q.max >= 3) { st.long.got += q.score; st.long.max += q.max; }
        });
        parsed.questions.flatMap(byTopic).forEach(q => {
            const cTop = classTopic.get(q.topic) || { got: 0, max: 0 };
            cTop.got += q.score; cTop.max += q.max;
            classTopic.set(q.topic, cTop);

            const T = st.topics.get(q.topic) || { topic: q.topic, got: 0, max: 0, pages: new Set(), lost: [], subject, chapters: new Map() };
            const ch = String((q.part ? q : getQuestionTopic(q.qNum, session) || {}).chapter || sessChapter || '').trim();
            if (ch) T.chapters.set(ch, (T.chapters.get(ch) || 0) + q.max);
            T.got += q.score; T.max += q.max;
            if (q.ncertPage) T.pages.add(q.ncertPage);

            const qLost = Math.max(0, q.max - q.score);
            const missedPoints = [];
            q.points.forEach(p => {
                // Marks lost on this point, using the point's real value (½, 1, 2 …)
                if (p.status === 'half') st.halfLost += pointMarksLost(p);
                if (p.status === 'missing') st.missingLost += pointMarksLost(p);
                if (p.status === 'full') return;
                const name = p.name || schemeText(scheme, q.qNum, p.id) || p.id;
                missedPoints.push({ id: p.id, name: clip(name, 120), status: p.status, reason: clip(p.reason, 110) });
            });
            if (qLost > 0) {
                const zero = q.score <= 0;
                // Whole answer wrong and no point-by-point data: list every point the scheme wanted
                if (zero && !missedPoints.length && scheme) {
                    pointsInPart(getModelPoints(scheme, q.qNum), q).forEach(mp => missedPoints.push({ id: mp.id, name: clip(mp.text, 120), status: 'missing', reason: '' }));
                }
                T.lost.push({
                    zero,
                    qNum: q.qNum, test: testName, testId: r.sessionId, max: q.max, score: q.score, lost: qLost,
                    question: clip(q.questionText, 110),
                    points: missedPoints.sort((a, b) => (a.status === b.status ? 0 : a.status === 'missing' ? -1 : 1)),
                    tip: clip((q.improvements && q.improvements[0]) || '', 140)
                });
            }
            st.topics.set(q.topic, T);
        });
        classTest.set(r.sessionId, cT);
    });

    const list = [...students.values()].map(st => {
        const topics = [...st.topics.values()].map(t => ({
            ...t,
            pct: pct(t.got, t.max),
            lostMarks: t.max - t.got,
            classPct: pct(classTopic.get(t.topic)?.got || 0, classTopic.get(t.topic)?.max || 0),
            lost: t.lost.sort((a, b) => b.lost - a.lost || naturalQSort(a.qNum, b.qNum))
        }));
        // Whole answer wrong (0 marks) -> full detail. Only partly right -> topic name only.
        const wrong = topics.filter(t => t.lost.some(q => q.zero))
            .map(t => ({ ...t, zeroQs: t.lost.filter(q => q.zero), partQs: t.lost.filter(q => !q.zero) }))
            .sort((a, b) => b.zeroQs.reduce((x, q) => x + q.lost, 0) - a.zeroQs.reduce((x, q) => x + q.lost, 0) || a.pct - b.pct);
        // Partly correct topics to revise: same rule as the report card's "Revise" (below 75%)
        const partial = topics.filter(t => t.lost.length && !t.lost.some(q => q.zero) && !isStrong(t.pct)).sort((a, b) => b.lostMarks - a.lostMarks || a.pct - b.pct);
        const strong = topics.filter(t => isStrong(t.pct) && t.max >= 1).sort((a, b) => b.pct - a.pct || b.max - a.max).slice(0, 6);
        const lostWrong = wrong.reduce((x, t) => x + t.zeroQs.reduce((y, q) => y + q.lost, 0), 0);
        const testIds = new Set(st.tests.map(t => t.id));
        const classResults = [];
        testIds.forEach(id => { const c = classTest.get(id); if (c) classResults.push(...c.results); });
        const saved = st.results.map(resultMarks).filter(Boolean);
        return {
            ...st,
            // Same overall % as the report card and Students page (saved totals)
            pct: overallPct(st.results),
            savedGot: saved.reduce((a, m) => a + m.score, 0),
            savedMax: saved.reduce((a, m) => a + m.max, 0),
            classPct: overallPct(classResults),
            tests: st.tests.sort((a, b) => a.time - b.time),
            topics,
            wrong,
            partial,
            strong,
            lostWrong,
            lostPartial: Math.max(0, st.max - st.got - lostWrong)
        };
    }).sort((a, b) => a.name.localeCompare(b.name));

    return { students: list, byKey: new Map(list.map(s => [s.key, s])), classPct: overallPct(rows) };
}

/** At most two answer-writing habits, most important first. */
function habitsFor(st) {
    const out = [];
    const mcqPct = pct(st.mcq.got, st.mcq.max);
    const longPct = pct(st.long.got, st.long.max);
    const lost = st.halfLost + st.missingLost;
    if (lost >= 1 && st.halfLost / lost >= 0.4) {
        out.push({ title: 'You name the point but do not explain it.', fix: 'For every mark, write the point and then one line that explains it or gives an example.', practice: 'Practise: for each point, add one "because…" or "for example…" line.' });
    } else if (st.missingLost >= 2) {
        out.push({ title: 'You leave out points the marking scheme expects.', fix: 'Look at the marks first: a 3-mark answer needs 3 separate points. Number them in your answer.', practice: 'Practise: before writing, count the marks and list that many points in the margin.' });
    }
    if (mcqPct !== null && st.mcq.max >= 2 && isWeak(mcqPct)) {
        out.push({ title: `MCQs: ${fmtMarks(st.mcq.got)} of ${fmtMarks(st.mcq.max)} correct.`, fix: 'Read every option before choosing. Revise key terms and dates from the chapters above.', practice: 'Practise: 10 MCQs from these chapters; write why each wrong option is wrong.' });
    }
    if (out.length < 2 && longPct !== null && isWeak(longPct) && st.long.max >= 3) {
        out.push({ title: `Long answers: ${pctText(longPct)} of the marks.`, fix: 'Plan before writing: list the points in the margin, then write one short paragraph per point.', practice: 'Practise: one long answer, planned in the margin first.' });
    }
    return out.slice(0, 2);
}

/**
 * Every weak topic, grouped subject → chapter. Inside each chapter, topics where an
 * answer scored 0 come first, then partly correct ones; each by marks lost.
 * Chapters with a 0-mark topic come first, then by marks lost.
 */
function revisionGroups(st) {
    const items = [
        ...st.wrong.map(t => ({ t, zero: true })),
        ...st.partial.map(t => ({ t, zero: false }))
    ];
    const chapterOf = (t) => [...t.chapters.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const subjects = new Map();
    items.forEach(it => {
        const subj = it.t.subject || '';
        const ch = chapterOf(it.t);
        if (!subjects.has(subj)) subjects.set(subj, new Map());
        const chs = subjects.get(subj);
        if (!chs.has(ch)) chs.set(ch, []);
        chs.get(ch).push(it);
    });
    const score = (list) => ({ zero: list.some(i => i.zero), lost: list.reduce((x, i) => x + i.t.lostMarks, 0) });
    const byPriority = (a, b) => (b.zero - a.zero) || (b.lost - a.lost);
    return [...subjects.entries()].map(([subject, chs]) => {
        const chapters = [...chs.entries()].map(([chapter, list]) => ({
            chapter,
            topics: list.sort((a, b) => (b.zero - a.zero) || (b.t.lostMarks - a.t.lostMarks)),
            ...score(list)
        })).sort((a, b) => (!a.chapter - !b.chapter) || byPriority(a, b));
        return { subject, chapters, ...score(chapters.flatMap(c => c.topics)) };
    }).sort(byPriority);
}

function revisionList(st) {
    const groups = revisionGroups(st);
    const showSubject = groups.length > 1 || (groups[0] && groups[0].subject);
    const topicRow = ({ t, zero }, label = t.topic) => `<li><span class="wr-box"></span><span class="wr-rev-t">${esc(label)}${t.pages.size ? ` <span class="wr-ncert">NCERT p. ${esc([...t.pages].join(', '))}</span>` : ''} <span class="wr-tag ${zero ? 'wr-missing' : 'wr-half'}">${zero ? 'Scored 0' : 'Partly correct'}</span></span></li>`;
    let chNum = 0;
    return groups.map(g => `
        <div class="wr-rev-subj">
            ${showSubject && g.subject ? `<div class="wr-rev-sname">${esc(g.subject)}</div>` : ''}
            ${g.chapters.map(c => {
                // chapter with one topic of the same name: one line is enough
                if (c.chapter && c.topics.length === 1 && c.topics[0].t.topic.toLowerCase() === c.chapter.toLowerCase()) {
                    return `<div class="wr-rev-ch"><ul class="wr-rev-topics wr-rev-solo">${topicRow(c.topics[0], `${++chNum}. ${c.chapter}`)}</ul></div>`;
                }
                const head = c.chapter ? `${++chNum}. ${esc(c.chapter)}` : (g.chapters.length > 1 ? 'Other topics' : '');
                return `<div class="wr-rev-ch">
                    ${head ? `<div class="wr-rev-cname">${head}</div>` : ''}
                    <ul class="wr-rev-topics">${c.topics.map(it => topicRow(it)).join('')}</ul>
                </div>`;
            }).join('')}
        </div>`).join('');
}

// ---------- report HTML ----------
function topicBlock(t, multiTest) {
    const qLine = (q) => `<b>${esc(q.qNum)}</b> <span class="wr-qm">${fmtMarks(q.score)}/${fmtMarks(q.max)}</span>${multiTest ? ` <span class="wr-qt">${esc(q.test)}</span>` : ''}`;
    const rows = t.zeroQs.map(q => {
        const head = `${qLine(q)}${q.question ? ` <span class="wr-qq">${esc(q.question)}</span>` : ''}`;
        const body = q.points.length
            ? `<ul class="wr-pts">${q.points.map(p => `<li><span class="wr-tag wr-${p.status}">${p.status === 'half' ? 'Half' : 'Missed'}</span> ${esc(p.name)}${p.reason && p.reason.toLowerCase() !== p.name.toLowerCase() ? ` <span class="wr-why">— ${esc(p.reason)}</span>` : ''}</li>`).join('')}</ul>`
            : (q.tip ? `<ul class="wr-pts"><li>${esc(q.tip)}</li></ul>` : '');
        return `<li><div class="wr-qh">${head}</div>${body}</li>`;
    });
    return `
        <div class="wr-topic wr-${band(t.pct)}-b">
            <div class="wr-topic-h">
                <div><div class="wr-topic-name">${esc(t.topic)}</div>${t.pages.size ? `<div class="wr-ncert">NCERT p. ${esc([...t.pages].join(', '))}</div>` : ''}</div>
                <div class="wr-topic-score"><b>${fmtMarks(t.got)}/${fmtMarks(t.max)}</b> <span class="wr-pill wr-${band(t.pct)}">${pctText(t.pct)}</span><div class="wr-cls">class ${pctText(t.classPct)}</div></div>
            </div>
            <ol class="wr-qs">${rows.join('')}</ol>
            ${t.partQs.length ? `<div class="wr-more">Also partly correct in this topic: ${t.partQs.map(qLine).join(', ')}</div>` : ''}
        </div>`;
}

function partialList(list) {
    return `<div class="wr-partial">${list.map(t => `
        <div class="wr-pt-row"><span class="wr-pt-name">${esc(t.topic)}${t.pages.size ? ` <span class="wr-ncert">NCERT p. ${esc([...t.pages].join(', '))}</span>` : ''}</span><span class="wr-pt-score">${fmtMarks(t.got)}/${fmtMarks(t.max)}</span></div>`).join('')}
    </div>`;
}

/** One printable page for one student. Exported for tests. */
export function buildStudentReportHtml(st, info = {}) {
    const multiTest = st.tests.length > 1;
    const habits = habitsFor(st);
    const testLine = st.tests.map(t => esc(t.name)).join(' · ');
    const diff = st.pct !== null && st.classPct !== null ? Math.round(st.pct - st.classPct) : null;
    let sec = 0;
    const n = () => ++sec;
    return `
    <div class="wr-page">
        <div class="wr-brand"><span class="wr-logo">NERD TUTORS</span><span class="wr-doc">Student Weakness Report</span></div>
        <div class="wr-head">
            <div>
                <div class="wr-name">${esc(st.name)}</div>
                <div class="wr-meta">${esc(info.grade || '')}${info.subject && info.subject !== 'all' ? ' · ' + esc(info.subject) : ''} · Batch ${esc(st.batch)}</div>
                <div class="wr-meta">Test${multiTest ? 's' : ''}: <b>${testLine}</b></div>
            </div>
            <div class="wr-score">
                <div class="wr-score-v wr-t-${band(st.pct)}">${fmtMarks(st.savedMax ? st.savedGot : st.got)}<span>/${fmtMarks(st.savedMax || st.max)}</span></div>
                <div class="wr-score-s">${pctText(st.pct)} · class avg ${pctText(st.classPct)}${diff !== null ? ` <b class="${diff < 0 ? 'wr-neg' : 'wr-pos'}">(${diff > 0 ? '+' : diff < 0 ? '−' : ''}${Math.abs(diff)})</b>` : ''}</div>
            </div>
        </div>

        ${st.wrong.length ? `
        <div class="wr-h2">${n()} · Answers fully wrong <span class="wr-h2-sub">— the points the marking scheme wanted</span></div>
        ${st.wrong.map(t => topicBlock(t, multiTest)).join('')}` : ''}

        ${st.partial.length ? `
        <div class="wr-h2">${n()} · Partly correct <span class="wr-h2-sub">— biggest mark loss first</span></div>
        ${partialList(st.partial)}` : ''}

        ${!st.wrong.length && !st.partial.length ? `<div class="wr-h2">${n()} · Where you lost marks</div><div class="wr-none">No marks lost in ${multiTest ? 'these tests' : 'this test'}. Excellent work!</div>` : ''}
        ${st.lostWrong + st.lostPartial > 0 ? `<div class="wr-recover">Marks lost: ${[st.lostWrong > 0 ? `<b>${fmtMarks(st.lostWrong)}</b> on fully wrong answers` : '', st.lostPartial > 0 ? `<b>${fmtMarks(st.lostPartial)}</b> on partly correct answers` : ''].filter(Boolean).join(' and ')}.</div>` : ''}

        ${habits.length ? `
        <div class="wr-h2">${n()} · How you lose marks</div>
        <div class="wr-habits">${habits.map(h => `<div class="wr-habit"><b>${esc(h.title)}</b><div>${esc(h.fix)}</div></div>`).join('')}</div>` : ''}

        ${st.strong.length ? `
        <div class="wr-h2">${n()} · Full marks in</div>
        <div class="wr-strong">${st.strong.map(t => `<span>${esc(t.topic)} <b>${pctText(t.pct)}</b></span>`).join('')}</div>` : ''}

        ${st.wrong.length || st.partial.length ? `
        <div class="wr-rev">
            <div class="wr-h2">${n()} · What to revise <span class="wr-h2-sub">— subject and chapter wise · topics where you scored 0 first · tick ☐ when done</span></div>
            ${revisionList(st)}
        </div>` : ''}

        <div class="wr-best">All the best for your future exams!</div>

        <div class="wr-foot"><span>Teacher's note: ________________________________________________</span><span>${esc(info.date || '')}</span></div>
    </div>`;
}

const PRINT_CSS = `
@page { size: A4 portrait; margin: 9mm 11mm; }
*, *:before, *:after { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: 'Inter', 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; font-size: 12.5px; line-height: 1.38; font-feature-settings: 'tnum' 1; }
.wr-page + .wr-page { break-before: page; }
.wr-page { break-inside: auto; }
`;

const STYLES = `
.wr-page { font-family: 'Inter', 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; font-size: 12.5px; line-height: 1.38; background: #fff; }
.wr-brand { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 3px solid #1e3c72; padding-bottom: 4px; margin-bottom: 8px; }
.wr-logo { font-weight: 800; color: #1e3c72; font-size: 19px; letter-spacing: 1px; }
.wr-doc { font-weight: 700; color: #7c2d12; font-size: 11.5px; letter-spacing: 1.5px; text-transform: uppercase; }
.wr-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 6px; }
.wr-name { font-size: 20px; font-weight: 800; letter-spacing: -0.2px; }
.wr-meta { font-size: 12.5px; color: #334155; margin-top: 1px; }
.wr-score { text-align: right; flex-shrink: 0; }
.wr-score-v { font-size: 27px; font-weight: 800; line-height: 1; }
.wr-score-v span { font-size: 17px; color: #475569; font-weight: 700; }
.wr-score-s { font-size: 12px; color: #334155; margin-top: 4px; }
.wr-neg { color: #b91c1c; } .wr-pos { color: #047857; }
.wr-t-good { color: #047857; } .wr-t-avg { color: #b45309; } .wr-t-weak { color: #b91c1c; } .wr-t-none { color: #475569; }
.wr-h2 { font-size: 12px; font-weight: 800; color: #1e3c72; text-transform: uppercase; letter-spacing: 0.06em; border-bottom: 1.5px solid #cbd5e1; padding-bottom: 3px; margin: 10px 0 6px; break-after: avoid; }
.wr-h2-sub { text-transform: none; letter-spacing: 0; font-weight: 600; color: #64748b; }
.wr-topic { border: 1.5px solid #e2e8f0; border-left: 5px solid #ef4444; border-radius: 6px; padding: 6px 10px; margin-bottom: 6px; break-inside: avoid; }
.wr-avg-b { border-left-color: #f59e0b; } .wr-good-b { border-left-color: #10b981; }
.wr-topic-h { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.wr-topic-name { font-weight: 800; font-size: 13.5px; }
.wr-ncert { font-size: 11.5px; color: #3730a3; font-weight: 700; }
.wr-topic-score { text-align: right; white-space: nowrap; font-size: 13px; }
.wr-cls { font-size: 11px; color: #475569; }
.wr-pill { display: inline-block; font-size: 11.5px; font-weight: 800; border-radius: 999px; padding: 0 7px; margin-left: 4px; }
.wr-weak { background: #fee2e2; color: #991b1b; } .wr-avg { background: #fef3c7; color: #92400e; } .wr-good { background: #dcfce7; color: #166534; } .wr-none { background: #f1f5f9; color: #475569; }
.wr-lbl { font-size: 10.5px; font-weight: 800; color: #64748b; text-transform: uppercase; letter-spacing: 0.05em; margin: 6px 0 3px; }
.wr-qs { margin: 3px 0 0; padding-left: 0; list-style: none; }
.wr-qs > li { margin-bottom: 3px; }
.wr-qh { font-size: 12.5px; }
.wr-qm { font-size: 11.5px; font-weight: 700; color: #475569; background: #f1f5f9; border-radius: 4px; padding: 0 5px; }
.wr-qt { font-size: 11px; color: #64748b; }
.wr-qq { font-size: 12px; color: #475569; font-style: italic; }
.wr-pts { margin: 2px 0 0; padding-left: 18px; list-style: none; }
.wr-pts li { margin-bottom: 1px; font-size: 12.5px; }
.wr-tag { display: inline-block; font-size: 10.5px; font-weight: 800; border-radius: 4px; padding: 0 5px; margin-right: 3px; vertical-align: 1px; }
.wr-missing { background: #fee2e2; color: #991b1b; }
.wr-half { background: #fef3c7; color: #92400e; }
.wr-why { font-size: 11.5px; color: #475569; }
.wr-more { font-size: 11.5px; color: #64748b; margin-top: 2px; }
.wr-partial { display: grid; grid-template-columns: 1fr 1fr; gap: 0 18px; margin-bottom: 6px; }
.wr-pt-row { display: flex; justify-content: space-between; gap: 8px; padding: 3px 2px; border-bottom: 1px dotted #cbd5e1; font-size: 12.5px; break-inside: avoid; }
.wr-pt-name { min-width: 0; }
.wr-pt-name .wr-ncert { font-size: 11px; margin-left: 3px; }
.wr-pt-score { font-weight: 700; color: #92400e; white-space: nowrap; }
.wr-recover { margin-top: 4px; background: #eef2ff; color: #312e81; border-radius: 6px; padding: 5px 10px; font-size: 12.5px; }
.wr-none { background: #f0fdf4; color: #166534; border-radius: 6px; padding: 8px 10px; }
.wr-habits { display: grid; gap: 5px; }
.wr-habit { border: 1.5px solid #fde68a; background: #fffbeb; border-radius: 6px; padding: 5px 10px; font-size: 12.5px; break-inside: avoid; }
.wr-habit b { color: #92400e; }
.wr-strong { display: flex; flex-wrap: wrap; gap: 5px; }
.wr-strong span { background: #dcfce7; color: #14532d; border-radius: 999px; padding: 2px 9px; font-size: 12px; }
.wr-box { flex-shrink: 0; display: inline-block; width: 13px; height: 13px; border: 1.8px solid #1e3c72; border-radius: 3px; margin-top: 3px; }
.wr-rev { break-inside: avoid; }
.wr-rev-subj { margin-bottom: 4px; }
.wr-rev-sname { font-weight: 800; font-size: 13px; color: #0f172a; margin: 2px 0 3px; break-after: avoid; }
.wr-rev-ch { break-inside: avoid; margin-bottom: 5px; }
.wr-rev-cname { font-weight: 700; font-size: 12.5px; color: #1e3c72; margin-bottom: 2px; }
.wr-rev-topics { list-style: none; margin: 0; padding: 0 0 0 14px; }
.wr-rev-solo { padding-left: 0; }
.wr-rev-solo .wr-rev-t { font-weight: 700; color: #1e3c72; }
.wr-rev-topics li { display: flex; gap: 6px; align-items: flex-start; font-size: 12.5px; padding: 1px 0; break-inside: avoid; }
.wr-rev-topics .wr-box { margin-top: 2px; }
.wr-rev-t { flex: 1; min-width: 0; }
.wr-rev-t .wr-ncert { font-size: 11px; }
.wr-rev-t .wr-tag { margin-left: 4px; }
.wr-best { text-align: center; font-weight: 800; color: #1e3c72; font-size: 15px; margin: 14px 0 0; padding: 8px; border-top: 1.5px solid #cbd5e1; border-bottom: 1.5px solid #cbd5e1; break-inside: avoid; }
.wr-foot { display: flex; justify-content: space-between; gap: 12px; border-top: 1px solid #cbd5e1; margin-top: 10px; padding-top: 5px; font-size: 11px; color: #475569; }

/* page UI */
.wr-ui { display: grid; grid-template-columns: minmax(300px, 380px) 1fr; gap: 1.1rem; align-items: start; }
.wr-panel { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 1rem; min-width: 0; }
.wr-panel h4 { margin: 0 0 0.5rem; font-size: 0.95rem; color: #1e293b; display: flex; justify-content: space-between; align-items: baseline; gap: 0.5rem; }
.wr-panel h4 small { font-weight: 600; color: #64748b; font-size: 0.75rem; }
.wr-filters { display: grid; grid-template-columns: 1fr 1fr; gap: 0.6rem; margin-bottom: 0.9rem; }
.wr-filters label { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.75rem; font-weight: 700; color: #475569; }
.wr-filters select, .wr-search { padding: 0.5rem; border-radius: 6px; border: 1px solid #cbd5e0; font-size: 0.88rem; background: #fff; width: 100%; }
.wr-list { max-height: 260px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 8px; }
.wr-list.wr-tall { max-height: 420px; }
.wr-item { display: flex; align-items: center; gap: 0.55rem; padding: 0.45rem 0.6rem; border-bottom: 1px solid #f1f5f9; cursor: pointer; font-size: 0.88rem; }
.wr-item:last-child { border-bottom: none; }
.wr-item:hover { background: #f8fafc; }
.wr-item.wr-focus { background: #eef2ff; }
.wr-item input { width: 16px; height: 16px; flex-shrink: 0; }
.wr-item .wr-it-name { flex: 1; min-width: 0; }
.wr-item .wr-it-sub { font-size: 0.72rem; color: #64748b; }
.wr-quick { display: flex; flex-wrap: wrap; gap: 0.35rem; margin: 0.5rem 0; }
.wr-chip { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 999px; padding: 0.2rem 0.65rem; font-size: 0.75rem; font-weight: 600; cursor: pointer; color: #334155; }
.wr-eye { background: none; border: 1px solid #c7d2fe; color: #3730a3; border-radius: 6px; font-size: 0.72rem; font-weight: 700; padding: 0.15rem 0.45rem; cursor: pointer; }
.wr-print { width: 100%; margin-top: 0.9rem; background: linear-gradient(135deg, #1e3c72, #2a5298); color: #fff; border: none; border-radius: 8px; padding: 0.75rem 1rem; font-weight: 800; font-size: 0.95rem; cursor: pointer; }
.wr-print:disabled { opacity: 0.45; cursor: not-allowed; }
.wr-hint { font-size: 0.75rem; color: #64748b; margin-top: 0.4rem; text-align: center; }
.wr-preview-wrap { background: #f1f5f9; border-radius: 12px; padding: 1rem; }
.wr-preview { background: #fff; max-width: 800px; margin: 0 auto; padding: 28px 32px; box-shadow: 0 4px 18px rgba(15,23,42,0.12); border-radius: 4px; }
.wr-empty { color: #64748b; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 1rem; font-size: 0.88rem; text-align: center; }
@media (max-width: 900px) { .wr-ui { grid-template-columns: 1fr; } .wr-preview { padding: 16px; } }
`;

function injectStyles() {
    if (document.getElementById('wrStyles')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap';
    document.head.appendChild(link);
    const style = document.createElement('style');
    style.id = 'wrStyles';
    style.textContent = STYLES;
    document.head.appendChild(style);
}

/** Full printable document. Exported for tests. */
export function buildWeaknessPrintHtml(studentList, info) {
    const body = studentList.map(st => buildStudentReportHtml(st, info)).join('');
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Weakness Report</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${STYLES}${PRINT_CSS}</style></head><body>${body}</body></html>`;
}

function printDocument(html, title) {
    const oldTitle = document.title;
    const safeTitle = String(title).replace(/[\\/:*?"<>|]/g, '-');
    try {
        document.getElementById('wrPrintFrame')?.remove();
        const frame = document.createElement('iframe');
        frame.id = 'wrPrintFrame';
        frame.setAttribute('aria-hidden', 'true');
        frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
        document.body.appendChild(frame);
        const d = frame.contentWindow.document;
        d.open(); d.write(html.replace('<title>Weakness Report</title>', `<title>${esc(safeTitle)}</title>`)); d.close();
        document.title = safeTitle;
        const go = () => {
            try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (_) {}
            setTimeout(() => { document.title = oldTitle; }, 1000);
        };
        const fonts = frame.contentWindow.document.fonts;
        const ready = fonts && fonts.ready ? Promise.race([fonts.ready, new Promise(r => setTimeout(r, 2500))]) : Promise.resolve();
        setTimeout(() => ready.then(go, go), 400);
    } catch (err) {
        console.warn('Iframe print failed, opening a window instead:', err);
        document.title = oldTitle;
        const w = window.open('', '_blank');
        if (!w) { alert('Please allow popups to print.'); return; }
        w.document.open(); w.document.write(html); w.document.close();
        w.focus();
        setTimeout(() => { try { w.print(); } catch (_) {} }, 700);
    }
}

// ---------- page ----------
function info() {
    return { grade: state.grade, subject: state.subject, date: new Date().toLocaleDateString() };
}

function render() {
    const root = document.getElementById('weaknessRoot');
    if (!root) return;
    injectStyles();

    const grades = gradesWithCounts();
    if (!state.grade || !grades.has(state.grade)) {
        state.grade = [...grades.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'Class 10th';
    }
    const subjects = subjectsForGrade();
    if (state.subject !== 'all' && !subjects.includes(state.subject)) state.subject = 'all';
    const tests = availableTests();
    const testIds = new Set(tests.map(t => t.id));
    [...state.tests].forEach(id => { if (!testIds.has(id)) state.tests.delete(id); });
    if (!state.tests.size && tests.length) state.tests.add(tests[0].id); // default: latest test

    const model = buildWeaknessModel(selectedRows(), state.sessions);
    state.model = model;
    [...state.students].forEach(k => { if (!model.byKey.has(k)) state.students.delete(k); });
    const q = state.search.trim().toLowerCase();
    const shown = model.students.filter(s => !q || s.name.toLowerCase().includes(q));
    if (!state.preview || !model.byKey.has(state.preview)) state.preview = [...state.students][0] || model.students[0]?.key || null;
    const previewSt = state.preview ? model.byKey.get(state.preview) : null;
    const batches = [...new Set(state.results.map(batchOf))].sort();

    root.innerHTML = `
    <div class="wr-ui">
        <div>
            <div class="wr-panel">
                <div class="wr-filters">
                    <label>Class
                        <select id="wrGrade">${[...grades.keys()].sort().map(g => `<option value="${esc(g)}" ${g === state.grade ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
                    </label>
                    <label>Subject
                        <select id="wrSubject"><option value="all">All subjects</option>${subjects.map(s => `<option value="${esc(s)}" ${s === state.subject ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
                    </label>
                    <label style="grid-column: 1 / -1">Batch
                        <select id="wrBatch"><option value="all">All batches</option>${groupOptionsHtml(batches, state.batch)}</select>
                    </label>
                </div>
                <h4>1. Tests <small>${state.tests.size} selected</small></h4>
                ${tests.length ? `<div class="wr-list">${tests.map(t => `
                    <label class="wr-item"><input type="checkbox" data-wr-test="${esc(t.id)}" ${state.tests.has(t.id) ? 'checked' : ''}>
                        <span class="wr-it-name">${esc(t.name)}<div class="wr-it-sub">${esc(t.subject || '')}${t.time ? ' · ' + new Date(t.time).toLocaleDateString() : ''} · ${t.n} result${t.n === 1 ? '' : 's'}</div></span></label>`).join('')}</div>` : '<div class="wr-empty">No tests with results for this class.</div>'}
            </div>

            <div class="wr-panel" style="margin-top: 1rem">
                <h4>2. Students <small>${state.students.size} of ${model.students.length} selected</small></h4>
                <input type="search" class="wr-search" id="wrSearch" placeholder="Search student name…" value="${esc(state.search)}">
                <div class="wr-quick">
                    <button type="button" class="wr-chip" data-wr-sel="all">Select all</button>
                    <button type="button" class="wr-chip" data-wr-sel="below50">Below 50%</button>
                    <button type="button" class="wr-chip" data-wr-sel="none">Clear</button>
                </div>
                ${model.students.length ? `<div class="wr-list wr-tall">${shown.map(s => `
                    <label class="wr-item ${s.key === state.preview ? 'wr-focus' : ''}"><input type="checkbox" data-wr-student="${esc(s.key)}" ${state.students.has(s.key) ? 'checked' : ''}>
                        <span class="wr-it-name">${esc(s.name)}<div class="wr-it-sub">${fmtMarks(s.got)}/${fmtMarks(s.max)} · ${s.wrong.length} wrong · ${s.partial.length} partly correct${s.tests.length > 1 ? ` · ${s.tests.length} tests` : ''}</div></span>
                        <span class="wr-pill wr-${band(s.pct)}">${pctText(s.pct)}</span>
                        <button type="button" class="wr-eye" data-wr-preview="${esc(s.key)}">View</button></label>`).join('') || '<div class="wr-empty">No match.</div>'}</div>`
                    : '<div class="wr-empty">Select at least one test to see students.</div>'}
                <button type="button" class="wr-print" id="wrPrint" ${state.students.size ? '' : 'disabled'}>🖨️ Print report${state.students.size === 1 ? '' : 's'} (${state.students.size} student${state.students.size === 1 ? '' : 's'})</button>
                <div class="wr-hint">One A4 page per student. Choose "Save as PDF" in the print window to get a file.</div>
            </div>
        </div>
        <div class="wr-preview-wrap">
            ${previewSt ? `<div class="wr-preview">${buildStudentReportHtml(previewSt, info())}</div>` : '<div class="wr-empty">Pick a test and a student to preview the report here.</div>'}
        </div>
    </div>`;
}

function bindListeners() {
    if (state.bound) return;
    const root = document.getElementById('weaknessRoot');
    if (!root) return;
    state.bound = true;

    root.addEventListener('click', (e) => {
        const eye = e.target.closest('[data-wr-preview]');
        if (eye) { e.preventDefault(); state.preview = eye.dataset.wrPreview; render(); return; }
        const sel = e.target.closest('[data-wr-sel]');
        if (sel && state.model) {
            const q = state.search.trim().toLowerCase();
            const visible = state.model.students.filter(s => !q || s.name.toLowerCase().includes(q));
            if (sel.dataset.wrSel === 'none') state.students.clear();
            if (sel.dataset.wrSel === 'all') visible.forEach(s => state.students.add(s.key));
            if (sel.dataset.wrSel === 'below50') { state.students.clear(); visible.filter(s => s.pct !== null && isWeak(s.pct)).forEach(s => state.students.add(s.key)); }
            render();
            return;
        }
        if (e.target.closest('#wrPrint') && state.model) {
            const list = state.model.students.filter(s => state.students.has(s.key));
            if (!list.length) return;
            const title = list.length === 1 ? `Weakness Report - ${list[0].name}` : `Weakness Reports - ${state.grade} (${list.length} students)`;
            printDocument(buildWeaknessPrintHtml(list, info()), title);
        }
    });

    root.addEventListener('change', (e) => {
        const t = e.target;
        if (t.id === 'wrGrade') { state.grade = t.value; state.subject = 'all'; state.tests.clear(); state.students.clear(); render(); return; }
        if (t.id === 'wrSubject') { state.subject = t.value; state.tests.clear(); render(); return; }
        if (t.id === 'wrBatch') { state.batch = t.value; render(); return; }
        if (t.dataset.wrTest) { t.checked ? state.tests.add(t.dataset.wrTest) : state.tests.delete(t.dataset.wrTest); render(); return; }
        if (t.dataset.wrStudent) {
            const k = t.dataset.wrStudent;
            if (t.checked) { state.students.add(k); state.preview = k; } else state.students.delete(k);
            render();
        }
    });

    root.addEventListener('input', (e) => {
        if (e.target.id !== 'wrSearch') return;
        state.search = e.target.value;
        const pos = e.target.selectionStart;
        render();
        const s = document.getElementById('wrSearch');
        if (s) { s.focus(); try { s.setSelectionRange(pos, pos); } catch (_) {} }
    });
}

/** Entry point, called by dashboard.js when the page is shown or data refreshes. */
export function renderWeaknessReport({ results = [], sessions = [] } = {}) {
    state.results = results || [];
    state.sessions = sessions || [];
    bindListeners();
    render();
}
