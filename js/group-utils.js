/**
 * Student groups of tests and results.
 *
 * New tests: the teacher ticks sub-groups from the student list. The test stores them in
 * `targetGroups` ([{ institute, subGroup, at }], `at` = when the group was given the test), and
 * each result stores the student's own `institute` and `subGroup`. In filters and tables a group is written as one text,
 * "Institute → Sub-group" (groupLabel).
 *
 * Older tests: one group name typed by the teacher (`targetGroup` on the test, `batch` on
 * the result). "Both" means a test for every group. Their results are never rewritten: the
 * dashboard shows them in the student's own group from the student list (placeResults).
 */

import { groupAt, groupKey, groupLabel } from './student-list.js?v=2';
import { studentKey, toTime } from './analysis-rules.js?v=1';

export const ALL_GROUPS = 'Both';
export const NEW_GROUP_VALUE = '__new_group__';
/** Group box choice "tick groups from the student list" (making a test). */
export const LIST_GROUP_VALUE = '__student_list__';
const ARROW = ' → ';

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

// ---------- tests given to ticked sub-groups ----------

/** The sub-groups ticked on a test; [] for a test made with one typed group name. */
export function testGroups(session) {
    return Array.isArray(session?.targetGroups) ? session.targetGroups.filter(g => g && g.institute) : [];
}

/** Every group that takes a test, as texts; [] when the test is for everyone. */
export function testGroupLabels(session) {
    const ticked = testGroups(session);
    if (ticked.length) return ticked.map(groupLabel);
    return isSpecificGroup(session?.targetGroup) ? [normalizeGroup(session.targetGroup)] : [];
}

const sameText = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * The fields to save on a test when its groups change to `groups`.
 * A result without its own group belongs to the test's only group. When that group changes,
 * it is remembered in `earlierGroups`, so results saved until now stay where they are.
 */
export function groupFieldsForTest(groups, before = null, now = Date.now()) {
    const was = testGroupLabels(before);
    const will = groups.map(groupLabel);
    const earlier = Array.isArray(before?.earlierGroups) ? before.earlierGroups : [];
    const changed = was.length === 1 && !(will.length === 1 && sameText(will[0], was[0]));
    return {
        targetGroup: will.length === 1 ? will[0] : ALL_GROUPS,
        targetGroups: groups.map(g => ({
            institute: g.institute, subGroup: g.subGroup,
            at: testGroups(before).find(b => groupKey(b) === groupKey(g))?.at || now
        })),
        earlierGroups: changed ? [...earlier, { name: was[0], until: now }] : earlier
    };
}

/** True when students of this group (a group text, or "Both" for any) are given the test. */
export function testIsForGroup(session, group) {
    if (!isSpecificGroup(group)) return true;
    const labels = testGroupLabels(session);
    return !labels.length || labels.some(l => sameText(l, normalizeGroup(group)));
}

/** The ticked group through which a student was given the test (their group on that day), or null. */
export function dueGroup(session, student) {
    if (!student || student.status === 'suspended') return null;
    return testGroups(session).find(g => {
        const given = g.at || toTime(session.createdAt) || Date.now();
        return !(toTime(student.added) > given) && groupKey(groupAt(student, given)) === groupKey(g);
    }) || null;
}

/**
 * Should this student have taken the test? Used for "missed a test".
 *   student     the student in the student list, or null when not in it
 *   seenGroups  the groups of the student's own results
 *   doneGroups  the groups that already have a result in this test: a group that takes the
 *               test on a later day has not missed it (leave out to count every group)
 */
export function wasExpected(session, { student = null, seenGroups = [], doneGroups = null } = {}) {
    if (student?.status === 'suspended') return false;
    const labels = testGroupLabels(session);
    if (!labels.length) return true;
    const done = (g) => !doneGroups || [...doneGroups].some(d => sameText(d, g));
    if (student && testGroups(session).length) {
        const g = dueGroup(session, student);
        return Boolean(g) && done(groupLabel(g));
    }
    return [...seenGroups].some(g => labels.some(l => sameText(l, g)) && done(g));
}

/**
 * "Missed a test" for the analysis pages: returns expected(session, studentKey).
 * `results` = every result (after placeResults), `students` = the student list or [].
 * Older tests go by the group name they were given to, so `testGroup` is used, not `batch`.
 */
export function expectedTests(results = [], students = []) {
    const listed = new Map(), seen = new Map(), done = new Map();
    const add = (map, k, v) => { if (!map.has(k)) map.set(k, new Set()); map.get(k).add(v); };
    students.forEach(s => { const k = studentKey(s.name); listed.set(k, listed.has(k) ? null : s); }); // same name twice: not known
    results.forEach(r => {
        const g = r.testGroup || r.batch || r.targetGroup || ALL_GROUPS;
        add(seen, studentKey(r.studentName), g);
        if (r.sessionId) add(done, r.sessionId, g);
    });
    return (session, key) => wasExpected(session, { student: listed.get(key) || null, seenGroups: seen.get(key) || [], doneGroups: session ? done.get(session.id) || [] : null });
}

/** The group to save on a result sent from the scan page: { institute, subGroup }, or null for older tests. */
export function pickedTestGroup(session, group) {
    const ticked = testGroups(session);
    const found = ticked.length === 1 ? ticked[0] : ticked.find(g => sameText(groupLabel(g), group));
    return found ? { institute: found.institute, subGroup: found.subGroup } : null;
}

// ---------- group texts in filters ----------

/** "IGNITE → NEPS" -> { institute: 'IGNITE', subGroup: 'NEPS' }; a plain name is both. */
export function splitGroup(label) {
    const at = String(label ?? '').indexOf(ARROW);
    if (at === -1) return { institute: String(label ?? ''), subGroup: String(label ?? '') };
    return { institute: label.slice(0, at), subGroup: label.slice(at + ARROW.length) };
}

/** Filter value for a whole institute. */
export const wholeInstitute = (institute) => `${institute}${ARROW}*`;

/** Does a result's group pass a group filter ("all", one group, or a whole institute)? */
export function inGroup(group, filter) {
    if (!filter || filter === 'all') return true;
    if (filter.endsWith(`${ARROW}*`)) return sameText(splitGroup(group).institute, filter.slice(0, -`${ARROW}*`.length));
    return group === filter;
}

/** A group filter in words, for headings and printed pages. */
export function groupFilterText(filter) {
    return filter && filter.endsWith(`${ARROW}*`) ? `${filter.slice(0, -`${ARROW}*`.length)} (all sub-groups)` : String(filter ?? '');
}

/** <option>s for a list of groups: sub-groups under their institute; in filters also "All of …". */
export function groupOptionsHtml(groups, selected = '', { whole = true } = {}) {
    const opt = (value, text) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(text)}</option>`;
    const byInstitute = new Map();
    groups.forEach(g => {
        const { institute } = splitGroup(g);
        if (!byInstitute.has(institute)) byInstitute.set(institute, []);
        byInstitute.get(institute).push(g);
    });
    return [...byInstitute].map(([institute, list]) => {
        if (list.length === 1 && list[0] === institute) return opt(institute, institute);
        return `<optgroup label="${esc(institute)}">${whole && list.length > 1 ? opt(wholeInstitute(institute), `All of ${institute}`) : ''}${list.map(g => opt(g, g)).join('')}</optgroup>`;
    }).join('');
}

/**
 * The group a result belongs to.
 *  1. The student's own group, saved on the result (tests given to ticked sub-groups).
 *  2. The group its test had when the result was saved, if the test's groups changed later.
 *  3. The test's only group (so editing an older test's group name moves its results too).
 *  4. The group stored on the result (what the student picked on the scan page).
 */
export function groupOfResult(result, session = null) {
    if (result?.institute) return groupLabel(result);
    const saved = result?._noDate ? 0 : toTime(result?.createdAt || result?.submittedAt); // no date = an old result
    const earlier = (session?.earlierGroups || []).find(e => saved < e.until);
    if (earlier) return normalizeGroup(earlier.name);
    if (session && isSpecificGroup(session.targetGroup)) return normalizeGroup(session.targetGroup);
    if (isSpecificGroup(result?.batch)) return normalizeGroup(result.batch);
    if (isSpecificGroup(result?.targetGroup)) return normalizeGroup(result.targetGroup);
    return ALL_GROUPS;
}

/**
 * Sets the group of every result for the analysis pages (in memory only, nothing is saved):
 *   batch      the student's own group: saved on the result, else found in the student list by
 *              name (their group on that day), else the older group name
 *   testGroup  the group by which the test was given
 *   _unlisted  true when an older result's student could not be found in the list
 * A name that two students share, or a student of the other class, is not placed.
 */
export function placeResults(results = [], sessions = [], students = []) {
    const tests = new Map(sessions.map(s => [s.id, s]));
    const canon = groupCanonicalizer(collectGroups(sessions, results));
    const listed = new Map();
    students.forEach(s => { const k = studentKey(s.name); listed.set(k, listed.has(k) ? null : s); }); // same name twice: not known
    results.forEach(r => {
        if (r.storedBatch === undefined) r.storedBatch = r.batch ?? null;
        r.testGroup = canon(groupOfResult({ ...r, batch: r.storedBatch }, tests.get(r.sessionId) || null)) || ALL_GROUPS;
        const s = r.institute ? null : listed.get(studentKey(r.studentName));
        const own = s && !(s.class && r.class && s.class !== r.class)
            ? canon(groupLabel(groupAt(s, r._noDate ? 0 : toTime(r.createdAt || r.submittedAt)))) : '';
        r.batch = own || r.testGroup;
        r._unlisted = Boolean(students.length && !r.institute && !own);
    });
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
    (sessions || []).forEach(s => { add(s?.targetGroup); testGroups(s).forEach(g => add(groupLabel(g))); });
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
 * opts.listOption   add "Tick groups from my student list" (making a test)
 * opts.value        value to select (defaults to the current one)
 */
export function fillGroupSelect(select, groups, opts = {}) {
    if (!select) return;
    const want = opts.value !== undefined ? opts.value : select.value;
    let html = opts.listOption ? `<option value="${LIST_GROUP_VALUE}">✅ Tick groups from my student list</option>` : '';
    if (opts.allLabel) html += `<option value="all">${esc(opts.allLabel)}</option>`;
    if (opts.bothLabel) html += `<option value="${ALL_GROUPS}">${esc(opts.bothLabel)}</option>`;
    const list = [...groups];
    // Never silently drop a group that is selected (e.g. a test's own group)
    if (want && want !== 'all' && want !== ALL_GROUPS && want !== NEW_GROUP_VALUE && want !== LIST_GROUP_VALUE && !want.endsWith(`${ARROW}*`) && !list.includes(want)) list.push(want);
    html += groupOptionsHtml(list, '', { whole: Boolean(opts.allLabel) });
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
