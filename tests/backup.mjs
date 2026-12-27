// Backup file: nothing lost, damaged files refused, differences found.
// Run: node tests/backup.mjs
import assert from 'node:assert/strict';
import { encodeValue, decodeValue, makeBackup, readBackup, compareBackups, recordText } from '../js/backup.js';

class Time { constructor(s, n) { this.seconds = s; this.nanoseconds = n; } toDate() { return new Date(this.seconds * 1000); } }
const time = (s, n) => new Time(s, n);
const record = { name: 'टेस्ट "1"\n', score: 7.5, none: null, yes: true, list: [1, [], { a: time(1, 2) }], createdAt: time(1798000000, 123456789), empty: {}, odd: NaN };
const through = decodeValue(JSON.parse(JSON.stringify(encodeValue(record))), time);
assert.deepEqual(through, record);
assert.ok(through.createdAt instanceof Time && through.list[2].a.nanoseconds === 2);
assert.throws(() => encodeValue({ x: new Map() }), /does not know/);
assert.throws(() => encodeValue({ x: undefined }), /does not know/);
assert.throws(() => encodeValue({ $time: [1, 2] }), /reserved/);

const db = { testSessions: { t1: { name: 'A' } }, testResults: { r1: { score: 1 }, r2: { score: 2 }, r3: { b: 1, a: { d: 1, c: 2 } } }, studentList: {} };
const file = JSON.stringify(makeBackup(db, { project: 'p', madeAt: new Date('2026-12-28T00:00:00Z') }));
const b = readBackup(file, 'p');
assert.deepEqual([b.counts, b.madeAt], [{ testSessions: 1, testResults: 3, studentList: 0 }, '2026-12-28T00:00:00.000Z']);
assert.throws(() => readBackup(file.slice(0, -5), 'p'), /not complete/);
assert.throws(() => readBackup('{"a":1}', 'p'), /not a Nerd Tutors backup/);
assert.throws(() => readBackup('null', 'p'), /not a Nerd Tutors backup/);
assert.throws(() => readBackup(file, 'other'), /different database/);
const cut = JSON.parse(file); delete cut.data.testResults.r2;
assert.throws(() => readBackup(JSON.stringify(cut), 'p'), /Results should have 3 records but has 2/);
const gone = JSON.parse(file); delete gone.data.testResults;
assert.throws(() => readBackup(JSON.stringify(gone), 'p'), /damaged/);
assert.throws(() => makeBackup({ testResults: { bad: { x: new Set() } } }, { project: 'p' }), /Results, record bad/);

// Deleted, changed and new records; the order of fields is not a change
const now = makeBackup({ testSessions: {}, testResults: { r1: { score: 9 }, r3: { a: { c: 2, d: 1 }, b: 1 }, r4: {} }, studentList: {} }, { project: 'p' });
const [tests, results] = compareBackups(b, now);
assert.deepEqual([tests.missing, results.missing, results.changed, results.added, results.same], [['t1'], ['r2'], ['r1'], ['r4'], 1]);
assert.notEqual(recordText({ a: 1 }), recordText({ a: '1' }));

console.log('✅ backup tests passed');
