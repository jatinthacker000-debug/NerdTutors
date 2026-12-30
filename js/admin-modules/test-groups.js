// ============================================
// ONE TEST FOR MANY GROUPS (admin page)
//  - tick list of institutes and sub-groups for a test
//  - "👥 Groups" window: give an existing test to more groups
//  - View Results panel: results per group, who has not taken
//    the test yet, and linking papers to students
// ============================================

import { db } from '../../firebase-config.js';
import { doc, updateDoc } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";
import { showToast, escapeHtml } from './admin-utils.js';
import { groupTree, groupKey, groupLabel, matchStudent, studentResultFields } from '../student-list.js?v=3';
import { groupFieldsForTest, groupOfResult, testGroups, testGroupLabels, dueGroup, ALL_GROUPS } from '../group-utils.js?v=4';
import { latestAttempts, studentKey, toTime } from '../analysis-rules.js?v=1';
import { loadStudents } from '../student-store.js?v=3';

const esc = (v) => escapeHtml(String(v ?? ''));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- tick list ----------

/** A tick list of groups inside `box`. Returns { show({ students, picked, cls }), value() }. */
export function createGroupPicker(box) {
    const picked = new Map();   // groupKey -> { institute, subGroup }
    let students = [];

    const sync = () => {
        box.querySelectorAll('.tg-inst').forEach(row => {
            const subs = [...row.querySelectorAll('[data-g]')], on = subs.filter(c => c.checked).length;
            const all = row.querySelector('[data-inst]');
            if (all) { all.checked = on > 0 && on === subs.length; all.indeterminate = on > 0 && on < subs.length; }
        });
        const count = students.filter(s => s.status === 'active' && picked.has(groupKey(s))).length;
        const sum = box.querySelector('.tg-sum');
        if (sum) sum.textContent = picked.size ? `${plural(picked.size, 'group')} ticked, ${plural(count, 'student')}.` : 'No group ticked yet.';
    };

    box.addEventListener('change', (e) => {
        const boxes = e.target.matches('[data-inst]') ? [...e.target.closest('.tg-inst').querySelectorAll('[data-g]')] : e.target.matches('[data-g]') ? [e.target] : [];
        boxes.forEach(c => {
            c.checked = e.target.checked;
            const g = JSON.parse(c.dataset.g);
            if (c.checked) picked.set(groupKey(g), g); else picked.delete(groupKey(g));
        });
        if (boxes.length) sync();
    });

    return {
        value: () => [...picked.values()],
        show({ students: list = students, picked: ticks = null, cls = '' } = {}) {
            students = list;
            if (ticks) { picked.clear(); ticks.forEach(g => picked.set(groupKey(g), { institute: g.institute, subGroup: g.subGroup })); }
            const active = students.filter(s => s.status === 'active');
            const ofClass = active.filter(s => !cls || !s.class || s.class === cls);
            const shown = ofClass.length ? ofClass : active;
            const have = new Set(shown.map(groupKey));
            const extra = [...picked.values()].filter(g => !have.has(groupKey(g))).map(g => ({ ...g, extra: true }));
            const other = ofClass.length ? active.filter(s => !have.has(groupKey(s)) && !picked.has(groupKey(s))) : [];
            const hidden = [...new Map(other.map(s => [groupKey(s), `${groupLabel(s)} (${s.class})`])).values()].sort();
            const n = new Map();
            shown.forEach(s => n.set(groupKey(s), (n.get(groupKey(s)) || 0) + 1));
            box.innerHTML = groupTree([...shown, ...extra]).map(i => {
                const line = (s) => {
                    const g = { institute: i.name, subGroup: s.name }, k = groupKey(g);
                    return { html: (text) => `<label><input type="checkbox" data-g="${esc(JSON.stringify(g))}"${picked.has(k) ? ' checked' : ''}> ${text} <span class="sl-note">${n.get(k) || 0}</span></label>`, name: s.name };
                };
                const subs = i.subs.map(line);
                if (subs.length === 1 && subs[0].name === i.name) return `<div class="tg-inst">${subs[0].html(`<b>${esc(i.name)}</b>`)}</div>`;
                return `<div class="tg-inst"><label><input type="checkbox" data-inst="1"> <b>${esc(i.name)}</b></label><div class="tg-subs">${subs.map(s => s.html(esc(s.name))).join('')}</div></div>`;
            }).join('') + `<p class="sl-note tg-sum" role="status"></p>${cls && !ofClass.length ? `<p class="sl-note">No student is in ${esc(cls)} yet, so all groups are shown.</p>` : ''}${hidden.length ? `<p class="sl-note">Not shown, because their class is different: ${hidden.map(esc).join(', ')}. You can change a class in the Students tab.</p>` : ''}`;
            sync();
        }
    };
}

/** "Nerd Tutors, IGNITE → NEPS +2 more" for tables. */
export function groupsShort(session, max = 2) {
    const labels = testGroupLabels(session);
    if (!labels.length) return ALL_GROUPS;
    return labels.slice(0, max).join(', ') + (labels.length > max ? ` +${labels.length - max} more` : '');
}

/** Opens the "who takes this test" window for a saved test. */
export async function openGroupsDialog(session, onSaved) {
    const students = await loadStudents();
    if (!students.length) { showToast('Add your students in the 👥 Students tab first.', 'warning'); return; }
    const old = testGroups(session).length ? '' : testGroupLabels(session)[0] || '';
    const sameName = old && students.find(s => groupLabel(s).toLowerCase() === old.toLowerCase());
    const dialog = document.createElement('dialog');
    dialog.className = 'tg-dialog';
    dialog.innerHTML = `<form method="dialog">
        <h3>Who takes “${esc(session.name || 'this test')}”?</h3>
        <p class="sl-note">Tick every group that takes this test. You can add more groups later.</p>
        <div class="tg-box"></div>
        <p class="sl-note">${old && !sameName ? `Results already saved stay in the group <b>${esc(old)}</b>.` : 'Results already saved do not change.'}</p>
        <div class="sl-bar"><button type="button" class="sl-btn sl-main" data-save>Save groups</button><button type="submit" class="sl-btn" value="cancel">Cancel</button></div>
    </form>`;
    document.body.append(dialog);
    const picker = createGroupPicker(dialog.querySelector('.tg-box'));
    picker.show({ students, picked: testGroups(session).length ? testGroups(session) : sameName ? [sameName] : [], cls: session.class });
    dialog.addEventListener('close', () => dialog.remove());
    dialog.querySelector('[data-save]').addEventListener('click', async (e) => {
        const groups = picker.value();
        if (!groups.length) { showToast('Tick at least one group.', 'error'); return; }
        e.target.disabled = true;
        try {
            const fields = groupFieldsForTest(groups, session);
            await updateDoc(doc(db, 'testSessions', session.id), fields);
            Object.assign(session, fields);
            dialog.close();
            showToast(`This test is now for ${plural(groups.length, 'group')}.`, 'success');
            onSaved?.(fields);
        } catch (err) {
            e.target.disabled = false;
            showToast('Not saved: ' + err.message, 'error');
        }
    });
    dialog.showModal();
}

// ---------- papers and students ----------

/** Result saved before the test was given to ticked groups: it keeps its old group. */
const isEarlierResult = (r, session) => (session.earlierGroups || []).some(e => toTime(r.createdAt || r.submittedAt) < e.until);

/**
 * What to save when a result's student name changes. In a test given to ticked groups the
 * new name is looked up in the student list, so the paper moves to that student's group.
 */
export async function renameFields(newName, result, session) {
    const students = testGroups(session).length && !isEarlierResult(result, session) ? await loadStudents() : [];
    if (!students.length) return { studentName: newName };
    const found = matchStudent(newName, students, testGroups(session));
    return found.status === 'match' ? studentResultFields(found.student) : { studentName: newName, studentRef: null };
}

/** Results per group: { label, took, due, notYet: [names] }. */
export function groupProgress(session, results, students) {
    const { latest } = latestAttempts(results);
    const rows = new Map(testGroupLabels(session).map(l => [l.toLowerCase(), { label: l, took: 0, due: 0, notYet: [] }]));
    latest.forEach(r => {
        const label = groupOfResult(r, session), k = label.toLowerCase();
        if (!rows.has(k)) rows.set(k, { label, took: 0, due: 0, notYet: [] });
        rows.get(k).took += 1;
    });
    if (testGroups(session).length) {
        // By name only for papers not linked to a student, so two students with one name are not confused
        const refs = new Set(results.map(r => r.studentRef).filter(Boolean)), names = new Set(results.filter(r => !r.studentRef).map(r => studentKey(r.studentName)));
        students.forEach(s => {
            const given = dueGroup(session, s);
            if (!given) return;
            const row = rows.get(groupLabel(given).toLowerCase());
            row.due += 1;
            if (!refs.has(s.key) && !names.has(studentKey(s.name))) row.notYet.push(s.name);
        });
    }
    return [...rows.values()];
}

let panelRun = 0;
/** The panel above the results table. `group` is the group shown now ('' = all). */
export async function renderResultsGroupPanel(box, { session, results, group = '', onGroup, onLinked }) {
    if (!box) return;
    const run = String(++panelRun);
    box.dataset.run = run;
    const ticked = session ? testGroups(session) : [];
    const students = ticked.length ? await loadStudents() : [];
    if (box.dataset.run !== run) return; // another test was opened meanwhile
    const rows = session ? groupProgress(session, results, students) : [];
    if (!ticked.length && rows.length < 2) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;

    const chip = (value, text) => `<button type="button" class="sl-chip${value === group ? ' on' : ''}" data-group="${esc(value)}">${text}</button>`;
    const waiting = rows.filter(r => r.notYet.length && (!group || r.label === group));
    const loose = students.length ? results.filter(r => !r.studentRef && !isEarlierResult(r, session)) : [];
    const taken = new Set(results.map(r => r.studentRef).filter(Boolean));
    const inTest = new Set(ticked.map(groupKey));
    const options = (picked) => {
        const list = (title, arr) => arr.length ? `<optgroup label="${title}">${arr.map(s => `<option value="${esc(s.key)}"${s.key === picked ? ' selected' : ''}>${esc(s.name)} (${esc(groupLabel(s))})</option>`).join('')}</optgroup>` : '';
        const free = students.filter(s => !taken.has(s.key));
        return `<option value="">Leave as it is</option>${list('Groups of this test', free.filter(s => inTest.has(groupKey(s))))}${list('Other students', free.filter(s => !inTest.has(groupKey(s))))}`;
    };
    box.innerHTML = `
        <div class="sl-chips">${chip('', `All groups <b>${rows.reduce((n, r) => n + r.took, 0)}</b>`)}${rows.map(r => chip(r.label, `${esc(r.label === ALL_GROUPS ? 'No group' : r.label)} <b>${r.due ? `${r.took} of ${Math.max(r.due, r.took)}` : r.took}</b>`)).join('')}</div>
        ${waiting.length ? `<details class="tg-wait"><summary>${plural(waiting.reduce((n, r) => n + r.notYet.length, 0), 'student')} without a result yet</summary>${waiting.map(r => `<p class="sl-note"><b>${esc(r.label)}:</b> ${r.notYet.map(esc).join(', ')}</p>`).join('')}</details>` : ''}
        ${loose.length ? `<div class="sl-bulk tg-link"><div><b>${plural(loose.length, 'paper')} not linked to a student.</b> <span class="sl-note">Check each name, then save. This puts the paper in the student's group.</span></div>
            ${loose.map(r => `<label>${esc(r.studentName || 'No name')} <select data-r="${esc(r.id)}" aria-label="Student for ${esc(r.studentName || 'paper')}">${options(matchStudent(r.studentName, students, ticked).student?.key)}</select></label>`).join('')}
            <button type="button" class="sl-btn sl-main" data-link>Save links</button></div>` : ''}`;

    box.onclick = async (e) => {
        const c = e.target.closest('[data-group]');
        if (c) { onGroup(c.dataset.group); return; }
        if (!e.target.closest('[data-link]')) return;
        const links = [...box.querySelectorAll('[data-r]')].filter(s => s.value).map(s => ({ id: s.dataset.r, student: students.find(x => x.key === s.value) }));
        if (!links.length) { showToast('Choose a student for at least one paper.', 'warning'); return; }
        const twice = links.find((l, i) => links.findIndex(m => m.student.key === l.student.key) !== i);
        if (twice) { showToast(`${twice.student.name} is chosen for two papers.`, 'error'); return; }
        e.target.disabled = true;
        const done = await Promise.allSettled(links.map(l => updateDoc(doc(db, 'testResults', l.id), studentResultFields(l.student))));
        const failed = done.filter(d => d.status === 'rejected');
        showToast(failed.length ? `${plural(failed.length, 'paper')} could not be linked: ${failed[0].reason.message}` : `${plural(links.length, 'paper')} linked.`, failed.length ? 'error' : 'success');
        onLinked();
    };
}

