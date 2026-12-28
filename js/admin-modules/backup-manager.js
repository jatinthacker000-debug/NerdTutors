// ============================================
// BACKUP MANAGER ("💾 Backup" tab)
// Saves tests, results and the student list to one file
// on the teacher's computer, checks such a file, puts
// deleted or changed records back, and lists old copies
// of the same test. Only "Put back" writes anything.
// ============================================

import { db } from '../../firebase-config.js';
import {
    collection, doc, getCountFromServer, getDocsFromServer, writeBatch, Timestamp
} from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";
import { showToast, escapeHtml } from './admin-utils.js';
import { BACKUP_COLLECTIONS, COLLECTION_NAMES, makeBackup, readBackup, compareBackups, decodeValue } from '../backup.js?v=1';
import { findCopies, listsText, oldGroups } from '../test-copies.js?v=3';
import { studentRecord } from '../student-list.js?v=2';

const MANY_READS = 20000;      // of the 50,000 free reads a day: ask first above this
const BATCH_RECORDS = 100, BATCH_CHARS = 3000000; // one save stays far below Firestore's 10 MB limit

const project = db.app.options.projectId;
const esc = (v) => escapeHtml(String(v ?? ''));
const num = (n) => Number(n).toLocaleString('en-IN');
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
const when = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const day = (t) => (t ? new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

const state = {
    busy: '',        // what is being done now
    error: '',
    saved: null,     // { fileName, counts, madeAt }: the backup downloaded in this visit
    file: null,      // { name, backup }: a file chosen to check
    compare: null,   // { now, rows }: that file against the database
    lists: null,     // { copies, groups, text, madeAt }
    copied: ''       // the lists as text, shown after they were copied
};
const root = () => document.getElementById('backupRoot');

// ---------- database ----------

/** Everything in the database now, in backup form. Stops when any part cannot be read in full. */
async function takeBackup() {
    const counts = {};
    await Promise.all(BACKUP_COLLECTIONS.map(async name => {
        counts[name] = (await getCountFromServer(collection(db, name))).data().count;
    }));
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (total > MANY_READS && !confirm(`Your database has ${num(total)} records. Reading them uses ${num(total)} of the 50,000 free reads you get each day. Go on?`)) return null;
    const records = {};
    for (const name of BACKUP_COLLECTIONS) {
        const snap = await getDocsFromServer(collection(db, name));
        if (snap.size < counts[name]) throw new Error(`Only ${snap.size} of ${counts[name]} records came for ${COLLECTION_NAMES[name]}. Please try again.`);
        records[name] = Object.fromEntries(snap.docs.map(d => [d.id, d.data()]));
    }
    return makeBackup(records, { project });
}

/** Saves a backup on the teacher's computer. Returns the file name. */
function download(backup, tag = 'backup') {
    const text = JSON.stringify(backup);
    readBackup(text, project); // the text must read back as a complete backup before it is saved
    const d = new Date(backup.madeAt), two = (n) => String(n).padStart(2, '0');
    const fileName = `NerdTutors-${tag}-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.json`;
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return fileName;
}

function makeLists(backup) {
    const data = decodeValue(backup.data, (s, n) => new Timestamp(s, n));
    const list = (name) => Object.entries(data[name] || {}).map(([id, d]) => ({ ...d, id }));
    const tests = list('testSessions'), results = list('testResults');
    const students = Object.entries(data.studentList?.main?.students || {}).map(([key, s]) => ({ key, ...studentRecord(s) }));
    const copies = findCopies(tests, results), groups = oldGroups(tests, results, students);
    state.copied = '';
    return { copies, groups, text: listsText({ copies, groups, sessions: tests, results }), hasStudents: students.length > 0, madeAt: backup.madeAt };
}

/** picks: [{ name, ids }]. Writes the records back exactly as they are in the file. */
async function putBack(backup, picks) {
    const jobs = picks.flatMap(p => p.ids.map(id => ({ name: p.name, id, size: JSON.stringify(backup.data[p.name][id]).length })));
    let done = 0;
    while (done < jobs.length) {
        const batch = writeBatch(db);
        let n = 0, chars = 0;
        while (done + n < jobs.length && n < BATCH_RECORDS && (n === 0 || chars + jobs[done + n].size < BATCH_CHARS)) {
            const j = jobs[done + n];
            batch.set(doc(db, j.name, j.id), decodeValue(backup.data[j.name][j.id], (s, ns) => new Timestamp(s, ns)));
            chars += j.size;
            n += 1;
        }
        try {
            await batch.commit();
        } catch (err) {
            throw new Error(`${done} of ${jobs.length} records were put back, then it stopped: ${err.message}. You can compare and put back again.`);
        }
        done += n;
    }
    return done;
}

// ---------- screen ----------

const countsText = (counts) => BACKUP_COLLECTIONS.filter(n => counts[n] || n === 'testSessions' || n === 'testResults')
    .map(n => `${COLLECTION_NAMES[n]}: <strong>${num(counts[n] || 0)}</strong>`).join(' · ');
/** The student list is one record, so its students are counted instead. */
const countsOf = (b) => ({ ...b.counts, studentList: Object.keys(b.data.studentList?.main?.students || {}).length });

function compareHtml() {
    const { rows } = state.compare;
    const differs = rows.filter(r => r.missing.length || r.changed.length);
    if (!differs.length) return `<p class="bk-ok">✅ Everything in this file is the same on the website now.</p>`;
    const tick = (r, kind, word) => (r[kind].length
        ? `<label class="bk-tick"><input type="checkbox" data-back="${esc(r.name)}" data-kind="${kind}"> ${esc(COLLECTION_NAMES[r.name] || r.name)}: ${num(r[kind].length)} ${word}</label>` : '');
    return `<p class="sl-note">These records are different on the website now. Tick what you want to put back as it is in the file.</p>
        ${differs.map(r => tick(r, 'missing', 'deleted since this backup') + tick(r, 'changed', 'changed since this backup')).join('')}
        <p class="sl-note">Records made after this backup are never touched.</p>
        <button type="button" class="sl-btn sl-danger" data-bk="putback">Put back what I ticked</button>`;
}

function copiesHtml() {
    const { copies, groups, hasStudents, madeAt } = state.lists;
    const family = (f) => `<div class="sl-panel">
        <h3>${esc(f.tests[0].name)} <span class="bk-tag ${f.sure ? 'bk-sure' : ''}">${f.sure ? 'Same test' : 'Please check'}</span></h3>
        <p class="sl-note">${esc([f.class, f.subject].filter(Boolean).join(' · '))}</p>
        <div class="bk-scroll"><table class="sl-table"><thead><tr><th>Test</th><th>Group</th><th>Date</th><th>Marks</th><th>Set</th><th>Results</th><th>Questions</th><th>Marking scheme</th></tr></thead><tbody>
        ${f.tests.map((t, i) => `<tr><td>${esc(t.name)}</td><td>${esc(t.groups.join(', ') || 'Both')}</td><td>${esc(day(t.date))}</td><td>${num(t.maxMarks)}</td><td>${esc(t.set || 'Standard')}</td>
            <td>${num(t.results)}</td><td>${i ? `${t.questions}% same` : '–'}</td><td>${i ? `${t.scheme}% same` : '–'}</td></tr>`).join('')}
        </tbody></table></div>
        ${f.repeated.length ? `<p class="sl-bad">${plural(f.repeated.length, 'student')} with a result in more than one copy: ${esc(f.repeated.join(', '))}</p>` : ''}
    </div>`;
    const group = (g) => `<tr><td><strong>${esc(g.name === 'Both' ? 'Both / no group' : g.name)}</strong></td><td>${num(g.results)}</td><td>${num(g.students)}</td>
        <td>${g.now.map(n => `<details><summary>${esc(n.label)}: ${num(n.names.length)}</summary>${esc(n.names.join(', '))}</details>`).join('') || '–'}</td>
        <td>${g.unknown.length ? `<details><summary>${num(g.unknown.length)}</summary>${esc(g.unknown.join(', '))}</details>` : '–'}</td></tr>`;
    return `<div class="sl-panel"><h3>3. Old copies of the same test</h3>
            <p class="sl-note">From the backup of ${esc(when(madeAt))}. This is only a list. Nothing is joined or changed.</p>
            <p class="sl-note">${copies.length ? `${plural(copies.length, 'test')} found with more than one copy.` : 'No copies of the same test were found.'}</p>
            <button type="button" class="sl-btn sl-main" data-bk="copy">📋 Copy both lists</button>
            <p class="sl-note">Copies parts 3 and 4 and your test names as text. Student names are not in it.</p>
            ${state.copied ? `<textarea class="bk-text" id="bkText" readonly rows="8" aria-label="Both lists as text">${esc(state.copied)}</textarea>` : ''}</div>
        ${copies.map(family).join('')}
        <div class="sl-panel"><h3>4. Old groups and where those students are now</h3>
            <p class="sl-note">${hasStudents ? 'Old results have only the old group name. This shows where the same students are in your student list today.' : 'This backup has no student list, so today\'s groups are not known.'}</p>
            <div class="bk-scroll"><table class="sl-table"><thead><tr><th>Old group</th><th>Results</th><th>Students</th><th>Their group now</th><th>Not found in the list, or not sure</th></tr></thead>
            <tbody>${groups.map(group).join('') || '<tr><td colspan="5">No old results.</td></tr>'}</tbody></table></div></div>`;
}

function render() {
    const box = root();
    if (!box) return;
    const off = state.busy ? 'disabled' : '';
    const f = state.file;
    box.innerHTML = `
        ${state.busy ? `<p class="sl-note" role="status">⏳ ${esc(state.busy)}</p>` : ''}
        ${state.error ? `<p class="sl-bad" role="alert">${esc(state.error)}</p>` : ''}
        <div class="sl-panel"><h3>1. Download a backup</h3>
            <p class="sl-note">One file with all your tests, results and the student list. Passwords and gate keys are not in it. The answer sheet photos are not in it.</p>
            <button type="button" class="sl-btn sl-main" data-bk="download" ${off}>💾 Download backup</button>
            ${state.saved ? `<p class="bk-ok">✅ Backup made: ${esc(state.saved.fileName)}</p><p class="sl-note">${countsText(state.saved.counts)}</p>
                <p class="sl-note">It is in your Downloads folder. It has student names and marks, so keep it private.</p>` : ''}
        </div>
        <div class="sl-panel"><h3>2. Check a backup file</h3>
            <p class="sl-note">Choose the file from your computer to be sure it is complete.</p>
            <label class="sl-btn">📂 Choose backup file<input type="file" id="bkFile" accept=".json,application/json" ${off} class="bk-file"></label>
            ${f ? `<p class="bk-ok">✅ ${esc(f.name)} is complete. Made on ${esc(when(f.backup.madeAt))}.</p><p class="sl-note">${countsText(countsOf(f.backup))}</p>
                ${state.compare ? compareHtml() : `<button type="button" class="sl-btn" data-bk="compare" ${off}>Compare with the website now</button>`}` : ''}
        </div>
        ${state.lists ? copiesHtml() : ''}`;
}

/** Runs one job at a time and always leaves the screen usable. */
async function run(busy, job) {
    if (state.busy) return;
    Object.assign(state, { busy, error: '' });
    render();
    try {
        await job();
    } catch (err) {
        console.error('Backup:', err);
        state.error = err.code === 'permission-denied' ? 'The database refused. Please log in again with a teacher account.'
            : err.code === 'unavailable' ? 'No internet connection. Please try again.' : err.message;
    }
    state.busy = '';
    render();
}

const actions = {
    download: () => run('Reading your database…', async () => {
        const backup = await takeBackup();
        if (!backup) return;
        state.saved = { fileName: download(backup), counts: countsOf(backup) };
        state.lists = makeLists(backup);
    }),
    copy: async () => {
        state.copied = state.lists.text;
        render();
        const box = document.getElementById('bkText');
        box.focus({ preventScroll: true });
        box.select();
        const done = await navigator.clipboard.writeText(state.copied).then(() => true, () => document.execCommand('copy'));
        showToast(done ? 'Both lists are copied. Now paste them in the chat.' : 'Please copy the text in the box yourself.', done ? 'success' : 'error');
    },
    compare: () => run('Comparing with the website…', async () => {
        const now = await takeBackup();
        if (now) state.compare = { now, rows: compareBackups(state.file.backup, now) };
    }),
    putback: () => {
        const picks = [...root().querySelectorAll('[data-back]:checked')].map(c => ({ name: c.dataset.back, kind: c.dataset.kind }))
            .map(p => ({ ...p, ids: state.compare.rows.find(r => r.name === p.name)[p.kind] }));
        const n = picks.reduce((a, p) => a + p.ids.length, 0);
        if (!n) { showToast('Tick what you want to put back.', 'error'); return; }
        const list = picks.map(p => `• ${COLLECTION_NAMES[p.name] || p.name}: ${p.ids.length} ${p.kind === 'missing' ? 'deleted' : 'changed'}`).join('\n');
        if (!confirm(`Put back ${plural(n, 'record')} as they were on ${when(state.file.backup.madeAt)}?\n\n${list}\n\nChanges made to them after that are replaced. A backup of how things are now is downloaded first.`)) return;
        run('Putting records back…', async () => {
            download(state.compare.now, 'before-put-back');
            state.compare = null; // out of date from the first saved record on
            const done = await putBack(state.file.backup, picks);
            showToast(`${plural(done, 'record')} put back.`, 'success');
        });
    }
};

/** Called each time the tab is opened. Reads nothing from the database. */
export function openBackup() {
    const box = root();
    if (!box) return;
    if (!box.dataset.ready) {
        box.dataset.ready = '1';
        box.addEventListener('click', e => actions[e.target.closest('[data-bk]')?.dataset.bk]?.());
        box.addEventListener('change', e => {
            const file = e.target.id === 'bkFile' && e.target.files[0];
            if (!file) return;
            run('Checking the file…', async () => {
                Object.assign(state, { file: null, compare: null });
                const backup = readBackup(await file.text(), project);
                state.file = { name: file.name, backup };
                state.lists = makeLists(backup);
            });
        });
    }
    render();
}
