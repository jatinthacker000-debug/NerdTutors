// Teacher Insights: skipped questions by student (blank, not wrong) and where in the paper they sit.
// Run: node tests/teacher-insights-skipped.mjs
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
const { buildInsightsModel, skipSummaryFor, skippedStudents, renderSkipped, nextStepsFor, buildInsightsPrintHtml } = await import('../js/teacher-insights.js');


const sessions = [{ id: 's1', name: 'Unit Test 1', class: 'Class 10th', subject: 'Social Science', examDate: '2026-11-01' }];
// 8 questions, 2 marks each. B = blank (attempted:false), W = wrong (0 marks, answered), number = score.
const paper = (marks) => marks.map((v, i) => v === 'B'
    ? { questionNumber: `Q${i + 1}`, maxMarks: 2, score: 0, attempted: false }
    : { questionNumber: `Q${i + 1}`, maxMarks: 2, score: v === 'W' ? 0 : v });
const res = (id, name, marks) => {
    const breakdown = paper(marks);
    return { id, sessionId: 's1', studentName: name, batch: 'A', createdAt: '2026-11-02', reportStyle: 'short', breakdown, totalScore: breakdown.reduce((a, b) => a + b.score, 0), totalMaxMarks: 16 };
};
const results = [
    res('r1', 'Timed Out', [2, 2, 1, 2, 2, 2, 'B', 'B']),      // blanks at the end
    res('r2', 'Unsure', ['B', 2, 'B', 2, 1, 'B', 2, 2]),        // blanks spread out
    res('r3', 'One Blank', [2, 2, 2, 2, 2, 2, 2, 'B']),         // one blank: no pattern
    res('r4', 'Wrong Not Blank', ['W', 'W', 2, 2, 2, 2, 'W', 'W']), // wrong answers are not skips
    res('r5', 'All Done', [2, 2, 2, 2, 2, 2, 2, 2])
];
const m = buildInsightsModel(results, sessions, { grade: 'Class 10th' });
const st = (name) => m.students.find(s => s.name === name);

const t = skipSummaryFor(st('Timed Out'));
assert.equal(t.count, 2); assert.equal(t.of, 8); assert.equal(t.marks, 4); assert.equal(t.pattern, 'end');
assert.deepEqual(t.skips.map(s => s.qNum), ['Q7', 'Q8']);
const u = skipSummaryFor(st('Unsure'));
assert.equal(u.count, 3); assert.equal(u.pattern, 'spread');
assert.equal(skipSummaryFor(st('One Blank')).pattern, '', 'one blank: no pattern');
assert.equal(skipSummaryFor(st('Wrong Not Blank')).count, 0, 'wrong answers are not skips');

assert.deepEqual(skippedStudents(m).map(x => x.st.name), ['Unsure', 'Timed Out', 'One Blank'], 'most skipped first; students with none left out');

const html = renderSkipped(m);
assert.match(html, /<b>3<\/b> of 5 students left at least one question blank/);
assert.match(html, /1 student may be running out of time/);
assert.match(html, /1 student skips questions they may not know/);
assert.match(html, /Near the end/);
assert.match(html, /Q1, Q3, Q6/);

assert.ok(nextStepsFor(st('Timed Out'), m).some(x => /Practise timed papers — left 2 question\(s\) blank near the end/.test(x)));
assert.ok(nextStepsFor(st('Unsure'), m).some(x => /Attempt every question — left 3 blank \(6 marks\)/.test(x)));
assert.ok(!nextStepsFor(st('One Blank'), m).some(x => /blank/.test(x)));

assert.match(renderSkipped(buildInsightsModel([results[4]], sessions, { grade: 'Class 10th' })), /No student left a question blank/);
const info = { grade: 'Class 10th', subject: 'All subjects', test: 'Unit Test 1', batch: 'All batches', date: 'today' };
assert.match(buildInsightsPrintHtml(m, info), /Skipped questions by student/);

console.log('teacher-insights skipped questions: all checks passed');
