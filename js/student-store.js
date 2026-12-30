/**
 * Loads the student list (`studentList/main`, 1 read) for every page that needs it.
 * Only administrators may read it, so student pages must never use this file.
 */
import { db } from '../firebase-config.js';
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";
import { studentRecord } from './student-list.js?v=3';

export const studentListRef = () => doc(db, 'studentList', 'main');
let cached = null;

/** Reads the list from the database. Throws when it cannot (for example, no permission). */
export async function readStudents() {
    const snap = await getDoc(studentListRef());
    const saved = snap.exists() ? (snap.data().students || {}) : {};
    const students = Object.entries(saved)
        .map(([key, s]) => ({ key, ...studentRecord(s) }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    cached = Promise.resolve(students);
    // Open forms on this page show the new list at once (session-manager.js: groups of a test)
    window.dispatchEvent(new CustomEvent('students-loaded', { detail: students }));
    return students;
}

/** The list, read once per page visit; [] when it cannot be read, so other features keep working. */
export function loadStudents() {
    cached ||= readStudents().catch(err => {
        console.warn('Student list not available:', err.message);
        cached = null;
        return [];
    });
    return cached;
}
