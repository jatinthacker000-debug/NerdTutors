// ============================================
// ANALYTICS & INSIGHTS PAGE
// Student comparison, class trend, institute and group comparison, students needing
// attention, student growth, weakest topics, submissions per test,
// score distribution, test-type breakdown, leaderboard and detailed results.
//
// Rules used everywhere on this page:
// - A student is identified by name, ignoring case and extra spaces
//   ("mansi" = "Mansi"); the most common spelling is displayed.
// - Only the latest attempt per student per test is counted.
// - Colour bands (same on every page): Strong 75%+, Average 50–74%, Weak below 50%.
// ============================================

import { formatExamName } from './student-progress-chart.js';
import { buildQuestionIndex, resolveQuestionTopic, naturalQuestionSort, escapeHtml } from './matrix-manager.js?v=284';
import { toTime, studentKey, resultPct, resultMarks, resultTime, testTypeOf, testKeyOf, latestAttempts, bandOf, isWeak, WEAK_BELOW, BAND_LABEL } from './analysis-rules.js?v=1';
import { inGroup, splitGroup, wholeInstitute, expectedTests, dueGroup, testGroups, NOT_LISTED } from './group-utils.js?v=4';
import { groupLabel } from './student-list.js?v=3';

const ui = {
    charts: {},
    chartMetric: null,           // 'pct' | 'score' (single test) or 'avg' | 'latest' (several tests)
    growthSort: { key: 'avg', dir: -1 },
    detailSort: { key: 'date', dir: -1 },
    detailShowAll: false,
    compareBy: 'group',          // comparison chart: 'institute' | 'group'
    ctx: null,
    listenersBound: false
};

const PAGE_SIZE = 25;
const COLORS = {
    good: '#10b981', avg: '#f59e0b', weak: '#ef4444',
    series: ['#4f46e5', '#0ea5e9', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b', '#84cc16', '#7c2d12', '#0f172a']
};

// ---------- small helpers ----------

// Shared rules (one place for every dashboard page): see js/analysis-rules.js
export { toTime, studentKey, resultPct, testTypeOf };

function batchOf(r) {
    return r.batch || r.targetGroup || 'Both';
}

export function band(pct) {
    const b = bandOf(pct);
    return b === 'strong' ? 'good' : b === 'average' ? 'avg' : 'weak';
}

export function bandColor(pct) {
    return COLORS[band(pct)];
}

function pctText(p) {
    return `${Math.round(p)}%`;
}

function fmtNum(n) {
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function deltaHtml(d, suffix = '') {
    if (d === null || d === undefined) return '<span class="ai-flat">—</span>';
    const r = Math.round(d);
    if (r > 0) return `<span class="ai-up">▲ +${r}${suffix}</span>`;
    if (r < 0) return `<span class="ai-down">▼ ${r}${suffix}</span>`;
    return `<span class="ai-flat">= 0${suffix}</span>`;
}

function dateLabel(t) {
    return t ? new Date(t).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
}

function mostCommon(map) {
    return [...map.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function destroyChart(id) {
    if (ui.charts[id]) {
        ui.charts[id].destroy();
        delete ui.charts[id];
    }
}

function setEmpty(el, msg) {
    if (el) el.innerHTML = `<div class="ai-empty">${escapeHtml(msg)}</div>`;
}

// ---------- data preparation ----------

function readFilters() {
    const val = id => document.getElementById(id)?.value || 'all';
    return {
        cls: val('analyticsClassFilter'),
        subject: val('analyticsSubjectFilter'),
        session: val('analyticsSessionFilter'),
        batch: val('analyticsBatchFilter')
    };
}

function applyFilters(results, f) {
    return results.filter(r =>
        (f.cls === 'all' || r.class === f.cls) &&
        (f.subject === 'all' || r.subject === f.subject) &&
        (f.session === 'all' || r.sessionId === f.session) &&
        inGroup(batchOf(r), f.batch)
    );
}

/** Keep only the latest attempt per student per test; marks the others as superseded */
const dedupeLatest = latestAttempts;

/** Scheduled tests (results with a sessionId), oldest first */
function buildTests(results, sessions) {
    const map = new Map();
    results.filter(r => r.sessionId).forEach(r => {
        if (!map.has(r.sessionId)) map.set(r.sessionId, []);
        map.get(r.sessionId).push(r);
    });
    const tests = [...map.entries()].map(([id, rs]) => {
        const session = sessions.find(s => s.id === id) || null;
        const times = rs.map(resultTime).filter(Boolean);
        const date = toTime(session?.createdAt) || (times.length ? Math.min(...times) : 0);
        const setTag = session?.examSet && session.examSet !== 'Standard / All' ? ` - ${session.examSet}` : '';
        const name = formatExamName(session?.name || rs[0].sessionName || 'Test') + setTag;
        const subject = session?.subject || mostCommon(countBy(rs, r => r.subject || '—')) || '—';
        const pcts = rs.map(resultPct);
        const avg = pcts.reduce((a, b) => a + b, 0) / pcts.length;
        return { id, key: `s:${id}`, session, results: rs, date, name, subject, avg };
    });
    tests.sort((a, b) => (a.date - b.date) || a.name.localeCompare(b.name));
    return tests;
}

function countBy(arr, fn) {
    const m = new Map();
    arr.forEach(x => { const k = fn(x); m.set(k, (m.get(k) || 0) + 1); });
    return m;
}

/** Students merged by normalised name */
function buildStudents(results) {
    const map = new Map();
    results.forEach(r => {
        const key = studentKey(r.studentName);
        if (!map.has(key)) map.set(key, { key, spellings: new Map(), batches: new Map(), results: [] });
        const st = map.get(key);
        const nm = String(r.studentName || 'Anonymous').trim();
        st.spellings.set(nm, (st.spellings.get(nm) || 0) + 1);
        st.batches.set(batchOf(r), (st.batches.get(batchOf(r)) || 0) + 1);
        st.results.push(r);
    });
    map.forEach(st => {
        st.name = mostCommon(st.spellings);
        st.batch = mostCommon(st.batches);
        st.results.sort((a, b) => resultTime(a) - resultTime(b));
        const pcts = st.results.map(resultPct);
        st.avg = pcts.reduce((a, b) => a + b, 0) / pcts.length;
        st.best = Math.max(...pcts);
        st.latest = pcts[pcts.length - 1];
        st.latestResult = st.results[st.results.length - 1];
    });
    return map;
}

// ---------- main entry ----------

export function renderAnalyticsPage({ results = [], sessions = [], students: studentList = [] } = {}) {
    injectStyles();
    bindListeners();

    const f = readFilters();
    const filtered = applyFilters(results, f);
    const { latest, superseded } = dedupeLatest(filtered);
    const tests = buildTests(latest, sessions);
    const students = buildStudents(latest);
    const singleTest = f.session !== 'all';

    ui.ctx = { f, filtered, latest, superseded, tests, students, sessions, singleTest, studentList, expected: expectedTests(results, studentList) };

    const safe = (fn) => { try { fn(); } catch (e) { console.error('Analytics section failed:', e); } };
    safe(renderKpis);
    safe(renderStudentChart);
    safe(renderTrendChart);
    safe(renderBatchChart);
    safe(renderNeedsAttention);
    safe(renderGrowthTable);
    safe(renderWeakTopics);
    safe(renderDistributionChart);
    safe(renderSubmissions);
    safe(renderTypeBreakdown);
    safe(renderLeaderboard);
    safe(renderDetailedTable);
}

// ---------- KPI strip ----------

function renderKpis() {
    const el = document.getElementById('aiKpis');
    if (!el) return;
    const { latest, tests, students } = ui.ctx;
    const avg = latest.length ? latest.map(resultPct).reduce((a, b) => a + b, 0) / latest.length : 0;
    const sameSubject = new Set(tests.map(t => t.subject)).size === 1;
    let trend = '—';
    if (tests.length >= 2 && sameSubject) {
        trend = deltaHtml(tests[tests.length - 1].avg - tests[0].avg, ' pts');
    }
    const card = (label, value, sub) => `<div class="ai-kpi"><div class="ai-kpi-l">${label}</div><div class="ai-kpi-v">${value}</div><div class="ai-kpi-s">${sub}</div></div>`;
    el.innerHTML =
        card('Students', students.size, 'in selected filters') +
        card('Tests', tests.length || (latest.length ? 'Practice only' : 0), 'scheduled tests in view') +
        card('Class Average', latest.length ? `<span style="color:${bandColor(avg)}">${pctText(avg)}</span>` : '—', 'latest attempt per student per test') +
        card('Trend', trend, sameSubject && tests.length >= 2 ? 'first test → latest test' : 'pick one subject with 2+ tests');
}

// ---------- 1. Student comparison ----------

function renderStudentChart() {
    const canvas = document.getElementById('aiStudentChart');
    const btn = document.getElementById('btnToggleChartMetric');
    const note = document.getElementById('aiStudentChartNote');
    if (!canvas) return;
    destroyChart('student');

    const { students, singleTest } = ui.ctx;
    const modes = singleTest ? ['pct', 'score'] : ['avg', 'latest'];
    if (!modes.includes(ui.chartMetric)) ui.chartMetric = modes[0];
    const metric = ui.chartMetric;

    const labelsFor = {
        pct: 'Percentage in this test',
        score: 'Marks in this test',
        avg: 'Average % across tests in view',
        latest: 'Latest test %'
    };
    if (btn) btn.textContent = `Switch to: ${labelsFor[modes.find(m => m !== metric)]}`;
    if (note) note.textContent = singleTest
        ? 'One bar per student for the selected test.'
        : 'One bar per student. "Average" uses every test the student took in view; "Latest" uses their most recent test.';

    const rows = [...students.values()].map(st => {
        const r = st.latestResult;
        const mk = resultMarks(r);
        let value, label;
        if (metric === 'score') { value = mk ? mk.score : 0; label = mk ? `${fmtNum(mk.score)} / ${fmtNum(mk.max)} marks` : '—'; }
        else if (metric === 'avg') { value = Math.round(st.avg * 10) / 10; label = `${pctText(st.avg)} average over ${st.results.length} test${st.results.length > 1 ? 's' : ''}`; }
        else { value = Math.round((metric === 'latest' ? st.latest : resultPct(r)) * 10) / 10; label = `${pctText(value)}`; }
        const pctForColor = metric === 'avg' ? st.avg : (metric === 'latest' ? st.latest : resultPct(r));
        return { name: st.name, value, label, color: bandColor(pctForColor) };
    }).sort((a, b) => b.value - a.value);

    if (!rows.length) {
        canvas.style.display = 'none';
        setEmpty(document.getElementById('aiStudentChartEmpty'), 'No results for the selected filters.');
        return;
    }
    canvas.style.display = '';
    const empty = document.getElementById('aiStudentChartEmpty');
    if (empty) empty.innerHTML = '';

    const isPct = metric !== 'score';
    ui.charts.student = new Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: {
            labels: rows.map(r => r.name),
            datasets: [{ label: labelsFor[metric], data: rows.map(r => r.value), backgroundColor: rows.map(r => r.color), borderRadius: 5, maxBarThickness: 42 }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: c => `${rows[c.dataIndex].name}: ${rows[c.dataIndex].label}` } }
            },
            scales: {
                y: { beginAtZero: true, max: isPct ? 100 : undefined, ticks: { callback: v => isPct ? v + '%' : v } },
                x: { ticks: { autoSkip: false, maxRotation: 60, minRotation: 0 } }
            }
        }
    });
}

// ---------- 2. Class average trend ----------

function shortTestLabel(t) {
    return `${t.name}`.length > 28 ? `${t.name.slice(0, 26)}…` : t.name;
}

function renderTrendChart() {
    const canvas = document.getElementById('aiTrendChart');
    const empty = document.getElementById('aiTrendEmpty');
    if (!canvas) return;
    destroyChart('trend');
    const { tests } = ui.ctx;

    if (tests.length < 2) {
        canvas.style.display = 'none';
        setEmpty(empty, tests.length ? 'Only one test in view. Choose "All Test Sessions" to see the trend.' : 'No scheduled tests in view.');
        return;
    }
    canvas.style.display = '';
    if (empty) empty.innerHTML = '';

    const subjects = [...new Set(tests.map(t => t.subject))];
    const datasets = subjects.map((sub, i) => ({
        label: sub,
        data: tests.map(t => t.subject === sub ? Math.round(t.avg * 10) / 10 : null),
        borderColor: COLORS.series[i % COLORS.series.length],
        backgroundColor: COLORS.series[i % COLORS.series.length],
        tension: 0.25, spanGaps: true, pointRadius: 5, pointHoverRadius: 7
    }));

    ui.charts.trend = new Chart(canvas.getContext('2d'), {
        type: 'line',
        data: { labels: tests.map(shortTestLabel), datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { display: subjects.length > 1, position: 'bottom' },
                tooltip: {
                    callbacks: {
                        title: items => {
                            const t = tests[items[0].dataIndex];
                            return `${t.name} · ${dateLabel(t.date)}`;
                        },
                        label: c => `${c.dataset.label}: ${c.parsed.y}% class average (${tests[c.dataIndex].results.length} students)`
                    }
                }
            },
            scales: { y: { min: 0, max: 100, ticks: { callback: v => v + '%' } } }
        }
    });
}

// ---------- 3. Institute and group comparison ----------

/**
 * Institutes with their sub-groups, for the tests in view:
 * { name, value (filter value), sub, n (students), avg, weak, took, due }.
 * `due` counts only tests given to ticked groups that the group has already taken; null = not known.
 * Exported for tests.
 */
export function compareGroups(tests, studentList = [], filter = 'all') {
    const rows = new Map();
    const row = (label) => {
        if (!rows.has(label)) rows.set(label, { label, pcts: [], names: new Set(), took: 0, due: 0, known: false });
        return rows.get(label);
    };
    tests.forEach(t => {
        const here = new Map();
        t.results.forEach(r => {
            const g = row(batchOf(r));
            g.pcts.push(resultPct(r));
            g.names.add(studentKey(r.studentName));
            here.set(g.label, (here.get(g.label) || 0) + 1);
        });
        if (!testGroups(t.session).length || !studentList.length) return;
        const due = countBy(studentList.map(s => dueGroup(t.session, s)).filter(Boolean), groupLabel);
        here.forEach((took, label) => {
            if (!due.has(label)) return;
            const g = rows.get(label);
            g.known = true;
            g.took += took;
            g.due += Math.max(due.get(label), took);
        });
    });
    const sum = (list, name, value, sub) => {
        const pcts = list.flatMap(g => g.pcts), known = list.filter(g => g.known);
        return {
            name, value, sub, n: new Set(list.flatMap(g => [...g.names])).size,
            avg: pcts.reduce((a, b) => a + b, 0) / pcts.length, weak: pcts.filter(isWeak).length, papers: pcts.length,
            took: known.reduce((a, g) => a + g.took, 0), due: known.length ? known.reduce((a, g) => a + g.due, 0) : null
        };
    };
    const byInstitute = new Map();
    [...rows.values()].filter(g => inGroup(g.label, filter)).sort((a, b) => (a.label === NOT_LISTED) - (b.label === NOT_LISTED) || a.label.localeCompare(b.label, undefined, { numeric: true })).forEach(g => {
        const { institute } = splitGroup(g.label);
        byInstitute.set(institute, [...(byInstitute.get(institute) || []), g]);
    });
    return [...byInstitute].map(([institute, list]) => {
        const alone = list.length === 1 && list[0].label === institute;
        return { ...sum(list, institute, alone ? institute : wholeInstitute(institute), false), subs: alone ? [] : list.map(g => sum([g], splitGroup(g.label).subGroup, g.label, true)) };
    });
}

/** Names on older papers that are not written as in the student list: which were matched, and which were not. */
function nameNotes() {
    const close = new Map(), missing = new Map();
    const add = (map, text) => map.set(text, (map.get(text) || 0) + 1);
    const WHY = { many: 'more than one student fits', class: 'only in the other class', both: 'different marks in the same test, maybe two people' };
    ui.ctx.filtered.forEach(r => {
        const saved = String(r.storedName || 'No name').trim();
        if (r._closeName) add(close, `${saved} = ${r.studentName}`);
        if (r._unlisted) add(missing, saved + (WHY[r._unlisted] ? ` – ${WHY[r._unlisted]}` : ''));
    });
    const list = (map) => [...map].sort((a, b) => a[0].localeCompare(b[0])).map(([text, n]) => `<li>${escapeHtml(text)} (${n} paper${n === 1 ? '' : 's'})</li>`).join('');
    const names = (map) => `${map.size} name${map.size === 1 ? '' : 's'}`;
    return (close.size ? `<details class="ai-desc"><summary>${names(close)} matched by the first part of the name. Please check them once</summary><ul style="margin:0.3rem 0 0.3rem 1.3rem">${list(close)}</ul></details>` : '')
        + (missing.size ? `<details class="ai-desc"><summary>${names(missing)} not in your student list</summary><ul style="margin:0.3rem 0 0.3rem 1.3rem">${list(missing)}</ul>If a name is only spelled differently, correct it with ✏️ in Admin → View Results.</details>` : '');
}

function renderGroupTable(groups) {
    const el = document.getElementById('aiGroupTable');
    if (!el) return;
    if (!groups.length) { setEmpty(el, 'No scheduled tests in view.'); return; }
    const line = (g) => `<tr${g.sub ? '' : ' class="ai-inst"'}>
        <td><button type="button" class="ai-group-link${g.sub ? ' sub' : ''}" data-ai-group="${escapeHtml(g.value)}" title="Show only this group">${escapeHtml(g.name === 'Both' ? 'Both / no group' : g.name)}</button></td>
        <td>${g.n}</td><td><b style="color:${bandColor(g.avg)}">${pctText(g.avg)}</b></td><td>${g.weak} of ${g.papers}</td>
        <td>${g.due === null ? '—' : `${g.took} of ${g.due}`}</td></tr>`;
    el.innerHTML = `<div class="ai-scroll"><table class="data-table ai-table">
        <thead><tr><th>Institute and sub-group</th><th>Students</th><th>Average</th><th>Papers below ${WEAK_BELOW}%</th><th>Papers received</th></tr></thead>
        <tbody>${groups.map(g => line(g) + g.subs.map(line).join('')).join('')}</tbody></table></div>
        <p class="ai-desc">Click a group to see only its students on this page.${groups.some(g => g.due !== null) ? '' : ' “Papers received” is shown for tests given to ticked groups.'}</p>${nameNotes()}`;
}

function renderBatchChart() {
    const canvas = document.getElementById('aiBatchChart');
    const empty = document.getElementById('aiBatchEmpty');
    if (!canvas) return;
    destroyChart('batch');
    const { tests } = ui.ctx;

    const groups = compareGroups(tests, ui.ctx.studentList, ui.ctx.f.batch);
    renderGroupTable(groups);
    const canCompare = groups.length > 1 && groups.some(g => g.subs.length);
    const by = canCompare ? ui.compareBy : 'group';
    const mode = document.getElementById('aiCompareBy');
    if (mode) {
        mode.innerHTML = canCompare ? [['group', 'Sub-groups'], ['institute', 'Institutes']].map(([v, text]) =>
            `<button type="button" data-ai-compare="${v}" aria-pressed="${v === by}">${text}</button>`).join('') : '';
    }
    const nameOf = by === 'institute' ? (r) => splitGroup(batchOf(r)).institute : batchOf;

    const batches = [...new Set(tests.flatMap(t => t.results.map(nameOf)))].sort();
    if (!tests.length) {
        canvas.style.display = 'none';
        setEmpty(empty, 'No scheduled tests in view.');
        return;
    }
    if (batches.length < 2) {
        canvas.style.display = 'none';
        setEmpty(empty, `All students in view are in one group ("${batches[0] || '—'}"), so there is nothing to compare.`);
        return;
    }
    canvas.style.display = '';
    if (empty) empty.innerHTML = '';

    const datasets = batches.map((b, i) => ({
        label: b,
        data: tests.map(t => {
            const ps = t.results.filter(r => nameOf(r) === b).map(resultPct);
            return ps.length ? Math.round(ps.reduce((x, y) => x + y, 0) / ps.length * 10) / 10 : null;
        }),
        counts: tests.map(t => t.results.filter(r => nameOf(r) === b).length),
        backgroundColor: COLORS.series[i % COLORS.series.length],
        borderRadius: 4, maxBarThickness: 36
    }));

    ui.charts.batch = new Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: { labels: tests.map(shortTestLabel), datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                tooltip: { callbacks: { label: c => c.parsed.y === null ? `${c.dataset.label}: no students` : `${c.dataset.label}: ${c.parsed.y}% (${c.dataset.counts[c.dataIndex]} students)` } }
            },
            scales: { y: { min: 0, max: 100, ticks: { callback: v => v + '%' } } }
        }
    });
}

// ---------- 4. Students who need attention ----------

function computeAttention() {
    const { tests, students, expected } = ui.ctx;
    const testsBySubject = new Map();
    tests.forEach(t => {
        if (!testsBySubject.has(t.subject)) testsBySubject.set(t.subject, []);
        testsBySubject.get(t.subject).push(t);
    });

    const flagged = [];
    students.forEach(st => {
        testsBySubject.forEach((subTests, subject) => {
            const taken = subTests.map(t => ({ t, r: t.results.find(r => studentKey(r.studentName) === st.key) })).filter(x => x.r);
            if (!taken.length) return;
            const reasons = [];
            let severity = 0;
            const pcts = taken.map(x => resultPct(x.r));
            const last = pcts[pcts.length - 1];

            if (pcts.length >= 2) {
                const prev = pcts[pcts.length - 2];
                if (last - prev <= -10) {
                    reasons.push(`Dropped <b>${Math.round(prev - last)} pts</b> (${pctText(prev)} → ${pctText(last)}) in ${escapeHtml(taken[taken.length - 1].t.name)}`);
                    severity += 2;
                }
                if (isWeak(last) && isWeak(prev)) {
                    reasons.push(`Weak (below ${WEAK_BELOW}%) in the last 2 tests (${pctText(prev)}, ${pctText(last)})`);
                    severity += 3;
                }
            }
            if (isWeak(last) && !(pcts.length >= 2 && isWeak(pcts[pcts.length - 2]))) {
                reasons.push(`Weak in the latest test: ${pctText(last)}`);
                severity += 2;
            }
            const missed = subTests.filter(t => !taken.some(x => x.t === t) && expected(t.session, st.key));
            if (missed.length) {
                reasons.push(`Missed ${missed.length} test${missed.length > 1 ? 's' : ''}: ${missed.map(t => escapeHtml(t.name)).join(', ')}`);
                severity += missed.length;
            }
            if (reasons.length) {
                flagged.push({ name: st.name, batch: st.batch, subject, latest: last, reasons, severity });
            }
        });
    });
    flagged.sort((a, b) => (b.severity - a.severity) || (a.latest - b.latest));
    return flagged;
}

function renderNeedsAttention() {
    const el = document.getElementById('aiAttention');
    if (!el) return;
    const { tests } = ui.ctx;
    if (!tests.length) { setEmpty(el, 'No scheduled tests in view.'); return; }
    const flagged = computeAttention();
    const countEl = document.getElementById('aiAttentionCount');
    if (countEl) countEl.textContent = flagged.length ? `${flagged.length}` : '';
    if (!flagged.length) {
        el.innerHTML = `<div class="ai-empty ai-ok">✅ No one needs attention: no big drops, no repeated low scores${tests.length > 1 ? ', no missed tests' : ''}.</div>`;
        return;
    }
    el.innerHTML = `<div class="ai-scroll"><table class="data-table ai-table">
        <thead><tr><th>Student</th><th>Subject</th><th>Latest</th><th>Why</th></tr></thead>
        <tbody>${flagged.map(f => `<tr>
            <td class="student-name">${escapeHtml(f.name)}<div class="ai-sub">${escapeHtml(f.batch)}</div></td>
            <td>${escapeHtml(f.subject)}</td>
            <td><b style="color:${bandColor(f.latest)}">${pctText(f.latest)}</b></td>
            <td><ul class="ai-reasons">${f.reasons.map(r => `<li>${r}</li>`).join('')}</ul></td>
        </tr>`).join('')}</tbody></table></div>`;
}

// ---------- 5. Student growth table ----------

function renderGrowthTable() {
    const el = document.getElementById('aiGrowth');
    if (!el) return;
    const { tests, students } = ui.ctx;
    const subjects = new Set(tests.map(t => t.subject));
    if (tests.length < 2) { setEmpty(el, 'Needs at least 2 tests in view. Choose "All Test Sessions" and a subject.'); return; }
    if (subjects.size > 1) { setEmpty(el, `Tests from ${subjects.size} subjects are in view. Choose one subject to compare students across its tests.`); return; }

    const rows = [...students.values()].map(st => {
        let prev = null;
        const cells = tests.map(t => {
            const r = t.results.find(x => studentKey(x.studentName) === st.key);
            if (!r) return null;
            const pct = resultPct(r);
            const mk = resultMarks(r);
            const delta = prev === null ? null : pct - prev;
            prev = pct;
            return { pct, mk, delta };
        });
        const taken = cells.filter(Boolean).map(c => c.pct);
        if (!taken.length) return null;
        return {
            name: st.name,
            cells,
            avg: taken.reduce((a, b) => a + b, 0) / taken.length,
            latest: taken[taken.length - 1],
            growth: taken.length >= 2 ? taken[taken.length - 1] - taken[0] : null
        };
    }).filter(Boolean);

    const { key, dir } = ui.growthSort;
    rows.sort((a, b) => {
        if (key === 'name') return dir * a.name.localeCompare(b.name);
        const av = a[key] ?? -Infinity, bv = b[key] ?? -Infinity;
        return dir * (av - bv) || a.name.localeCompare(b.name);
    });

    const arrow = k => ui.growthSort.key === k ? (ui.growthSort.dir === -1 ? ' ▼' : ' ▲') : '';
    const th = (k, label, extra = '') => `<th class="ai-sortable" data-growth-sort="${k}" ${extra}>${label}${arrow(k)}</th>`;

    let html = `<div class="ai-scroll"><table class="data-table ai-table ai-growth">
        <thead><tr>${th('name', 'Student')}`;
    tests.forEach(t => { html += `<th class="ai-center">${escapeHtml(t.name)}<div class="ai-sub">${dateLabel(t.date)}</div></th>`; });
    html += `${th('avg', 'Average', 'class="ai-sortable ai-center"')}${th('latest', 'Latest', 'class="ai-sortable ai-center"')}${th('growth', 'Growth<div class="ai-sub">first → last</div>', 'class="ai-sortable ai-center"')}</tr></thead><tbody>`;
    rows.forEach(r => {
        html += `<tr><td class="student-name">${escapeHtml(r.name)}</td>`;
        r.cells.forEach(c => {
            if (!c) { html += '<td class="ai-cell ai-absent">Absent</td>'; return; }
            html += `<td class="ai-cell ai-${band(c.pct)}"><b>${pctText(c.pct)}</b>${c.mk ? `<div class="ai-sub">${fmtNum(c.mk.score)}/${fmtNum(c.mk.max)}</div>` : ''}<div class="ai-delta">${c.delta === null ? '' : deltaHtml(c.delta)}</div></td>`;
        });
        html += `<td class="ai-center"><b style="color:${bandColor(r.avg)}">${pctText(r.avg)}</b></td>
            <td class="ai-center"><b style="color:${bandColor(r.latest)}">${pctText(r.latest)}</b></td>
            <td class="ai-center">${r.growth === null ? '<span class="ai-flat">—</span>' : deltaHtml(r.growth, ' pts')}</td></tr>`;
    });
    html += '</tbody></table></div>';
    el.innerHTML = html;
}

// ---------- 6. Weakest topics ----------

function renderWeakTopics() {
    const el = document.getElementById('aiTopics');
    if (!el) return;
    const { tests } = ui.ctx;
    if (!tests.length) { setEmpty(el, 'No scheduled tests in view.'); return; }

    const topics = new Map();
    tests.forEach(t => {
        const qIndex = buildQuestionIndex(t.results);
        [...qIndex.keys()].sort(naturalQuestionSort).forEach(q => {
            const rec = qIndex.get(q);
            const topic = resolveQuestionTopic(q, rec, t.session, []);
            if (!topic || topic === '-') return;
            const k = `${t.subject}|${topic.trim().toLowerCase()}`;
            if (!topics.has(k)) topics.set(k, { topic: topic.trim(), subject: t.subject, earned: 0, possible: 0, questions: [], tests: new Set() });
            const agg = topics.get(k);
            rec.responses.forEach(resp => {
                agg.earned += Number(resp.score) || 0;
                agg.possible += Number(resp.maxMarks) || rec.maxMarks || 0;
            });
            agg.questions.push(`${q}`);
            agg.tests.add(t.name);
        });
    });

    const list = [...topics.values()].filter(a => a.possible > 0)
        .map(a => ({ ...a, avg: (a.earned / a.possible) * 100 }))
        .sort((a, b) => a.avg - b.avg)
        .slice(0, 10);

    if (!list.length) {
        setEmpty(el, 'No topic information for the tests in view. Topics come from each test\'s topic map (run "Topic Analysis" on the Question Matrix page).');
        return;
    }
    el.innerHTML = `<table class="data-table ai-table">
        <thead><tr><th>Topic</th><th>Subject</th><th style="width:38%">Class average</th><th>Appeared in</th></tr></thead>
        <tbody>${list.map(a => `<tr>
            <td><b>${escapeHtml(a.topic)}</b></td>
            <td>${escapeHtml(a.subject)}</td>
            <td><div class="ai-bar"><div class="ai-bar-fill" style="width:${Math.max(2, a.avg)}%;background:${bandColor(a.avg)}"></div><span>${pctText(a.avg)}</span></div></td>
            <td class="ai-sub" title="${escapeHtml([...a.tests].join(', '))}">${a.questions.length} question${a.questions.length > 1 ? 's' : ''} · ${a.tests.size} test${a.tests.size > 1 ? 's' : ''}</td>
        </tr>`).join('')}</tbody></table>`;
}

// ---------- 7. Score distribution ----------

function renderDistributionChart() {
    const canvas = document.getElementById('aiDistributionChart');
    if (!canvas) return;
    destroyChart('dist');
    const { latest } = ui.ctx;
    const counts = { good: 0, avg: 0, weak: 0 };
    latest.forEach(r => { counts[band(resultPct(r))]++; });

    ui.charts.dist = new Chart(canvas.getContext('2d'), {
        type: 'doughnut',
        data: {
            labels: [BAND_LABEL.strong, BAND_LABEL.average, BAND_LABEL.weak],
            datasets: [{ data: [counts.good, counts.avg, counts.weak], backgroundColor: [COLORS.good, COLORS.avg, COLORS.weak], borderWidth: 0 }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                tooltip: {
                    callbacks: {
                        label: c => {
                            const total = latest.length || 1;
                            return `${c.label}: ${c.parsed} (${Math.round(c.parsed / total * 100)}%)`;
                        }
                    }
                }
            }
        }
    });
}

// ---------- 8. Submissions per test ----------

function renderSubmissions() {
    const el = document.getElementById('aiSubmissions');
    if (!el) return;
    const { tests, students } = ui.ctx;
    if (!tests.length) { setEmpty(el, 'No scheduled tests in view.'); return; }

    // Students "expected" for a test = students who took any test of the same subject in view
    const expectedBySubject = new Map();
    tests.forEach(t => {
        if (!expectedBySubject.has(t.subject)) expectedBySubject.set(t.subject, new Set());
        t.results.forEach(r => expectedBySubject.get(t.subject).add(studentKey(r.studentName)));
    });

    const rows = [...tests].reverse().map(t => {
        const took = new Set(t.results.map(r => studentKey(r.studentName)));
        const absent = [...expectedBySubject.get(t.subject)].filter(k => !took.has(k)).map(k => students.get(k)?.name || k).sort();
        return { t, took: took.size, absent };
    });

    el.innerHTML = `<div class="ai-scroll"><table class="data-table ai-table">
        <thead><tr><th>Test</th><th>Date</th><th>Subject</th><th class="ai-center">Submitted</th><th class="ai-center">Class avg</th><th>Absent${tests.length > 1 ? '' : ''}</th></tr></thead>
        <tbody>${rows.map(({ t, took, absent }) => `<tr>
            <td><b>${escapeHtml(t.name)}</b></td>
            <td>${dateLabel(t.date)}</td>
            <td>${escapeHtml(t.subject)}</td>
            <td class="ai-center"><b>${took}</b></td>
            <td class="ai-center"><b style="color:${bandColor(t.avg)}">${pctText(t.avg)}</b></td>
            <td>${absent.length
                ? `<span class="ai-absent-count">${absent.length}</span> ${escapeHtml(absent.slice(0, 12).join(', '))}${absent.length > 12 ? ` +${absent.length - 12} more` : ''}`
                : '<span class="ai-flat">None</span>'}</td>
        </tr>`).join('')}</tbody></table></div>
        <div class="ai-note">"Absent" = students who took another test of the same subject in this view but not this one.</div>`;
}

// ---------- 9. Test type breakdown ----------

function renderTypeBreakdown() {
    const tbody = document.getElementById('typeBreakdownBody');
    if (!tbody) return;
    const { latest } = ui.ctx;
    const types = [
        { key: 'ocr', label: 'Answer Sheet (OCR)', style: 'background:#e8f5e9;color:#2e7d32;' },
        { key: 'mcq', label: 'MCQ', cls: 'mcq' },
        { key: 'text', label: 'Written (Text)', cls: 'text' }
    ];
    tbody.innerHTML = types.map(tp => {
        const ps = latest.filter(r => testTypeOf(r) === tp.key).map(resultPct);
        const badge = `<span class="type-badge ${tp.cls || ''}" style="${tp.style || ''}">${tp.label}</span>`;
        if (!ps.length) return `<tr><td>${badge}</td><td>0</td><td>—</td><td>—</td><td>—</td></tr>`;
        const avg = ps.reduce((a, b) => a + b, 0) / ps.length;
        return `<tr><td>${badge}</td><td>${ps.length}</td><td>${avg.toFixed(1)}%</td><td>${Math.round(Math.max(...ps))}%</td><td>${Math.round(Math.min(...ps))}%</td></tr>`;
    }).join('');
}

// ---------- 10. Leaderboard ----------

function renderLeaderboard() {
    const tbody = document.getElementById('leaderboardBody');
    if (!tbody) return;
    const { students } = ui.ctx;
    const list = [...students.values()].sort((a, b) => (b.avg - a.avg) || a.name.localeCompare(b.name)).slice(0, 10);
    if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">No data available</td></tr>';
        return;
    }
    let prevAvg = null, rank = 0;
    tbody.innerHTML = list.map((s, i) => {
        const r10 = Math.round(s.avg * 10);
        if (r10 !== prevAvg) { rank = i + 1; prevAvg = r10; }
        const medal = rank === 1 ? '🥇 ' : rank === 2 ? '🥈 ' : rank === 3 ? '🥉 ' : '';
        return `<tr>
            <td><strong>${rank}</strong></td>
            <td class="student-name">${medal}${escapeHtml(s.name)}</td>
            <td><span class="score-badge" style="background:${bandColor(s.avg)}1f;color:${bandColor(s.avg)};font-weight:800;">${pctText(s.avg)}</span></td>
            <td>${s.results.length}</td>
            <td>${pctText(s.best)}</td>
        </tr>`;
    }).join('');
}

// ---------- 11. Detailed results ----------

function renderDetailedTable() {
    const tbody = document.getElementById('detailedResultsBody');
    const more = document.getElementById('aiDetailMore');
    if (!tbody) return;
    const { filtered, superseded, tests, sessions } = ui.ctx;

    const testName = r => {
        const t = tests.find(x => x.id === r.sessionId);
        if (t) return t.name;
        const s = sessions.find(x => x.id === r.sessionId);
        if (s) return formatExamName(s.name);
        if (testTypeOf(r) === 'mcq') return 'MCQ Practice';
        return r.sessionName ? formatExamName(r.sessionName) : '—';
    };

    const rows = filtered.map(r => ({
        r,
        name: String(r.studentName || 'Anonymous').trim(),
        batch: batchOf(r),
        cls: r.class || '-',
        subject: r.subject || '-',
        test: testName(r),
        marks: resultMarks(r),
        pct: resultPct(r),
        date: resultTime(r),
        old: superseded.has(r)
    }));

    const { key, dir } = ui.detailSort;
    rows.sort((a, b) => {
        let v;
        if (key === 'pct' || key === 'date') v = a[key] - b[key];
        else if (key === 'score') v = (a.marks?.score ?? -1) - (b.marks?.score ?? -1);
        else v = String(a[key]).localeCompare(String(b[key]));
        return dir * v || (b.date - a.date);
    });

    document.querySelectorAll('[data-detail-sort]').forEach(th => {
        const k = th.dataset.detailSort;
        th.dataset.label = th.dataset.label || th.textContent.trim();
        th.textContent = th.dataset.label + (k === key ? (dir === -1 ? ' ▼' : ' ▲') : '');
    });

    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;">No data available</td></tr>';
        if (more) more.innerHTML = '';
        return;
    }

    const shown = ui.detailShowAll ? rows : rows.slice(0, PAGE_SIZE);
    tbody.innerHTML = shown.map(x => `<tr${x.old ? ' class="ai-old"' : ''}>
        <td class="student-name">${escapeHtml(x.name)}${x.old ? ' <span class="ai-old-badge" title="This student submitted this test again; only the latest attempt is counted in the charts">older attempt</span>' : ''}</td>
        <td><span class="ai-batch">${escapeHtml(x.batch)}</span></td>
        <td>${escapeHtml(x.cls)}</td>
        <td>${escapeHtml(x.subject)}</td>
        <td>${escapeHtml(x.test)}</td>
        <td>${x.marks ? `${fmtNum(x.marks.score)}/${fmtNum(x.marks.max)}` : '—'}</td>
        <td><b style="color:${bandColor(x.pct)}">${pctText(x.pct)}</b></td>
        <td>${x.date ? new Date(x.date).toLocaleDateString() : '—'}</td>
    </tr>`).join('');

    if (more) {
        more.innerHTML = rows.length > PAGE_SIZE
            ? `<span>Showing ${shown.length} of ${rows.length}</span> <button class="btn btn-secondary" id="aiDetailToggle" style="padding:0.35rem 0.8rem;font-size:0.82rem;">${ui.detailShowAll ? 'Show fewer' : `Show all ${rows.length}`}</button>`
            : `<span>${rows.length} result${rows.length > 1 ? 's' : ''}</span>`;
    }
}

// ---------- listeners & styles ----------

function bindListeners() {
    if (ui.listenersBound) return;
    ui.listenersBound = true;

    document.getElementById('btnToggleChartMetric')?.addEventListener('click', () => {
        const modes = ui.ctx?.singleTest ? ['pct', 'score'] : ['avg', 'latest'];
        ui.chartMetric = modes.find(m => m !== ui.chartMetric) || modes[0];
        renderStudentChart();
    });

    document.getElementById('analyticsPage')?.addEventListener('click', e => {
        const by = e.target.closest('[data-ai-compare]');
        if (by) { ui.compareBy = by.dataset.aiCompare; renderBatchChart(); return; }
        const only = e.target.closest('[data-ai-group]');
        const groupFilter = document.getElementById('analyticsBatchFilter');
        if (only && groupFilter) {
            groupFilter.value = only.dataset.aiGroup;
            if (groupFilter.value !== only.dataset.aiGroup) groupFilter.value = 'all';
            groupFilter.dispatchEvent(new Event('change'));
            groupFilter.scrollIntoView({ block: 'center' });
            return;
        }
        const g = e.target.closest('[data-growth-sort]');
        if (g) {
            const k = g.dataset.growthSort;
            ui.growthSort = { key: k, dir: ui.growthSort.key === k ? -ui.growthSort.dir : (k === 'name' ? 1 : -1) };
            renderGrowthTable();
            return;
        }
        const d = e.target.closest('[data-detail-sort]');
        if (d) {
            const k = d.dataset.detailSort;
            ui.detailSort = { key: k, dir: ui.detailSort.key === k ? -ui.detailSort.dir : (['name', 'batch', 'cls', 'subject', 'test'].includes(k) ? 1 : -1) };
            renderDetailedTable();
            return;
        }
        if (e.target.closest('#aiDetailToggle')) {
            ui.detailShowAll = !ui.detailShowAll;
            renderDetailedTable();
        }
    });
}

function injectStyles() {
    if (document.getElementById('aiStyles')) return;
    const style = document.createElement('style');
    style.id = 'aiStyles';
    style.textContent = `
.ai-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 1.25rem; box-shadow: 0 2px 4px rgba(0,0,0,0.03); margin-bottom: 1.5rem; min-width: 0; }
.ai-card h4 { margin: 0 0 0.25rem; color: #1e293b; font-size: 1.02rem; display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
.ai-card .ai-desc { margin: 0 0 0.9rem; color: #64748b; font-size: 0.82rem; }
.ai-grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 1.5rem; }
.ai-grid2 > .ai-card { margin-bottom: 0; }
.ai-grid2 + * { margin-top: 1.5rem; }
.ai-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 1rem; margin-bottom: 1.5rem; }
.ai-kpi { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 0.9rem 1rem; }
.ai-kpi-l { font-size: 0.72rem; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.02em; }
.ai-kpi-v { font-size: 1.5rem; font-weight: 800; color: #1e293b; margin-top: 0.15rem; }
.ai-kpi-s { font-size: 0.74rem; color: #94a3b8; }
.ai-empty { color: #64748b; font-size: 0.88rem; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 0.9rem 1rem; }
.ai-ok { color: #166534; background: #f0fdf4; border-color: #bbf7d0; }
.ai-scroll { overflow-x: auto; max-width: 100%; }
.ai-table { width: 100%; font-size: 0.86rem; }
.ai-table th { white-space: nowrap; }
.ai-center { text-align: center !important; }
.ai-sortable { cursor: pointer; user-select: none; }
.ai-sortable:hover { color: #4f46e5; }
.ai-sub { font-size: 0.74rem; color: #64748b; font-weight: 500; }
.ai-note { font-size: 0.76rem; color: #94a3b8; margin-top: 0.5rem; }
.ai-up { color: #15803d; font-weight: 800; white-space: nowrap; }
.ai-down { color: #b91c1c; font-weight: 800; white-space: nowrap; }
.ai-flat { color: #94a3b8; font-weight: 600; }
.ai-cell { text-align: center !important; }
.ai-cell .ai-delta { font-size: 0.74rem; }
.ai-good { background: #ffffff; }
.ai-avg { background: #fef9c3; }
.ai-weak { background: #fee2e2; }
.ai-absent { background: #f1f5f9; color: #94a3b8; text-align: center !important; font-weight: 600; }
.ai-growth th { vertical-align: bottom; }
.ai-reasons { margin: 0; padding-left: 1rem; font-size: 0.83rem; color: #334155; }
.ai-reasons li { margin: 0.1rem 0; }
.ai-bar { position: relative; background: #f1f5f9; border-radius: 6px; height: 20px; overflow: hidden; }
.ai-bar-fill { height: 100%; border-radius: 6px; opacity: 0.85; }
.ai-bar span { position: absolute; left: 8px; top: 50%; transform: translateY(-50%); font-weight: 800; font-size: 0.78rem; color: #1e293b; }
.ai-absent-count { display: inline-block; background: #fee2e2; color: #b91c1c; font-weight: 800; border-radius: 10px; padding: 0 7px; font-size: 0.78rem; margin-right: 4px; }
.ai-inst td { background: #f8fafc; font-weight: 600; }
.ai-group-link { border: 0; background: none; padding: 0.15rem 0; font: inherit; color: #3730a3; cursor: pointer; text-align: left; }
.ai-group-link:hover { text-decoration: underline; }
.ai-group-link.sub { padding-left: 1.1rem; }
#aiCompareBy { display: flex; gap: 0.35rem; margin: 0 0 0.6rem; }
#aiCompareBy:empty { display: none; }
#aiCompareBy button { border: 1px solid #cbd5e1; background: #fff; border-radius: 999px; padding: 0.25rem 0.8rem; font: inherit; font-size: 0.8rem; cursor: pointer; color: #334155; }
#aiCompareBy button[aria-pressed="true"] { background: #4f46e5; border-color: #4f46e5; color: #fff; }
.ai-batch { background: #e0f2fe; color: #0369a1; padding: 0.15rem 0.45rem; border-radius: 4px; font-weight: 700; font-size: 0.78rem; }
.ai-old td { opacity: 0.6; }
.ai-old-badge { font-size: 0.68rem; background: #f1f5f9; color: #64748b; border: 1px solid #cbd5e1; border-radius: 4px; padding: 0 4px; font-weight: 600; }
.ai-count-pill { background: #fee2e2; color: #b91c1c; border-radius: 10px; padding: 0 8px; font-size: 0.78rem; font-weight: 800; }
.ai-count-pill:empty { display: none; }
.ai-more { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-top: 0.6rem; font-size: 0.82rem; color: #64748b; }
@media (max-width: 600px) { .ai-grid2 { grid-template-columns: 1fr; } }
`;
    document.head.appendChild(style);
}
