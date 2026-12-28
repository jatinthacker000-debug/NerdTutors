/**
 * Backup file of the database: turning saved records into a file and back without losing
 * anything, checking a file, and finding what differs from the database.
 * No Firebase and no page code here, so everything is tested by tests/backup.mjs.
 */

export const BACKUP_COLLECTIONS = ['testSessions', 'testResults', 'studentList', 'questions', 'questionBatches'];
export const COLLECTION_NAMES = {
    testSessions: 'Tests', testResults: 'Results', studentList: 'Student list', questions: 'Quiz questions', questionBatches: 'Quiz question sets'
};
const APP = 'NerdTutors', FORMAT = 1;
const TIME = '$time', NUMBER = '$number';

/** A saved record as plain JSON. Dates keep their exact value; an unknown kind of value stops the backup. */
export function encodeValue(v) {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) && !Object.is(v, -0) ? v : { [NUMBER]: Object.is(v, -0) ? '-0' : String(v) };
    if (Array.isArray(v)) return v.map(encodeValue);
    if (typeof v === 'object') {
        if (typeof v.toDate === 'function' && typeof v.seconds === 'number') return { [TIME]: [v.seconds, v.nanoseconds || 0] };
        const proto = Object.getPrototypeOf(v);
        if (proto === Object.prototype || proto === null) {
            if (TIME in v || NUMBER in v) throw new Error('A record uses a field name reserved for backups.');
            return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encodeValue(x)]));
        }
    }
    throw new Error(`A record holds a kind of value this backup does not know (${v?.constructor?.name || typeof v}).`);
}

/** The opposite of encodeValue. makeTime(seconds, nanoseconds) builds a database date. */
export function decodeValue(v, makeTime) {
    if (Array.isArray(v)) return v.map(x => decodeValue(x, makeTime));
    if (v && typeof v === 'object') {
        if (Array.isArray(v[TIME])) return makeTime(v[TIME][0], v[TIME][1]);
        if (typeof v[NUMBER] === 'string') return Number(v[NUMBER]);
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodeValue(x, makeTime)]));
    }
    return v;
}

/** records = { collection: { id: saved record } } */
export function makeBackup(records, { project, madeAt = new Date() }) {
    const data = {}, counts = {};
    Object.entries(records).forEach(([name, docs]) => {
        data[name] = Object.fromEntries(Object.entries(docs).map(([id, d]) => {
            try { return [id, encodeValue(d)]; } catch (err) { throw new Error(`${COLLECTION_NAMES[name] || name}, record ${id}: ${err.message}`); }
        }));
        counts[name] = Object.keys(docs).length;
    });
    return { app: APP, format: FORMAT, project, madeAt: madeAt.toISOString(), counts, data };
}

/** Reads a backup file's text. Throws a plain message when the file is cut off, changed or not ours. */
export function readBackup(text, project) {
    let b;
    try { b = JSON.parse(text); } catch (_) { throw new Error('This file is not complete, or it is not a backup file.'); }
    if (b?.app !== APP || !b.data || !b.counts) throw new Error('This is not a Nerd Tutors backup file.');
    if (b.format !== FORMAT) throw new Error('This backup was made by a different version of the website.');
    if (project && b.project !== project) throw new Error('This backup belongs to a different database.');
    const names = new Set([...Object.keys(b.counts), ...Object.keys(b.data)]);
    names.forEach(name => {
        const n = Object.keys(b.data[name] || {}).length;
        if (n !== b.counts[name]) throw new Error(`This file is damaged: ${COLLECTION_NAMES[name] || name} should have ${b.counts[name]} records but has ${n}.`);
    });
    return b;
}

/** Same text for the same record, whatever order its fields come in. */
export function recordText(v) {
    if (Array.isArray(v)) return `[${v.map(recordText).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${recordText(v[k])}`).join(',')}}`;
    return JSON.stringify(v);
}

/**
 * What differs between a backup and the database now, both in backup form:
 * [{ name, saved, same, missing: [ids deleted since], changed: [ids], added: [ids made since] }]
 */
export function compareBackups(saved, now) {
    return Object.keys(saved.data).map(name => {
        const old = saved.data[name], cur = now.data[name] || {};
        const missing = [], changed = [];
        let same = 0;
        Object.keys(old).forEach(id => {
            if (!(id in cur)) missing.push(id);
            else if (recordText(old[id]) !== recordText(cur[id])) changed.push(id);
            else same += 1;
        });
        return { name, saved: Object.keys(old).length, same, missing, changed, added: Object.keys(cur).filter(id => !(id in old)) };
    });
}
