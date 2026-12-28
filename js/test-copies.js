/**
 * Finds old copies of the same test, and shows which new group the students of each old group
 * are in now. It only reads; nothing here changes a test or a result.
 * No Firebase and no page code here, so everything is tested by tests/test-copies.mjs.
 */
import { BUILT_IN_GROUPS, collectGroups, groupOfResult, isSpecificGroup, normalizeGroup, testGroupLabels } from './group-utils.js?v=4';
import { groupLabel, matchStudent } from './student-list.js?v=3';
import { studentKey, toTime } from './analysis-rules.js?v=1';

export const NEARLY_SAME = 90;  // % of the wording two papers share to be called the same paper
export const WORTH_CHECKING = 60; // tests with the same name are listed from this %; less = different papers

const words = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);

/** Every run of three words in a text: two texts share most of them only when the wording is the same. */
function phrases(text) {
    const w = words(text), out = new Set();
    if (w.length < 3) { if (w.length) out.add(w.join(' ')); return out; }
    for (let i = 0; i + 2 < w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
    return out;
}

/** How much of the wording two texts share, 0–100. Two empty texts say nothing: 0. */
export function alike(a, b) {
    const A = a instanceof Set ? a : phrases(a), B = b instanceof Set ? b : phrases(b);
    if (!A.size || !B.size) return 0;
    let both = 0;
    A.forEach(x => { if (B.has(x)) both += 1; });
    const pct = both / (A.size + B.size - both) * 100;
    return pct === 100 ? 100 : Math.min(99, Math.round(pct)); // 100 only when nothing differs
}

/** A test's name without group names, "copy" and punctuation: "Maths Test 1 (Nalanda)" -> "maths test 1". */
export function plainTestName(name, groups = BUILT_IN_GROUPS) {
    let text = ` ${words(name).join(' ')} `;
    [...groups, 'osem', 'nalanda'].map(g => words(g).join(' ')).filter(Boolean).sort((a, b) => b.length - a.length)
        .forEach(g => { text = text.split(` ${g} `).join('  '); });
    return words(text).filter(w => w !== 'copy').join(' ');
}

/**
 * Families of tests that look like copies of one test:
 * [{ sure, tests: [{ id, name, groups, set, maxMarks, date, results, students, questions, scheme }], repeated }]
 *   questions, scheme  % of wording shared with the first test of the family
 *   sure      true when every test has (nearly) the same questions, the same full marks and set
 *   repeated  names of students with a result in more than one copy
 */
export function findCopies(sessions = [], results = []) {
    const names = collectGroups(sessions, results);
    const byTest = new Map();
    results.forEach(r => { if (r.sessionId) byTest.set(r.sessionId, [...(byTest.get(r.sessionId) || []), r]); });
    const tests = sessions.map(s => ({
        s, q: phrases(s.questions), m: phrases(s.markingScheme), name: plainTestName(s.name, names),
        set: /^(|standard.*)$/i.test(String(s.examSet || '').trim()) ? '' : String(s.examSet).trim(), time: toTime(s.createdAt)
    })).sort((a, b) => a.time - b.time || String(a.s.id).localeCompare(String(b.s.id)));

    // Same class and subject, and either the same wording or the same name with much of the same wording
    const parent = tests.map((_, i) => i), top = (i) => (parent[i] === i ? i : (parent[i] = top(parent[i])));
    tests.forEach((a, i) => tests.slice(i + 1).forEach((b, k) => {
        if (a.s.class !== b.s.class || a.s.subject !== b.s.subject) return;
        const pct = alike(a.q, b.q);
        if (pct >= NEARLY_SAME || (a.name && a.name === b.name && a.set === b.set && pct >= WORTH_CHECKING)) parent[top(i + 1 + k)] = top(i);
    }));
    const families = new Map();
    tests.forEach((t, i) => families.set(top(i), [...(families.get(top(i)) || []), t]));

    return [...families.values()].filter(f => f.length > 1).map(f => {
        const seen = new Map();
        const rows = f.map(t => {
            const mine = byTest.get(t.s.id) || [], people = new Map(mine.map(r => [studentKey(r.studentName), String(r.studentName || '').trim()]));
            people.forEach((name, key) => seen.set(key, { name, n: (seen.get(key)?.n || 0) + 1 }));
            return {
                id: t.s.id, name: t.s.name || 'Test', groups: testGroupLabels(t.s), set: t.set, maxMarks: Number(t.s.maxMarks) || 0, date: t.time,
                results: mine.length, students: people.size, questions: alike(f[0].q, t.q), scheme: alike(f[0].m, t.m)
            };
        });
        return {
            class: f[0].s.class || '', subject: f[0].s.subject || '', tests: rows,
            sure: rows.every(r => r.questions >= NEARLY_SAME && r.maxMarks === rows[0].maxMarks && r.set === rows[0].set),
            repeated: [...seen.values()].filter(x => x.n > 1).map(x => x.name).sort()
        };
    }).sort((a, b) => b.sure - a.sure || b.tests[0].date - a.tests[0].date);
}

/**
 * Old groups (results that do not have the student's own group yet) against the student list:
 * [{ name, results, students, now: [{ label, names }], unknown: [names], close }]
 *   close  how many of the unknown names are like, or shared by, someone in the list
 */
export function oldGroups(sessions = [], results = [], students = []) {
    const tests = new Map(sessions.map(s => [s.id, s]));
    const groups = new Map();
    results.filter(r => !r.institute).forEach(r => {
        const raw = groupOfResult(r, tests.get(r.sessionId) || null), name = isSpecificGroup(raw) ? normalizeGroup(raw) : 'Both';
        const key = name.toLowerCase();
        if (!groups.has(key)) groups.set(key, { name, results: 0, people: new Map() });
        const g = groups.get(key), person = studentKey(r.studentName);
        g.results += 1;
        if (!g.people.has(person)) g.people.set(person, String(r.studentName || '').trim() || 'No name');
    });
    return [...groups.values()].map(g => {
        const now = new Map(), unknown = [];
        let close = 0;
        g.people.forEach(name => {
            const found = matchStudent(name, students);
            if (found.status !== 'match') { unknown.push(name); if (found.status !== 'none') close += 1; return; }
            const label = groupLabel(found.student);
            now.set(label, [...(now.get(label) || []), found.student.name]);
        });
        return {
            name: g.name, results: g.results, students: g.people.size, close, unknown: unknown.sort((a, b) => a.localeCompare(b)),
            now: [...now].map(([label, names]) => ({ label, names: names.sort((a, b) => a.localeCompare(b)) })).sort((a, b) => b.names.length - a.names.length)
        };
    }).sort((a, b) => b.results - a.results);
}

/** Both lists and the names of the other tests as plain text. Student names are left out: only counts. */
export function listsText({ copies, groups, sessions = [], results = [] }) {
    const day = (t) => { const d = new Date(t); return t ? [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-') : 'no date'; };
    const perTest = new Map();
    results.forEach(r => perTest.set(r.sessionId || '', (perTest.get(r.sessionId || '') || 0) + 1));
    const known = new Set(sessions.map(s => s.id)), listed = new Set(copies.flatMap(f => f.tests.map(t => t.id)));
    const others = sessions.filter(s => !listed.has(s.id)).sort((a, b) => toTime(a.createdAt) - toTime(b.createdAt));
    const lost = results.filter(r => !known.has(r.sessionId)).length;
    return [
        `Tests: ${sessions.length}, results: ${results.length}${lost ? `, results of deleted tests: ${lost}` : ''}`,
        '', `3. OLD COPIES OF THE SAME TEST (${copies.length})`,
        ...copies.flatMap((f, i) => [
            `${i + 1}) ${f.sure ? 'Same test' : 'Please check'} | ${f.class} | ${f.subject}${f.repeated.length ? ` | students in more than one copy: ${f.repeated.length}` : ''}`,
            ...f.tests.map(t => `   - ${t.name} | ${t.groups.join(', ') || 'Both'} | ${day(t.date)} | ${t.maxMarks} marks | ${t.set || 'Standard'} | results ${t.results} | questions ${t.questions}% | scheme ${t.scheme}%`)
        ]),
        '', '4. OLD GROUPS',
        ...groups.map(g => `- ${g.name}: results ${g.results}, students ${g.students} | now: ${g.now.map(n => `${n.label} ${n.names.length}`).join('; ') || 'none'} | not found: ${g.unknown.length}${g.close ? ` (${g.close} close)` : ''}`),
        '', `OTHER TESTS (${others.length})`,
        ...others.map(s => `- ${s.name || 'Test'} | ${s.class || ''} | ${s.subject || ''} | ${testGroupLabels(s).join(', ') || 'Both'} | ${day(toTime(s.createdAt))} | ${Number(s.maxMarks) || 0} marks | ${s.examSet || 'Standard'} | results ${perTest.get(s.id) || 0}`)
    ].join('\n');
}
