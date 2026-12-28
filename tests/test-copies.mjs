// Finding old copies of a test, and where each old group's students are now.
// Run: node tests/test-copies.mjs
import assert from 'node:assert/strict';
import { alike, plainTestName, findCopies, listsText, oldGroups } from '../js/test-copies.js';

const paper = (n) => Array.from({ length: 30 }, (_, i) => `Q${i + 1}. Explain topic ${n} number ${i * n + 3} with one example and a diagram [3]`).join('\n');
assert.equal(alike(paper(1), paper(1).toUpperCase().replace(/\n/g, '  \n')), 100, 'spaces and capitals do not matter');
assert.ok(alike(paper(1), paper(1).replace('number 5', 'number five')) >= 90);
assert.ok(alike(paper(1), paper(1).replace('number 5', 'number five')) < 100);
assert.equal(alike('', ''), 0);
assert.equal(plainTestName('Maths Test 1 (Nalanda) - copy'), 'maths test 1');
assert.equal(plainTestName('Unit Test: Sunday Batch 12', ['Sunday Batch 12']), 'unit test');

const test = (id, name, targetGroup, questions, more = {}) => ({ id, name, targetGroup, questions, markingScheme: `Scheme ${questions}`, class: 'Class 12th', subject: 'Economics', maxMarks: 40, examSet: 'Standard / All', createdAt: new Date(2026, 5, Number(id.slice(1))), ...more });
const half = paper(1).split('\n').map((l, i) => (i % 5 ? l : `Something else entirely ${i} here`)).join('\n');
const sessions = [
    test('t1', 'Eco Test 1 OSEM', 'Nerd Tutors OSEM', paper(1)), test('t2', 'Eco Test 1 Nalanda', 'Nerd Tutors Nalanda', paper(1)), test('t3', 'Renamed', 'Others', paper(1)),
    test('t4', 'Eco Test 2', 'Both', paper(7)), test('t5', 'Eco Test 2', 'Others', paper(7), { subject: 'Business Studies' }),   // another subject
    test('t6', 'Eco Test 3', 'Both', paper(1), { class: 'Class 10th' }),                                                            // another class
    test('t7', 'Pre Board', 'Nerd Tutors OSEM', paper(11), { examSet: 'Set 1' }), test('t8', 'Pre Board', 'Nerd Tutors OSEM', paper(13), { examSet: 'Set 2' }), // another paper
    test('t9', 'No text', 'Both', ''), test('t10', 'No text', 'Others', '')
];
const r = (studentName, sessionId, batch = 'Both', more = {}) => ({ studentName, sessionId, batch, ...more });
const results = [r('Asha', 't1'), r('asha ', 't2'), r('Ravi', 't2'), r('Ravi', 't2'), r('Old Friend', 't4', 'Nerd Tutors OSEM'), r('Meena', 't4', 'Both', { institute: 'IGNITE', subGroup: 'NEPS' }), r('Kabir', 'gone', 'Nalanda')];
const found = findCopies(sessions, results);
assert.deepEqual(found.map(f => f.tests.map(t => t.id)), [['t1', 't2', 't3']]);
assert.deepEqual([found[0].sure, found[0].repeated, found[0].tests.map(t => t.results), found[0].tests[1].students, found[0].tests[1].groups], [true, ['asha'], [1, 3, 0], 2, ['Nerd Tutors Nalanda']]);

// Same name, partly the same wording, or other full marks or set: listed, but not sure
const partly = findCopies([test('t1', 'Eco Test 1 OSEM', 'Nerd Tutors OSEM', paper(1)), test('t2', 'Eco Test 1', 'Nerd Tutors Nalanda', half)]);
assert.deepEqual(partly.length ? [partly[0].sure, partly[0].tests[1].questions < 90] : 'less than 60% alike', alike(paper(1), half) >= 60 ? [false, true] : 'less than 60% alike');
assert.equal(findCopies([sessions[0], { ...sessions[1], maxMarks: 80 }])[0].sure, false);
assert.equal(findCopies([sessions[0], { ...sessions[1], examSet: 'Set 2' }])[0].sure, false);

// Old groups: where their students are now
const S = (name, institute, subGroup) => ({ key: name, name, institute, subGroup, status: 'active' });
const old = oldGroups(sessions, results, [S('Asha', 'Nerd Tutors', 'Nerd Tutors'), S('Ravi', 'Nerd Tutors Nalanda', 'Nerd Tutors Nalanda'), S('Kabir', 'IGNITE', 'Nalanda')]);
assert.deepEqual(old.map(g => [g.name, g.results, g.students, g.now.map(n => `${n.label}: ${n.names}`), g.unknown]), [
    ['Nerd Tutors Nalanda', 4, 3, ['Nerd Tutors: Asha', 'Nerd Tutors Nalanda: Ravi', 'IGNITE → Nalanda: Kabir'], []],
    ['Nerd Tutors OSEM', 2, 2, ['Nerd Tutors: Asha'], ['Old Friend']]
]);

// The lists as text: every test once, counts only, never a student's name
assert.equal(old[1].close, 0);
const text = listsText({ copies: found, groups: old, sessions, results });
assert.match(text, /^Tests: 10, results: 7, results of deleted tests: 1\n/);
assert.match(text, /1\) Same test \| Class 12th \| Economics \| students in more than one copy: 1\n {3}- Eco Test 1 OSEM \| Nerd Tutors OSEM \| 2026-06-01 \| 40 marks \| Standard \| results 1 \| questions 100% \| scheme 100%/);
assert.match(text, /- Nerd Tutors OSEM: results 2, students 2 \| now: Nerd Tutors 1 \| not found: 1\n/);
sessions.forEach(s => assert.ok(text.includes(`- ${s.name} |`), s.name));
['Asha', 'asha', 'Ravi', 'Old Friend', 'Meena', 'Kabir'].forEach(n => assert.ok(!text.includes(n), n));

console.log('✅ test copies tests passed');
