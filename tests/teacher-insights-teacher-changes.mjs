// Teacher Insights: marks changed by teachers after AI checking.
// Run: node tests/teacher-insights-teacher-changes.mjs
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
const { buildInsightsModel, teacherChanges, renderTeacherChanges, editStats } = await import('../js/teacher-insights.js');


const sessions = [
    { id: 's1', name: 'Unit Test 1', class: 'Class 10th', subject: 'Social Science', examDate: '2026-11-01' },
    { id: 's2', name: 'Unit Test 2', class: 'Class 10th', subject: 'Social Science', examDate: '2026-12-01' }
];
// q(score, aiScore): aiScore given = a teacher changed the AI's mark from aiScore to score
const q = (n, max, score, ai) => ({ questionNumber: `Q${n}`, maxMarks: max, score, ...(ai !== undefined ? { teacherEdited: { at: '2026-11-05', originalScore: ai, originalPoints: [] } } : {}) });
const res = (id, sessionId, name, qs) => ({ id, sessionId, studentName: name, batch: 'A', createdAt: '2026-11-02', reportStyle: 'short', breakdown: qs, totalScore: qs.reduce((a, x) => a + x.score, 0), totalMaxMarks: 10 });
const results = [
    // Test 1: Q2 raised on 3 of 4 papers (AI too strict); Q3 lowered once
    res('a1', 's1', 'Aarav', [q(1, 2, 2), q(2, 4, 3, 2), q(3, 4, 2, 3)]),
    res('a2', 's1', 'Bela', [q(1, 2, 2), q(2, 4, 4, 2), q(3, 4, 4)]),
    res('a3', 's1', 'Chirag', [q(1, 2, 1), q(2, 4, 2, 1), q(3, 4, 3)]),
    res('a4', 's1', 'Diya', [q(1, 2, 2), q(2, 4, 3), q(3, 4, 2)]),
    // Test 2: nothing changed
    res('b1', 's2', 'Aarav', [q(1, 5, 4), q(2, 5, 5)]),
    res('b2', 's2', 'Bela', [q(1, 5, 3), q(2, 5, 2)])
];
const m = buildInsightsModel(results, sessions, { grade: 'Class 10th' });
const tc = teacherChanges(m);

assert.deepEqual(tc.questions.map(x => `${x.testName} ${x.qNum}`), ['Unit Test 1 Q2', 'Unit Test 1 Q3'], 'most changed first');
const q2 = tc.questions[0];
assert.equal(q2.edits, 3); assert.equal(q2.n, 4);
assert.equal(q2.raised, 3); assert.equal(q2.lowered, 0);
assert.equal(q2.marksUp, 4);
assert.equal(q2.aiAvg, 5 / 3); assert.equal(q2.teacherAvg, 3);
assert.equal(q2.direction, 'strict');
assert.deepEqual(q2.editedNames, ['Aarav', 'Bela', 'Chirag']);
assert.equal(tc.questions[1].direction, 'generous', 'one lowered mark');
assert.deepEqual(tc.flagged.map(x => x.qNum), ['Q2'], 'Q3 changed only once: not flagged');
assert.equal(tc.papers, 6); assert.equal(tc.papersEdited, 3);
assert.equal(tc.raised, 3); assert.equal(tc.lowered, 1);
assert.deepEqual(tc.tests.map(t => `${t.name}:${t.edited}/${t.papers}:${t.questions}:${t.net}`), ['Unit Test 1:3/4:2:3', 'Unit Test 2:0/2:0:0']);

// Direction rule
const row = (from, to) => ({ name: 'x', edit: { from, to } });
assert.equal(editStats([row(1, 2)]).direction, 'strict', 'a single raise');
assert.equal(editStats([row(1, 2), row(2, 1)]).direction, 'mixed');
assert.equal(editStats([row(2, 2)]).direction, '', 'points changed, marks the same');
assert.equal(editStats([{ name: 'x', edit: { from: null, to: 2 } }]).aiAvg, null, 'no AI mark saved');

const html = renderTeacherChanges(m);
assert.match(html, /Teachers changed marks on <b>2<\/b> questions, in <b>3<\/b> of 6 papers/);
assert.match(html, /raised 3× \(\+4 marks\)/);
assert.match(html, /lowered 1× \(−1 marks\)/);
assert.match(html, /Look at these marking schemes/);
assert.match(html, /<b>Q2 \(Unit Test 1\)<\/b> changed on 3 of 4/);
assert.match(html, /1\.7 → <b>3<\/b>/);
assert.match(html, /Too strict/);
assert.match(html, /By test/);

const none = buildInsightsModel(results.slice(4), sessions, { grade: 'Class 10th' });
assert.match(renderTeacherChanges(none), /No marks were changed by teachers/);

console.log('teacher-insights teacher changes: all checks passed');
