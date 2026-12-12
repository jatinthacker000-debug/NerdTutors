// ============================================
// REVIEW WARNINGS PANEL (admin)
// Lets the teacher fix the marks of questions that fail the R14 validation
// checks (point marks don't add up, marks above maximum, unlinked marks,
// total ≠ sum), point by point:
//   - each scheme point P1, P2… set to Full (1) / Half (0.5) / Missing (0)
//   - each extra point kept or removed
//   - questions without point data get a marks box (steps of 0.5)
// The question mark and the student total are recalculated automatically.
//
// The AI's original marks are kept the first time a question is edited
// (breakdown[i].teacherEdited = { at, originalScore, originalPoints }) so the
// teacher can restore them later. Removed extra points are kept in
// removedExtraPoints.
//
// Pure helpers (applyEdits, warningsFor) are exported for unit tests; the
// Firestore write is passed in by session-manager.js.
// ============================================

import { parseR14, validateReportDetailed, getModelPoints, normQ, fmtMarks, esc } from '../report-card/report-builder.js?v=10';

const STATUS_MARKS = { full: 1, half: 0.5, missing: 0 };
const STATUS_LABEL = { full: 'Full', half: 'Half', missing: 'Missing' };

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const toNum = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const round2 = (n) => Math.round(n * 100) / 100;

function itemsOf(res) {
    return Array.isArray(res.breakdown) ? res.breakdown : (Array.isArray(res.results) ? res.results : []);
}

function scoreOf(q) {
    return toNum(q.score !== undefined ? q.score : q.earnedMarks, 0);
}

function maxOf(q) {
    return toNum(q.maxMarks !== undefined ? q.maxMarks : q.marks, 1);
}

function statusKey(raw) {
    const s = String(raw || '').toLowerCase();
    if (/half|½|partial/.test(s)) return 'half';
    if (/full|✓|correct/.test(s)) return 'full';
    return 'missing';
}

function pointStatusOf(p) {
    if (p && p.status) return statusKey(p.status);
    const m = toNum(p && p.marks, 0);
    return m >= 1 ? 'full' : (m > 0 ? 'half' : 'missing');
}

/** Detailed warnings for one result (uses the shared R14 validator). */
export function warningsFor(res, session) {
    const scheme = (session && session.markingScheme) || '';
    const parsed = parseR14(res, scheme, session);
    return { parsed, warnings: validateReportDetailed(parsed) };
}

/**
 * Applies the teacher's edits to a result and returns { payload, next }.
 *   edits:     Map(index -> { statuses?: {P1:'full'|'half'|'missing'}, direct?: number, restore?: true })
 *   extraKeep: array of booleans, one per res.extraPoints entry (true = keep)
 * payload is exactly what is written to Firestore; next is the updated result object.
 */
export function applyEdits(res, edits, extraKeep, nowIso = new Date().toISOString()) {
    const breakdown = clone(itemsOf(res)) || [];
    const extras = Array.isArray(res.extraPoints) ? clone(res.extraPoints) : [];
    const removedBefore = Array.isArray(res.removedExtraPoints) ? clone(res.removedExtraPoints) : [];
    const keep = extras.map((_, i) => (Array.isArray(extraKeep) && extraKeep[i] === false ? false : true));

    // Restores first: bring back AI points/score and any extra points removed for that question
    const restoredQs = new Set();
    edits.forEach((e, idx) => {
        const q = breakdown[idx];
        if (!q || !e.restore || !q.teacherEdited) return;
        const orig = q.teacherEdited;
        if (q.earnedMarks !== undefined) q.earnedMarks = orig.originalScore; else q.score = orig.originalScore;
        if (Array.isArray(orig.originalPoints) && orig.originalPoints.length) q.points = clone(orig.originalPoints);
        delete q.teacherEdited;
        restoredQs.add(normQ(q.questionNumber || `Q${idx + 1}`));
    });

    const keptExtras = extras.filter((_, i) => keep[i]);
    const newlyRemoved = extras.filter((_, i) => !keep[i]);
    let removed = removedBefore.concat(newlyRemoved);
    // Restored questions get their removed extra points back
    const backToExtras = removed.filter(e => restoredQs.has(normQ(e.questionNumber)));
    removed = removed.filter(e => !restoredQs.has(normQ(e.questionNumber)));
    const finalExtras = keptExtras.concat(backToExtras);

    const extraFor = (qNum) => finalExtras
        .filter(e => normQ(e.questionNumber) === qNum)
        .reduce((s, e) => s + toNum(e.marks, 0.5), 0);

    // Extra points removed/added change the score of their question even if it wasn't otherwise edited
    const extraTouched = new Set(newlyRemoved.map(e => normQ(e.questionNumber)));

    breakdown.forEach((q, idx) => {
        const qNum = normQ(q.questionNumber || `Q${idx + 1}`);
        const e = edits.get(idx);
        if (e && e.restore) return;
        const touched = (e && (e.statuses || e.direct !== undefined)) || extraTouched.has(qNum);
        if (!touched) return;

        const origScore = scoreOf(q);
        const origPoints = clone(Array.isArray(q.points) ? q.points : []);
        let newScore;
        if (Array.isArray(q.points) && q.points.length) {
            const statuses = (e && e.statuses) || {};
            q.points = q.points.map(p => {
                const id = String(p.id || '').toUpperCase();
                const st = statuses[id] || pointStatusOf(p);
                return { ...p, status: STATUS_LABEL[st], marks: STATUS_MARKS[st] };
            });
            // Capped at the question maximum: extra correct points can't take a question above full marks
            newScore = Math.min(q.points.reduce((s, p) => s + p.marks, 0) + extraFor(qNum), maxOf(q));
        } else if (e && e.direct !== undefined) {
            newScore = toNum(e.direct, origScore);
        } else {
            newScore = origScore;
        }
        newScore = round2(newScore);

        const pointsChanged = JSON.stringify(origPoints) !== JSON.stringify(q.points || []);
        if (newScore === origScore && !pointsChanged && !extraTouched.has(qNum)) return;

        if (!q.teacherEdited) {
            q.teacherEdited = { at: nowIso, originalScore: origScore, originalPoints: origPoints };
        } else {
            q.teacherEdited = { ...q.teacherEdited, at: nowIso };
        }
        if (q.earnedMarks !== undefined) q.earnedMarks = newScore; else q.score = newScore;
    });

    const total = round2(breakdown.reduce((s, q) => s + scoreOf(q), 0));
    const payload = {
        breakdown,
        score: total,
        extraPoints: finalExtras,
        removedExtraPoints: removed,
        teacherEditedAt: nowIso,
        originalScore: res.originalScore !== undefined ? res.originalScore : toNum(res.score, total)
    };
    if (Array.isArray(res.results)) payload.results = breakdown;
    const next = { ...res, ...payload };
    return { payload, next };
}

// ---------- UI ----------
const ui = {
    results: [],
    session: null,
    saveFn: null,
    onSaved: null,
    selectedId: null,
    showAll: false,
    edits: new Map(),        // index -> { statuses, direct, restore }
    extraKeep: [],
    dirty: false,
    saving: false
};

function flagged() {
    return ui.results
        .map(r => ({ r, w: warningsFor(r, ui.session).warnings }))
        .filter(x => x.w.length);
}

function selectedResult() {
    return ui.results.find(r => r.id === ui.selectedId) || null;
}

function resetEdits(res) {
    ui.edits = new Map();
    ui.extraKeep = (Array.isArray(res && res.extraPoints) ? res.extraPoints : []).map(() => true);
    ui.dirty = false;
}

function preview() {
    const res = selectedResult();
    if (!res) return null;
    const { next } = applyEdits(res, ui.edits, ui.extraKeep);
    return { next, ...warningsFor(next, ui.session) };
}

function schemePointText(qNum, pid, pointNames = []) {
    const scheme = (ui.session && ui.session.markingScheme) || '';
    if (!scheme) return '';
    const m = getModelPoints(scheme, qNum, pointNames).find(x => x.id === pid);
    return m ? m.text : '';
}

function questionCard(q, idx, warnMsgs, nextQ, extrasForQ, resolved = false) {
    const max = maxOf(q);
    const qNum = normQ(q.questionNumber || `Q${idx + 1}`);
    const pts = Array.isArray(q.points) ? q.points : [];
    const edit = ui.edits.get(idx) || {};
    const newScore = nextQ ? scoreOf(nextQ) : scoreOf(q);
    const over = newScore > max + 0.001;

    let body;
    if (edit.restore) {
        body = `<div class="wr-note">Will restore the AI's original marks (${fmtMarks(q.teacherEdited.originalScore)}/${fmtMarks(max)}) on save.</div>`;
    } else if (pts.length) {
        body = `<div class="wr-scroll"><table class="wr-table">
            <thead><tr><th>Point</th><th>Scheme point</th><th>Student's words</th><th>Status</th><th>Marks</th></tr></thead>
            <tbody>${pts.map(p => {
                const id = String(p.id || '').toUpperCase();
                const st = (edit.statuses && edit.statuses[id]) || pointStatusOf(p);
                const changed = st !== pointStatusOf(p);
                return `<tr class="${changed ? 'wr-changed' : ''}">
                    <td><b>${esc(id)}</b></td>
                    <td>${esc(p.name || schemePointText(qNum, id, pts.map(x => x && x.name)) || '—')}</td>
                    <td class="wr-quote">${p.quote ? `"${esc(p.quote)}"` : '<span class="wr-muted">—</span>'}${p.reason ? `<div class="wr-muted">${esc(p.reason)}</div>` : ''}</td>
                    <td><select class="wr-status" data-idx="${idx}" data-pid="${esc(id)}">
                        ${['full', 'half', 'missing'].map(k => `<option value="${k}" ${st === k ? 'selected' : ''}>${k === 'full' ? '✓ Full' : k === 'half' ? '½ Half' : '✗ Missing'}</option>`).join('')}
                    </select></td>
                    <td class="wr-marks">${fmtMarks(STATUS_MARKS[st])}</td>
                </tr>`;
            }).join('')}</tbody></table></div>`;
    } else {
        const val = edit.direct !== undefined ? edit.direct : scoreOf(q);
        body = `<label class="wr-direct">Marks for ${esc(qNum)} (no point data):
            <input type="number" class="wr-direct-input" data-idx="${idx}" min="0" max="${max}" step="0.5" value="${val}"> / ${fmtMarks(max)}</label>`;
    }

    const extrasHtml = extrasForQ.length && !edit.restore ? `<div class="wr-extras"><b>Extra points:</b>${extrasForQ.map(({ e, i }) => `
        <label class="wr-extra"><input type="checkbox" class="wr-extra-keep" data-eidx="${i}" ${ui.extraKeep[i] !== false ? 'checked' : ''}> Keep +${fmtMarks(e.marks || 0.5)} — "${esc(e.quote || e.text || '')}"</label>`).join('')}</div>` : '';

    return `
        <div class="wr-q ${over ? 'wr-over' : ''}">
            <div class="wr-q-head">
                <div><b>${esc(qNum)}</b> <span class="wr-muted">max ${fmtMarks(max)}</span>${q.teacherEdited ? ` <span class="wr-edited">✏️ edited (AI gave ${fmtMarks(q.teacherEdited.originalScore)})</span>` : ''}</div>
                <div class="wr-score">Now ${fmtMarks(scoreOf(q))} → <b class="${over ? 'wr-red' : ''}">${fmtMarks(newScore)}</b> / ${fmtMarks(max)}</div>
            </div>
            ${warnMsgs.length ? `<ul class="wr-warn ${resolved ? 'wr-fixed' : ''}">${warnMsgs.map(m => `<li>${resolved ? '✓ Fixed: ' : ''}${esc(m)}</li>`).join('')}</ul>` : ''}
            ${body}
            ${extrasHtml}
            ${pts.length && !resolved && !edit.restore && !edit.statuses && warnMsgs.some(m => /point marks add to/.test(m)) ? (() => {
                const pSum = Math.min(pts.reduce((s2, p) => s2 + STATUS_MARKS[pointStatusOf(p)], 0) + extrasForQ.filter(({ i }) => ui.extraKeep[i] !== false).reduce((s2, { e }) => s2 + toNum(e.marks, 0.5), 0), max);
                return `<button type="button" class="wr-link wr-usesum" data-idx="${idx}">✔ Points are right — set ${esc(qNum)} to ${fmtMarks(pSum)}</button> `;
            })() : ''}
            ${q.teacherEdited ? `<button type="button" class="wr-link wr-restore" data-idx="${idx}">${edit.restore ? '↩ Keep teacher marks' : '↩ Restore AI marks'}</button>` : ''}
            ${over ? '<div class="wr-red wr-small">More than the maximum — reduce a point or remove an extra point.</div>' : ''}
        </div>`;
}

function render() {
    const root = document.getElementById('wrBody');
    if (!root) return;
    const list = flagged();
    const res = selectedResult();

    const left = `
        <div class="wr-list">
            <div class="wr-list-h">${list.length ? `${list.length} student${list.length === 1 ? '' : 's'} with warnings` : 'No warnings'}</div>
            ${list.map(({ r, w }) => `<button type="button" class="wr-stu ${r.id === ui.selectedId ? 'active' : ''}" data-rid="${esc(r.id)}">${esc(r.studentName || 'Student')}<span>${w.length}</span></button>`).join('')}
            ${res && !list.some(x => x.r.id === res.id) ? `<button type="button" class="wr-stu active" data-rid="${esc(res.id)}">${esc(res.studentName || 'Student')}<span class="wr-ok">✓</span></button>` : ''}
        </div>`;

    let main;
    if (!res) {
        main = `<div class="wr-empty wr-allclear">✅ All clear — no validation warnings for this test.</div>`;
    } else {
        const items = itemsOf(res);
        const { warnings } = warningsFor(res, ui.session);
        const pv = preview();
        const nextItems = pv ? itemsOf(pv.next) : items;
        const byQ = new Map();
        warnings.forEach(w => { if (w.qNum) { const k = normQ(w.qNum); if (!byQ.has(k)) byQ.set(k, []); byQ.get(k).push(w.message); } });
        const general = warnings.filter(w => !w.qNum);
        const extras = Array.isArray(res.extraPoints) ? res.extraPoints : [];

        const cards = items.map((q, idx) => {
            const qNum = normQ(q.questionNumber || `Q${idx + 1}`);
            const msgs = byQ.get(qNum) || [];
            const isFlag = msgs.length || ui.edits.has(idx);
            if (!isFlag && !ui.showAll) return '';
            const exQ = extras.map((e, i) => ({ e, i })).filter(({ e }) => normQ(e.questionNumber) === qNum);
            const resolved = msgs.length > 0 && !!pv && !pv.warnings.some(w => w.qNum && normQ(w.qNum) === qNum);
            return questionCard(q, idx, msgs, nextItems[idx], exQ, resolved);
        }).join('');

        const unlinked = extras.map((e, i) => ({ e, i })).filter(({ e }) => !normQ(e.questionNumber));
        const unlinkedHtml = unlinked.length ? `<div class="wr-q"><div class="wr-q-head"><b>Extra points not linked to a question</b></div>${unlinked.map(({ e, i }) => `<label class="wr-extra"><input type="checkbox" class="wr-extra-keep" data-eidx="${i}" ${ui.extraKeep[i] !== false ? 'checked' : ''}> Keep +${fmtMarks(e.marks || 0.5)} — "${esc(e.quote || '')}"</label>`).join('')}</div>` : '';

        const overAny = pv && itemsOf(pv.next).some(q => scoreOf(q) > maxOf(q) + 0.001);
        const remaining = pv ? pv.warnings : warnings;
        main = `
            <div class="wr-main-h">
                <div><div class="wr-name">${esc(res.studentName || 'Student')}</div><div class="wr-muted">Total now ${fmtMarks(toNum(res.score))} / ${fmtMarks(toNum(res.maxMarks))}${res.originalScore !== undefined && res.originalScore !== res.score ? ` · AI total ${fmtMarks(res.originalScore)}` : ''}</div></div>
                <label class="wr-toggle"><input type="checkbox" id="wrShowAll" ${ui.showAll ? 'checked' : ''}> Show all questions</label>
            </div>
            ${general.length ? `<ul class="wr-warn">${general.map(w => `<li>${esc(w.message)}${w.kind === 'total' ? ' <span class="wr-muted">(fixed automatically on save)</span>' : ''}</li>`).join('')}</ul>` : ''}
            ${cards || (ui.showAll ? '' : '<div class="wr-empty">No question warnings. Tick "Show all questions" to change any other question.</div>')}
            ${unlinkedHtml}
            <div class="wr-foot">
                <div>
                    <div>New total: <b>${pv ? fmtMarks(toNum(pv.next.score)) : fmtMarks(toNum(res.score))}</b> / ${fmtMarks(toNum(res.maxMarks))}</div>
                    <div class="${remaining.length ? 'wr-red' : 'wr-green'} wr-small">${remaining.length ? `${remaining.length} warning(s) will remain: ${esc(remaining.slice(0, 2).map(w => w.message).join(' · '))}${remaining.length > 2 ? ' …' : ''}` : '✓ No warnings after these changes'}</div>
                </div>
                <div class="wr-actions">
                    <button type="button" class="wr-btn wr-btn-light" data-wr-close="1">Close</button>
                    <button type="button" class="wr-btn" id="wrSave" ${!ui.dirty || overAny || ui.saving ? 'disabled' : ''}>${ui.saving ? 'Saving…' : '💾 Save changes'}</button>
                </div>
            </div>`;
    }
    root.innerHTML = `${left}<div class="wr-main">${main}</div>`;
}

async function save() {
    const res = selectedResult();
    if (!res || !ui.dirty || ui.saving) return;
    const { payload } = applyEdits(res, ui.edits, ui.extraKeep);
    ui.saving = true;
    render();
    try {
        await ui.saveFn(res.id, payload);
        Object.assign(res, payload);
        resetEdits(res);
        if (typeof ui.onSaved === 'function') ui.onSaved(res);
        // Move on to the next student with warnings, if any
        const next = flagged().find(x => x.r.id !== res.id);
        if (!warningsFor(res, ui.session).warnings.length && next) {
            ui.selectedId = next.r.id;
            resetEdits(next.r);
        }
    } catch (err) {
        console.error('Saving teacher edits failed:', err);
        alert('Could not save: ' + (err && err.message ? err.message : err));
    } finally {
        ui.saving = false;
        render();
    }
}

function confirmDiscard() {
    return !ui.dirty || confirm('Discard the unsaved changes for this student?');
}

function close() {
    if (!confirmDiscard()) return;
    document.getElementById('wrOverlay')?.remove();
}

function onEvent(e) {
    const t = e.target;
    if (t.id === 'wrOverlay' || t.closest('[data-wr-close]')) { close(); return; }
    const stu = t.closest('.wr-stu');
    if (stu && e.type === 'click') {
        if (stu.dataset.rid === ui.selectedId || !confirmDiscard()) return;
        ui.selectedId = stu.dataset.rid;
        resetEdits(selectedResult());
        render();
        return;
    }
    if (t.id === 'wrSave' && e.type === 'click') { save(); return; }
    if (t.id === 'wrShowAll' && e.type === 'change') { ui.showAll = t.checked; render(); return; }
    if (t.classList.contains('wr-restore') && e.type === 'click') {
        const idx = Number(t.dataset.idx);
        const cur = ui.edits.get(idx) || {};
        if (cur.restore) ui.edits.delete(idx); else ui.edits.set(idx, { restore: true });
        ui.dirty = true;
        render();
        return;
    }
    if (t.classList.contains('wr-usesum') && e.type === 'click') {
        const idx = Number(t.dataset.idx);
        ui.edits.set(idx, { ...(ui.edits.get(idx) || {}), statuses: { ...((ui.edits.get(idx) || {}).statuses || {}) } });
        ui.dirty = true;
        render();
        return;
    }
    if (e.type !== 'change') return;
    if (t.classList.contains('wr-status')) {
        const idx = Number(t.dataset.idx);
        const cur = ui.edits.get(idx) || {};
        ui.edits.set(idx, { ...cur, statuses: { ...(cur.statuses || {}), [t.dataset.pid]: t.value } });
        ui.dirty = true;
        render();
    } else if (t.classList.contains('wr-direct-input')) {
        const idx = Number(t.dataset.idx);
        let v = Math.round(toNum(t.value, 0) * 2) / 2;
        v = Math.max(0, Math.min(v, toNum(t.max, v)));
        ui.edits.set(idx, { ...(ui.edits.get(idx) || {}), direct: v });
        ui.dirty = true;
        render();
    } else if (t.classList.contains('wr-extra-keep')) {
        ui.extraKeep[Number(t.dataset.eidx)] = t.checked;
        ui.dirty = true;
        render();
    }
}

/**
 * Opens the panel.
 *   results:      the session's results (window.currentResults)
 *   session:      the test session (for the marking scheme)
 *   onlyResultId: pre-select this student
 *   saveFn:       async (resultId, payload) => void   — writes to Firestore
 *   onSaved:      (result) => void                   — e.g. refresh the table
 */
export function openWarningReview({ results = [], session = null, onlyResultId = null, saveFn, onSaved } = {}) {
    injectStyles();
    document.getElementById('wrOverlay')?.remove();
    ui.results = results;
    ui.session = session;
    ui.saveFn = saveFn;
    ui.onSaved = onSaved;
    ui.showAll = false;
    const list = flagged();
    ui.selectedId = onlyResultId || (list[0] && list[0].r.id) || null;
    resetEdits(selectedResult());

    const overlay = document.createElement('div');
    overlay.id = 'wrOverlay';
    overlay.className = 'wr-overlay';
    overlay.innerHTML = `
        <div class="wr-modal" role="dialog" aria-label="Review warnings">
            <div class="wr-head">
                <div><b>⚠️ Review Warnings</b> <span class="wr-muted">${esc((session && session.name) || '')}</span></div>
                <button type="button" class="wr-x" data-wr-close="1" aria-label="Close">×</button>
            </div>
            <p class="wr-intro">Set each point to Full / Half / Missing and keep or remove extra points. The question mark and total recalculate automatically. The AI's original marks are kept so you can restore them.</p>
            <div class="wr-body" id="wrBody"></div>
        </div>`;
    overlay.addEventListener('click', onEvent);
    overlay.addEventListener('change', onEvent);
    document.body.appendChild(overlay);
    render();
}

/** Number of warnings for a result (for badges/counts). */
export function warningCount(res, session) {
    try { return warningsFor(res, session).warnings.length; } catch (_) { return 0; }
}

function injectStyles() {
    if (document.getElementById('wrStyles')) return;
    const st = document.createElement('style');
    st.id = 'wrStyles';
    st.textContent = `
.wr-overlay { position: fixed; inset: 0; background: rgba(15,23,42,0.55); z-index: 10000; display: flex; align-items: flex-start; justify-content: center; padding: 3vh 12px; overflow-y: auto; }
.wr-modal { background: #fff; border-radius: 14px; width: 100%; max-width: 1080px; box-shadow: 0 20px 50px rgba(0,0,0,0.25); font-family: inherit; }
.wr-head { display: flex; justify-content: space-between; align-items: center; padding: 0.9rem 1.1rem; border-bottom: 1px solid #e2e8f0; font-size: 1.05rem; color: #1e293b; }
.wr-x { background: none; border: none; font-size: 1.6rem; line-height: 1; cursor: pointer; color: #64748b; }
.wr-intro { margin: 0; padding: 0.6rem 1.1rem; color: #475569; font-size: 0.84rem; background: #f8fafc; border-bottom: 1px solid #e2e8f0; }
.wr-body { display: grid; grid-template-columns: 210px minmax(0, 1fr); min-height: 300px; }
.wr-list { border-right: 1px solid #e2e8f0; padding: 0.75rem; display: flex; flex-direction: column; gap: 0.35rem; background: #fcfcfd; }
.wr-list-h { font-size: 0.74rem; font-weight: 700; color: #64748b; text-transform: uppercase; margin-bottom: 0.2rem; }
.wr-stu { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; text-align: left; padding: 0.5rem 0.65rem; border-radius: 8px; border: 1px solid #e2e8f0; background: #fff; cursor: pointer; font-weight: 600; color: #1e293b; font-size: 0.88rem; }
.wr-stu span { background: #fee2e2; color: #b91c1c; border-radius: 999px; padding: 0 0.45rem; font-size: 0.74rem; }
.wr-stu span.wr-ok { background: #dcfce7; color: #166534; }
.wr-stu.active { border-color: #4f46e5; background: #eef2ff; }
.wr-main { padding: 0.9rem 1.1rem; min-width: 0; }
.wr-main-h { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; margin-bottom: 0.6rem; flex-wrap: wrap; }
.wr-name { font-size: 1.15rem; font-weight: 800; color: #1e293b; }
.wr-toggle { font-size: 0.82rem; color: #475569; display: flex; gap: 0.35rem; align-items: center; cursor: pointer; }
.wr-muted { color: #94a3b8; font-size: 0.76rem; font-weight: 500; }
.wr-warn { margin: 0.35rem 0 0.6rem; padding: 0.5rem 0.75rem 0.5rem 1.6rem; background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; color: #991b1b; font-size: 0.84rem; }
.wr-warn.wr-fixed { background: #f0fdf4; border-color: #bbf7d0; color: #166534; }
.wr-q { border: 1px solid #e2e8f0; border-left: 4px solid #f59e0b; border-radius: 10px; padding: 0.7rem 0.85rem; margin-bottom: 0.8rem; }
.wr-q.wr-over { border-left-color: #dc2626; }
.wr-q-head { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; font-size: 0.95rem; }
.wr-score { font-size: 0.88rem; color: #334155; }
.wr-edited { background: #ede9fe; color: #5b21b6; border-radius: 999px; padding: 0 0.45rem; font-size: 0.72rem; font-weight: 700; }
.wr-scroll { overflow-x: auto; }
.wr-table { width: 100%; border-collapse: collapse; font-size: 0.84rem; margin-top: 0.4rem; }
.wr-table th { text-align: left; background: #f1f5f9; color: #475569; padding: 0.35rem 0.5rem; font-weight: 700; white-space: nowrap; }
.wr-table td { padding: 0.35rem 0.5rem; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
.wr-table tr.wr-changed td { background: #fffbeb; }
.wr-quote { font-style: italic; color: #334155; max-width: 320px; }
.wr-marks { font-weight: 800; text-align: center; }
.wr-status { padding: 0.25rem 0.35rem; border-radius: 6px; border: 1px solid #cbd5e1; font-size: 0.84rem; background: #fff; }
.wr-direct { display: flex; align-items: center; gap: 0.5rem; margin-top: 0.45rem; font-size: 0.88rem; color: #334155; flex-wrap: wrap; }
.wr-direct input { width: 80px; padding: 0.3rem 0.4rem; border-radius: 6px; border: 1px solid #cbd5e1; }
.wr-extras { margin-top: 0.5rem; font-size: 0.84rem; color: #5b21b6; background: #f5f3ff; border-radius: 8px; padding: 0.45rem 0.6rem; }
.wr-extra { display: flex; gap: 0.4rem; align-items: flex-start; margin-top: 0.25rem; color: #4c1d95; cursor: pointer; }
.wr-link { background: none; border: none; color: #4338ca; font-weight: 700; cursor: pointer; padding: 0; margin-top: 0.45rem; font-size: 0.82rem; }
.wr-note { margin-top: 0.45rem; background: #eef2ff; color: #3730a3; border-radius: 8px; padding: 0.45rem 0.6rem; font-size: 0.84rem; }
.wr-foot { position: sticky; bottom: 0; background: #fff; border-top: 1px solid #e2e8f0; padding: 0.75rem 0 0.2rem; margin-top: 0.5rem; display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; }
.wr-actions { display: flex; gap: 0.5rem; }
.wr-btn { background: linear-gradient(135deg, #1e3c72, #2a5298); color: #fff; border: none; border-radius: 7px; padding: 0.55rem 1.1rem; font-weight: 700; cursor: pointer; font-size: 0.9rem; }
.wr-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.wr-btn-light { background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; }
.wr-red { color: #dc2626; }
.wr-green { color: #15803d; }
.wr-small { font-size: 0.8rem; }
.wr-empty { color: #64748b; font-size: 0.88rem; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 0.9rem 1rem; }
.wr-allclear { color: #166534; background: #f0fdf4; border-color: #bbf7d0; }
@media (max-width: 720px) {
    .wr-body { grid-template-columns: 1fr; }
    .wr-list { border-right: none; border-bottom: 1px solid #e2e8f0; flex-direction: row; flex-wrap: wrap; }
    .wr-list-h { width: 100%; }
}
`;
    document.head.appendChild(st);
}
