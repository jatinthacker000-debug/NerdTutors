// A question on two chapters is divided by its parts, and an internal choice (OR) counts once.
// Run: node tests/chapter-split.mjs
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
const { parsePaperParts, shareOut } = await import('../js/report-card/paper-parts.js');
const { parseR14, topicSummary, revisionList, buildClassSummaryHtml } = await import('../js/report-card/report-builder.js');
const { buildInsightsModel, syllabusCoverage, chapterHeat, buildTopicNotesData } = await import('../js/teacher-insights.js');
const { buildWeaknessModel } = await import('../js/weakness-report.js');
const { syllabusChapters } = await import('../js/syllabus.js');

// ---- reading the paper ----
const PAPER = `CHAPTERS: Ch 2 – Indian Economy 1950–1990 ; Ch 3 – Liberalisation, Privatisation and Globalisation: An Appraisal ; Ch 7 – Environment and Sustainable Development
INTERNAL CHOICE: Q2 and Q3
Q1 [1 mark] (Ch 2) - Pick the correct pair:
(a) (i) – (p)
(b) (ii) – (q)
Q2 [4 marks] (Ch 7) - Explain any two points.
OR Q2 [4 marks] (Ch 7) - [(a) 1 + (b) 3 marks]
(a) Define it. [1 mark]
(b) Explain it. [3 marks]
SECTION D – Q3–Q4 × 6 marks = 12 marks
Q3 [6 marks] (Ch 2 & Ch 3) - [(a) 3 + (b) 3 marks]
(a) Explain the three categories. [3 marks]
(b) Give any three reasons. [3 marks]
OR Q3 [6 marks] (Ch 2 & Ch 3) - [(a) 2 + (b) 4 marks]
(a) Justify. [2 marks]
(b) Appraise the policy. [4 marks]
Q4 [6 marks] (Ch 7) - Read the text: [(a) 1 + (b) 2 + (c) 3 marks]
(a) Define. [1 mark]`;
const read = parsePaperParts(PAPER);
assert.deepEqual([...read.names], [[2, 'Indian Economy 1950–1990'], [3, 'Liberalisation, Privatisation and Globalisation: An Appraisal'], [7, 'Environment and Sustainable Development']]);
const shape = (r, q) => (r.byQ.get(q) || []).map(v => `${v.chapters.join('+')}: ${v.parts.map(p => `${p.label}${p.marks}${p.chapter ? `@${p.chapter}` : ''}`).join(' ')}`);
assert.deepEqual(shape(read, 1), ['2: '], 'MCQ options are not parts');
assert.deepEqual(shape(read, 2), ['7: ', '7: a1 b3']);
assert.deepEqual(shape(read, 3), ['2+3: a3 b3', '2+3: a2 b4']);
// Other ways of writing it
assert.deepEqual(shape(parsePaperParts('**Q12.** Answer both:\n(a) First. [3 marks] (Ch 2)\n(b) Second. (3)\n**OR**\n(a) Third. [2]\n(b) Fourth. [4]'), 12), [': a3@2 b3', ': a2 b4']);
assert.deepEqual(shape(parsePaperParts('Q5 (Chapters 2 and 3) [(a) 2 + (b) 2]\nOR\nQ5 [(a) 1 + (b) 3]\nQ6 (Ch 7)'), 5), ['2+3: a2 b2', '2+3: a1 b3']);
assert.equal(parsePaperParts('').byQ.size, 0);

// ---- sharing marks ----
for (const [total, w, caps] of [[2, [3, 3], [3, 3]], [0.5, [3, 3], [3, 3]], [2.5, [1, 5], [1, 5]], [5.5, [0, 1], [3, 3]], [1.25, [1, 2, 3], [1, 2, 3]], [6, [1, 1], [3, 3]], [0, [1, 1], [3, 3]]]) {
    const out = shareOut(total, w, caps);
    assert.ok(Math.abs(out.reduce((a, x) => a + x, 0) - total) < 1e-9 && out.every((x, i) => x >= 0 && x <= caps[i]), `${total} -> ${out}`);
}

// ---- one student's report ----
const CH2 = 'Indian Economy 1950–1990', CH3 = 'Liberalisation, Privatisation and Globalisation: An Appraisal', CH7 = 'Environment and Sustainable Development';
const tag = (chapter, topic = 'x') => ({ chapter, topic, subtopic: '' });
const session = { id: 's', name: 'Unit test', class: 'Class 12th', subject: 'Economics', examDate: '2026-12-24', questions: PAPER, topicMap: { Q1: tag('Indian Economy 1950-1990', 'Pairs'), Q2: tag(CH7, 'Farming'), Q3: tag('Indian Economy 1950-1990', 'Policy'), Q4: tag(CH7, 'Functions') } };
const points = (n, miss, name = (i) => `step ${i}`) => Array.from({ length: n }, (_, k) => ({ id: `P${k + 1}`, name: name(k + 1), max: 1, marks: miss.includes(k + 1) ? 0 : 1, status: miss.includes(k + 1) ? 'missing' : 'full' }));
const sheet = (studentName, qs, more = {}) => ({ id: studentName, sessionId: 's', studentName, batch: 'A', class: 'Class 12th', subject: 'Economics', createdAt: '2026-12-24', breakdown: qs.map(([questionNumber, maxMarks, score, pts = []]) => ({ questionNumber, maxMarks, score, points: pts })), ...more });
const partsOf = (qs, s = session, more = {}, scheme = '') => { const p = parseR14(sheet('A', qs, more), scheme, s).questions.at(-1); return p.parts ? p.parts.map(x => `${x.chapter.slice(0, 6)}${x.part} ${x.score}/${x.max}`) : null; };

assert.deepEqual(partsOf([['Q3(i)', 6, 3, points(6, [4, 5, 6])]]), ['Indian(a) 3/3', 'Libera(b) 0/3'], 'lost marks go to the part that was missed');
assert.deepEqual(partsOf([['Q3(ii)', 6, 4, points(6, [2, 3])]]), ['Indian(a) 1/2', 'Libera(b) 3/4'], 'the second option has its own marks');
assert.deepEqual(partsOf([['Q3', 6, 6]]), ['Indian(a) 3/3', 'Libera(b) 3/3']);
assert.deepEqual(partsOf([['Q3(i)', 6, 0]]), ['Indian(a) 0/3', 'Libera(b) 0/3']);
assert.deepEqual(partsOf([['Q3(i)', 6, 4]], session, { reportStyle: 'short' }), ['Indian(a) 2/3', 'Libera(b) 2/3'], 'no point list: in proportion');
assert.deepEqual(partsOf([['Q3(i)', 6, 5, points(6, [4, 5, 6])]]), ['Indian(a) 3/3', 'Libera(b) 2/3'], 'marks changed by the teacher: the question\'s mark decides');
assert.deepEqual(partsOf([['Q3(i)', 6, 4, points(6, [1, 2], i => (i > 4 ? `(a) idea ${i}` : `(b) reason ${i}`))]]), ['Indian(a) 3/3', 'Libera(b) 1/3'], 'a "(b)" in the point\'s name decides');
// "Any three" of five listed reasons: the scheme's words show the part, not the place in the list
const SCHEME = 'Q3 [6 marks]\n(a) P1 – Schedule A public ownership\nP2 – Schedule B mixed ownership\n(b) P3 – Fertiliser subsidy removed\nP4 – Import duties lowered\nP5 – Export crops favoured\nP6 – Public investment reduced\nP7 – Farmers indebted heavily';
const seven = points(7, [4, 5], i => ['', 'Schedule A public ownership', 'Schedule B mixed ownership', 'Fertiliser subsidy removed', 'Import duties lowered', 'Export crops favoured', 'Public investment reduced', 'Farmers indebted heavily'][i]);
assert.deepEqual(partsOf([['Q3(i)', 6, 4, seven]], session, {}, SCHEME), ['Indian(a) 3/3', 'Libera(b) 1/3']);

// Never divided: one chapter, marks that do not fit, sub-parts marked on their own, no paper saved
assert.equal(partsOf([['Q4', 6, 3]]), null);
assert.equal(partsOf([['Q2(ii)', 4, 3]]), null);
assert.equal(partsOf([['Q3(i)', 5, 3]]), null);
assert.equal(partsOf([['Q3(a)', 3, 3]]), null);
assert.equal(partsOf([['Q3(i)', 6, 3]], { ...session, questions: '' }), null);
// No chapter tags in the paper: the saved AI analysis of the parts is used
const untagged = { ...session, questions: 'Q3 [6 marks] - [(a) 3 + (b) 3 marks]', topicMap: { ...session.topicMap, 'Q3 (a)': tag('Indian Economy 1950-1990', 'IPR 1956'), 'Q3(b)': tag(CH3, 'Farm reforms') } };
assert.deepEqual(partsOf([['Q3', 6, 6]], untagged), ['Indian(a) 3/3', 'Libera(b) 3/3']);
assert.deepEqual(parseR14(sheet('A', [['Q3', 6, 6]]), '', untagged).questions[0].parts.map(p => p.topic), ['IPR 1956', 'Farm reforms'], 'topics stay topics when the test is not grouped by chapter');
assert.equal(partsOf([['Q3', 6, 6]], { ...untagged, topicMap: session.topicMap }), null);

const one = sheet('One', [['Q1', 1, 1], ['Q2(i)', 4, 4], ['Q3(i)', 6, 3, points(6, [4, 5, 6])], ['Q4', 6, 6]]);
const two = sheet('Two', [['Q1', 1, 0], ['Q2(ii)', 4, 2], ['Q3(ii)', 6, 6], ['Q4', 6, 3]]);
const parsed = parseR14(one, '', session);
assert.deepEqual([parsed.total, parsed.sumQ, parsed.questions.length], [14, 14, 4], 'the report\'s questions and total stay as they are');
const sum = topicSummary(parsed);
assert.deepEqual([sum.reduce((a, t) => a + t.got, 0), sum.reduce((a, t) => a + t.max, 0)], [14, 17]);
assert.deepEqual(revisionList(parsed).map(t => `${t.topic} ${t.lost}`), [`${CH3} 3`]);
assert.match(buildClassSummaryHtml([one, two], session), /Liberalisation, Privatisation/);

// ---- Teacher Insights ----
const m = buildInsightsModel([one, two], [session], { grade: 'Class 12th', subject: 'Economics' });
const cov = syllabusCoverage(m, syllabusChapters('Class 12th', 'Economics'));
assert.deepEqual(cov.chapters.filter(c => c.times).map(c => `${c.name.slice(0, 11)}: ${c.questions} q, ${c.marks} marks, ${Math.round(c.pct)}%`),
    // Ch 2: Q1 (1/2) + Q3(a) (3/3 and 2/2); Ch 3: Q3(b) (0/3 and 4/4)
    ['Indian Econ: 2 q, 4 marks, 86%', 'Liberalisat: 1 q, 4 marks, 57%', 'Environment: 2 q, 10 marks, 75%']);
assert.deepEqual(cov.unmatched, []);
assert.deepEqual(m.types.map(t => `${t.type} ${t.nQuestions}`), ['MCQ 1', '4-mark 1', '6-mark 2'], 'each OR question counts once');
const heat = chapterHeat(m, t => ({ Pairs: CH2, 'Indian Economy 1950-1990': CH2, Farming: CH7, Functions: CH7 }[t] || t));
assert.deepEqual(heat.chapters.map(c => [c.qCount, c.marks]).sort((a, b) => b[1] - a[1]), [[2, 10], [2, 4], [1, 4]]);
assert.equal(m.students.reduce((a, s) => a + [...s.topics.values()].reduce((x, t) => x + t.max, 0), 0), 34, 'no marks lost or counted twice');
const notes = buildTopicNotesData(m.topics.find(t => t.topic === CH3), [{ ...session, markingScheme: 'Q3 [6 marks]\nP1 – a\nP2 – b\nP3 – c\nP4 – d\nP5 – e\nP6 – f' }]);
assert.deepEqual((notes.items || notes.questions).find(q => q.qNum === 'Q3(i)').points.map(p => p.id), ['P4', 'P5', 'P6'], 'teaching notes show the chapter\'s own points');
// Sub-parts everyone answers are still separate questions
const sub = buildInsightsModel([sheet('A', [['Q3(a)', 3, 3], ['Q3(b)', 3, 1]]), sheet('B', [['Q3(a)', 3, 2], ['Q3(b)', 3, 3]])], [session], { grade: 'Class 12th', subject: 'Economics' });
assert.equal(sub.types[0].nQuestions, 2);

// ---- Weakness Report ----
const weak = buildWeaknessModel([one, two], [session]).students.find(s => s.name === 'One');
assert.deepEqual(weak.wrong.map(t => [t.topic, t.got, t.max, t.zeroQs[0].points.map(p => p.id).join()]), [[CH3, 0, 3, 'P4,P5,P6']]);
assert.deepEqual([weak.got, weak.max], [14, 17]);

console.log('✅ chapter split tests passed');
