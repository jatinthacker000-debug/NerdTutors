/**
 * The student list: who each student is, and which institute and sub-group they are in.
 *
 * Saved as one Firestore document, `studentList/main`, so opening it costs 1 read however
 * many students there are:
 *   { students: { <key>: { name, id, institute, subGroup, class, status, history } } }
 *
 * A sub-group belongs to its institute: "NEPS" in IGNITE and "NEPS" in Epsilon are two
 * different sub-groups. Always compare both (see groupKey), never the sub-group name alone.
 *
 * This file has no page or database code, so it can be tested with Node.
 */

export const STUDENT_CLASSES = ['Class 10th', 'Class 12th'];

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const lower = (v) => clean(v).toLowerCase();
/** A cell typed as "-" (or "–", "N/A") means empty. */
const cellText = (v) => (/^(?:[-–—]+|n\/?a)$/i.test(clean(v)) ? '' : clean(v));

/** One text per institute + sub-group, ignoring capitals and extra spaces. */
export function groupKey(s) {
    return `${lower(s?.institute)}\u0001${lower(s?.subGroup)}`;
}

/** "Velocity → Lakshya", or just "Nerd Tutors" when both levels have the same name. */
export function groupLabel(s) {
    const institute = clean(s?.institute), subGroup = clean(s?.subGroup);
    if (!subGroup || lower(institute) === lower(subGroup)) return institute || 'No institute';
    return `${institute || 'No institute'} → ${subGroup}`;
}

/** "XII", "12", "Grade 12", "Class 12th" -> "Class 12th"; '' when it is neither 10 nor 12. */
export function readClass(v) {
    const t = lower(v).replace(/^(class|grade|std\.?|standard)\s*[-:]?\s*/, '');
    if (/^(12(th)?|xii(th)?)\b/.test(t)) return 'Class 12th';
    if (/^(10(th)?|x(th)?)\b/.test(t)) return 'Class 10th';
    return '';
}

/** Anything that is not clearly suspended counts as active. */
export function readStatus(v) {
    return /suspend|inactive|left|block|disabled/i.test(clean(v)) ? 'suspended' : 'active';
}

// ---------- reading an Excel sheet ----------

// Only these columns are ever read. Every other column (such as Password) is left out.
const COLUMNS = {
    name: ['student name', 'name', 'full name', 'student full name', 'student'],
    institute: ['class / institute', 'class/institute', 'institute', 'institute name', 'institution', 'coaching'],
    subGroup: ['group (batch)', 'group(batch)', 'sub-group', 'sub group', 'subgroup', 'group', 'batch', 'group / batch'],
    class: ['class', 'grade', 'standard', 'class / grade'],
    id: ['student id', 'id', 'student code', 'roll number', 'roll no', 'roll no.'],
    status: ['status']
};

/**
 * Reads the rows of a sheet (an array of arrays, as SheetJS gives with { header: 1 }).
 * Returns { students, skipped: [{ row, name, reason }], unused: [column titles], error }.
 */
export function readStudentRows(rows = []) {
    const headerAt = rows.slice(0, 15).findIndex(r => (r || []).some(c => COLUMNS.name.includes(lower(c))));
    if (headerAt === -1) return { students: [], skipped: [], unused: [], error: 'No "Student Name" column was found in this file.' };

    const titles = rows[headerAt].map(lower);
    const at = {};
    Object.entries(COLUMNS).forEach(([field, names]) => {
        const hit = names.find(n => titles.includes(n));
        at[field] = hit === undefined ? -1 : titles.indexOf(hit);
    });
    if (at.institute === -1) return { students: [], skipped: [], unused: [], error: 'No "Institute" column was found in this file.' };
    const used = new Set(Object.values(at));
    const unused = rows[headerAt].map(clean).filter((t, i) => t && t !== '#' && !used.has(i));

    const students = [], skipped = [], seen = new Map();
    rows.slice(headerAt + 1).forEach((r, i) => {
        const cell = (field) => (at[field] === -1 ? '' : cellText((r || [])[at[field]]));
        const row = headerAt + i + 2;
        const name = cell('name');
        if (!name) {
            if ((r || []).some(c => clean(c))) skipped.push({ row, name: '', reason: 'no name' });
            return;
        }
        const institute = cell('institute');
        if (!institute) { skipped.push({ row, name, reason: 'no institute' }); return; }
        const student = {
            name, id: cell('id'), institute, subGroup: cell('subGroup') || institute,
            class: readClass(cell('class')), status: readStatus(cell('status'))
        };
        const same = seen.get(matchKey(student));
        if (same) { skipped.push({ row, name, reason: `same student as row ${same}` }); return; }
        seen.set(matchKey(student), row);
        students.push({ ...student, row });
    });
    return { students, skipped, unused, error: students.length || skipped.length ? '' : 'This sheet has no students in it.' };
}

// ---------- matching and saving ----------

/** The same student in a file and in the list: by Student ID, or by name + group when there is no ID. */
export function matchKey(s) {
    return clean(s?.id) ? `id:${lower(s.id)}` : `name:${lower(s?.name)}\u0001${groupKey(s)}`;
}

/** Splits students from a file into new ones and ones already in the list (which are left as they are). */
export function planImport(list, incoming) {
    const known = new Set(list.map(matchKey));
    // A student saved without an ID is still the same student when a newer file gives the ID
    const knownNoId = new Set(list.filter(s => !clean(s.id)).map(s => matchKey({ ...s, id: '' })));
    const isKnown = (s) => known.has(matchKey(s)) || knownNoId.has(matchKey({ ...s, id: '' }));
    return { fresh: incoming.filter(s => !isKnown(s)), known: incoming.filter(isKnown) };
}

/** The name a student is saved under: the Student ID, or a made-up key when there is none. */
export function newStudentKey(s, taken = new Set()) {
    const base = clean(s.id).replace(/[^A-Za-z0-9_-]+/g, '_') || `n_${lower(s.name).replace(/[^a-z0-9]+/g, '_') || 'student'}`;
    let key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
    return key;
}

/** The fields saved for a student, and nothing else. */
export function studentRecord(s) {
    return {
        name: clean(s.name), id: clean(s.id), institute: clean(s.institute), subGroup: clean(s.subGroup) || clean(s.institute),
        class: STUDENT_CLASSES.includes(s.class) ? s.class : '', status: s.status === 'suspended' ? 'suspended' : 'active',
        history: Array.isArray(s.history) ? s.history : [],
        ...(s.added ? { added: String(s.added) } : {})   // when the student was put in the list
    };
}

/**
 * The student after moving to another group. The old group is kept in `history` with the
 * date it ended, so a test taken before the move can still be put in the old group.
 * With `follow` nothing is kept: every result of the student goes to the new group.
 */
export function movedStudent(s, target, { when = new Date(), follow = false } = {}) {
    const next = { institute: clean(target.institute), subGroup: clean(target.subGroup) || clean(target.institute) };
    const record = studentRecord(s);
    if (groupKey(record) === groupKey(next)) return { ...record, ...next };
    return { ...record, ...next, history: follow ? [] : [...record.history, { institute: record.institute, subGroup: record.subGroup, until: when.toISOString() }] };
}

/** The group a student was in at a given time. */
export function groupAt(s, when) {
    const t = new Date(when).getTime();
    const past = (s.history || []).filter(h => new Date(h.until).getTime() > t).sort((a, b) => new Date(a.until) - new Date(b.until))[0];
    return past ? { institute: past.institute, subGroup: past.subGroup } : { institute: s.institute, subGroup: s.subGroup };
}

const nameKey = (s) => lower(s?.name ?? s);

/** Another student with the same name (analysis goes by name, so their results would mix). */
export function sameNameStudent(list, name, exceptKey = null) {
    return list.find(s => s.key !== exceptKey && nameKey(s) === nameKey(name)) || null;
}

/**
 * Finds the student a paper belongs to by the name written on it.
 * Looks in the test's groups first, then in the whole list.
 *   { status: 'match', student }  exactly one student has this name
 *   { status: 'maybe', student }  one student's name is close ("Ashish" / "Ashish Rai"): ask
 *   { status: 'many', students }  more than one student has this name: ask
 *   { status: 'none' }            nobody
 */
export function matchStudent(name, list, groups = []) {
    const wanted = nameKey(name);
    if (!wanted) return { status: 'none' };
    const keys = new Set(groups.map(groupKey));
    const inTest = list.filter(s => keys.has(groupKey(s)));
    for (const pool of [inTest, list]) {
        const exact = pool.filter(s => nameKey(s) === wanted);
        if (exact.length === 1) return { status: 'match', student: exact[0] };
        if (exact.length > 1) return { status: 'many', students: exact };
    }
    const close = inTest.filter(s => nameKey(s).startsWith(`${wanted} `) || wanted.startsWith(`${nameKey(s)} `));
    return close.length === 1 ? { status: 'maybe', student: close[0] } : { status: 'none' };
}

/** What a result saves about its student. */
export function studentResultFields(student) {
    const { institute, subGroup } = student;
    return { studentName: student.name, studentRef: student.key, institute, subGroup, batch: groupLabel(student) };
}

/** Institutes with their sub-groups and how many students are in each, in alphabetical order. */
export function groupTree(list) {
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const institutes = new Map();
    list.forEach(s => {
        const inst = institutes.get(lower(s.institute)) || { name: clean(s.institute), count: 0, subs: new Map() };
        const sub = inst.subs.get(lower(s.subGroup)) || { name: clean(s.subGroup), count: 0 };
        inst.count += 1; sub.count += 1;
        inst.subs.set(lower(s.subGroup), sub);
        institutes.set(lower(s.institute), inst);
    });
    return [...institutes.values()].sort(byName).map(i => ({ ...i, subs: [...i.subs.values()].sort(byName) }));
}

/** Uses the spelling already in the list, so "velocity" typed by hand does not make a second institute. */
export function sameSpelling(list, target) {
    const inst = groupTree(list).find(i => lower(i.name) === lower(target.institute));
    const institute = inst ? inst.name : clean(target.institute);
    const typedSub = clean(target.subGroup) || institute;
    const sub = inst?.subs.find(x => lower(x.name) === lower(typedSub));
    return { institute, subGroup: sub ? sub.name : typedSub };
}
