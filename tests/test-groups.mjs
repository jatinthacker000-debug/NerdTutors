// One test for many groups: which group each result, filter and "missed test" belongs to.
// Run: node tests/test-groups.mjs
import assert from 'node:assert/strict';
import { groupOfResult, groupFieldsForTest, testGroupLabels, testIsForGroup, wasExpected, expectedTests, pickedTestGroup, inGroup, groupOptionsHtml, groupFilterText, collectGroups, groupCanonicalizer, placeResults, splitGroup, wholeInstitute } from '../js/group-utils.js';

const NEPS = { institute: 'IGNITE', subGroup: 'NEPS' }, NAL = { institute: 'IGNITE', subGroup: 'Nalanda' }, NTN = { institute: 'Nerd Tutors Nalanda', subGroup: 'Nerd Tutors Nalanda' };
const at = (d) => new Date(d);

// Older tests work exactly as before
assert.equal(groupOfResult({ batch: 'Both' }, { targetGroup: 'Nerd Tutors OSEM' }), 'Nerd Tutors');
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
assert.equal(groupOfResult({ batch: 'Both', createdAt: at('2026-11-01') }, more), 'Nerd Tutors');
assert.equal(groupOfResult({ batch: 'Both', createdAt: { seconds: at('2026-11-01') / 1000 } }, more), 'Nerd Tutors');
assert.equal(groupOfResult({ batch: 'IGNITE → NEPS', createdAt: at('2026-12-28') }, more), 'IGNITE → NEPS');
// Adding one more group later changes nothing for them
const evenMore = { ...more, ...groupFieldsForTest([NEPS, NTN, NAL], more, at('2027-01-05').getTime()) };
assert.equal(evenMore.earlierGroups.length, 1);
assert.equal(groupOfResult({ batch: 'Both', createdAt: at('2026-11-01') }, evenMore), 'Nerd Tutors');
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
assert.equal(groupOfResult({ batch: 'Both' }, more), 'Nerd Tutors');
assert.equal(groupOfResult({ batch: 'Both', _noDate: true, submittedAt: at('2027-02-01') }, more), 'Nerd Tutors');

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

// "Nerd Tutors OSEM" on older tests and "Nerd Tutors" in the student list are one group
assert.deepEqual(['Nerd Tutors OSEM', 'osem', 'Nerd Tutors', 'Nalanda'].map(n => groupOfResult({ batch: n })), ['Nerd Tutors', 'Nerd Tutors', 'Nerd Tutors', 'Nerd Tutors Nalanda']);
assert.deepEqual(collectGroups([{ targetGroup: 'Nerd Tutors OSEM' }, { targetGroups: [{ institute: 'Nerd Tutors', subGroup: 'Nerd Tutors' }] }]), ['Nerd Tutors']);
assert.equal(testIsForGroup({ targetGroup: 'Nerd Tutors OSEM' }, 'Nerd Tutors'), true);

// Dashboard: each student is one person in one group, found by name in the student list
{
    const NT = { institute: 'Nerd Tutors', subGroup: 'Nerd Tutors' };
    const st = (name, g, more = {}) => ({ key: name + (more.key || ''), name, status: 'active', class: 'Class 12th', history: [], ...g, ...more });
    const list = [
        st('Ashish Rai', NT), st('Asha Rao', NEPS), st('Ravi', NAL, { history: [{ ...NEPS, until: '2026-12-20T00:00:00Z' }] }), st('Twin', NEPS, { key: '1' }), st('twin', NAL, { key: '2' }),
        st('Zoya', NTN, { class: 'Class 10th' }), st('Left', NAL, { status: 'suspended' }), st('Shivam Jha', NTN), st('Shivam Roy', NT), st('Om', NEPS), st('Kabir', NEPS), st('Kabir', NAL, { key: '10', class: 'Class 10th' }), st('Neha', NTN)
    ];
    const T = [{ id: 'osem', targetGroup: 'Nerd Tutors OSEM' }, { id: 'nal', targetGroup: 'Nalanda' }, { id: 'both', targetGroup: 'Both' }, { id: 'new', targetGroup: 'Both', targetGroups: [NEPS, NAL] }, { id: 'neps', targetGroup: 'NEPS' }];
    const R = (studentName, sessionId, d, more = {}) => ({ studentName, sessionId, class: 'Class 12th', batch: 'Both', score: 5, maxMarks: 10, createdAt: at(d), submittedAt: at(d), ...more });
    const make = () => [
        // One student, written two ways, in tests of three old groups
        R('Ashish', 'osem', '2026-11-01'), R('Ashish', 'nal', '2026-11-02'), R('ashish  rai', 'both', '2026-11-03'), R('Ashish', 'both', '2026-11-03'),
        R(' asha  rao', 'neps', '2026-11-01'), R('Ravi', 'both', '2026-11-01'), R('Ravi', 'both', '2026-12-25', { score: 9 }), R('Left', 'neps', '2026-11-01'),
        R('Twin', 'neps', '2026-11-01'), R('Nobody', 'both', '2026-11-01', { batch: 'Others' }), R('Zoya', 'neps', '2026-11-01'), R('Shivam', 'both', '2026-11-01'),
        R('Om', 'both', '2026-11-01', { score: 3 }), R('Om Prakash', 'both', '2026-11-01', { score: 8 }),                               // two people
        R('Kabir', 'both', '2026-11-01'), R('Kabir', 'both', '2026-11-01', { class: 'Class 10th' }),                                    // told apart by class
        R('Neha', 'new', '2026-12-26', { ...NAL, batch: 'IGNITE → Nalanda' }), R('Neha Sen', 'new', '2026-12-26', { ...NEPS, batch: 'IGNITE → NEPS' }),
        R('A. Rai', 'new', '2026-12-26', { ...NEPS, batch: 'IGNITE → NEPS', studentRef: 'Ashish Rai' }), R('Ravi', 'both', '2026-12-28', { _noDate: true, createdAt: undefined, score: 9 })
    ];
    const now = make(), none = 'Not in student list';
    placeResults(now, T, list);
    assert.deepEqual(now.map(r => `${r.studentName}: ${r.batch}${r._unlisted && ` (${r._unlisted})`}${r._closeName ? ' *' : ''}`), [
        'Ashish Rai: Nerd Tutors *', 'Ashish Rai: Nerd Tutors *', 'Ashish Rai: Nerd Tutors', 'Ashish Rai: Nerd Tutors *',
        'Asha Rao: IGNITE → NEPS', 'Ravi: IGNITE → NEPS', 'Ravi: IGNITE → Nalanda', 'Left: IGNITE → Nalanda', // Ravi moved on 20 December
        `Twin: ${none} (many)`, `Nobody: ${none} (none)`, `Zoya: ${none} (class)`, `Shivam: ${none} (many)`,
        'Om: IGNITE → NEPS', `Om Prakash: ${none} (both)`, 'Kabir: IGNITE → NEPS', 'Kabir: IGNITE → Nalanda',
        // The student list decides, so correcting a student's group there also moves these; a close name in another group is someone else
        'Neha: Nerd Tutors Nalanda', 'Neha Sen: IGNITE → NEPS', 'Ashish Rai: Nerd Tutors', 'Ravi: IGNITE → NEPS'
    ]);
    assert.deepEqual(now.slice(0, 4).map(r => r.testGroup), ['Nerd Tutors', 'Nerd Tutors Nalanda', 'Both', 'Both']);
    const once = JSON.stringify(now);
    placeResults(now, T, list);
    assert.equal(JSON.stringify(now), once, 'the same after a second time (live updates)');
    // Only the shown name and group change: marks, tests, dates and what was saved are as they were
    assert.deepEqual(JSON.parse(JSON.stringify(now.map(({ storedBatch, storedName, testGroup, _unlisted, _closeName, ...r }) => ({ ...r, studentName: storedName, batch: storedBatch })))), JSON.parse(JSON.stringify(make())));
    assert.equal(collectGroups([], now.map(r => ({ batch: r.batch }))).at(-1), none);

    // No student list: every result is where it was before, under the name it was saved with
    const plain = make();
    placeResults(plain, T, []);
    plain.forEach((r, i) => assert.deepEqual([r.batch, r.studentName, r._unlisted, r._closeName], [now[i].testGroup, make()[i].studentName, '', false]));

    // Missed tests: a Nerd Tutors student who once took a Nalanda test has not missed the other Nalanda tests
    const nal2 = { id: 'nal2', targetGroup: 'Nerd Tutors Nalanda', createdAt: at('2026-11-05') }, osem2 = { id: 'osem2', targetGroup: 'Nerd Tutors OSEM', createdAt: at('2026-11-05') };
    const more = [...now, { studentName: 'Neha', sessionId: 'nal2', batch: 'Nerd Tutors Nalanda' }, { studentName: 'Shivam Roy', sessionId: 'osem2', batch: 'Nerd Tutors' }];
    const missed = expectedTests(more, list);
    assert.deepEqual([missed(nal2, 'ashish rai'), missed(osem2, 'ashish rai')], [false, true]);
    assert.equal(expectedTests(more, [])(nal2, 'ashish rai'), true, 'without a list, as before');
}

console.log('✅ test group rules passed');
