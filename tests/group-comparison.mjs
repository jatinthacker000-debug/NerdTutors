// Institute and sub-group comparison on the Analytics page.
// Run: node tests/group-comparison.mjs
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
const { compareGroups } = await import('../js/analytics-insights.js');
const { buildInsightsModel, compareTests } = await import('../js/teacher-insights.js');

const NEPS = { institute: 'IGNITE', subGroup: 'NEPS' }, NAL = { institute: 'IGNITE', subGroup: 'Nalanda' }, NT = { institute: 'Nerd Tutors', subGroup: 'Nerd Tutors' };
const day = (d) => new Date(`2026-12-${d}T10:00:00Z`);
const student = (name, g, more = {}) => ({ key: name, name, class: 'Class 10th', status: 'active', history: [], ...g, ...more });
const students = [student('Asha', NEPS), student('Ravi', NEPS), student('Gone', NEPS, { status: 'suspended' }), student('Meena', NAL), student('Zoya', NT)];
const test = (id, groups, d) => ({ id, name: `Test ${id}`, class: 'Class 10th', subject: 'Mathematics', targetGroup: 'Both', createdAt: day(d), ...(groups ? { targetGroups: groups } : {}) });
const t1 = test('t1', [NEPS, NAL, NT], 10), t2 = test('t2', [NEPS, NAL], 20), old = test('old', null, 5);
const result = (studentName, s, batch, score) => ({ id: studentName + s.id, studentName, sessionId: s.id, batch, score, maxMarks: 10, class: 'Class 10th', subject: 'Mathematics', createdAt: day(25), breakdown: [{ questionNumber: 'Q1', score, maxMarks: 10, topic: 'Circles' }] });
const results = [
    result('Asha', t1, 'IGNITE → NEPS', 8), result('Meena', t1, 'IGNITE → Nalanda', 4),
    result('Asha', t2, 'IGNITE → NEPS', 6), result('Ravi', t2, 'IGNITE → NEPS', 10), result('Zoya', old, 'Others', 5)
];
const view = [old, t1, t2].map(session => ({ id: session.id, session, results: results.filter(r => r.sessionId === session.id) }));

const [ignite, others] = compareGroups(view, students);
assert.deepEqual([ignite.name, ignite.value, ignite.n, ignite.avg, ignite.weak, ignite.papers], ['IGNITE', 'IGNITE → *', 3, 70, 1, 4]);
// t1: NEPS 1 of 2, Nalanda 1 of 1. t2: NEPS 2 of 2; Nalanda has not taken it yet, so it is not counted. Suspended students are never due.
assert.deepEqual([ignite.took, ignite.due], [4, 5]);
assert.deepEqual(ignite.subs.map(s => [s.name, s.value, s.n, s.avg, s.took, s.due]), [['Nalanda', 'IGNITE → Nalanda', 1, 40, 1, 1], ['NEPS', 'IGNITE → NEPS', 2, 80, 3, 4]]);
assert.deepEqual([others.name, others.value, others.due, others.subs.length], ['Others', 'Others', null, 0]);
assert.equal(compareGroups(view, students, 'IGNITE → NEPS')[0].avg, 80);
assert.equal(compareGroups(view, [])[0].due, null, 'student list could not be read');

// Missed tests in Teacher Insights: only tests the student was given, once their group has taken them
const missed = (list) => Object.fromEntries(compareTests(buildInsightsModel(results, [t1, t2], { grade: 'Class 10th', students: list, sessionIds: ['t1', 't2'] })).students.map(s => [s.name, s.missed]));
assert.deepEqual(missed(students), { Asha: 0, Ravi: 1, Meena: 0 });
assert.equal(compareTests(buildInsightsModel(results, [t1, t2], { grade: 'Class 10th', batch: 'IGNITE → *' })).students.length, 3);

console.log('✅ group comparison tests passed');
