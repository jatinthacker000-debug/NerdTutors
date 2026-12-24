// Teacher Insights: "Questions students got wrong" lists each question (text only) with the students who lost marks.
// Run: node tests/teacher-insights-wrong-questions.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The page imports Firebase from a CDN (via matrix-manager.js). Stub every name it imports so it loads in Node.
const FIREBASE_NAMES = ['GoogleAuthProvider', 'addDoc', 'collection', 'deleteDoc', 'doc', 'getAuth', 'getDoc', 'getDocs', 'getFirestore', 'initializeApp', 'limit', 'onAuthStateChanged', 'onSnapshot', 'orderBy', 'query', 'serverTimestamp', 'setDoc', 'signInAnonymously', 'signInWithEmailAndPassword', 'signInWithPopup', 'signOut', 'updateDoc', 'where'];
// Each name is a do-nothing object: any call, \`new\` or property gives the same object back.
const stub = "const any = new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : any), apply: () => any, construct: () => any });"
    + 'export default any;' + FIREBASE_NAMES.map(n => `export const ${n} = any;`).join('');
const hooks = `
export async function resolve(spec, ctx, next) {
    if (spec.startsWith('https://')) return { url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(stub))}, shortCircuit: true };
    return next(spec, ctx);
}`;
register('data:text/javascript,' + encodeURIComponent(hooks));
const { buildInsightsModel, buildWrongQuestionsData, renderWrongQuestions, wrongQuestionsText, buildWrongQuestionsPrintHtml } = await import('../js/teacher-insights.js');
const { wrongQuestionStudents } = await import('../js/teacher-insights.js');

const sessions = [{
    id: 's1', name: 'Unit Test 1', class: 'Class 10th', subject: 'Social Science', examDate: '2026-11-01',
    questions: 'Q1 [1] What is democracy?\nQ2 [3] Explain the causes of the French Revolution.\nQ3 [2] Define federalism.',
    markingScheme: 'Q2 [3]\nP1 – Social inequality\nP2 – Financial crisis\nP3 – New ideas'
}];
const row = (id, name, scores, extra = {}) => ({
    id, sessionId: 's1', studentName: name, batch: 'A',
    breakdown: [
        { questionNumber: 'Q1', maxMarks: 1, score: scores[0] },
        { questionNumber: 'Q2', maxMarks: 3, score: scores[1], studentAnswerText: 'SECRET ANSWER TEXT' },
        { questionNumber: 'Q3', maxMarks: 2, score: scores[2] }
    ],
    ...extra
});
const results = [
    row('r1', 'Riya', [1, 1.5, 2]),
    row('r2', 'aman', [0, 3, 2]),
    row('r3', 'Zoya', [1, 0, 2]),
    // An older attempt by Riya that should be ignored (latest attempt only)
    row('r0', 'Riya', [0, 0, 0], { createdAt: '2020-01-01' })
];
results[0].createdAt = '2026-11-02';
results[1].createdAt = '2026-11-02';
results[2].createdAt = '2026-11-02';

const m = buildInsightsModel(results, sessions, { grade: 'Class 10th' });
const data = buildWrongQuestionsData(m, sessions);

assert.equal(data.length, 1, 'one test');
const qs = data[0].questions;
assert.deepEqual(qs.map(q => q.qNum), ['Q2', 'Q1'], 'most wrong first (Q2: 2 students, Q1: 1); Q3 (everyone full marks) left out');
assert.deepEqual(qs[1].wrong.map(s => s.name), ['aman'], 'Q1 wrong: aman');
assert.deepEqual(qs[0].wrong.map(s => s.name), ['Riya', 'Zoya'], 'Q2: half marks count, names sorted');
assert.equal(qs[0].n, 3, 'latest attempt per student only');
assert.match(qs[0].text, /causes of the French Revolution/, 'question text from the question paper');

// Ties keep question-paper order
const tie = buildInsightsModel([row('t1', 'A', [0, 3, 0]), row('t2', 'B', [1, 3, 2])], sessions, { grade: 'Class 10th' });
assert.deepEqual(buildWrongQuestionsData(tie, sessions)[0].questions.map(q => q.qNum), ['Q1', 'Q3'], 'equal counts: paper order');

const html = renderWrongQuestions(data);
const print = buildWrongQuestionsPrintHtml(data, { grade: 'Class 10th', subject: 'All subjects', test: 'Unit Test 1', batch: 'All batches', date: 'today' });
const text = wrongQuestionsText(data);
for (const out of [html, print, text]) {
    assert.ok(!out.includes('SECRET ANSWER'), 'no student answers');
    assert.ok(!out.includes('Financial crisis'), 'no marking-scheme points');
    assert.ok(out.includes('Zoya'), 'names shown');
}
assert.match(text, /Q2\. Explain the causes of the French Revolution\.\nClass average: 1\.5 \/ 3 \(50%\)\n2 wrong: Riya, Zoya/);
assert.equal(qs[0].avg, 1.5, 'Q2 average over all 3 students: (1.5 + 3 + 0) / 3');
for (const out of [html, print]) {
    assert.match(out, /Class average: <b[^>]*>1\.5 \/ 3 \(50%\)</, 'class average on Q2');
    assert.match(out, /Class average: <b[^>]*>0\.67 \/ 1 \(67%\)</, 'class average on Q1');
}
assert.match(html, /class="wq-count"[^>]*>2 wrong</, 'count badge next to the question');

// Filter to one student: only their wrong questions, question-paper order, no names or counts
assert.deepEqual(wrongQuestionStudents(m).map(s => `${s.name}:${s.count}`), ['aman:1', 'Riya:1', 'Zoya:1'], 'students with wrong questions, A–Z');
const zoya = wrongQuestionStudents(m).find(s => s.name === 'Zoya').key;
const one = buildWrongQuestionsData(m, sessions, { student: zoya });
assert.deepEqual(one[0].questions.map(q => q.qNum), ['Q2'], 'only Zoya\'s wrong question');
const oneHtml = renderWrongQuestions(one, { studentName: 'Zoya' });
assert.match(oneHtml, /Zoya <span class="ti-sub">1 question to revise/);
assert.ok(!oneHtml.includes('wq-count') && !oneHtml.includes('wq-name') && !oneHtml.includes('Class average') && !oneHtml.includes('Riya'), 'no badge, no other names');
assert.equal(wrongQuestionsText(one, { studentName: 'Zoya' }), '*Zoya* – questions to revise\n\nQ2. Explain the causes of the French Revolution.');
assert.match(buildWrongQuestionsPrintHtml(one, { grade: 'Class 10th', subject: 'x', test: 'y', batch: 'z', date: 'd' }, { studentName: 'Zoya' }), /<title>Questions to Revise - Zoya<\/title>/);
// Several wrong questions for one student come in paper order, not class frequency
const multi = buildInsightsModel([row('x1', 'A', [0, 3, 0]), row('x2', 'B', [1, 3, 1]), row('x3', 'C', [1, 3, 0])], sessions, { grade: 'Class 10th' });
const keyA = wrongQuestionStudents(multi).find(s => s.name === 'A').key;
assert.deepEqual(buildWrongQuestionsData(multi, sessions)[0].questions.map(q => q.qNum), ['Q3', 'Q1'], 'class view: most wrong first');
assert.deepEqual(buildWrongQuestionsData(multi, sessions, { student: keyA })[0].questions.map(q => q.qNum), ['Q1', 'Q3'], 'student view: paper order');

// Question paper missing: still listed, with a note
const noPaper = buildWrongQuestionsData(m, [{ ...sessions[0], questions: '' }]);
assert.equal(noPaper[0].questions[0].text, '');
assert.match(renderWrongQuestions(noPaper), /question text not saved/);

// Everyone full marks
const full = buildInsightsModel([row('r9', 'Riya', [1, 3, 2])], sessions, { grade: 'Class 10th' });
assert.equal(buildWrongQuestionsData(full, sessions).length, 0);

console.log('teacher-insights wrong questions: all checks passed');
