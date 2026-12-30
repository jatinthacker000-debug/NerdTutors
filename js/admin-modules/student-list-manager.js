// ============================================
// STUDENT LIST MANAGER ("👥 Students" tab)
// Import students from Excel, and change their name, group,
// class, Student ID and status in one table of boxes.
// The whole list is one Firestore document (1 read).
// Nothing here reads or changes tests or results.
// ============================================

import { ADMIN_EMAILS } from '../../firebase-config.js';
import { setDoc, deleteField, serverTimestamp } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";
import { showToast, escapeHtml } from './admin-utils.js';
import {
    STUDENT_CLASSES, readStudentRows, planImport, newStudentKey, studentRecord, movedStudent,
    groupTree, groupKey, groupLabel, sameSpelling, sameNameStudent
} from '../student-list.js?v=3';
import { readStudents, studentListRef } from '../student-store.js?v=3';

const NEW_GROUP = '__new__';
const esc = (v) => escapeHtml(String(v ?? ''));
const plural = (n, word = 'student') => `${n} ${word}${n === 1 ? '' : 's'}`;

const state = {
    loaded: false,
    blocked: false,          // Firestore rules do not allow the student list yet
    students: [],            // [{ key, name, id, institute, subGroup, class, status, history }]
    picked: new Set(),       // keys ticked in the table
    filter: { text: '', institute: '', group: '', class: '', status: '' },
    import: null,            // { fileName, rows: [{ ...student, on }], known, skipped, unused }
    adding: false,           // the "Add a student" form is open
    drafts: new Map(),       // key -> changed but not saved { name, id, institute, subGroup, class, status, forget }
    follow: true             // when a group changes: older results go to the new group too
};

const root = () => document.getElementById('studentListRoot');

// ---------- database ----------

async function loadStudents() {
    const box = root();
    if (!box) return;
    if (!state.loaded) box.innerHTML = '<p class="sl-note">Loading the student list…</p>';
    try {
        state.students = await readStudents();
        const keys = new Set(state.students.map(s => s.key));
        state.picked = new Set([...state.picked].filter(k => keys.has(k)));
        [...state.drafts.keys()].forEach(k => { if (!keys.has(k)) state.drafts.delete(k); });
        state.loaded = true;
        state.blocked = false;
    } catch (err) {
        if (err.code !== 'permission-denied') {
            box.innerHTML = `<p class="sl-note sl-bad">The student list could not be loaded: ${esc(err.message)}</p><button type="button" class="sl-btn" data-sl="reload">Try again</button>`;
            return;
        }
        state.blocked = true;
    }
    render();
}

/** Saves only the students given ({ key: record, or null to remove }), then reloads the list. */
async function saveStudents(changes, message) {
    const students = Object.fromEntries(Object.entries(changes).map(([key, s]) => [key, s ? studentRecord(s) : deleteField()]));
    try {
        await setDoc(studentListRef(), { students, updatedAt: serverTimestamp() }, { merge: true });
    } catch (err) {
        if (err.code === 'permission-denied') { state.blocked = true; render(); }
        showToast('Not saved: ' + err.message, 'error');
        return false;
    }
    showToast(message, 'success');
    await loadStudents();
    return true;
}

function ruleText() {
    return `match /studentList/{docId} {
  allow read, write: if request.auth != null
    && request.auth.token.email_verified == true
    && request.auth.token.email in [${ADMIN_EMAILS.map(e => `'${e}'`).join(', ')}];
}`;
}

// ---------- page ----------

function render() {
    const box = root();
    if (!box) return;
    if (state.blocked) { box.innerHTML = blockedHtml(); return; }
    box.innerHTML = state.import ? importHtml() : `${toolbarHtml()}${state.adding ? formHtml() : ''}${state.students.length ? `${sameNamesHtml()}${filtersHtml()}<div id="slTable">${tableHtml()}</div><div id="slSaveBar" class="sl-savebar" hidden></div>` : emptyHtml()}`;
    syncTicks();
    showSaveBar();
}

function blockedHtml() {
    return `<div class="sl-panel sl-warn">
        <h3>One step needed: allow the student list in Firebase</h3>
        <ol>
            <li>Open <b>Firebase Console → Firestore → Rules</b>.</li>
            <li>Find the line <code>match /databases/{database}/documents {</code> and paste the text below on a new line under it. Do not change anything else.</li>
            <li>Click <b>Publish</b>, wait one minute, then click <b>Check again</b>.</li>
        </ol>
        <pre id="slRule">${esc(ruleText())}</pre>
        <button type="button" class="sl-btn sl-main" data-sl="copy-rule">Copy the text</button>
        <button type="button" class="sl-btn" data-sl="reload">Check again</button>
        <p class="sl-note">Only the admin accounts can see the list. The rest of the website keeps working without this.</p>
    </div>`;
}

function toolbarHtml() {
    return `<div class="sl-bar">
        <label class="sl-btn sl-main">Import from Excel<input type="file" id="slFile" accept=".xlsx,.xls,.csv" hidden></label>
        <button type="button" class="sl-btn" data-sl="add">Add one student</button>
        <button type="button" class="sl-btn" data-sl="reload">Refresh</button>
    </div>`;
}

function emptyHtml() {
    return `<div class="sl-panel"><h3>No students yet</h3>
        <p class="sl-note">Import an Excel file with the columns <b>Student Name</b> and <b>Institute</b>. These are used too when the file has them: <b>Sub-group</b> (or Group), <b>Class</b>, <b>Student ID</b> and <b>Status</b>. You check the list before anything is saved. Passwords are never saved.</p></div>`;
}

/** Students who share a name: their results would mix, because analysis goes by name. */
function sameNamesHtml() {
    const twins = state.students.filter(s => s.status === 'active' && sameNameStudent(state.students.filter(o => o.status === 'active'), s.name, s.key));
    return twins.length ? `<div class="sl-bulk"><div><b>Same name:</b> ${twins.map(s => `${esc(s.name)} (${esc(groupLabel(s))})`).join(', ')}. <span class="sl-note">Add a surname or initial to each, so their results do not mix.</span></div></div>` : '';
}

function filtersHtml() {
    const f = state.filter;
    const opt = (v, label, now) => `<option value="${esc(v)}"${v === now ? ' selected' : ''}>${esc(label)}</option>`;
    return `<div class="sl-bar">
        <input type="search" id="slSearch" placeholder="Search name or Student ID" aria-label="Search students" value="${esc(f.text)}">
        <select id="slGroup" aria-label="Group">${opt('', `All groups (${state.students.length})`, f.group || f.institute)}${groupTree(state.students).map(i => {
            const subs = i.subs.map(s => opt(`g:${groupKey({ institute: i.name, subGroup: s.name })}`, `${groupLabel({ institute: i.name, subGroup: s.name })} (${s.count})`, f.group && `g:${f.group}`)).join('');
            return i.subs.length === 1 ? subs : `<optgroup label="${esc(i.name)}">${opt(`i:${i.name}`, `All of ${i.name} (${i.count})`, f.group ? '' : `i:${f.institute}`)}${subs}</optgroup>`;
        }).join('')}</select>
        <select id="slClass" aria-label="Class">${opt('', 'All classes', f.class)}${STUDENT_CLASSES.map(c => opt(c, c, f.class)).join('')}${opt('none', 'Class not set', f.class)}</select>
        <select id="slStatus" aria-label="Status">${opt('', 'Active and suspended', f.status)}${opt('active', 'Active', f.status)}${opt('suspended', 'Suspended', f.status)}</select>
        ${f.institute || f.group || f.text || f.class || f.status ? '<button type="button" class="sl-btn" data-sl="clear">Show all</button>' : ''}
    </div>`;
}

function visibleStudents() {
    const f = state.filter, text = f.text.trim().toLowerCase();
    return state.students.filter(s =>
        (!f.institute || s.institute.toLowerCase() === f.institute.toLowerCase()) &&
        (!f.group || groupKey(s) === f.group) &&
        (!f.class || (f.class === 'none' ? !s.class : s.class === f.class)) &&
        (!f.status || s.status === f.status) &&
        (!text || s.name.toLowerCase().includes(text) || s.id.toLowerCase().includes(text)));
}

function groupOptions(first) {
    return `<option value="">${first}</option>${groupTree(state.students).map(i => `<optgroup label="${esc(i.name)}">${i.subs.map(s =>
        `<option value="${esc(JSON.stringify({ institute: i.name, subGroup: s.name }))}">${esc(groupLabel({ institute: i.name, subGroup: s.name }))}</option>`).join('')}</optgroup>`).join('')}
        <option value="${NEW_GROUP}">A new group…</option>`;
}

function tableHtml() {
    const rows = visibleStudents();
    const n = [...state.picked].length;
    const bulk = n ? `<div class="sl-bulk">
            <b>${plural(n)} ticked</b>
            <select id="slMoveTo" aria-label="Move to group">${groupOptions('Move to group…')}</select>
            <select id="slSetClass" aria-label="Set class"><option value="">Set class…</option>${STUDENT_CLASSES.map(c => `<option>${c}</option>`).join('')}</select>
            <button type="button" class="sl-btn" data-sl="suspend">Suspend</button>
            <button type="button" class="sl-btn" data-sl="activate">Make active</button>
            <button type="button" class="sl-btn sl-danger" data-sl="remove">Remove from list</button>
            <button type="button" class="sl-btn" data-sl="untick">Untick all</button>
        </div>
        <div id="slNewGroup" class="sl-bulk" hidden>
            <input type="text" id="slNewInstitute" list="slInstitutes" maxlength="60" placeholder="Institute" aria-label="New group's institute">
            <input type="text" id="slNewSub" maxlength="60" placeholder="Sub-group (optional)" aria-label="New group's sub-group">
            <button type="button" class="sl-btn sl-main" data-sl="move-new">Move here</button>${institutesList()}
        </div>` : '';
    const opt = (v, label) => `<option value="${v}"${v === (state.follow ? 'follow' : 'stay') ? ' selected' : ''}>${label}</option>`;
    return `${bulk}<p class="sl-note sl-follow">Showing ${rows.length} of ${plural(state.students.length)}. <label>When I change a group, old results <select id="slFollow">${opt('follow', 'also go to the new group')}${opt('stay', 'stay in the old group')}</select></label></p>
        <div class="sl-scroll"><table class="sl-table sl-boxes"><thead><tr>
            <th><input type="checkbox" id="slAll" aria-label="Tick every student shown"></th><th>Name</th><th>Institute</th><th>Sub-group</th><th>Class</th><th>Student ID</th><th>Status</th><th></th>
        </tr></thead><tbody>${rows.map(rowHtml).join('') || '<tr><td colspan="8" class="sl-note">No student matches.</td></tr>'}</tbody></table></div>`;
}

// ---------- one row of boxes ----------

const FIELDS = ['name', 'id', 'institute', 'subGroup', 'class', 'status'];
const studentOf = (key) => state.students.find(s => s.key === key);
/** The student as the boxes show it: saved values with the unsaved changes on top. */
const shown = (s) => ({ ...s, ...state.drafts.get(s.key) });
const tidy = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const withDrafts = () => [...state.students, ...[...state.drafts.values()].filter(d => d.institute && d.subGroup)];
const allGroups = () => groupTree(withDrafts());
const subGroupsOf = (institute) => allGroups().find(i => i.name.toLowerCase() === institute.toLowerCase())?.subs.map(x => x.name) || [];
const dateText = (t) => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

function rowHtml(s) {
    const d = shown(s), changed = state.drafts.has(s.key);
    const opts = (list, now) => list.map(([v, text]) => `<option value="${esc(v)}"${v === now ? ' selected' : ''}>${esc(text)}</option>`).join('');
    const same = (list) => list.map(v => [v, v]);
    const box = (f, title, html) => `<td data-title="${title}">${html.replace('>', ` data-f="${f}" aria-label="${title} of ${esc(s.name)}">`)}</td>`;
    const past = d.forget ? [] : s.history;
    return `<tr data-k="${esc(s.key)}" class="${changed ? 'changed' : ''}${d.status === 'suspended' ? ' off' : ''}">
        <td><input type="checkbox" class="sl-tick" data-k="${esc(s.key)}" aria-label="Tick ${esc(s.name)}"${state.picked.has(s.key) ? ' checked' : ''}></td>
        ${box('name', 'Name', `<input type="text" maxlength="80" value="${esc(d.name)}">`)}
        ${box('institute', 'Institute', `<select>${opts([...same(allGroups().map(i => i.name)), [NEW_GROUP, '➕ New institute…']], d.institute)}</select>`)}
        ${box('subGroup', 'Sub-group', `<select${d.subGroup ? '' : ' class="sl-need"'}>${opts([...(d.subGroup ? [] : [['', 'Choose…']]), ...same(subGroupsOf(d.institute)), [NEW_GROUP, '➕ New sub-group…']], d.subGroup)}</select>`)}
        ${box('class', 'Class', `<select${d.class ? '' : ' class="sl-need"'}>${opts([['', 'Not set'], ...same(STUDENT_CLASSES)], d.class)}</select>`)}
        ${box('id', 'Student ID', `<input type="text" maxlength="30" value="${esc(d.id)}">`)}
        ${box('status', 'Status', `<select>${opts([['active', 'Active'], ['suspended', 'Suspended']], d.status)}</select>`)}
        <td class="sl-row-do"><button type="button" class="sl-btn sl-main" data-sl="save-row" data-v="${esc(s.key)}" aria-label="Save ${esc(s.name)}"${changed ? '' : ' disabled'}>Save</button>
            <button type="button" class="sl-btn sl-danger" data-sl="remove-row" data-v="${esc(s.key)}" aria-label="Remove ${esc(s.name)} from the list" title="Remove from the list">🗑</button></td>
    </tr>${past.length ? `<tr class="sl-past" data-past="${esc(s.key)}"><td></td><td colspan="7">${esc(s.name)}: results until ${past.map(h => `${dateText(h.until)} are in ${esc(groupLabel(h))}`).join(', until ')}. <button type="button" data-sl="forget" data-v="${esc(s.key)}">Show all in ${esc(groupLabel(s))}</button></td></tr>` : ''}`;
}

function redrawRow(key, focusField = '') {
    const tr = root().querySelector(`tr[data-k="${CSS.escape(key)}"]`), s = studentOf(key);
    if (!tr || !s) return;
    root().querySelector(`tr[data-past="${CSS.escape(key)}"]`)?.remove();
    tr.outerHTML = rowHtml(s);
    if (focusField) root().querySelector(`tr[data-k="${CSS.escape(key)}"] [data-f="${focusField}"]`)?.focus();
}

function setDraft(key, draft) {
    const s = studentOf(key);
    const changed = draft.forget || FIELDS.some(f => tidy(draft[f]) !== tidy(s[f]));
    if (changed) state.drafts.set(key, Object.fromEntries([...FIELDS, 'forget'].map(f => [f, draft[f]]))); else state.drafts.delete(key);
    const tr = root().querySelector(`tr[data-k="${CSS.escape(key)}"]`);
    tr?.classList.toggle('changed', changed);
    const save = tr?.querySelector('[data-sl=save-row]');
    if (save) save.disabled = !changed;
    showSaveBar();
}

/** A box of a row was changed. */
function editBox(t) {
    const key = t.closest('tr').dataset.k, field = t.dataset.f, d = shown(studentOf(key));
    let v = t.value;
    const isNew = v === NEW_GROUP;
    if (isNew) {
        v = tidy(prompt(field === 'institute' ? 'Name of the new institute:' : `Name of the new sub-group in ${d.institute}:`)).slice(0, 60);
        if (!v) { redrawRow(key, field); return; }
        const known = sameSpelling(withDrafts(), field === 'institute' ? { institute: v } : { institute: d.institute, subGroup: v });
        v = field === 'institute' ? known.institute : known.subGroup;
    }
    d[field] = v;
    if (field === 'institute') {
        // Keep the sub-group when the new institute has one of the same name; else choose, unless there is only one
        const subs = subGroupsOf(v), kept = subs.find(x => x.toLowerCase() === d.subGroup.toLowerCase());
        d.subGroup = kept || (subs.length > 1 ? '' : subs[0] || v);
    }
    setDraft(key, d);
    if (field === 'institute' || isNew || (t.tagName === 'SELECT' && t.classList.contains('sl-need'))) redrawRow(key, field === 'institute' ? 'subGroup' : field);
    if (field === 'status') t.closest('tr')?.classList.toggle('off', v === 'suspended');
}

function showSaveBar() {
    const bar = document.getElementById('slSaveBar');
    if (!bar) return;
    const n = state.drafts.size;
    bar.hidden = !n;
    bar.innerHTML = n ? `<b>${plural(n)} changed, not saved yet</b><button type="button" class="sl-btn sl-main" data-sl="save-all">Save all changes</button><button type="button" class="sl-btn" data-sl="undo">Undo</button>` : '';
}

/** Checks and saves the changed rows given. Other unsaved rows stay as they are on the screen. */
async function saveRows(keys) {
    const drafts = new Map(keys.map(k => [k, state.drafts.get(k)]));
    const after = state.students.map(s => (drafts.has(s.key) ? { ...s, ...drafts.get(s.key) } : s));
    const twins = [];
    for (const [key, d] of drafts) {
        const name = tidy(d.name), id = tidy(d.id).toLowerCase(), old = studentOf(key);
        const stop = !name ? `Type a name for ${old.name}.` : !d.subGroup ? `Choose a sub-group for ${name}.`
            : id && after.some(s => s.key !== key && tidy(s.id).toLowerCase() === id) ? `Student ID ${tidy(d.id)} is used by two students.` : '';
        if (stop) { showToast(stop, 'error'); redrawRow(key, !name ? 'name' : !d.subGroup ? 'subGroup' : 'id'); return; }
        const twin = name.toLowerCase() !== tidy(old.name).toLowerCase() && sameNameStudent(after, name, key);
        if (twin) twins.push(`${name} (${groupLabel(d)}) and ${tidy(twin.name)} (${groupLabel(twin)})`);
    }
    if (twins.length && !confirm(`Same name:\n${twins.join('\n')}\n\nTheir results would mix in the analysis. Press Cancel and add a surname or initial, or press OK to save anyway.`)) return;
    const changes = {};
    drafts.forEach((d, key) => {
        const s = { ...studentOf(key), name: d.name, id: d.id, class: d.class, status: d.status };
        changes[key] = movedStudent(d.forget ? { ...s, history: [] } : s, sameSpelling(state.students.filter(x => x.key !== key), d), { follow: state.follow });
    });
    keys.forEach(k => state.drafts.delete(k));
    if (!await saveStudents(changes, keys.length === 1 ? `${tidy(drafts.get(keys[0]).name)} saved.` : `${plural(keys.length)} saved.`)) {
        drafts.forEach((d, k) => state.drafts.set(k, d)); // nothing was saved: the changes stay on the screen
        if (!state.blocked) render();
    }
}

const institutesList = () => `<datalist id="slInstitutes">${groupTree(state.students).map(i => `<option value="${esc(i.name)}">`).join('')}</datalist>`;

function formHtml() {
    return `<form id="slForm" class="sl-panel">
        <h3>Add a student</h3>
        <div class="sl-fields">
            <label>Name *<input name="name" required maxlength="80"></label>
            <label>Institute *<input name="institute" required maxlength="60" list="slInstitutes"></label>
            <label>Sub-group<input name="subGroup" maxlength="60" list="slSubs"></label>
            <label>Class<select name="class"><option value="">Not set</option>${STUDENT_CLASSES.map(c => `<option>${c}</option>`).join('')}</select></label>
            <label>Student ID<input name="id" maxlength="30"></label>
        </div>
        ${institutesList()}<datalist id="slSubs">${[...new Set(state.students.map(x => x.subGroup))].map(x => `<option value="${esc(x)}">`).join('')}</datalist>
        <button type="submit" class="sl-btn sl-main">Save</button>
        <button type="button" class="sl-btn" data-sl="close-form">Cancel</button>
    </form>`;
}

// ---------- import ----------

function importHtml() {
    const im = state.import;
    const on = im.rows.filter(r => r.on);
    const blocks = groupTree(im.rows).map(i => {
        const mine = im.rows.filter(r => r.institute.toLowerCase() === i.name.toLowerCase());
        const ticked = mine.filter(r => r.on).length;
        const classes = new Set(mine.map(r => r.class));
        const now = classes.size === 1 ? [...classes][0] : '';
        return `<details class="sl-panel" data-inst="${esc(i.name)}"${im.open.has(i.name) ? ' open' : ''}>
            <summary>
                <input type="checkbox" class="sl-inst" data-v="${esc(i.name)}" aria-label="Add ${esc(i.name)}"${ticked === mine.length ? ' checked' : ''}${ticked && ticked < mine.length ? ' data-some="1"' : ''}>
                <b>${esc(i.name)}</b> <span class="sl-note">${ticked} of ${plural(mine.length)} · ${i.subs.map(s => `${esc(s.name)} ${s.count}`).join(' · ')}</span>
                <select class="sl-inst-class" data-v="${esc(i.name)}" aria-label="Class of ${esc(i.name)}"><option value="">${classes.size > 1 ? 'Mixed classes' : 'Class not set'}</option>${STUDENT_CLASSES.map(c => `<option${c === now ? ' selected' : ''}>${c}</option>`).join('')}</select>
            </summary>
            <div class="sl-names">${mine.map(r => `<label><input type="checkbox" class="sl-row" data-v="${r.row}"${r.on ? ' checked' : ''}> ${esc(r.name)} <span class="sl-note">${esc([r.subGroup, r.id, r.status === 'suspended' ? 'suspended' : ''].filter(Boolean).join(' · '))}</span></label>`).join('')}</div>
        </details>`;
    }).join('');
    const notSet = on.filter(r => !r.class).length;
    return `<div class="sl-panel">
            <h3>Check before saving: ${esc(im.fileName)}</h3>
            <p class="sl-note">Untick an institute, or open it and untick single students, to leave them out. Nothing is saved yet.</p>
            ${im.known.length ? `<p class="sl-note">${plural(im.known.length)} already in your list will stay as they are.</p>` : ''}
            ${im.skipped.length ? `<p class="sl-note">Left out: ${im.skipped.map(s => `${esc(s.name || `row ${s.row}`)} (${esc(s.reason)})`).join(', ')}.</p>` : ''}
            ${im.unused.length ? `<p class="sl-note">Columns not used and not saved: ${im.unused.map(esc).join(', ')}.</p>` : ''}
            <div class="sl-bar">
                <button type="button" class="sl-btn sl-main" data-sl="save-import"${on.length ? '' : ' disabled'}>Add ${plural(on.length)}</button>
                <button type="button" class="sl-btn" data-sl="cancel-import">Cancel</button>
                ${notSet ? `<span class="sl-missing">${plural(notSet)} without a class. You can set it now or later.</span>` : ''}
            </div>
        </div>${blocks}`;
}

async function openImport(file) {
    try {
        if (!window.XLSX) throw new Error('the Excel reader did not load. Refresh the page and try again.');
        const book = window.XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
        const sheets = book.SheetNames.map(n => readStudentRows(window.XLSX.utils.sheet_to_json(book.Sheets[n], { header: 1, defval: '', raw: false, blankrows: true })));
        const got = sheets.find(s => s.students.length) || sheets[0];
        if (!got || got.error) throw new Error(got?.error || 'the file is empty.');
        const { fresh, known } = planImport(state.students, got.students);
        if (!fresh.length) {
            showToast(known.length ? 'Every student in this file is already in your list.' : 'No student in this file can be added.', 'warning');
            return;
        }
        state.import = { fileName: file.name, rows: fresh.map(s => ({ ...s, on: true })), known, skipped: got.skipped, unused: got.unused, open: new Set() };
        state.adding = false;
        render();
    } catch (err) {
        showToast('Could not read this file: ' + err.message, 'error');
    }
}

async function saveImport() {
    const taken = new Set(state.students.map(s => s.key));
    const changes = {};
    state.import.rows.filter(r => r.on).forEach(r => {
        const key = newStudentKey(r, taken);
        taken.add(key);
        changes[key] = { ...r, ...sameSpelling(state.students, r), history: [], added: new Date().toISOString() };
    });
    const n = Object.keys(changes).length;
    const kept = state.import;
    state.import = null;
    if (!await saveStudents(changes, `${plural(n)} added to the list.`) && !state.blocked) { state.import = kept; render(); }
}

// ---------- actions ----------

const pickedStudents = () => state.students.filter(s => state.picked.has(s.key));

async function changePicked(change, message) {
    const list = pickedStudents();
    if (!list.length) return;
    await saveStudents(Object.fromEntries(list.map(s => [s.key, change(s)])), message(list.length));
}

function movePicked(target) {
    const to = sameSpelling(state.students, target);
    const names = pickedStudents().map(s => s.name);
    if (!to.institute) { showToast('Type the institute name.', 'error'); return; }
    if (!confirm(`Move ${names.length === 1 ? names[0] : plural(names.length)} to ${groupLabel(to)}?\n\n${state.follow ? 'The dashboard shows their old results in the new group too.' : 'Their old results stay in the old group.'}`)) { refreshTable(); return; }
    changePicked(s => movedStudent(s, to, { follow: state.follow }), n => `${plural(n)} moved to ${groupLabel(to)}.`);
}

async function saveForm(form) {
    const f = Object.fromEntries(new FormData(form)), id = f.id.trim();
    if (id && state.students.some(s => s.id.toLowerCase() === id.toLowerCase())) {
        showToast(`Student ID ${id} is already used by another student.`, 'error');
        return;
    }
    const twin = sameNameStudent(state.students, f.name);
    if (twin && !confirm(`${twin.name} (${groupLabel(twin)}) has the same name.\n\nTheir results would mix in the analysis. Press Cancel and add a surname or initial, or press OK to save it anyway.`)) return;
    const student = { name: f.name, id, class: f.class, status: 'active', history: [], added: new Date().toISOString(), ...sameSpelling(state.students, f) };
    state.adding = false;
    if (!await saveStudents({ [newStudentKey(student, new Set(state.students.map(s => s.key)))]: student }, `${f.name.trim()} saved.`)) state.adding = true;
}

function refreshTable() {
    const box = document.getElementById('slTable');
    if (box) { box.innerHTML = tableHtml(); syncTicks(); }
}

/** Sets the "some ticked" look, which HTML alone cannot express. */
function syncTicks() {
    root()?.querySelectorAll('[data-some]').forEach(c => { c.indeterminate = true; });
    const all = document.getElementById('slAll');
    if (!all) return;
    const rows = visibleStudents(), on = rows.filter(s => state.picked.has(s.key)).length;
    all.checked = rows.length > 0 && on === rows.length;
    all.indeterminate = on > 0 && on < rows.length;
}

const actions = {
    'reload': () => loadStudents(),
    'copy-rule': () => navigator.clipboard.writeText(ruleText()).then(() => showToast('Copied. Paste it in Firebase → Firestore → Rules.', 'success')).catch(() => showToast('Select the text and copy it by hand.', 'warning')),
    'add': () => { state.adding = true; render(); document.querySelector('#slForm [name=name]')?.focus(); },
    'close-form': () => { state.adding = false; render(); },
    'save-row': (v) => saveRows([v]),
    'save-all': () => saveRows([...state.drafts.keys()]),
    'undo': () => { state.drafts.clear(); render(); },
    'forget': (v) => { setDraft(v, { ...shown(studentOf(v)), forget: true }); redrawRow(v); },
    'remove-row': (v) => { const s = studentOf(v); if (confirm(`Remove ${s.name} from the student list?\n\nTheir test results are not deleted.`)) saveStudents({ [v]: null }, `${s.name} removed from the list.`); },
    'clear': () => { state.filter = { text: '', institute: '', group: '', class: '', status: '' }; render(); },
    'untick': () => { state.picked.clear(); refreshTable(); },
    'suspend': () => changePicked(s => ({ ...s, status: 'suspended' }), n => `${plural(n)} suspended. Old results are kept.`),
    'activate': () => changePicked(s => ({ ...s, status: 'active' }), n => `${plural(n)} made active.`),
    'remove': () => { if (confirm(`Remove ${plural(state.picked.size)} from the student list?\n\nTheir test results are not deleted.`)) changePicked(() => null, n => `${plural(n)} removed from the list.`); },
    'move-new': () => movePicked({ institute: document.getElementById('slNewInstitute').value, subGroup: document.getElementById('slNewSub').value }),
    'save-import': () => saveImport(),
    'cancel-import': () => { state.import = null; render(); }
};

let wired = false;
function wire(box) {
    if (wired) return;
    wired = true;
    box.addEventListener('click', (e) => {
        const el = e.target.closest('[data-sl]');
        if (el) { actions[el.dataset.sl]?.(el.dataset.v, el); return; }
        // Ticking inside the heading of an institute must not open or close it
        if (e.target.matches('.sl-inst-class')) e.preventDefault();
    });
    box.addEventListener('toggle', (e) => {
        if (state.import && e.target.dataset?.inst) state.import.open[e.target.open ? 'add' : 'delete'](e.target.dataset.inst);
    }, true);
    box.addEventListener('input', (e) => { if (e.target.id === 'slSearch') { state.filter.text = e.target.value; refreshTable(); } else if (e.target.matches('input[data-f]')) editBox(e.target); });
    window.addEventListener('beforeunload', (e) => { if (state.drafts.size) { e.preventDefault(); e.returnValue = ''; } }); // unsaved changes: the browser asks first
    box.addEventListener('submit', (e) => { e.preventDefault(); if (e.target.matches('#slForm')) saveForm(e.target); });   // not .id: the form has a field named "id"
    box.addEventListener('change', (e) => {
        const t = e.target, v = t.value;
        if (t.id === 'slFile') { const file = t.files[0]; t.value = ''; if (file) openImport(file); }
        else if (t.matches('select[data-f]')) editBox(t);
        else if (t.id === 'slFollow') state.follow = v === 'follow';
        else if (t.id === 'slGroup') { const inst = v.startsWith('i:') ? v.slice(2) : ''; Object.assign(state.filter, { institute: inst, group: v.startsWith('g:') ? v.slice(2) : '' }); render(); }
        else if (t.id === 'slClass') { state.filter.class = v; render(); }
        else if (t.id === 'slStatus') { state.filter.status = v; render(); }
        else if (t.id === 'slAll') { visibleStudents().forEach(s => state.picked[t.checked ? 'add' : 'delete'](s.key)); refreshTable(); }
        else if (t.classList.contains('sl-tick')) { state.picked[t.checked ? 'add' : 'delete'](t.dataset.k); refreshTable(); }
        else if (t.id === 'slMoveTo' && v === NEW_GROUP) { document.getElementById('slNewGroup').hidden = false; document.getElementById('slNewInstitute').focus(); }
        else if (t.id === 'slMoveTo' && v) movePicked(JSON.parse(v));
        else if (t.id === 'slSetClass' && v) changePicked(s => ({ ...s, class: v }), n => `Class set for ${plural(n)}.`);
        else if (t.classList.contains('sl-inst')) { importRowsOf(t.dataset.v).forEach(r => { r.on = t.checked; }); render(); }
        else if (t.classList.contains('sl-inst-class')) { importRowsOf(t.dataset.v).forEach(r => { r.class = v; }); render(); }
        else if (t.classList.contains('sl-row')) { state.import.rows.find(r => String(r.row) === t.dataset.v).on = t.checked; render(); }
    });
}

const importRowsOf = (institute) => state.import.rows.filter(r => r.institute.toLowerCase() === institute.toLowerCase());

/** Opens the Students tab. The list is read the first time only; "Refresh" reads it again. */
export function openStudentList() {
    const box = root();
    if (!box) return;
    wire(box);
    if (state.loaded && !state.blocked) render(); else loadStudents();
}
