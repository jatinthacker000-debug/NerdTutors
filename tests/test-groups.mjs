// One test for many groups: which group each result, filter and "missed test" belongs to.
// Run: node tests/test-groups.mjs
import assert from 'node:assert/strict';
import { groupOfResult, groupFieldsForTest, testGroupLabels, testIsForGroup, wasExpected, expectedTests, pickedTestGroup, inGroup, groupOptionsHtml, groupFilterText, collectGroups, groupCanonicalizer, splitGroup, wholeInstitute } from '../js/group-utils.js';

const NEPS = { institute: 'IGNITE', subGroup: 'NEPS' }, NAL = { institute: 'IGNITE', subGroup: 'Nalanda' }, NTN = { institute: 'Nerd Tutors Nalanda', subGroup: 'Nerd Tutors Nalanda' };
const at = (d) => new Date(d);

// Older tests work exactly as before
assert.equal(groupOfResult({ batch: 'Both' }, { targetGroup: 'Nerd Tutors OSEM' }), 'Nerd Tutors OSEM');
assert.equal(groupOfResult({ batch: 'nalanda' }, { targetGroup: 'Both' }), 'Nerd Tutors Nalanda');
assert.equal(groupOfResult({}, { targetGroup: 'Both' }), 'Both');
assert.equal(groupOfResult({ batch: 'Others' }), 'Others');

// A new result keeps the student's own group, whatever happens to the test
const mine = { ...NAL, batch: 'IGNITE → Nalanda', createdAt: at('2026-12-28') };
assert.equal(groupOfResult(mine, { targetGroup: 'Both', targetGroups: [NEPS, NAL] }), 'IGNITE → Nalanda');
assert.equal(groupOfResult(mine, { targetGroup: 'Nerd Tutors OSEM' }), 'IGNITE → Nalanda');

// Giving an older one-group test to more groups: its earlier results stay in their group
const old = { targetGroup: 'Nerd Tutors OSEM', name: 'T' };
const more = { ...old, ...groupFieldsForTest([NEPS, NTN], old, at('2026-12-27').getTime()) };
assert.deepEqual([more.targetGroup, more.earlierGroups.length], ['Both', 1]);
assert.equal(groupOfResult({ batch: 'Both', createdAt: at('2026-11-01') }, more), 'Nerd Tutors OSEM');
assert.equal(groupOfResult({ batch: 'Both', createdAt: { seconds: at('2026-11-01') / 1000 } }, more), 'Nerd Tutors OSEM');
assert.equal(groupOfResult({ batch: 'IGNITE → NEPS', createdAt: at('2026-12-28') }, more), 'IGNITE → NEPS');
// Adding one more group later changes nothing for them
const evenMore = { ...more, ...groupFieldsForTest([NEPS, NTN, NAL], more, at('2027-01-05').getTime()) };
assert.equal(evenMore.earlierGroups.length, 1);
assert.equal(groupOfResult({ batch: 'Both', createdAt: at('2026-11-01') }, evenMore), 'Nerd Tutors OSEM');
// Saving the same single group again remembers nothing; one ticked group, then two, does
const one = { ...groupFieldsForTest([NEPS], null, 1000) };
assert.deepEqual([one.targetGroup, one.earlierGroups], ['IGNITE → NEPS', []]);
assert.deepEqual(groupFieldsForTest([NEPS], one, 2000).earlierGroups, []);
assert.deepEqual(groupFieldsForTest([NEPS, NAL], one, 2000).earlierGroups, [{ name: 'IGNITE → NEPS', until: 2000 }]);
assert.deepEqual(groupFieldsForTest([NEPS, NAL], { targetGroup: 'Both' }, 2000).earlierGroups, []);

// Who is given the test
assert.deepEqual(testGroupLabels(more), ['IGNITE → NEPS', 'Nerd Tutors Nalanda']);
assert.deepEqual(['IGNITE → NEPS', 'ignite → neps', 'IGNITE → Nalanda', 'Nerd Tutors Nalanda', 'Both'].map(g => testIsForGroup(more, g)), [true, true, false, true, true]);
assert.equal(testIsForGroup({ targetGroup: 'Both' }, 'Others'), true);

// Missed test: only for students the test was given to, never for suspended ones
const test = { targetGroup: 'Both', targetGroups: [NEPS], createdAt: at('2026-12-20') };
const stu = (g, more = {}) => ({ name: 'x', status: 'active', history: [], ...g, ...more });
assert.equal(wasExpected(test, { student: stu(NEPS) }), true);
assert.equal(wasExpected(test, { student: stu(NAL) }), false);
assert.equal(wasExpected(test, { student: stu(NEPS, { status: 'suspended' }) }), false);
assert.equal(wasExpected(test, { student: stu(NAL, { history: [{ ...NEPS, until: '2026-12-25T00:00:00Z' }] }) }), true, 'was in the group on the test day');
assert.equal(wasExpected(test, { seenGroups: ['IGNITE → NEPS'] }), true);
// A group added later counts from the day it was added, and keeps that day when others are added
const later = { ...test, ...groupFieldsForTest([NEPS, NAL], { ...test, targetGroups: [{ ...NEPS, at: at('2026-12-20').getTime() }] }, at('2027-01-10').getTime()) };
assert.deepEqual(later.targetGroups.map(g => g.at), [at('2026-12-20').getTime(), at('2027-01-10').getTime()]);
const joined = stu(NAL, { history: [{ institute: 'Epsilon', subGroup: 'NEPS', until: '2027-01-05T00:00:00Z' }] });
assert.equal(wasExpected(later, { student: joined }), true, 'joined the group before it was given the test');
assert.equal(wasExpected(later, { student: stu({ institute: 'Epsilon', subGroup: 'NEPS' }, { history: [{ ...NEPS, until: '2027-01-05T00:00:00Z' }] }) }), true, 'left after being given the test');
assert.equal(wasExpected({ targetGroup: 'Nerd Tutors OSEM' }, { seenGroups: ['Others'] }), false, "another group's copy is not a missed test");
assert.equal(wasExpected({ targetGroup: 'Both' }, { seenGroups: ['Others'] }), true);

// Not missed: added to the list after the test was given, or the group has not taken it yet
assert.equal(wasExpected(test, { student: stu(NEPS, { added: '2026-12-26T00:00:00Z' }) }), false);
assert.equal(wasExpected(test, { student: stu(NEPS, { added: '2026-12-01T00:00:00Z' }) }), true);
const two = { id: 't2', targetGroup: 'Both', targetGroups: [NEPS, NAL], createdAt: at('2026-12-20') };
const list = [stu(NEPS, { name: 'Asha' }), stu(NEPS, { name: 'Ravi' }), stu(NAL, { name: 'Meena' }), stu(NEPS, { name: 'Twin' }), stu(NAL, { name: 'twin' })];
const expected = expectedTests([{ studentName: 'Asha', sessionId: 't2', batch: 'IGNITE → NEPS' }, { studentName: 'Old', sessionId: 't1', batch: 'Others' }], list);
assert.deepEqual(['asha', 'ravi', 'meena', 'twin', 'old'].map(k => expected(two, k)), [true, true, false, false, false]);
assert.deepEqual([expected({ id: 't1', targetGroup: 'Others' }, 'old'), expected({ id: 't3', targetGroup: 'Both' }, 'ravi'), expected(null, 'ravi')], [true, true, true]);
// Without the student list, the student's own results tell the group
assert.equal(expectedTests([{ studentName: 'Asha', sessionId: 't2', batch: 'IGNITE → NEPS' }])(two, 'asha'), true);

// Group saved from the scan page
assert.deepEqual(pickedTestGroup(two, 'ignite → nalanda'), NAL);
assert.equal(pickedTestGroup(two, 'Both'), null);
assert.deepEqual(pickedTestGroup(test, 'Both'), NEPS);
assert.equal(pickedTestGroup({ targetGroup: 'Others' }, 'Others'), null);
// An old result without a date stays in the test's earlier group
assert.equal(groupOfResult({ batch: 'Both' }, more), 'Nerd Tutors OSEM');
assert.equal(groupOfResult({ batch: 'Both', _noDate: true, submittedAt: at('2027-02-01') }, more), 'Nerd Tutors OSEM');

// Filters: one sub-group, or a whole institute
assert.deepEqual(['IGNITE → NEPS', 'IGNITE → Nalanda', 'Epsilon → NEPS', 'IGNITE'].map(g => inGroup(g, wholeInstitute('IGNITE'))), [true, true, false, true]);
assert.deepEqual([inGroup('IGNITE → NEPS', 'IGNITE → NEPS'), inGroup('Epsilon → NEPS', 'IGNITE → NEPS'), inGroup('x', 'all')], [true, false, true]);
assert.equal(groupFilterText(wholeInstitute('IGNITE')), 'IGNITE (all sub-groups)');
assert.deepEqual(splitGroup('A → B → C'), { institute: 'A', subGroup: 'B → C' });
const groups = collectGroups([more], [{ batch: 'IGNITE → Nalanda' }, { batch: 'Others' }]);
assert.deepEqual(groups, ['Nerd Tutors Nalanda', 'Others', 'IGNITE → Nalanda', 'IGNITE → NEPS']);
assert.equal(groupCanonicalizer(groups)('ignite → neps'), 'IGNITE → NEPS');
const html = groupOptionsHtml(groups, 'IGNITE → NEPS');
assert.match(html, /<optgroup label="IGNITE"><option value="IGNITE → \*">All of IGNITE<\/option>/);
assert.match(html, /<option value="IGNITE → NEPS" selected>/);
assert.ok(!groupOptionsHtml(['<b>']).includes('<b>'));

console.log('✅ test group rules passed');
