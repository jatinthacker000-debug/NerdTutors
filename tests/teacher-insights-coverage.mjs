// Teacher Insights: syllabus coverage (NCERT chapters tested, how often, class score).
// Run: node tests/teacher-insights-coverage.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The page imports Firebase from a CDN (via matrix-manager.js). Stub every name it imports so it loads in Node.
const FIREBASE_NAMES = ['GoogleAuthProvider', 'addDoc', 'collection', 'deleteDoc', 'doc', 'getAuth', 'getDoc', 'getDocs', 'getFirestore', 'initializeApp', 'limit', 'onAuthStateChanged', 'onSnapshot', 'orderBy', 'query', 'serverTimestamp', 'setDoc', 'signInAnonymously', 'signInWithEmailAndPassword', 'signInWithPopup', 'signOut', 'updateDoc', 'where'];
const stub = "const any = new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : any), apply: () => any, construct: () => any });"
    + 'export default any;' + FIREBASE_NAMES.map(n => `export const ${n} = any;`).join('');
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
    if (spec.startsWith('https://')) return { url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(stub))}, shortCircuit: true };
    return next(spec, ctx);
}`));
const { buildInsightsModel, syllabusCoverage, renderCoverage } = await import("../js/teacher-insights.js");
const { SYLLABUS, syllabusChapters, matchSyllabusChapter, chapterWords } = await import("../js/syllabus.js");


// ---- chapter list and matching ----
for (const [grade, subjects] of Object.entries(SYLLABUS)) {
    for (const subject of Object.keys(subjects)) {
        const ch = syllabusChapters(grade, subject);
        assert.ok(ch.length >= 4, `${grade} ${subject} has chapters`);
        assert.equal(new Set(ch.map(c => c.name)).size, ch.length, `${grade} ${subject}: no duplicate chapters`);
        // every chapter and alias finds its own chapter
        ch.forEach(c => [c.name, ...c.aliases].forEach(label => assert.equal(matchSyllabusChapter(label, ch)?.name, c.name, `${subject}: "${label}"`)));
    }
}
assert.deepEqual(syllabusChapters('Class 10th', 'Social Science').length, 21);
assert.deepEqual(syllabusChapters('Class 10th', 'Mathematics').length, 14);
assert.deepEqual(syllabusChapters('Class 12th', 'Business Studies').length, 12);
assert.deepEqual(chapterWords('Ch 3: Water Resources (Geography)'), ['water', 'resources']);

const sst = syllabusChapters('Class 10th', 'Social Science');
const bst = syllabusChapters('Class 12th', 'Business Studies');
const eco = syllabusChapters('Class 12th', 'Economics');
const match = (name, ch) => matchSyllabusChapter(name, ch)?.name || null;
assert.equal(match('Rise of Nationalism in Europe', sst), 'The Rise of Nationalism in Europe');
assert.equal(match('NATIONALISM IN INDIA', sst), 'Nationalism in India');
assert.equal(match('Age of Industrialization', sst), 'The Age of Industrialisation');
assert.equal(match('Gender Religion & Caste', sst), 'Gender, Religion and Caste');
assert.equal(match('Importance of planning (case: Prachi)', bst), 'Planning');
assert.equal(match('Organizing', bst), 'Organising');
assert.equal(match('Balance of Payments', eco), 'Open Economy Macroeconomics');
assert.equal(match('Mixed / other', sst), null);
assert.equal(match('MCQs', sst), null);
assert.equal(match('Federalism', sst), 'Federalism', 'never Power Sharing');
assert.equal(match('Sectors of Indian Economy', sst), 'Sectors of the Indian Economy');

// ---- coverage ----
const sessions = [
    { id: 's1', name: 'Unit Test 1', class: 'Class 10th', subject: 'Social Science', examDate: '2026-10-01' },
    { id: 's2', name: 'Unit Test 2', class: 'Class 10th', subject: 'Social Science', examDate: '2026-11-15' }
];
const q = (n, max, score, topic) => ({ questionNumber: `Q${n}`, maxMarks: max, score, topic });
const res = (id, sessionId, name, qs) => ({ id, sessionId, studentName: name, batch: 'A', createdAt: '2026-11-20', reportStyle: 'short', breakdown: qs, totalScore: qs.reduce((a, x) => a + x.score, 0), totalMaxMarks: 10 });
const results = [
    res('a1', 's1', 'Riya', [q(1, 2, 2, 'Power Sharing'), q(2, 3, 1, 'Federalism'), q(3, 1, 1, 'MCQs')]),
    res('a2', 's1', 'Aman', [q(1, 2, 1, 'Power Sharing'), q(2, 3, 2, 'Federalism'), q(3, 1, 0, 'MCQs')]),
    res('b1', 's2', 'Riya', [q(1, 3, 3, 'Federalism'), q(2, 5, 2, 'Rise of Nationalism in Europe')]),
    res('b2', 's2', 'Aman', [q(1, 3, 1, 'Federalism'), q(2, 5, 4, 'Resource planning')])
];
const m = buildInsightsModel(results, sessions, { grade: 'Class 10th', subject: 'Social Science' });
// "Resource planning" placed by an AI chapter match
const aiChapter = (topic) => (topic === 'Resource planning' ? 'Resources and Development' : null);
const cov = syllabusCoverage(m, sst, aiChapter);
const row = (name) => cov.chapters.find(c => c.name === name);

assert.equal(cov.total, 21);
assert.equal(cov.tested, 4, 'Power Sharing, Federalism, Nationalism in Europe, Resources and Development');
assert.equal(cov.untested.length, 17);
assert.equal(row('Federalism').times, 2);
assert.equal(row('Federalism').questions, 2, 'Q2 in test 1, Q1 in test 2 (counted once per test, not per student)');
assert.equal(row('Federalism').marks, 6);
assert.equal(row('Federalism').pct, (1 + 2 + 3 + 1) / 12 * 100);
assert.equal(row('Federalism').last, new Date('2026-11-15').getTime());
assert.equal(row('Power Sharing').times, 1);
assert.equal(row('Resources and Development').times, 1);
assert.equal(row('Water Resources').times, 0);
assert.deepEqual(cov.unmatched.map(u => u.topic), ['MCQs']);

const html = renderCoverage(m, 'Social Science', { chapterOf: aiChapter });
assert.match(html, /<b>4<\/b> of 21 chapters tested \(19%\)/);
assert.match(html, /17 not tested yet/);
assert.match(html, /History <span class="ti-sub">1 of 5 tested<\/span>/);
assert.match(html, /Not placed in a chapter: MCQs/);
assert.match(renderCoverage(m, 'all'), /Pick a subject above/);
assert.match(renderCoverage(m, 'Hindi'), /No chapter list for Class 10th Hindi/);

console.log('teacher-insights syllabus coverage: all checks passed');
