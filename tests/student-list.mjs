// Reading the student list from Excel, and moving students between groups.
// Run: node tests/student-list.mjs
import assert from 'node:assert/strict';
import { readStudentRows, planImport, newStudentKey, studentRecord, movedStudent, groupAt, groupTree, groupKey, groupLabel, readClass, sameSpelling, matchStudent, sameNameStudent, studentResultFields } from '../js/student-list.js';

const HEAD = ['#', 'Student Name', 'Class / Institute', 'Group (Batch)', 'Subjects', 'Student ID', 'Password', 'Status'];
const file = [
    HEAD,
    [1, 'Asha', 'IGNITE coaching class', 'NEPS', '-', '1001', 'secret-1', 'Active'],
    [2, 'Bina  K', 'Epsilon Classes', 'NEPS', '-', 1002, 'secret-2', 'Suspended'],
    [3, 'Chirag', 'Nerd Tutors', 'Nerd Tutors', 'Economics', '1003', 'secret-3', 'Active'],
    [4, 'Teacher', '-', '-', '-', '1004', 'secret-4', 'Active'],
    [5, 'Asha', 'IGNITE coaching class', 'NEPS', '-', '1001', 'secret-5', 'Active'],
    [null, null, null]
];

// Reads the right columns; the password never gets past this step
const got = readStudentRows(file);
assert.equal(got.error, '');
assert.deepEqual(got.students.map(s => [s.name, s.id, s.institute, s.subGroup, s.status]), [
    ['Asha', '1001', 'IGNITE coaching class', 'NEPS', 'active'],
    ['Bina K', '1002', 'Epsilon Classes', 'NEPS', 'suspended'],
    ['Chirag', '1003', 'Nerd Tutors', 'Nerd Tutors', 'active']
]);
assert.deepEqual(got.skipped, [{ row: 5, name: 'Teacher', reason: 'no institute' }, { row: 6, name: 'Asha', reason: 'same student as row 2' }]);
assert.deepEqual(got.unused, ['Subjects', 'Password']);
assert.ok(!JSON.stringify(got.students).includes('secret'));
assert.ok(!JSON.stringify(studentRecord({ ...got.students[0], password: 'secret-1' })).includes('secret'));

// Titles above the table, a separate Class column, and files that cannot be used
const titled = readStudentRows([['My students'], [], ['Name', 'Institute', 'Sub-group', 'Class'], ['Dev', 'Velocity', '', 'XII']]);
assert.deepEqual(titled.students.map(s => [s.name, s.subGroup, s.class, s.row]), [['Dev', 'Velocity', 'Class 12th', 4]]);
assert.match(readStudentRows([['A', 'B'], [1, 2]]).error, /Student Name/);
assert.match(readStudentRows([['Student Name'], ['x']]).error, /Institute/);
assert.match(readStudentRows([]).error, /Student Name/);

assert.deepEqual(['XII', 'xiith', '12', 'Grade 12', 'Class 12th', 'X', '10th', 'class-10', 'XI', '9', '', null].map(readClass),
    ['Class 12th', 'Class 12th', 'Class 12th', 'Class 12th', 'Class 12th', 'Class 10th', 'Class 10th', 'Class 10th', '', '', '', '']);

// The same sub-group name in two institutes stays two groups
const tree = groupTree(got.students);
assert.deepEqual(tree.map(i => [i.name, i.count, i.subs.map(s => `${s.name}:${s.count}`)]), [
    ['Epsilon Classes', 1, ['NEPS:1']], ['IGNITE coaching class', 1, ['NEPS:1']], ['Nerd Tutors', 1, ['Nerd Tutors:1']]
]);
assert.notEqual(groupKey(got.students[0]), groupKey(got.students[1]));
// "Nalanda" in IGNITE is not "Nerd Tutors Nalanda"
assert.notEqual(groupKey({ institute: 'IGNITE coaching class', subGroup: 'Nalanda' }), groupKey({ institute: 'Nerd Tutors Nalanda', subGroup: 'Nerd Tutors Nalanda' }));
assert.equal(groupLabel(got.students[0]), 'IGNITE coaching class → NEPS');
assert.equal(groupLabel(got.students[2]), 'Nerd Tutors');

// Importing again adds only new students and never undoes a move made in the app
const list = got.students.map(studentRecord);
list[0] = movedStudent(list[0], { institute: 'Velocity', subGroup: 'Lakshya' }, { when: new Date('2026-12-27T10:00:00Z') });
const again = planImport(list, [...got.students, { name: 'Esha', id: '1009', institute: 'Velocity', subGroup: 'Prayas' }]);
assert.deepEqual(again.fresh.map(s => s.name), ['Esha']);
assert.equal(again.known.length, 3);
assert.equal(planImport([{ name: 'Dev', id: '', institute: 'Velocity', subGroup: 'Lakshya' }], [{ name: 'dev', id: '77', institute: 'velocity', subGroup: 'Lakshya' }]).fresh.length, 0);

// A move keeps the old group with its end date
assert.deepEqual(list[0].history, [{ institute: 'IGNITE coaching class', subGroup: 'NEPS', until: '2026-12-27T10:00:00.000Z' }]);
assert.deepEqual(groupAt(list[0], '2026-12-01'), { institute: 'IGNITE coaching class', subGroup: 'NEPS' });
assert.deepEqual(groupAt(list[0], '2026-12-28'), { institute: 'Velocity', subGroup: 'Lakshya' });
assert.equal(movedStudent(list[0], { institute: 'velocity', subGroup: 'LAKSHYA' }).history.length, 1);
const twice = movedStudent(list[0], { institute: 'Velocity', subGroup: 'Prayas' }, { when: new Date('2027-01-10T00:00:00Z') });
// Correcting a group with "old results go too": nothing stays in the old groups
assert.deepEqual([movedStudent(twice, { institute: 'IGNITE', subGroup: 'NEPS' }, { follow: true })].map(s => [s.institute, s.subGroup, s.history]), [['IGNITE', 'NEPS', []]]);
assert.equal(movedStudent(twice, { institute: 'Velocity', subGroup: 'Prayas' }, { follow: true }).history.length, 2, 'same group: nothing changes');
assert.deepEqual(['2026-12-01', '2027-01-01', '2027-02-01'].map(d => groupAt(twice, d).subGroup), ['NEPS', 'Lakshya', 'Prayas']);

assert.deepEqual(sameSpelling(list, { institute: ' velocity', subGroup: 'lakshya' }), { institute: 'Velocity', subGroup: 'Lakshya' });
assert.deepEqual(sameSpelling(list, { institute: 'New Place', subGroup: '' }), { institute: 'New Place', subGroup: 'New Place' });
assert.equal(newStudentKey({ id: '1001' }, new Set(['1001'])), '1001_2');
assert.equal(newStudentKey({ name: 'Test K.' }), 'n_test_k_');

// Papers find their student by name: the test's groups first, then everyone
const all = [
    { key: 'a', name: 'Asha', institute: 'IGNITE', subGroup: 'NEPS' }, { key: 'b', name: 'Asha', institute: 'Epsilon', subGroup: 'NEPS' },
    { key: 'c', name: 'Ravi Kumar', institute: 'IGNITE', subGroup: 'NEPS' }, { key: 'd', name: 'Meena', institute: 'Velocity', subGroup: 'Prayas' }
];
const ignite = [{ institute: 'IGNITE', subGroup: 'NEPS' }];
assert.equal(matchStudent(' asha ', all, ignite).student.key, 'a');
assert.equal(matchStudent('Asha', all, [...ignite, { institute: 'Epsilon', subGroup: 'NEPS' }]).status, 'many');
assert.deepEqual([matchStudent('Ravi', all, ignite).status, matchStudent('Ravi', all, ignite).student.key], ['maybe', 'c']);
assert.equal(matchStudent('Meena', all, ignite).student.key, 'd');
assert.deepEqual(['Student 3', '', null].map(n => matchStudent(n, all, ignite).status), ['none', 'none', 'none']);
assert.equal(sameNameStudent(all, 'ASHA', 'a').key, 'b');
assert.equal(sameNameStudent(all, 'Meena', 'd'), null);
assert.deepEqual(studentResultFields(all[0]), { studentName: 'Asha', studentRef: 'a', institute: 'IGNITE', subGroup: 'NEPS', batch: 'IGNITE → NEPS' });

console.log('✅ student list tests passed');
