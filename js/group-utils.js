/**
 * Student groups (stored as `targetGroup` on a test and `batch` on a result).
 *
 * There is no separate list of groups in Firestore: the groups are whatever names
 * the tests use. A teacher adds a new group simply by typing its name when making
 * a test, and every group filter builds its list from the tests and results.
 *
 * "Both" means a test for every group (the original meaning, kept for old data).
 */

export const ALL_GROUPS = 'Both';
export const NEW_GROUP_VALUE = '__new_group__';

/** Groups that existed before custom groups; always offered when making a test. */
export const BUILT_IN_GROUPS = ['Nerd Tutors OSEM', 'Nerd Tutors Nalanda', 'Others'];

const ALIASES = {
    'both': ALL_GROUPS,
    'all': ALL_GROUPS,
    'all groups': ALL_GROUPS,
    'nalanda': 'Nerd Tutors Nalanda',
    'osem': 'Nerd Tutors OSEM'
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Tidy a group name: trim, collapse spaces, map old aliases ("Nalanda") to their full name. */
export function normalizeGroup(name) {
    const s = String(name ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const lower = s.toLowerCase();
    if (ALIASES[lower]) return ALIASES[lower];
    return BUILT_IN_GROUPS.find(g => g.toLowerCase() === lower) || s;
}

/** True for a real group, false for "Both" / empty. */
export function isSpecificGroup(name) {
    const g = normalizeGroup(name);
    return !!g && g !== ALL_GROUPS;
}

/**
 * The group a result belongs to.
 * A test made for one group puts all its results in that group (so editing the
 * test's group moves its results too). A test for "Both" keeps the group stored
 * on the result (what the student picked on the scan page).
 */
export function groupOfResult(result, session = null) {
    if (session && isSpecificGroup(session.targetGroup)) return normalizeGroup(session.targetGroup);
    if (isSpecificGroup(result?.batch)) return normalizeGroup(result.batch);
    if (isSpecificGroup(result?.targetGroup)) return normalizeGroup(result.targetGroup);
    return ALL_GROUPS;
}

/**
 * Every specific group found in the tests and results, spelled one way
 * (case differences such as "group a" / "Group A" count as the same group;
 * the spelling on the newest test wins). Built-in groups come first.
 */
export function collectGroups(sessions = [], results = []) {
    const byLower = new Map();
    const add = (name) => {
        if (!isSpecificGroup(name)) return;
        const g = normalizeGroup(name);
        if (!byLower.has(g.toLowerCase())) byLower.set(g.toLowerCase(), g);
    };
    (sessions || []).forEach(s => add(s?.targetGroup));
    (results || []).forEach(r => { add(r?.batch); add(r?.targetGroup); });
    const builtInOrder = BUILT_IN_GROUPS.map(g => g.toLowerCase());
    return [...byLower.values()].sort((a, b) => {
        const ia = builtInOrder.indexOf(a.toLowerCase());
        const ib = builtInOrder.indexOf(b.toLowerCase());
        if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });
}

/** Returns a function that maps any spelling of a known group to its one spelling. */
export function groupCanonicalizer(groups = []) {
    const byLower = new Map(groups.map(g => [g.toLowerCase(), g]));
    return (name) => {
        const g = normalizeGroup(name);
        if (!g || g === ALL_GROUPS) return g;
        return byLower.get(g.toLowerCase()) || g;
    };
}

/**
 * Fill a group <select>, keeping the current choice when it is still offered.
 * opts.allLabel     first option with value "all" (filters), e.g. "All Groups"
 * opts.bothLabel    an option for "Both" (tests for every group)
 * opts.newOption    add "➕ Add a new group…" (making / editing a test)
 * opts.value        value to select (defaults to the current one)
 */
export function fillGroupSelect(select, groups, opts = {}) {
    if (!select) return;
    const want = opts.value !== undefined ? opts.value : select.value;
    let html = '';
    if (opts.allLabel) html += `<option value="all">${esc(opts.allLabel)}</option>`;
    if (opts.bothLabel) html += `<option value="${ALL_GROUPS}">${esc(opts.bothLabel)}</option>`;
    const list = [...groups];
    // Never silently drop a group that is selected (e.g. a test's own group)
    if (want && want !== 'all' && want !== ALL_GROUPS && want !== NEW_GROUP_VALUE && !list.includes(want)) list.push(want);
    list.forEach(g => { html += `<option value="${esc(g)}">${esc(g)}</option>`; });
    if (opts.newOption) html += `<option value="${NEW_GROUP_VALUE}">➕ Add a new group…</option>`;
    select.innerHTML = html;
    const values = [...select.options].map(o => o.value);
    if (values.includes(want)) select.value = want;
    else if (values.length) select.value = values[0];
}

/** Show the "new group name" box only while "➕ Add a new group…" is chosen. */
export function wireNewGroupInput(select, input) {
    if (!select || !input || select.dataset.newGroupWired) return;
    select.dataset.newGroupWired = '1';
    const sync = (byUser) => {
        const on = select.value === NEW_GROUP_VALUE;
        input.style.display = on ? '' : 'none';
        input.required = on;
        if (on && byUser) input.focus();
    };
    select.addEventListener('change', (e) => sync(e.isTrusted));
    sync(false);
}

/**
 * The group chosen in a test form. A typed name that matches an existing group
 * (ignoring case) uses that group's spelling. Returns '' when "new group" is
 * chosen but no name was typed.
 */
export function readGroupChoice(select, input, knownGroups = []) {
    const raw = select?.value || ALL_GROUPS;
    if (raw !== NEW_GROUP_VALUE) return normalizeGroup(raw) || ALL_GROUPS;
    const typed = normalizeGroup(input?.value);
    if (!typed) return '';
    return groupCanonicalizer([...BUILT_IN_GROUPS, ...knownGroups])(typed);
}
