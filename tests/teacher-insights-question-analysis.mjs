// Teacher Insights: question analysis (difficulty, strong-vs-weak separation, skipped, MCQ traps).
// Run: node tests/teacher-insights-question-analysis.mjs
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
const { buildInsightsModel, questionFlags, renderQuestionAnalysis, buildInsightsPrintHtml } = await import('../js/teacher-insights.js');

const sessions = [{ id: 's1', name: 'Unit Test 1', class: 'Class 10th', subject: 'Social Science', examDate: '2026-11-01' }];
// Q1: MCQ (correct C). Q2: 4-mark answer everyone finds hard. Q3: reversed (weak students score, strong don't).
// Q4: often left blank. Q5: easy, separates well (strong get it, weak don't).
const S = [
    // name,  Q1 option, Q2, Q3, Q4 (null = blank), Q5
    ['Aarav', 'C', 1, 0, 3, 2],
    ['Bela', 'C', 1, 0, 3, 2],
    ['Chirag', 'C', 1.5, 0, 2, 2],
    ['Diya', 'B', 1, 1, 2, 2],
    ['Esha', 'B', 0.5, 1, null, 2],
    ['Farhan', 'B', 0.5, 2, null, 2],
    ['Gita', 'A', 0, 2, null, 0],
    ['Hari', 'B', 0, 2, null, 0]
];
const results = S.map(([name, opt, q2, q3, q4, q5], i) => {
    const breakdown = [
        { questionNumber: 'Q1', maxMarks: 1, score: opt === 'C' ? 1 : 0, studentOption: opt, correctOption: 'C' },
        { questionNumber: 'Q2', maxMarks: 4, score: q2, feedback: 'Partly right.', studentAnswerText: 'some answer' },
        { questionNumber: 'Q3', maxMarks: 2, score: q3, studentAnswerText: 'some answer' },
        q4 === null ? { questionNumber: 'Q4', maxMarks: 3, score: 0, attempted: false } : { questionNumber: 'Q4', maxMarks: 3, score: q4, studentAnswerText: 'some answer' },
        { questionNumber: 'Q5', maxMarks: 2, score: q5, studentAnswerText: 'some answer' }
    ];
    const total = breakdown.reduce((a, b) => a + b.score, 0);
    return { id: `r${i}`, sessionId: 's1', studentName: name, batch: 'A', createdAt: '2026-11-02', reportStyle: 'short', breakdown, totalScore: total, totalMaxMarks: 12 };
});

const m = buildInsightsModel(results, sessions, { grade: 'Class 10th' });
const by = Object.fromEntries(m.questionStats.map(q => [q.qNum, q]));

assert.deepEqual(m.questionStats.map(q => q.qNum), ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'], 'paper order');
assert.equal(by.Q2.difficulty, 'Hard', 'Q2 below 50%');
assert.equal(by.Q3.difficulty, 'Medium', 'Q3 50%');
assert.equal(by.Q5.difficulty, 'Easy', 'Q5 75%');
assert.equal(by.Q3.separates, 'reverse', 'weak students did better on Q3');
assert.ok(by.Q3.separation < 0);
assert.equal(by.Q5.separates, 'good', 'Q5 separates strong from weak');
assert.deepEqual(by.Q4.skipped, ['Esha', 'Farhan', 'Gita', 'Hari'], 'Q4 skipped (attempted:false), A–Z');
assert.equal(by.Q2.skipped.length, 0, 'a wrong answer is not a skip');
assert.deepEqual(by.Q1.trap, { opt: 'B', count: 4 }, 'most-chosen wrong option');
assert.equal(by.Q1.correct, 'C');
assert.equal(by.Q2.isMcq, false);

const f = questionFlags(m.questionStats);
assert.deepEqual(f.hard.map(x => x.label), ['Q2', 'Q1', 'Q4'], 'below 50%, hardest first: Q2 17%, Q1 38%, Q4 42%');
assert.equal(f.reverse[0].note, 'strong 0% · weak 100%');
assert.deepEqual(f.reverse.map(x => x.label), ['Q3']);
assert.deepEqual(f.skipped.map(x => x.label), ['Q4']);
assert.deepEqual(f.traps.map(x => x.label), ['Q1']);
assert.equal(f.traps[0].note, '4 chose (B)');

const html = renderQuestionAnalysis(m);
assert.match(html, /Hardest questions/);
assert.match(html, /Check these questions/);
assert.match(html, /Often skipped/);
assert.match(html, /MCQ traps/);
assert.match(html, /<b>\(B\)<\/b> <span class="ti-sub">4 students · correct \(C\)/);
assert.match(html, /title="Esha, Farhan, Gita, Hari">4</, 'skipped names on hover');

// Fewer than 6 students: no separation verdict
const small = buildInsightsModel(results.slice(0, 4), sessions, { grade: 'Class 10th' });
assert.ok(small.questionStats.every(q => q.separates === '' && q.separation === null));

// In the printed class page too
const info = { grade: 'Class 10th', subject: 'All subjects', test: 'Unit Test 1', batch: 'All batches', date: 'today' };
assert.match(buildInsightsPrintHtml(m, info), /Question analysis/);

console.log('teacher-insights question analysis: all checks passed');
