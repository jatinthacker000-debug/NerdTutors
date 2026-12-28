import { formatExamName } from './student-progress-chart.js';
import { getNerdAuthHeaders, apiUrl } from './client-auth.js';
import { getQuestionTopic, shortAnswerNote } from './report-card/report-builder.js?v=13';
import { studentKey, latestAttempts, bandOf, WEAK_BELOW, STRONG_FROM } from './analysis-rules.js?v=1';
import { inGroup } from './group-utils.js?v=4';
// ============================================
// QUESTION PERFORMANCE MATRIX MODULE
// Generates and manages the Question-by-Student Marks Grid
// with full cross-sectional analytics, drawer flyouts, and CSV export.
// ============================================

const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(str) {
    if (!str && str !== 0) return '';
    return String(str).replace(/[&<>"']/g, c => HTML_ESCAPE_MAP[c]);
}
if (typeof window !== 'undefined') {
    window.escapeHtml = escapeHtml;
}

let matrixState = {
    results: [],
    sessions: [],
    questionMap: new Map(), // qNum -> { maxMarks, text, responses: Map(studentKey -> response) }
    studentList: [], // [ { id, name, batch, totalScore, maxMarks, percentage } ]
    questionList: [], // [ qNum ] sorted naturally
    activeDrawerData: null,
    testPick: new Set() // session ids ticked in "📋 Choose tests" (empty = all tests)
};

/**
 * Initialize Matrix Module with reference to appState
 */
export function initQuestionMatrix(appState, sessionsList = [], db = null, firestoreUtils = null) {
    matrixState.results = appState.testResults || [];
    matrixState.sessions = sessionsList || [];
    matrixState.db = db;
    matrixState.firestoreUtils = firestoreUtils;

    setupMatrixDomListeners(appState);
    populateMatrixSessionDropdown();
    renderQuestionMatrix();
}

/**
 * Canonical Normalizer for Academic Question Identifiers:
 * Unifies formatting variances so matrix rows never fragment:
 * - "Question 1", "Q.1", "Q 1" -> "Q1"
 * - "Q2a", "Q2(a)", "Q2.a", "Q2-a", "Q2 A" -> "Q2(a)"
 * - "Q2b", "Q2(b)", "Q2.b", "Q2-b" -> "Q2(b)"
 * - "Q5i", "Q5(i)", "Q5.i", "Q5-i", "Q5 (I)" -> "Q5(i)"
 * - "Q5ii", "Q5(ii)", "Q5.ii" -> "Q5(ii)"
 * - "Q17a(i)", "Q17(a)(i)" -> "Q17(a)(i)"
 */
export function normalizeQuestionNumber(raw) {
    if (!raw && raw !== 0) return '';
    let str = String(raw).trim();
    if (!str) return '';

    // Standardize 'Question' prefix to 'Q'
    str = str.replace(/^Question\s*/i, 'Q');

    // Case 1: Q<number> with roman numeral subpart: Q5i, Q5(i), Q5.i, Q5-i, Q5 (ii), Q5(I), Q5II, Q5iv -> Q5(i), Q5(ii), Q5(iv)
    const mRoman = str.match(/^Q\s*(\d+)\s*[._\s-]?\(?([ivxIVX]+)\)?$/i);
    if (mRoman) {
        return `Q${mRoman[1]}(${mRoman[2].toLowerCase()})`;
    }

    // Case 2a: Q<number>(<letter>)(<roman or number>) e.g. Q17a(i), Q17(a)(i), Q17(a)(1) -> Q17(a)(i), Q17(a)(1)
    const mMulti1 = str.match(/^Q\s*(\d+)\s*[._\s-]?\(?([a-zA-Z])\)?\s*[._\s-]?\(?([ivxIVX]+|\d+)\)?$/i);
    if (mMulti1) {
        return `Q${mMulti1[1]}(${mMulti1[2].toLowerCase()})(${mMulti1[3].toLowerCase()})`;
    }

    // Case 2b: Q<number>(<roman>)(<letter>) e.g. Q17(i)(a), Q17i(a) -> Q17(i)(a)
    const mMulti2 = str.match(/^Q\s*(\d+)\s*[._\s-]?\(?([ivxIVX]+)\)?\s*[._\s-]?\(?([a-zA-Z])\)?$/i);
    if (mMulti2) {
        return `Q${mMulti2[1]}(${mMulti2[2].toLowerCase()})(${mMulti2[3].toLowerCase()})`;
    }

    // Case 3: Q<number> with single letter subpart e.g. Q2a, Q2(a), Q2.a, Q2 - a, Q2A, Q2(A) -> Q2(a)
    const mLetter = str.match(/^Q\s*(\d+)\s*[._\s-]?\(?([a-zA-Z])\)?$/);
    if (mLetter) {
        return `Q${mLetter[1]}(${mLetter[2].toLowerCase()})`;
    }

    // Case 4: Q<number> with numeric subpart e.g. Q10.1, Q10(1) -> Q10(1)
    const mNumSub = str.match(/^Q\s*(\d+)\s*[._\s-]\(?(\d+)\)?$/);
    if (mNumSub) {
        return `Q${mNumSub[1]}(${mNumSub[2]})`;
    }

    // Case 5: Q.1, Q 1, Q-1, Q1 -> Q1
    const mBasic = str.match(/^Q\s*[._\s-]*(\d+)$/i);
    if (mBasic) {
        return `Q${mBasic[1]}`;
    }

    return str;
}

const ROMAN_MAP = {
    '(i)': 1, '(ii)': 2, '(iii)': 3, '(iv)': 4, '(v)': 5,
    '(vi)': 6, '(vii)': 7, '(viii)': 8, '(ix)': 9, '(x)': 10,
    'i': 1, 'ii': 2, 'iii': 3, 'iv': 4, 'v': 5,
    'vi': 6, 'vii': 7, 'viii': 8, 'ix': 9, 'x': 10
};

/**
 * Natural sort for academic question numbers:
 * Handles Q1, Q2 ... Q10, Q17(i), Q17(ii), Q34b(i), Section A, Section B
 */
export function naturalQuestionSort(a, b) {
    const parseQ = (str) => {
        const match = String(str).match(/^([a-zA-Z]*)\s*(\d+)?\s*(.*)$/);
        if (!match) return { prefix: String(str), num: 0, sub: '' };
        return {
            prefix: (match[1] || '').toUpperCase(),
            num: match[2] ? parseInt(match[2], 10) : 0,
            sub: (match[3] || '').trim().toLowerCase()
        };
    };

    const pa = parseQ(a);
    const pb = parseQ(b);

    if (pa.prefix !== pb.prefix) {
        return pa.prefix.localeCompare(pb.prefix);
    }
    if (pa.num !== pb.num) {
        return pa.num - pb.num;
    }

    // Roman numeral sub-parts comparison (e.g. (iv) before (v), (ix) before (x))
    const romanA = ROMAN_MAP[pa.sub];
    const romanB = ROMAN_MAP[pb.sub];
    if (romanA !== undefined && romanB !== undefined) {
        return romanA - romanB;
    }

    return pa.sub.localeCompare(pb.sub);
}

/**
 * Populate Test Session dropdown based on Class and Subject filters
 */
export function populateMatrixSessionDropdown(sessions) {
    if (sessions) matrixState.sessions = sessions;
    const sessionSelect = document.getElementById('matrixSessionFilter');
    if (!sessionSelect) return;

    const classVal = document.getElementById('matrixClassFilter')?.value || 'all';
    const subjectVal = document.getElementById('matrixSubjectFilter')?.value || 'all';

    let filtered = matrixState.sessions;
    if (classVal !== 'all') {
        filtered = filtered.filter(s => s.class === classVal);
    }
    if (subjectVal !== 'all') {
        filtered = filtered.filter(s => s.subject === subjectVal);
    }

    let html = '<option value="all">All Test Sessions (Combined View)</option>';
    filtered.forEach(s => {
        const setTag = s.examSet && s.examSet !== 'Standard / All' ? ` - ${s.examSet}` : '';
        html += `<option value="${escapeHtml(s.id)}">${escapeHtml(formatExamName(s.name))}${escapeHtml(setTag)} (${escapeHtml(s.class)} - ${escapeHtml(s.subject)})</option>`;
    });

    sessionSelect.innerHTML = html;
}

/**
 * Synchronize Class <-> Subject options for Matrix filter
 */
export function syncMatrixSubjectFilter() {
    const subFilter = document.getElementById('matrixSubjectFilter');
    if (!subFilter) return;

    const classVal = document.getElementById('matrixClassFilter')?.value || 'all';
    let options = [];

    if (classVal === 'Class 10th') {
        options = [
            { value: 'all', label: 'All Subjects (Class 10th)' },
            { value: 'Social Science', label: 'Social Science' },
            { value: 'Mathematics', label: 'Mathematics' }
        ];
    } else if (classVal === 'Class 12th') {
        options = [
            { value: 'all', label: 'All Subjects (Class 12th)' },
            { value: 'Economics', label: 'Economics' },
            { value: 'Business Studies', label: 'Business Studies' },
            { value: 'Accountancy', label: 'Accountancy' }
        ];
    } else {
        options = [
            { value: 'all', label: 'All Subjects' },
            { value: 'Economics', label: 'Economics' },
            { value: 'Business Studies', label: 'Business Studies' },
            { value: 'Accountancy', label: 'Accountancy' },
            { value: 'Social Science', label: 'Social Science' },
            { value: 'Mathematics', label: 'Mathematics' }
        ];
    }

    const current = subFilter.value;
    subFilter.innerHTML = options.map(o => `<option value="${o.value}">${o.label}</option>`).join('');
    if (options.some(o => o.value === current)) {
        subFilter.value = current;
    } else {
        subFilter.value = 'all';
    }
}

/**
 * Resolves curriculum topic for a question from AI topicMap, metadata, or text
 */
export function resolveQuestionTopic(qNum, qRecord, activeSession, allSessions = []) {
    if (!qNum) return 'General Concept';

    // 1. Direct on question record
    if (qRecord && qRecord.topic) return qRecord.topic;

    // 2. Marking-scheme mapping first, then the AI topic map (using its subtopic when the AI
    //    put every question under one broad heading). Shared with the report cards.
    if (activeSession) {
        const resolved = getQuestionTopic(qNum, activeSession);
        if (resolved && resolved.topic) return resolved.topic;
    }

    // 2. Lookup helper in a topicMap
    const checkTopicMap = (tMap) => {
        if (!tMap || typeof tMap !== 'object') return null;
        let tInfo = tMap[qNum] || tMap[qNum.toUpperCase()] || tMap[qNum.toLowerCase()];
        if (!tInfo) {
            const digits = qNum.match(/\d+/)?.[0];
            if (digits) {
                tInfo = tMap[`Q${digits}`] || tMap[digits] || tMap[`Question ${digits}`];
            }
        }
        if (!tInfo) {
            const baseQ = qNum.match(/^Q\d+/)?.[0];
            tInfo = baseQ ? (tMap[baseQ] || tMap[baseQ.toLowerCase()] || tMap[baseQ.toUpperCase()]) : null;
        }
        if (!tInfo) {
            const digits = qNum.match(/\d+/)?.[0];
            if (digits) {
                const foundK = Object.keys(tMap).find(k => k.match(new RegExp(`(^|\\D)${digits}(\\D|$)`)));
                if (foundK) tInfo = tMap[foundK];
            }
        }
        if (tInfo) {
            if (typeof tInfo === 'string') return tInfo;
            if (tInfo.topic) return tInfo.topic;
            if (tInfo.chapter) return tInfo.chapter;
        }
        return null;
    };

    if (activeSession && activeSession.topicMap) {
        const found = checkTopicMap(activeSession.topicMap);
        if (found) return found;
    }

    if (Array.isArray(allSessions)) {
        for (const sess of allSessions) {
            if (sess && sess.topicMap) {
                const resolved = getQuestionTopic(qNum, sess);
                if (resolved && resolved.topic) return resolved.topic;
                const found = checkTopicMap(sess.topicMap);
                if (found) return found;
            }
        }
    }

    // 3. Fallback: If topic data is unavailable, display a clean dash '-' instead of question text
    return '-';
}

/**
 * Apply the matrix filter controls (class, subject, session, batch, search) to all results
 */
/**
 * Class & subject of a result are taken from its test session (the source of truth).
 * The value stored on the result is used only when the session cannot be found,
 * because older batch syncs stored a fallback class (e.g. "Class 12th") on Class 10 tests.
 */
export function resolveResultClassSubject(r, sessions = matrixState.sessions) {
    const sess = (r && r.sessionId && Array.isArray(sessions)) ? sessions.find(s => s && s.id === r.sessionId) : null;
    return {
        class: (sess && sess.class) || (r && r.class) || '',
        subject: (sess && sess.subject) || (r && r.subject) || ''
    };
}

/** Tests offered in "📋 Choose tests": the same list as the Test Session dropdown (Class/Subject aware). */
function testPickCandidates() {
    const classVal = document.getElementById('matrixClassFilter')?.value || 'all';
    const subjectVal = document.getElementById('matrixSubjectFilter')?.value || 'all';
    let list = matrixState.sessions || [];
    if (classVal !== 'all') list = list.filter(s => s.class === classVal);
    if (subjectVal !== 'all') list = list.filter(s => s.subject === subjectVal);
    return list;
}

/** Chosen tests that are still offered under the current Class/Subject. */
function effectiveTestPick() {
    const ids = new Set(testPickCandidates().map(s => s.id));
    return new Set([...matrixState.testPick].filter(id => ids.has(id)));
}

/**
 * The one test the matrix is showing, or 'all'. A single ticked test in
 * Combined View counts as that test (so topics and drill-downs use it).
 */
export function getEffectiveSessionId() {
    const sessionVal = document.getElementById('matrixSessionFilter')?.value || 'all';
    if (sessionVal !== 'all') return sessionVal;
    const picked = effectiveTestPick();
    return picked.size === 1 ? [...picked][0] : 'all';
}

export function getFilteredMatrixResults() {
    const classVal = document.getElementById('matrixClassFilter')?.value || 'all';
    const subjectVal = document.getElementById('matrixSubjectFilter')?.value || 'all';
    const sessionVal = document.getElementById('matrixSessionFilter')?.value || 'all';
    const batchVal = document.getElementById('matrixBatchFilter')?.value || 'all';
    const searchVal = (document.getElementById('matrixStudentSearch')?.value || '').toLowerCase().trim();

    let filteredResults = matrixState.results || [];

    if (classVal !== 'all') {
        filteredResults = filteredResults.filter(r => resolveResultClassSubject(r).class === classVal);
    }
    if (subjectVal !== 'all') {
        filteredResults = filteredResults.filter(r => resolveResultClassSubject(r).subject === subjectVal);
    }
    if (sessionVal !== 'all') {
        filteredResults = filteredResults.filter(r => r.sessionId === sessionVal);
    } else {
        // Combined View narrowed with "📋 Choose tests" (none ticked = every test)
        const pickedTests = effectiveTestPick();
        if (pickedTests.size) filteredResults = filteredResults.filter(r => pickedTests.has(r.sessionId));
    }
    if (batchVal !== 'all') {
        filteredResults = filteredResults.filter(r => inGroup(r.batch || r.targetGroup, batchVal));
    }
    if (searchVal) {
        filteredResults = filteredResults.filter(r => (r.studentName || '').toLowerCase().includes(searchVal));
    }
    return filteredResults;
}

/**
 * Keep only the latest attempt per student per session
 */
export function dedupeLatestAttempts(results) {
    // Shared rule: name ignores capitals and extra spaces; latest attempt per test wins
    return latestAttempts(results).latest;
}

/**
 * Build qNum -> { qNum, maxMarks, text, responses: Map(resultId -> response) }
 */
export function buildQuestionIndex(studentResults) {
    const questionIndex = new Map();

    studentResults.forEach(studentResult => {
        const items = studentResult.breakdown || studentResult.results || studentResult.answers || [];
        if (!Array.isArray(items)) return;
        items.forEach(qItem => {
            const rawQ = qItem.questionNumber || qItem.qNum || qItem.number || '';
            const qNum = normalizeQuestionNumber(rawQ);
            if (!qNum) return;

            if (!questionIndex.has(qNum)) {
                questionIndex.set(qNum, {
                    qNum: qNum,
                    maxMarks: Number(qItem.maxMarks) || 1,
                    text: qItem.questionText || qItem.text || '',
                    responses: new Map()
                });
            }

            const qRecord = questionIndex.get(qNum);
            // Update maxMarks if finite and > 0
            if (Number(qItem.maxMarks) > 0) {
                qRecord.maxMarks = Math.max(qRecord.maxMarks, Number(qItem.maxMarks));
            }
            if (!qRecord.text && (qItem.questionText || qItem.text)) {
                qRecord.text = qItem.questionText || qItem.text;
            }

            qRecord.responses.set(studentResult.id, {
                studentId: studentResult.id,
                studentName: studentResult.studentName,
                sessionName: studentResult.sessionName || 'Exam Session',
                score: Number(qItem.score) || 0,
                maxMarks: Number(qItem.maxMarks) || qRecord.maxMarks,
                feedback: qItem.feedback || 'No remarks provided.',
                studentAnswerText: qItem.studentAnswerText || qItem.studentAnswer || (studentResult.reportStyle === 'short' ? shortAnswerNote(qItem) : '(No written text recorded)'),
                improvements: qItem.improvements || [],
                questionText: qItem.questionText || qItem.text || ''
            });
        });
    });
    mergeChoiceVariants(questionIndex);
    return questionIndex;
}

/**
 * Internal-choice (OR) questions: each student answers only one alternative, and the grader
 * may label it Q6, Q6(i) or Q6(ii) from one script to the next. Left alone, each label becomes
 * its own column, with "-" for every student whose answer sits under another label.
 *
 * Labels that share a parent (Q6 / Q6(i) / Q6(ii) -> Q6; Q17(a)(i) / Q17(a)(ii) -> Q17(a)) are
 * folded into one question when:
 *  - no student has an entry under more than one of them (compulsory sub-parts such as Q3(a)
 *    and Q3(b) are answered together, so they are never folded), and
 *  - they all carry the same marks (OR alternatives are always worth the same).
 * Each response keeps the label it was graded under (originalQNum) and the alternative it
 * shows, e.g. "(ii)" (option; empty when the grader wrote just the bare number).
 */
export function mergeChoiceVariants(questionIndex) {
    const parentOf = (label) => {
        const m = String(label).match(/^(Q\d+(?:\([^()]+\))*)\(([^()]+)\)$/);
        return m ? m[1] : null;
    };

    // Repeat so nested choices (Q17(a)(i)/(ii)) fold first, then their parent can be checked.
    for (let pass = 0; pass < 3; pass++) {
        const groups = new Map();
        questionIndex.forEach((rec, label) => {
            const parent = parentOf(label);
            if (!parent) return;
            if (!groups.has(parent)) groups.set(parent, new Set());
            groups.get(parent).add(label);
        });
        // A bare label (Q6) belongs with its suffixed variants (Q6(i), Q6(ii)).
        groups.forEach((labels, parent) => {
            if (questionIndex.has(parent)) labels.add(parent);
        });

        let changed = false;
        groups.forEach((labelSet, parent) => {
            const labels = Array.from(labelSet).sort(naturalQuestionSort);
            if (labels.length < 2) return;
            const recs = labels.map(l => questionIndex.get(l));

            const marks = new Set(recs.map(r => Number(r.maxMarks) || 0));
            if (marks.size !== 1) return;

            const seen = new Set();
            for (const rec of recs) {
                for (const id of rec.responses.keys()) {
                    if (seen.has(id)) return;
                    seen.add(id);
                }
            }

            const merged = {
                qNum: parent,
                maxMarks: recs[0].maxMarks,
                text: (recs.find(r => r.text) || {}).text || '',
                topic: recs.length && recs.every(r => r.topic && r.topic === recs[0].topic) ? recs[0].topic : undefined,
                isChoice: true,
                choiceLabels: labels,
                responses: new Map()
            };
            if (!merged.topic) delete merged.topic;

            labels.forEach((label, i) => {
                const rec = recs[i];
                const option = label === parent ? '' : label.slice(parent.length);
                rec.responses.forEach((resp, id) => {
                    merged.responses.set(id, {
                        ...resp,
                        originalQNum: resp.originalQNum || label,
                        option: resp.option ? option + resp.option : option,
                        questionText: resp.questionText || rec.text || ''
                    });
                });
                questionIndex.delete(label);
            });
            questionIndex.set(parent, merged);
            changed = true;
        });
        if (!changed) break;
    }
    return questionIndex;
}

/**
 * Apply the "Question Filter" dropdown mode to a sorted list of question numbers
 */
export function applyQuestionTypeFilter(sortedQuestions, questionIndex, mode) {
    const classAvgBelow = (threshold) => qNum => {
        const q = questionIndex.get(qNum);
        if (!q) return false;
        let earned = 0;
        let possible = 0;
        q.responses.forEach(resp => {
            earned += Number(resp.score) || 0;
            possible += Number(resp.maxMarks) || q.maxMarks || 1;
        });
        return possible > 0 && (earned / possible) < threshold;
    };

    if (mode === 'weak') return sortedQuestions.filter(classAvgBelow(WEAK_BELOW / 100));
    if (mode === 'critical') return sortedQuestions.filter(classAvgBelow(STRONG_FROM / 100));
    if (mode === 'mcq') return sortedQuestions.filter(qNum => questionIndex.get(qNum)?.maxMarks === 1);
    if (mode === 'subjective') return sortedQuestions.filter(qNum => questionIndex.get(qNum)?.maxMarks > 1);
    if (mode === 'mistakes') {
        // Include question if at least one student scored less than maxMarks
        return sortedQuestions.filter(qNum => {
            const q = questionIndex.get(qNum);
            return q && Array.from(q.responses.values()).some(resp => (Number(resp.score) || 0) < (Number(resp.maxMarks) || q.maxMarks));
        });
    }
    if (mode === 'full') {
        // Include question only if every student scored full marks
        return sortedQuestions.filter(qNum => {
            const q = questionIndex.get(qNum);
            if (!q) return false;
            const resps = Array.from(q.responses.values());
            return resps.length > 0 && resps.every(resp => (Number(resp.score) || 0) >= (Number(resp.maxMarks) || q.maxMarks));
        });
    }
    return sortedQuestions;
}

/**
 * Master Render Engine for Question Matrix
 */
export function renderQuestionMatrix(results) {
    if (results) matrixState.results = results;
    try { updateTestPickUi(); } catch (_) {}
    try { updatePdfPickUi(); } catch (_) {}

    const tableHead = document.getElementById('matrixTableHead');
    const tableBody = document.getElementById('matrixTableBody');
    const tableFoot = document.getElementById('matrixTableFoot');
    const emptyState = document.getElementById('matrixEmptyState');
    const tableWrapper = document.getElementById('matrixTableWrapper');

    if (!tableHead || !tableBody || !tableFoot) return;

    // 1. Read Filter Controls
    const classVal = document.getElementById('matrixClassFilter')?.value || 'all';
    const subjectVal = document.getElementById('matrixSubjectFilter')?.value || 'all';
    const sessionVal = document.getElementById('matrixSessionFilter')?.value || 'all';
    const batchVal = document.getElementById('matrixBatchFilter')?.value || 'all';
    const searchVal = (document.getElementById('matrixStudentSearch')?.value || '').toLowerCase().trim();
    const qTypeVal = document.getElementById('matrixQuestionTypeFilter')?.value || 'all';

    // 2. Filter Results Dataset
    const filteredResults = getFilteredMatrixResults();

    // 3. Handle Empty State
    if (!filteredResults || filteredResults.length === 0) {
        tableHead.innerHTML = '';
        tableBody.innerHTML = '';
        tableFoot.innerHTML = '';
        if (emptyState) emptyState.style.display = 'block';
        updateMatrixKpis([], []);
        return;
    }

    if (emptyState) emptyState.style.display = 'none';

    // 4. Map Unique Students & deduplicate latest attempt per student in session
    const activeStudents = dedupeLatestAttempts(filteredResults);
    // Sort students alphabetically
    activeStudents.sort((a, b) => (a.studentName || '').localeCompare(b.studentName || ''));

    // 5. Extract and Index All Questions Across Student Evaluations
    const questionIndex = buildQuestionIndex(activeStudents);

    // 6. Sort Question Numbers Naturally
    let sortedQuestions = Array.from(questionIndex.keys()).sort(naturalQuestionSort);

    // Filter questions based on Question Filter mode
    sortedQuestions = applyQuestionTypeFilter(sortedQuestions, questionIndex, qTypeVal);

    // Update KPI Cards
    updateMatrixKpis(activeStudents, sortedQuestions, questionIndex);

    const activeSession = matrixState.sessions.find(s => s.id === getEffectiveSessionId());
    matrixState.lastQuestionIndex = questionIndex;
    matrixState.activeSession = activeSession;
    matrixState.activeStudents = activeStudents;

    // 7. Render Matrix Header (<thead>)
    let theadHtml = `
        <tr>
            <th class="th-question">Question No.</th>
            <th class="th-topic">Topic</th>
    `;

    activeStudents.forEach(st => {
        const batchTag = st.batch || st.targetGroup || 'Both';
        const totalScored = st.score !== undefined ? st.score : (st.totalScore || 0);
        const maxMarks = st.maxMarks || 40;
        theadHtml += `
            <th class="th-student" data-student-name="${encodeURIComponent(st.studentName)}" style="cursor: pointer;" title="Click to load progress chart for ${escapeHtml(st.studentName)}">
                <div style="font-size: 0.95rem; font-weight: 700; color: #1e293b;">${escapeHtml(st.studentName)}</div>
                <div style="margin-top: 0.2rem; display: flex; align-items: center; justify-content: center; gap: 0.35rem;">
                    <span style="background: #e0f2fe; color: #0369a1; padding: 1px 6px; border-radius: 4px; font-size: 0.72rem; font-weight: 700;">${escapeHtml(batchTag)}</span>
                    <span style="font-size: 0.75rem; color: #475569; font-weight: 800;">${totalScored}/${maxMarks}</span>
                </div>
            </th>
        `;
    });

    theadHtml += `
            <th class="th-avg">Class Avg</th>
        </tr>
    `;
    tableHead.innerHTML = theadHtml;
    tableHead.onclick = (e) => {
        const th = e.target.closest('.th-student');
        if (th && th.dataset.studentName) {
            const studentName = decodeURIComponent(th.dataset.studentName);
            if (typeof window.setStudentProgressName === 'function') {
                window.setStudentProgressName(studentName);
            }
        }
    };

    // 8. Render Matrix Body (<tbody>)
    let tbodyHtml = '';

    sortedQuestions.forEach(qNum => {
        const qRecord = questionIndex.get(qNum);
        const maxM = qRecord.maxMarks;
        const topicName = resolveQuestionTopic(qNum, qRecord, activeSession, matrixState.sessions);

        let questionTotalEarned = 0;
        let questionTotalPossible = 0;
        let studentCountForQ = 0;

        let rowCells = '';

        activeStudents.forEach(st => {
            const resp = qRecord.responses.get(st.id);

            if (resp) {
                const score = resp.score;
                const max = resp.maxMarks || maxM;
                const qPct = max > 0 ? (score / max) * 100 : 0;
                questionTotalEarned += score;
                questionTotalPossible += max;
                studentCountForQ++;

                let tdClass = 'td-score-white';
                let symbol = '✓';

                const cellBand = bandOf(qPct);
                if (cellBand === 'weak') {
                    // Weak (below 50%): ENTIRE BOX IS RED
                    tdClass = 'td-score-red';
                    symbol = score <= 0 ? '✗' : '!';
                } else if (cellBand === 'average') {
                    // Average (50–74%): ENTIRE BOX IS LIGHT (soft pastel amber/yellow)
                    tdClass = 'td-score-light';
                    symbol = '!';
                } else {
                    // Strong (75%+): ENTIRE BOX IS WHITE
                    tdClass = 'td-score-white';
                    symbol = '✓';
                }

                // Attach payload for drawer on click
                const payloadKey = `resp_${st.id}_${encodeURIComponent(qNum)}`;
                window._matrixDrawerCache = window._matrixDrawerCache || {};
                window._matrixDrawerCache[payloadKey] = {
                    ...resp,
                    qNum,
                    questionText: resp.questionText || qRecord.text
                };
                const optTag = qRecord.isChoice && resp.option
                    ? `<span class="cell-opt" style="font-size: 0.68rem; font-weight: 700; color: #64748b; margin-left: 2px;" title="Option attempted: ${escapeHtml(resp.originalQNum || '')}">${escapeHtml(resp.option)}</span>`
                    : '';

                rowCells += `
                    <td class="matrix-cell ${tdClass}" onclick="window.openMatrixDrawerByKey('${payloadKey}')" title="Click to view details: ${score}/${max} (${qPct.toFixed(0)}%)${resp.originalQNum ? ' · answered ' + escapeHtml(resp.originalQNum) : ''}">
                        <div class="matrix-cell-content">
                            <span class="cell-symbol">${symbol}</span>
                            <span class="cell-score">${score}/${max}</span>${optTag}
                        </div>
                    </td>
                `;
            } else {
                rowCells += `
                    <td class="matrix-cell td-score-empty">
                        <span class="score-empty" title="Question not in evaluated paper">-</span>
                    </td>
                `;
            }
        });

        // Calculate Question Class Average
        let avgPct = 0;
        let avgColor = '#64748b';
        if (questionTotalPossible > 0) {
            avgPct = Math.round((questionTotalEarned / questionTotalPossible) * 100);
            if (avgPct >= STRONG_FROM) avgColor = '#15803d';
            else if (avgPct >= WEAK_BELOW) avgColor = '#b45309';
            else avgColor = '#b91c1c';
        }

        const topicCellHtml = topicName && topicName !== '-'
            ? `<td class="td-topic" title="${escapeHtml(topicName)}"><span class="matrix-topic-pill">${escapeHtml(topicName)}</span></td>`
            : `<td class="td-topic" style="text-align: center; color: #94a3b8; font-weight: normal;">-</td>`;

        tbodyHtml += `
            <tr>
                <td class="td-question">
                    <span style="font-weight: 800; color: #1e293b;">${escapeHtml(qNum)}</span>
                    <span style="background: #f1f5f9; color: #475569; padding: 2px 5px; border-radius: 4px; font-size: 0.72rem; font-weight: 700; margin-left: 4px;">${maxM}M</span>
                    ${qRecord.isChoice ? `<span style="background: #ede9fe; color: #6d28d9; padding: 2px 5px; border-radius: 4px; font-size: 0.68rem; font-weight: 800; margin-left: 4px;" title="Internal choice: students answered one of ${escapeHtml(qRecord.choiceLabels.join(', '))}">OR</span>` : ''}
                </td>
                ${topicCellHtml}
                ${rowCells}
                <td class="td-avg">
                    <span style="color: ${avgColor}; font-weight: 800; font-size: 0.88rem;">${avgPct}%</span>
                </td>
            </tr>
        `;
    });

    tableBody.innerHTML = tbodyHtml;

    // 9. Render Matrix Footer Summary (<tfoot>)
    let tfootHtml = `
        <tr>
            <td class="td-question" style="font-weight: 800; color: #1e3c72;">TOTAL SCORE</td>
            <td class="td-topic" style="font-weight: 700; color: #64748b; font-size: 0.8rem;">All Topics</td>
    `;

    let totalClassScored = 0;
    let totalClassPossible = 0;

    activeStudents.forEach(st => {
        const total = st.score !== undefined ? Number(st.score) : Number(st.totalScore || 0);
        const max = Number(st.maxMarks) || 40;
        const pct = max > 0 ? Math.round((total / max) * 100) : 0;

        totalClassScored += total;
        totalClassPossible += max;

        let pctColor = '#b45309';
        if (pct >= STRONG_FROM) pctColor = '#15803d';
        else if (pct < WEAK_BELOW) pctColor = '#b91c1c';

        tfootHtml += `
            <td>
                <div style="font-size: 0.95rem; font-weight: 800; color: #1e293b;">${total} / ${max}</div>
                <div style="font-size: 0.75rem; font-weight: 800; color: ${pctColor};">${pct}%</div>
            </td>
        `;
    });

    const classOverallPct = totalClassPossible > 0 ? Math.round((totalClassScored / totalClassPossible) * 100) : 0;
    let classPctColor = classOverallPct >= STRONG_FROM ? '#15803d' : (classOverallPct >= WEAK_BELOW ? '#b45309' : '#b91c1c');

    tfootHtml += `
            <td class="td-avg">
                <div style="font-size: 0.95rem; font-weight: 800; color: ${classPctColor};">${classOverallPct}%</div>
                <div style="font-size: 0.72rem; color: #64748b;">Class Avg</div>
            </td>
        </tr>
    `;
    tableFoot.innerHTML = tfootHtml;

    // Save active state for CSV export
    matrixState.activeStudents = activeStudents;
    matrixState.activeQuestions = sortedQuestions;
    matrixState.questionIndex = questionIndex;

    // Render Topic Mastery & Weakness Analysis
    renderTopicAnalysis(activeSession, questionIndex, sortedQuestions);
}

/**
 * Trigger AI Topic Analysis for a Test Session
 */
export async function triggerTopicAnalysisForSession(sessionId) {
    const session = matrixState.sessions.find(s => s.id === sessionId);
    if (!session) return;

    const btn = document.getElementById('btnTriggerTopicAnalysis');
    const originalText = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span>⏳</span> Analyzing curriculum topics with AI...`;
    }

    try {
        const authHeaders = await getNerdAuthHeaders();
        const res = await fetch(apiUrl('/api/analyze-topics'), {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
                sessionId: session.id,
                questions: session.questions || '',
                markingScheme: session.markingScheme || '',
                subject: session.subject || 'General',
                classLevel: session.class || 'Class 12th'
            })
        });

        if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || `Failed with status ${res.status}`);
        }

        const data = await res.json();
        const analysis = data.analysis;

        // Save to Firestore if available
        if (matrixState.db && matrixState.firestoreUtils) {
            const { updateDoc, doc } = matrixState.firestoreUtils;
            await updateDoc(doc(matrixState.db, 'testSessions', session.id), {
                topicMap: analysis.topicMap,
                chaptersCovered: analysis.chaptersCovered || [],
                curriculumSummary: analysis.curriculumSummary || ''
            });
        }

        // Update in-memory session object
        session.topicMap = analysis.topicMap;
        session.chaptersCovered = analysis.chaptersCovered || [];
        session.curriculumSummary = analysis.curriculumSummary || '';

        // Re-render
        renderTopicAnalysis(session, matrixState.questionIndex, matrixState.activeQuestions);

        // Sync with Students Hub in real-time
        if (typeof window.renderStudentsPage === 'function') {
            window.renderStudentsPage();
        }
    } catch (err) {
        console.error('Topic analysis error:', err);
        alert(`Topic Analysis Notice: ${err.message}`);
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalText;
        }
    }
}
if (typeof window !== 'undefined') {
    window.triggerTopicAnalysisForSession = triggerTopicAnalysisForSession;
}

/**
 * Render CBSE Topic Mastery & Class Weakness Analysis Section
 */
function formatCurriculumSummary(summary) {
    if (!summary) return '';
    let text = escapeHtml(summary);
    // Bold quoted chapter names
    text = text.replace(/'([^']+)'/g, '<strong style="color: #1e293b; background: #e0e7ff; padding: 1px 6px; border-radius: 4px; font-weight: 700;">$1</strong>');
    // Highlight marks breakdown
    text = text.replace(/\((\d+)\s*marks?\)/gi, '<span style="font-weight: 700; color: #4338ca; background: #ede9fe; padding: 1px 6px; border-radius: 4px; font-size: 0.8rem;">$1 Marks</span>');
    return text;
}

function renderTopicAnalysis(activeSession, questionIndex, sortedQuestions) {
    const container = document.getElementById('matrixTopicAnalysisSection');
    if (!container) return;
    try {

    if (!activeSession || activeSession.id === 'all') {
        container.style.display = 'none';
        container.innerHTML = '';
        return;
    }

    container.style.display = 'block';

    // 1. If topicMap does NOT exist for this session:
    if (!activeSession.topicMap || Object.keys(activeSession.topicMap).length === 0) {
        container.innerHTML = `
            <div style="background: linear-gradient(135deg, #f8fafc 0%, #edf2f7 100%); border: 1px solid #cbd5e1; border-radius: 12px; padding: 1.25rem 1.5rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; box-shadow: 0 2px 4px rgba(0,0,0,0.02);">
                <div>
                    <div style="font-weight: 800; color: #1e3c72; font-size: 1.05rem; display: flex; align-items: center; gap: 0.5rem;">
                        <span>🧠</span> CBSE Topic Mastery & Weakness Analysis
                    </div>
                    <p style="color: #64748b; font-size: 0.85rem; margin: 0.35rem 0 0 0;">
                        Extract NCERT syllabus topics, detect class-wide weak areas, and evaluate student misconceptions with AI.
                    </p>
                </div>
                <button id="btnTriggerTopicAnalysis" onclick="window.triggerTopicAnalysisForSession('${activeSession.id}')" style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); color: white; border: none; padding: 0.65rem 1.25rem; border-radius: 8px; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; font-size: 0.85rem; box-shadow: 0 4px 6px rgba(79, 70, 229, 0.25); transition: all 0.2s ease;">
                    <span>⚡</span> Analyze Curriculum Topics with AI
                </button>
            </div>
        `;
        return;
    }

    // 2. If topicMap DOES exist: calculate question-specific topic mastery
    // Each question is rendered as an INDEPENDENT card categorized strictly by its own
    // un-averaged accuracy percentage (eliminating score-averaging across different questions).
    const topicMap = activeSession.topicMap;
    const questionItems = [];

    sortedQuestions.forEach(qNum => {
        const qRec = questionIndex.get(qNum);
        if (!qRec) return;

        let tInfo = topicMap[qNum] || topicMap[qNum.toUpperCase()] || topicMap[qNum.toLowerCase()];
        if (!tInfo) {
            const digits = qNum.match(/\d+/)?.[0];
            if (digits) {
                tInfo = topicMap[`Q${digits}`] || topicMap[digits] || topicMap[`Question ${digits}`];
            }
        }
        if (!tInfo) {
            const baseQ = qNum.match(/^Q\d+/)?.[0];
            tInfo = baseQ ? (topicMap[baseQ] || topicMap[baseQ.toLowerCase()] || topicMap[baseQ.toUpperCase()]) : null;
        }
        if (!tInfo) {
            // Fuzzy search any key containing the question number
            const digits = qNum.match(/\d+/)?.[0];
            if (digits) {
                const foundK = Object.keys(topicMap).find(k => k.match(new RegExp(`(^|\\D)${digits}(\\D|$)`)));
                if (foundK) tInfo = topicMap[foundK];
            }
        }
        if (!tInfo) {
            tInfo = { chapter: activeSession.subject || 'Syllabus', topic: `Question ${qNum}`, subtopic: '' };
        }
        const resolvedTopic = getQuestionTopic(qNum, activeSession);
        if (resolvedTopic && resolvedTopic.topic) {
            tInfo = { ...tInfo, topic: resolvedTopic.topic, subtopic: resolvedTopic.subtopic || '' , chapter: tInfo.chapter || resolvedTopic.chapter };
        }

        let qEarned = 0;
        let qPossible = 0;
        let responsesCount = 0;
        qRec.responses.forEach(r => {
            qEarned += r.score;
            qPossible += r.maxMarks;
            responsesCount++;
        });

        const accuracy = qPossible > 0 ? Math.round((qEarned / qPossible) * 100) : 0;

        questionItems.push({
            qNum,
            maxMarks: qRec.maxMarks,
            chapter: tInfo.chapter || activeSession.subject || 'Syllabus',
            topic: tInfo.topic || 'General Topic',
            subtopic: tInfo.subtopic || '',
            accuracy,
            earned: qEarned,
            possible: qPossible,
            responsesCount
        });
    });

    const criticalWeak = questionItems.filter(q => bandOf(q.accuracy) === 'weak').sort((a, b) => a.accuracy - b.accuracy);
    const developing = questionItems.filter(q => bandOf(q.accuracy) === 'average').sort((a, b) => a.accuracy - b.accuracy);
    const mastered = questionItems.filter(q => bandOf(q.accuracy) === 'strong').sort((a, b) => b.accuracy - a.accuracy);

    // Determine default filter: focus on critical weaknesses first, or fallback if 0
    let defaultFilter = 'critical';
    if (criticalWeak.length === 0) {
        if (developing.length > 0) defaultFilter = 'developing';
        else defaultFilter = 'mastered';
    }

    // Helper to generate question card HTML
    function generateQuestionCard(q, tier) {
        let accentBorder = '#ef4444';
        let badgeBg = '#ef4444';
        let pillBg = '#fee2e2';
        let pillColor = '#991b1b';
        let barColor = '#ef4444';

        if (tier === 'developing') {
            accentBorder = '#f59e0b';
            badgeBg = '#f59e0b';
            pillBg = '#fef3c7';
            pillColor = '#92400e';
            barColor = '#f59e0b';
        } else if (tier === 'mastered') {
            accentBorder = '#10b981';
            badgeBg = '#10b981';
            pillBg = '#dcfce7';
            pillColor = '#166534';
            barColor = '#10b981';
        }

        const isVisible = defaultFilter === 'all' || defaultFilter === tier;

        return `
            <div class="topic-q-card" data-tier="${tier}" onclick="window.openWeakQuestionDrilldown('${escapeHtml(q.qNum)}')" style="background: #ffffff; border: 1.5px solid #e2e8f0; border-left: 5px solid ${accentBorder}; border-radius: 12px; padding: 1rem 1.15rem; box-shadow: 0 2px 5px rgba(0,0,0,0.03); transition: transform 0.15s ease, box-shadow 0.15s ease; cursor: pointer; display: ${isVisible ? 'block' : 'none'};" onmouseenter="this.style.transform='translateY(-2px)'; this.style.boxShadow='0 4px 12px rgba(0,0,0,0.06)';" onmouseleave="this.style.transform='none'; this.style.boxShadow='0 2px 5px rgba(0,0,0,0.03)';">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.6rem;">
                    <div style="flex: 1; min-width: 0;">
                        <div style="display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap;">
                            <span style="background: ${badgeBg}; color: #ffffff; padding: 2px 8px; border-radius: 6px; font-weight: 800; font-size: 0.76rem; display: inline-block;">
                                ${escapeHtml(q.qNum)}
                            </span>
                            <span style="font-weight: 700; color: #1e293b; font-size: 0.92rem;" title="${escapeHtml(q.topic)}">
                                ${escapeHtml(q.topic)}
                            </span>
                        </div>
                        <div style="font-size: 0.76rem; color: #64748b; margin-top: 0.35rem; line-height: 1.3;">
                            ${escapeHtml(q.chapter)} ${q.subtopic ? `· <span style="color: #94a3b8;">${escapeHtml(q.subtopic)}</span>` : ''}
                        </div>
                    </div>
                    <div style="text-align: right; flex-shrink: 0;">
                        <span style="background: ${pillBg}; color: ${pillColor}; font-weight: 800; font-size: 0.82rem; padding: 3px 8px; border-radius: 6px; display: inline-block;">
                            ${q.accuracy}%
                        </span>
                    </div>
                </div>

                <!-- Accuracy Progress Bar -->
                <div style="background: #f1f5f9; border-radius: 9999px; height: 6px; width: 100%; margin: 0.75rem 0 0.5rem 0; overflow: hidden;">
                    <div style="background: ${barColor}; height: 100%; width: ${q.accuracy}%; border-radius: 9999px;"></div>
                </div>

                <div style="margin-top: 0.4rem; display: flex; justify-content: space-between; align-items: center; font-size: 0.74rem; color: #94a3b8; border-top: 1px dashed #f1f5f9; padding-top: 0.45rem;">
                    <span>Weight: <strong style="color: #475569;">${q.maxMarks}M</strong></span>
                    <span>Class Avg: <strong style="color: #475569;">${q.earned}/${q.possible} pts</strong> (${q.responsesCount} responses)</span>
                </div>

                <button type="button" class="btn-inspect-responses" onclick="event.stopPropagation(); window.openWeakQuestionDrilldown('${escapeHtml(q.qNum)}')" style="width: 100%; margin-top: 0.75rem; padding: 0.45rem 0.75rem; background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 8px; color: #1e293b; font-weight: 700; font-size: 0.78rem; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 0.4rem; transition: all 0.2s ease;">
                    <span>🔍</span> Inspect Responses (${q.responsesCount} Students)
                </button>
            </div>
        `;
    }

    let html = `
        <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 1.5rem 1.6rem; box-shadow: 0 4px 20px -2px rgba(15, 23, 42, 0.05); margin-bottom: 1.5rem;">
            <!-- Header Bar -->
            <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 1rem;">
                <div>
                    <div style="font-weight: 800; color: #0f172a; font-size: 1.25rem; display: flex; align-items: center; gap: 0.6rem; letter-spacing: -0.3px;">
                        <span style="font-size: 1.4rem;">🧠</span> CBSE Topic Mastery &amp; Class Weakness Analysis
                        <span style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); color: #ffffff; padding: 3px 10px; border-radius: 20px; font-size: 0.72rem; font-weight: 800; letter-spacing: 0.5px; text-transform: uppercase; box-shadow: 0 2px 6px rgba(99, 102, 241, 0.35); display: inline-flex; align-items: center; gap: 4px;">✨ Gemini 3.8 Flash AI Diagnosed</span>
                    </div>
                    <div style="color: #64748b; font-size: 0.82rem; margin-top: 0.25rem; font-weight: 500;">
                        Curriculum topic extraction and class-wide misconception audit powered by Google Vertex AI deep reasoning.
                    </div>
                </div>
                <div style="display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap;">
                    <button id="btnToggleTopicCollapse" onclick="window.toggleTopicAnalysisCollapse()" style="background: #f8fafc; color: #475569; border: 1.5px solid #e2e8f0; padding: 0.45rem 0.95rem; border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 0.8rem; display: flex; align-items: center; gap: 0.4rem; transition: all 0.2s ease;">
                        <span id="topicCollapseIcon">▲</span> <span id="topicCollapseText">Collapse View</span>
                    </button>
                    <button id="btnTriggerTopicAnalysis" onclick="window.triggerTopicAnalysisForSession('${activeSession.id}')" style="background: #eff6ff; color: #1d4ed8; border: 1.5px solid #bfdbfe; padding: 0.45rem 0.95rem; border-radius: 8px; font-weight: 700; cursor: pointer; font-size: 0.8rem; display: flex; align-items: center; gap: 0.4rem; transition: all 0.2s ease;">
                        <span>🔄</span> Re-Analyze Topics
                    </button>
                </div>
            </div>

            <!-- Curriculum Blueprint & Scope Callout -->
            ${activeSession.curriculumSummary ? `
                <div style="background: linear-gradient(135deg, #f8faff 0%, #f1f5f9 100%); border: 1px solid #e0e7ff; border-left: 4px solid #4f46e5; border-radius: 10px; padding: 1rem 1.25rem; margin: 1.15rem 0 1.35rem 0; box-shadow: 0 1px 3px rgba(0,0,0,0.02);">
                    <div style="font-size: 0.72rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.6px; color: #4338ca; display: flex; align-items: center; gap: 6px; margin-bottom: 0.35rem;">
                        <span>📋</span> Curriculum Blueprint &amp; Chapter Weightage
                    </div>
                    <div style="color: #334155; font-size: 0.88rem; line-height: 1.65;">
                        ${formatCurriculumSummary(activeSession.curriculumSummary)}
                    </div>
                </div>
            ` : ''}

            <!-- Category Filter Tabs & Layout Switcher Bar -->
            <div id="topicFilterToolbar" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.25rem; margin-bottom: 1.15rem; padding-bottom: 0.85rem; border-bottom: 1px solid #f1f5f9;">
                <!-- Filter Pills -->
                <div id="topicFilterPillsWrap" style="display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center;">
                    <button type="button" class="topic-filter-btn ${defaultFilter === 'critical' ? 'active' : ''}" data-filter="critical" onclick="window.setTopicAnalysisFilter('critical')" style="padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; ${defaultFilter === 'critical' ? 'background: #fef2f2; color: #991b1b; border: 1.5px solid #fecaca; box-shadow: 0 2px 6px rgba(239, 68, 68, 0.15);' : 'background: #ffffff; color: #64748b; border: 1.5px solid #e2e8f0;'}">
                        <span>🔴 Weak (below 50%)</span>
                        <span style="background: ${defaultFilter === 'critical' ? '#ef4444' : '#f1f5f9'}; color: ${defaultFilter === 'critical' ? '#ffffff' : '#64748b'}; padding: 1px 7px; border-radius: 12px; font-size: 0.74rem; font-weight: 800;">${criticalWeak.length}</span>
                    </button>
                    <button type="button" class="topic-filter-btn ${defaultFilter === 'developing' ? 'active' : ''}" data-filter="developing" onclick="window.setTopicAnalysisFilter('developing')" style="padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; ${defaultFilter === 'developing' ? 'background: #fffbeb; color: #92400e; border: 1.5px solid #fde68a; box-shadow: 0 2px 6px rgba(245, 158, 11, 0.15);' : 'background: #ffffff; color: #64748b; border: 1.5px solid #e2e8f0;'}">
                        <span>🟡 Average (50–74%)</span>
                        <span style="background: ${defaultFilter === 'developing' ? '#f59e0b' : '#f1f5f9'}; color: ${defaultFilter === 'developing' ? '#ffffff' : '#64748b'}; padding: 1px 7px; border-radius: 12px; font-size: 0.74rem; font-weight: 800;">${developing.length}</span>
                    </button>
                    <button type="button" class="topic-filter-btn ${defaultFilter === 'mastered' ? 'active' : ''}" data-filter="mastered" onclick="window.setTopicAnalysisFilter('mastered')" style="padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; ${defaultFilter === 'mastered' ? 'background: #f0fdf4; color: #166534; border: 1.5px solid #bbf7d0; box-shadow: 0 2px 6px rgba(16, 185, 129, 0.15);' : 'background: #ffffff; color: #64748b; border: 1.5px solid #e2e8f0;'}">
                        <span>🟢 Strong (75%+)</span>
                        <span style="background: ${defaultFilter === 'mastered' ? '#10b981' : '#f1f5f9'}; color: ${defaultFilter === 'mastered' ? '#ffffff' : '#64748b'}; padding: 1px 7px; border-radius: 12px; font-size: 0.74rem; font-weight: 800;">${mastered.length}</span>
                    </button>
                    <button type="button" class="topic-filter-btn ${defaultFilter === 'all' ? 'active' : ''}" data-filter="all" onclick="window.setTopicAnalysisFilter('all')" style="padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; ${defaultFilter === 'all' ? 'background: #eff6ff; color: #1d4ed8; border: 1.5px solid #bfdbfe; box-shadow: 0 2px 6px rgba(59, 130, 246, 0.15);' : 'background: #ffffff; color: #64748b; border: 1.5px solid #e2e8f0;'}">
                        <span>📋 All Questions</span>
                        <span style="background: ${defaultFilter === 'all' ? '#3b82f6' : '#f1f5f9'}; color: ${defaultFilter === 'all' ? '#ffffff' : '#64748b'}; padding: 1px 7px; border-radius: 12px; font-size: 0.74rem; font-weight: 800;">${questionItems.length}</span>
                    </button>
                </div>

                <!-- Grid Column Toggle (1 Col vs 2 Col) -->
                <div style="display: inline-flex; background: #f1f5f9; padding: 3px; border-radius: 8px; border: 1px solid #e2e8f0; align-items: center;">
                    <button type="button" id="btnTopicGrid1Col" onclick="window.setTopicGridLayout(1)" title="1 Column List View" style="border: none; background: transparent; padding: 5px 11px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; color: #64748b; cursor: pointer; display: flex; align-items: center; gap: 4px; transition: all 0.15s ease;">
                        <span>🔲 1 Column</span>
                    </button>
                    <button type="button" id="btnTopicGrid2Col" onclick="window.setTopicGridLayout(2)" title="2 Column Grid View" style="border: none; background: #ffffff; padding: 5px 11px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; color: #1e293b; cursor: pointer; display: flex; align-items: center; gap: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); transition: all 0.15s ease;">
                        <span>▦ 2 Columns</span>
                    </button>
                </div>
            </div>

            <!-- Topic Performance Grid -->
            <div id="topicAnalysisGrid" style="display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 0.95rem;">
                ${questionItems.length === 0
                    ? `<div style="grid-column: 1/-1; text-align: center; color: #64748b; padding: 2rem; font-style: italic;">No question items evaluated for this session.</div>`
                    : questionItems.map(q => {
                        const tier = { weak: 'critical', average: 'developing', strong: 'mastered' }[bandOf(q.accuracy)] || 'critical';
                        return generateQuestionCard(q, tier);
                    }).join('')
                }
            </div>

            <!-- Dynamic Empty Tier Message -->
            <div id="topicAnalysisEmptyMsg" style="display: none; text-align: center; color: #64748b; padding: 2rem; font-style: italic; background: #f8fafc; border-radius: 10px; border: 1px dashed #cbd5e1; margin-top: 0.75rem;">
                🎉 No questions in this performance category!
            </div>
        </div>
    `;

    container.innerHTML = html;
    } catch (err) {
        console.error("renderTopicAnalysis error:", err);
        container.style.display = "block";
        container.innerHTML = `<div style=\"background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; padding: 1rem; border-radius: 8px; font-size: 0.85rem;\">Notice: Unable to render AI topic analytics: ${escapeHtml(err.message)}</div>`;
    }
}

if (typeof window !== 'undefined') {
    window.toggleTopicAnalysisCollapse = function() {
        const grid = document.getElementById('topicAnalysisGrid');
        const icon = document.getElementById('topicCollapseIcon');
        const txt = document.getElementById('topicCollapseText');
        if (!grid) return;
        const isHidden = grid.style.display === 'none';
        grid.style.display = isHidden ? 'grid' : 'none';
        if (icon) icon.textContent = isHidden ? '▲' : '▼';
        if (txt) txt.textContent = isHidden ? 'Collapse View' : 'Expand View';
    };
}

/**
 * Update KPI Summary Chips above matrix
 */
function updateMatrixKpis(students, questions, questionIndex) {
    const studentsEl = document.getElementById('matrixStudentsCount');
    const questionsEl = document.getElementById('matrixQuestionsCount');
    const toughestQEl = document.getElementById('matrixToughestQ');
    const toughestQSub = document.getElementById('matrixToughestQSub');
    const easiestQEl = document.getElementById('matrixEasiestQ');
    const easiestQSub = document.getElementById('matrixEasiestQSub');

    // Rows are one per result; count each student once
    if (studentsEl) studentsEl.textContent = new Set(students.map(s => studentKey(s.studentName))).size;
    if (questionsEl) questionsEl.textContent = questions.length;

    const toughestCard = toughestQEl ? (toughestQEl.closest('.kpi-card') || toughestQEl.parentElement) : null;
    const easiestCard = easiestQEl ? (easiestQEl.closest('.kpi-card') || easiestQEl.parentElement) : null;

    if (!questions || questions.length === 0 || !questionIndex) {
        if (toughestQEl) {
            toughestQEl.textContent = '-';
            toughestQEl.style.cursor = 'default';
        }
        if (toughestCard) {
            toughestCard.style.cursor = 'default';
            toughestCard.title = '';
            toughestCard.onclick = null;
        }
        if (easiestQEl) {
            easiestQEl.textContent = '-';
            easiestQEl.style.cursor = 'default';
        }
        if (easiestCard) {
            easiestCard.style.cursor = 'default';
            easiestCard.title = '';
            easiestCard.onclick = null;
        }
        return;
    }

    let minAvg = 999;
    let maxAvg = -1;
    let toughestQ = null;
    let easiestQ = null;

    questions.forEach(qNum => {
        const qRec = questionIndex.get(qNum);
        if (!qRec) return;
        let earned = 0;
        let possible = 0;
        qRec.responses.forEach(r => {
            earned += r.score;
            possible += r.maxMarks;
        });

        if (possible > 0) {
            const pct = Math.round((earned / possible) * 100);
            if (pct < minAvg) {
                minAvg = pct;
                toughestQ = { qNum, pct };
            }
            if (pct > maxAvg) {
                maxAvg = pct;
                easiestQ = { qNum, pct };
            }
        }
    });

    if (toughestQEl && toughestQ) {
        toughestQEl.textContent = `${toughestQ.qNum} (${toughestQ.pct}%)`;
        if (toughestQSub) toughestQSub.textContent = `Lowest accuracy across class`;
        if (toughestCard) {
            toughestCard.style.cursor = 'pointer';
            toughestCard.title = `Click to inspect Question ${toughestQ.qNum} drilldown`;
            toughestCard.onclick = () => window.openWeakQuestionDrilldown(toughestQ.qNum);
        }
        toughestQEl.style.cursor = 'pointer';
    } else {
        if (toughestQEl) {
            toughestQEl.textContent = '-';
            toughestQEl.style.cursor = 'default';
        }
        if (toughestCard) {
            toughestCard.style.cursor = 'default';
            toughestCard.title = '';
            toughestCard.onclick = null;
        }
    }

    if (easiestQEl && easiestQ) {
        easiestQEl.textContent = `${easiestQ.qNum} (${easiestQ.pct}%)`;
        if (easiestQSub) easiestQSub.textContent = `Highest accuracy across class`;
        if (easiestCard) {
            easiestCard.style.cursor = 'pointer';
            easiestCard.title = `Click to inspect Question ${easiestQ.qNum} drilldown`;
            easiestCard.onclick = () => window.openWeakQuestionDrilldown(easiestQ.qNum);
        }
        easiestQEl.style.cursor = 'pointer';
    } else {
        if (easiestQEl) {
            easiestQEl.textContent = '-';
            easiestQEl.style.cursor = 'default';
        }
        if (easiestCard) {
            easiestCard.style.cursor = 'default';
            easiestCard.title = '';
            easiestCard.onclick = null;
        }
    }
}

/**
 * Open Detail Slide-Over Drawer for a specific student's question score
 */
if (typeof window !== 'undefined') {
    window.openMatrixDrawerByKey = function (key) {
        const data = window._matrixDrawerCache?.[key];
        if (!data) return;

        const backdrop = document.getElementById('matrixCellDrawerBackdrop');
        if (!backdrop) return;

        document.getElementById('drawerSessionLabel').textContent = data.sessionName || 'Exam Session';
        document.getElementById('drawerStudentName').textContent = data.studentName || 'Student Details';
        const answeredLabel = data.originalQNum && data.originalQNum !== data.qNum ? ` · Answered ${data.originalQNum}` : '';
        document.getElementById('drawerQuestionNumber').textContent = `Question ${data.qNum}${answeredLabel} · Max Marks: ${data.maxMarks}`;
        document.getElementById('drawerScoreValue').textContent = `${data.score} / ${data.maxMarks}`;

        const badgeContainer = document.getElementById('drawerScoreBadge');
        if (badgeContainer) {
            if (data.score >= data.maxMarks) {
                badgeContainer.innerHTML = `<span style="background: #dcfce7; color: #15803d; padding: 4px 10px; border-radius: 6px; font-weight: 700; font-size: 0.85rem;">✓ Full Marks</span>`;
            } else if (data.score <= 0) {
                badgeContainer.innerHTML = `<span style="background: #fee2e2; color: #b91c1c; padding: 4px 10px; border-radius: 6px; font-weight: 700; font-size: 0.85rem;">✗ Zero Marks</span>`;
            } else {
                badgeContainer.innerHTML = `<span style="background: #fef3c7; color: #b45309; padding: 4px 10px; border-radius: 6px; font-weight: 700; font-size: 0.85rem;">! Partial Marks</span>`;
            }
        }

        document.getElementById('drawerQuestionText').textContent = data.questionText || 'Refer to question paper.';
        document.getElementById('drawerStudentAnswer').textContent = data.studentAnswerText || '(No answer text provided)';
        document.getElementById('drawerFeedback').textContent = data.feedback || 'Evaluated successfully.';

        const improvementsBox = document.getElementById('drawerImprovementsBox');
        const improvementsList = document.getElementById('drawerImprovementsList');
        if (improvementsBox && improvementsList) {
            if (Array.isArray(data.improvements) && data.improvements.length > 0) {
                improvementsList.innerHTML = data.improvements.map(imp => `<div style="margin-bottom: 4px;">• ${escapeHtml(imp)}</div>`).join('');
                improvementsBox.style.display = 'block';
            } else {
                improvementsBox.style.display = 'none';
            }
        }

        backdrop.classList.add('active');
    };

    /**
     * Open Weak-Question Drilldown Drawer showing Question, CBSE Answer, and student responses
     */
    window.openWeakQuestionDrilldown = function (qNum) {
        if (!qNum) return;
        const backdrop = document.getElementById('weakQuestionDrilldownBackdrop');
        if (!backdrop) return;

        const qRec = matrixState.lastQuestionIndex?.get(qNum);
        const activeSession = matrixState.activeSession || matrixState.sessions?.find(s => s.id === getEffectiveSessionId()) || matrixState.sessions?.[0];

        const sessionLabel = document.getElementById('weakDrilldownSessionLabel');
        if (sessionLabel) sessionLabel.textContent = activeSession ? formatExamName(activeSession.name) : 'Exam Session';

        const qBadge = document.getElementById('weakDrilldownQBadge');
        if (qBadge) qBadge.textContent = qNum;

        const topicTitle = document.getElementById('weakDrilldownTopicTitle');
        const topicName = resolveQuestionTopic(qNum, qRec, activeSession, matrixState.sessions);
        if (topicTitle) topicTitle.textContent = topicName && topicName !== '-' ? topicName : `Question ${qNum}`;

        const metaEl = document.getElementById('weakDrilldownMeta');
        const maxMarks = qRec ? qRec.maxMarks : 1;

        // Calculate accuracy for this question across responses
        let earned = 0;
        let possible = 0;
        const responsesList = qRec && qRec.responses ? Array.from(qRec.responses.values()) : [];
        responsesList.forEach(r => {
            earned += Number(r.score) || 0;
            possible += Number(r.maxMarks) || maxMarks;
        });
        const accPct = possible > 0 ? Math.round((earned / possible) * 100) : 0;
        if (metaEl) {
            metaEl.textContent = `${activeSession?.subject || 'Syllabus'} · Max Marks: ${maxMarks}M · Class Accuracy: ${accPct}% (${earned}/${possible} pts)`;
        }

        // Resolve question text and marking scheme model answer
        let qPrompt = qRec?.text || '';
        let modelAns = '';

        if (activeSession) {
            // Helper to extract question/answer text from plain text blocks with leaf-subpart matching
            const matchInText = (text, targetQ) => {
                if (!text || typeof text !== 'string') return '';
                // 1. First attempt exact leaf-level match for qNum (e.g. Q17(a) or 17(a)) by escaping parentheses
                const cleanNum = targetQ.replace(/^q\s*\.?\s*/i, '').trim();
                const escapedLeaf = cleanNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const flexLeaf = escapedLeaf.replace(/\\\(/g, '\\s*\\(');
                const escapedExact = targetQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

                const leafPattern = `(?:(?:q\\.?|question\\s*)?${escapedExact}|(?:q\\.?|question\\s*)${flexLeaf}|(?:^|\\n)\\s*${flexLeaf})`;
                const regLeaf = new RegExp(`${leafPattern}[^\\n]*(?:\\n(?!\\s*(?:q\\.?|question|section))[^\n]+)*`, 'i');
                const mLeaf = text.match(regLeaf);
                if (mLeaf && mLeaf[0].trim()) {
                    return mLeaf[0].trim();
                }

                // 2. If not found, fallback to digit-only regex
                const qRawNum = targetQ.replace(/\D/g, '');
                if (qRawNum) {
                    const regDigit = new RegExp(`(?:q\\.?|question\\s*)${qRawNum}[^\\n]*(?:\\n(?!\\s*(?:q\\.?|question|section))[^\n]+)*`, 'i');
                    const mDigit = text.match(regDigit);
                    if (mDigit && mDigit[0].trim()) {
                        return mDigit[0].trim();
                    }
                    const regFallback = new RegExp(`(?:q\\.?|question\\s*)${qRawNum}[^\\n]*\\n([^\\n]+(?:\\n(?!\\s*(?:q\\.?|question|section))[^\n]+)*)`, 'i');
                    const mFb = text.match(regFallback);
                    if (mFb && mFb[0].trim()) {
                        return mFb[0].trim();
                    }
                }
                return '';
            };

            if (!qPrompt && activeSession.questions) {
                if (typeof activeSession.questions === 'string') {
                    const extracted = matchInText(activeSession.questions, qNum);
                    if (extracted) qPrompt = extracted;
                } else if (Array.isArray(activeSession.questions)) {
                    const foundQ = activeSession.questions.find(q => {
                        const idStr = String(q.id || q.questionNumber || q.qNo || '');
                        return idStr.toLowerCase().includes(qNum.toLowerCase());
                    });
                    if (foundQ) {
                        qPrompt = foundQ.text || foundQ.question || '';
                        modelAns = foundQ.modelAnswer || foundQ.markingScheme || foundQ.answer || '';
                    }
                }
            }

            if (!modelAns && activeSession.markingScheme) {
                if (typeof activeSession.markingScheme === 'string') {
                    const extracted = matchInText(activeSession.markingScheme, qNum);
                    if (extracted) modelAns = extracted;
                    else modelAns = activeSession.markingScheme;
                }
            }
        }

        const qTextEl = document.getElementById('weakDrilldownQuestionText');
        if (qTextEl) qTextEl.textContent = qPrompt || 'Refer to the test session question paper for full prompt statement.';

        const modelAnsEl = document.getElementById('weakDrilldownModelAnswer');
        if (modelAnsEl) modelAnsEl.textContent = modelAns || 'Refer to official CBSE marking scheme for key value points and solution guidelines.';

        const countEl = document.getElementById('weakDrilldownCount');
        if (countEl) countEl.textContent = responsesList.length;

        // Sort responses with lowest score first (weakest students prioritized)
        responsesList.sort((a, b) => {
            const scoreA = Number(a.score) || 0;
            const scoreB = Number(b.score) || 0;
            return scoreA - scoreB;
        });

        const listEl = document.getElementById('weakDrilldownResponsesList');
        if (listEl) {
            if (responsesList.length === 0) {
                listEl.innerHTML = '<div style="text-align: center; color: #64748b; padding: 2rem; font-style: italic;">No student responses recorded for this question yet.</div>';
            } else {
                listEl.innerHTML = responsesList.map(r => {
                    const score = Number(r.score) || 0;
                    const mMarks = Number(r.maxMarks) || maxMarks;
                    let badgeBg = '#fef2f2';
                    let badgeColor = '#991b1b';
                    let badgeBorder = '#fecaca';
                    let markIcon = '✗ Zero Marks';

                    if (score >= mMarks) {
                        badgeBg = '#f0fdf4';
                        badgeColor = '#166534';
                        badgeBorder = '#bbf7d0';
                        markIcon = '✓ Full Marks';
                    } else if (score > 0) {
                        badgeBg = '#fffbeb';
                        badgeColor = '#92400e';
                        badgeBorder = '#fde68a';
                        markIcon = '! Partial Marks';
                    }

                    return `
                        <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 1.1rem; box-shadow: 0 1px 3px rgba(0,0,0,0.03);">
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.65rem; flex-wrap: wrap; gap: 0.5rem;">
                                <div style="display: flex; align-items: center; gap: 0.6rem;">
                                    <div style="width: 32px; height: 32px; border-radius: 50%; background: #e0e7ff; color: #3730a3; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 0.85rem;">
                                        ${escapeHtml((r.studentName || 'A').charAt(0).toUpperCase())}
                                    </div>
                                    <div>
                                        <strong style="color: #1e293b; font-size: 0.95rem;">${escapeHtml(r.studentName || 'Anonymous Student')}</strong>
                                        <div style="font-size: 0.74rem; color: #64748b;">${escapeHtml(r.sessionName || '')}</div>
                                    </div>
                                </div>
                                <div style="display: flex; align-items: center; gap: 0.5rem;">
                                    <span style="background: ${badgeBg}; color: ${badgeColor}; border: 1px solid ${badgeBorder}; padding: 3px 8px; border-radius: 6px; font-weight: 800; font-size: 0.76rem;">
                                        ${markIcon}
                                    </span>
                                    <span style="font-weight: 800; font-size: 1.05rem; color: #1e293b;">
                                        ${score} / ${mMarks}M
                                    </span>
                                </div>
                            </div>

                            <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 0.65rem 0.85rem; font-size: 0.85rem; color: #334155; margin-bottom: 0.5rem; font-style: italic; white-space: pre-wrap;">
                                <strong>Student's Written Answer:</strong> "${escapeHtml(r.studentAnswerText || r.rawStudentText || '(No answer text provided)')}"
                            </div>

                            <div style="font-size: 0.84rem; color: #1e40af; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px; padding: 0.6rem 0.85rem;">
                                <strong>Examiner Feedback:</strong> ${escapeHtml(r.feedback || 'Evaluated according to CBSE criteria.')}
                            </div>
                        </div>
                    `;
                }).join('');
            }
        }

        backdrop.style.display = 'flex';
        requestAnimationFrame(() => {
            backdrop.classList.add('active');
        });
    };
}

/**
 * Setup Event Listeners for Matrix Filters and Buttons
 */
function setupMatrixDomListeners(appState) {
    // Class filter sync
    const classFilter = document.getElementById('matrixClassFilter');
    if (classFilter) {
        classFilter.addEventListener('change', () => {
            syncMatrixSubjectFilter();
            populateMatrixSessionDropdown();
            renderQuestionMatrix();
        });
    }

    // Subject filter sync
    const subFilter = document.getElementById('matrixSubjectFilter');
    if (subFilter) {
        subFilter.addEventListener('change', () => {
            populateMatrixSessionDropdown();
            renderQuestionMatrix();
        });
    }

    // Session filter
    const sessFilter = document.getElementById('matrixSessionFilter');
    if (sessFilter) {
        sessFilter.addEventListener('change', () => renderQuestionMatrix());
    }

    // Batch filter
    const batchFilter = document.getElementById('matrixBatchFilter');
    if (batchFilter) {
        batchFilter.addEventListener('change', () => renderQuestionMatrix());
    }

    // Student search box
    const searchInput = document.getElementById('matrixStudentSearch');
    if (searchInput) {
        searchInput.addEventListener('input', () => renderQuestionMatrix());
    }

    // Question filter (all, mistakes, full)
    const qFilter = document.getElementById('matrixQuestionTypeFilter');
    if (qFilter) {
        qFilter.addEventListener('change', () => renderQuestionMatrix());
    }

    // Refresh button
    const refreshBtn = document.getElementById('matrixRefreshBtn');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', () => {
            renderQuestionMatrix(appState.testResults);
        });
    }

    // Print button
    const printBtn = document.getElementById('matrixPrintBtn');
    if (printBtn) {
        printBtn.addEventListener('click', () => printMatrixPdf());
        setupPdfStudentPicker(printBtn);
        setupTestPicker();
    }

    // Export Matrix CSV
    const exportBtn = document.getElementById('matrixExportBtn');
    if (exportBtn) {
        exportBtn.addEventListener('click', () => exportMatrixCsv());
    }

    // Drawer close events
    const closeDrawerBtn = document.getElementById('btnCloseMatrixDrawer');
    const drawerBackdrop = document.getElementById('matrixCellDrawerBackdrop');
    if (closeDrawerBtn && drawerBackdrop) {
        closeDrawerBtn.addEventListener('click', () => drawerBackdrop.classList.remove('active'));
        drawerBackdrop.addEventListener('click', (e) => {
            if (e.target === drawerBackdrop) drawerBackdrop.classList.remove('active');
        });
    }

    // Weak Question Drilldown close events
    const closeWeakBtn = document.getElementById('btnCloseWeakDrilldown');
    const weakBackdrop = document.getElementById('weakQuestionDrilldownBackdrop');
    if (closeWeakBtn && weakBackdrop) {
        const hideWeak = () => {
            weakBackdrop.classList.remove('active');
            setTimeout(() => { weakBackdrop.style.display = 'none'; }, 250);
        };
        closeWeakBtn.addEventListener('click', hideWeak);
        weakBackdrop.addEventListener('click', (e) => {
            if (e.target === weakBackdrop) hideWeak();
        });
    }

    // Close on Escape key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (drawerBackdrop?.classList.contains('active')) {
                drawerBackdrop.classList.remove('active');
            }
            if (weakBackdrop?.classList.contains('active')) {
                weakBackdrop.classList.remove('active');
                setTimeout(() => { weakBackdrop.style.display = 'none'; }, 250);
            }
        }
    });
}

/**
 * Export Matrix directly to formatted CSV
 */
export function exportMatrixCsv() {
    const students = matrixState.activeStudents || [];
    const questions = matrixState.activeQuestions || [];
    const qIndex = matrixState.questionIndex;

    if (!students.length || !questions.length || !qIndex) {
        alert("No matrix data to export.");
        return;
    }

    const activeSession = matrixState.sessions.find(s => s.id === getEffectiveSessionId());

    let csv = '';

    // CSV Header Row: Question Number, Topic, Student 1, Student 2, ..., Class Average (%)
    const headers = ['Question Number', 'Topic'];
    students.forEach(st => {
        headers.push(`"${st.studentName.replace(/"/g, '""')} (${st.batch || 'Both'})"`);
    });
    headers.push('Class Average (%)');
    csv += headers.join(',') + '\n';

    // CSV Question Rows
    questions.forEach(qNum => {
        const qRec = qIndex.get(qNum);
        const topicName = resolveQuestionTopic(qNum, qRec, activeSession, matrixState.sessions);
        const row = [
            `"${qNum} (${qRec.maxMarks} Marks)${qRec.isChoice ? ' - OR: ' + qRec.choiceLabels.join(' / ') : ''}"`,
            `"${topicName.replace(/"/g, '""')}"`
        ];
        let earned = 0;
        let possible = 0;

        students.forEach(st => {
            const resp = qRec.responses.get(st.id);
            if (resp) {
                row.push(resp.score);
                earned += resp.score;
                possible += resp.maxMarks;
            } else {
                row.push('""');
            }
        });

        const avgPct = possible > 0 ? Math.round((earned / possible) * 100) : 0;
        row.push(`${avgPct}%`);
        csv += row.join(',') + '\n';
    });

    // CSV Total Score Row
    const totalRow = ['"TOTAL SCORE"', '"All Topics"'];
    let grandEarned = 0;
    let grandPossible = 0;
    students.forEach(st => {
        const total = st.score !== undefined ? st.score : (st.totalScore || 0);
        const max = st.maxMarks || 40;
        grandEarned += Number(total);
        grandPossible += Number(max);
        totalRow.push(`"${total} / ${max}"`);
    });

    const grandAvgPct = grandPossible > 0 ? Math.round((grandEarned / grandPossible) * 100) : 0;
    totalRow.push(`"${grandAvgPct}%"`);
    csv += totalRow.join(',') + '\n';

    // Trigger Browser Download
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `question_performance_matrix_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}


// ============================================
// PDF REPORT (Download / Print PDF button)
// ============================================

function pdfToTime(v) {
    if (!v) return 0;
    if (typeof v.toDate === 'function') return v.toDate().getTime();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : 0;
}

function pdfFmtNum(n) {
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function pdfResultTotals(r) {
    const total = r.score !== undefined ? Number(r.score) : Number(r.totalScore || 0);
    const max = Number(r.maxMarks) || 40;
    return { total: Number.isFinite(total) ? total : 0, max };
}

function pdfCellClass(pct) {
    const b = bandOf(pct);
    return b === 'weak' ? 'red' : b === 'average' ? 'light' : 'white';
}

function pdfAvgColor(pct) {
    return pct >= STRONG_FROM ? '#15803d' : (pct >= WEAK_BELOW ? '#b45309' : '#b91c1c');
}

function pdfStudentKey(name) {
    return studentKey(name || 'Anonymous Student');
}

function pdfDelta(d) {
    if (d === null || d === undefined) return '';
    const r = Math.round(d);
    if (r > 0) return `<span class="up">▲ +${r}</span>`;
    if (r < 0) return `<span class="down">▼ ${r}</span>`;
    return '<span class="flat">= 0</span>';
}

function pdfDateLabel(t) {
    return t ? new Date(t).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) : '';
}

/**
 * Group (already de-duplicated) results into exams, oldest first
 */
function groupResultsIntoExams(results) {
    const map = new Map();
    results.forEach(r => {
        const id = r.sessionId || 'nosess';
        if (!map.has(id)) map.set(id, []);
        map.get(id).push(r);
    });

    const exams = Array.from(map.entries()).map(([id, examResults]) => {
        const session = (matrixState.sessions || []).find(s => s.id === id) || null;
        const subTimes = examResults.map(r => pdfToTime(r.submittedAt || r.createdAt)).filter(Boolean);
        const date = pdfToTime(session?.createdAt) || (subTimes.length ? Math.min(...subTimes) : 0);
        const rawName = session?.name || examResults[0]?.sessionName || 'Exam';
        const setTag = session?.examSet && session.examSet !== 'Standard / All' ? ` - ${session.examSet}` : '';

        // Most common paper max marks
        const maxCounts = new Map();
        examResults.forEach(r => {
            const m = pdfResultTotals(r).max;
            maxCounts.set(m, (maxCounts.get(m) || 0) + 1);
        });
        const max = [...maxCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;

        return { id, session, results: examResults, date, name: formatExamName(rawName) + setTag, max };
    });

    exams.sort((a, b) => (a.date - b.date) || a.name.localeCompare(b.name));
    return exams;
}

/**
 * Page 1 for multi-exam reports: students as rows, exams as columns, % and growth
 */
function buildProgressSummaryHtml(exams) {
    // Merge students across exams by normalised name
    const students = new Map();
    exams.forEach((exam, ei) => {
        exam.results.forEach(r => {
            const key = pdfStudentKey(r.studentName);
            if (!students.has(key)) students.set(key, { spellings: new Map(), perExam: new Array(exams.length).fill(null) });
            const st = students.get(key);
            const nm = String(r.studentName || 'Anonymous Student').trim();
            st.spellings.set(nm, (st.spellings.get(nm) || 0) + 1);
            const prev = st.perExam[ei];
            if (!prev || pdfToTime(r.submittedAt) > pdfToTime(prev.submittedAt)) st.perExam[ei] = r;
        });
    });

    const rows = Array.from(students.values()).map(st => {
        const name = [...st.spellings.entries()].sort((a, b) => b[1] - a[1] || (/[A-Z]/.test(b[0][0]) - /[A-Z]/.test(a[0][0])))[0][0];
        let prevPct = null;
        const pcts = [];
        const cells = st.perExam.map(r => {
            if (!r) return null;
            const { total, max } = pdfResultTotals(r);
            const pct = max > 0 ? (total / max) * 100 : 0;
            const delta = prevPct === null ? null : pct - prevPct;
            prevPct = pct;
            pcts.push(pct);
            return { total, max, pct, delta };
        });
        const avg = pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : 0;
        const growth = pcts.length >= 2 ? pcts[pcts.length - 1] - pcts[0] : null;
        return { name, cells, avg, growth, attempted: pcts.length };
    });

    rows.sort((a, b) => (b.avg - a.avg) || a.name.localeCompare(b.name));

    let thead = '<tr><th class="rk">#</th><th class="nm">Student</th>';
    exams.forEach((ex, i) => {
        thead += `<th><div class="en">${escapeHtml(ex.name)}</div><div class="ed">${escapeHtml(pdfDateLabel(ex.date) || `Exam ${i + 1}`)} · out of ${pdfFmtNum(ex.max)}</div></th>`;
    });
    thead += '<th class="sum">Average</th><th class="sum">Growth<div class="ed">first → last</div></th></tr>';

    let tbody = '';
    let prevAvg = null, rank = 0;
    rows.forEach((row, i) => {
        const roundedAvg = Math.round(row.avg * 10);
        if (roundedAvg !== prevAvg) { rank = i + 1; prevAvg = roundedAvg; }
        let tds = '';
        row.cells.forEach(c => {
            if (!c) {
                tds += '<td class="c empty">Absent</td>';
                return;
            }
            tds += `<td class="c ${pdfCellClass(c.pct)}"><div class="mk">${pdfFmtNum(c.total)}/${pdfFmtNum(c.max)}</div><div class="pc">${Math.round(c.pct)}% ${pdfDelta(c.delta)}</div></td>`;
        });
        const growthHtml = row.growth === null ? '<span class="flat">—</span>' : pdfDelta(row.growth) + ' pts';
        tbody += `<tr><td class="rk">${rank}</td><td class="nm">${escapeHtml(row.name)}</td>${tds}
            <td class="sum" style="color:${pdfAvgColor(row.avg)}">${Math.round(row.avg)}%</td>
            <td class="sum">${growthHtml}</td></tr>`;
    });

    // Class average per exam
    let tfoot = '<tr><td class="rk"></td><td class="nm"><b>Class Average</b></td>';
    const examAvgs = exams.map((_, ei) => {
        const p = rows.map(r => r.cells[ei]).filter(Boolean).map(c => c.pct);
        return p.length ? p.reduce((a, b) => a + b, 0) / p.length : null;
    });
    let prevExamAvg = null;
    examAvgs.forEach((avg, ei) => {
        const n = rows.filter(r => r.cells[ei]).length;
        if (avg === null) { tfoot += '<td class="c empty">-</td>'; return; }
        const delta = prevExamAvg === null ? null : avg - prevExamAvg;
        prevExamAvg = avg;
        tfoot += `<td class="c"><div class="mk" style="color:${pdfAvgColor(avg)}">${Math.round(avg)}%</div><div class="pc">${pdfDelta(delta)} <span class="flat">${n} students</span></div></td>`;
    });
    const allAvg = rows.length ? rows.reduce((a, r) => a + r.avg, 0) / rows.length : 0;
    const validExamAvgs = examAvgs.filter(a => a !== null);
    const classGrowth = validExamAvgs.length >= 2 ? validExamAvgs[validExamAvgs.length - 1] - validExamAvgs[0] : null;
    tfoot += `<td class="sum" style="color:${pdfAvgColor(allAvg)}">${Math.round(allAvg)}%</td><td class="sum">${classGrowth === null ? '—' : pdfDelta(classGrowth) + ' pts'}</td></tr>`;

    return `<section class="summary">
  <h2>Student Progress Summary</h2>
  <p class="note">Each cell shows marks, percentage, and the change (▲/▼ percentage points) from that student's previous test. Students are ranked by their average percentage across the tests they attempted.</p>
  <table class="sumtbl">
    <thead>${thead}</thead>
    <tbody>${tbody}</tbody>
    <tfoot class="tot">${tfoot}</tfoot>
  </table>
</section>`;
}

/**
 * One exam: students as rows, questions as columns, with each question's topic above its marks
 */
function buildExamDetailHtml(exam, qTypeVal, { pageBreak }) {
    const qIndex = buildQuestionIndex(exam.results);
    let questions = Array.from(qIndex.keys()).sort(naturalQuestionSort);
    questions = applyQuestionTypeFilter(questions, qIndex, qTypeVal);

    const students = exam.results.map(r => ({ r, ...pdfResultTotals(r) }))
        .sort((a, b) => (b.total - a.total) || String(a.r.studentName).localeCompare(String(b.r.studentName)));

    const nq = questions.length;
    const fontSize = nq <= 12 ? 9 : nq <= 18 ? 8 : nq <= 26 ? 7 : 6;

    let colgroup = '<col style="width:22px"><col style="width:95px">';
    questions.forEach(() => { colgroup += '<col>'; });
    colgroup += '<col style="width:62px">';

    let thead = '<tr><th class="rk">#</th><th class="nm">Student</th>';
    questions.forEach(q => {
        const rec = qIndex.get(q);
        const topic = resolveQuestionTopic(q, rec, exam.session, []);
        thead += `<th class="qh"><div class="qn">${escapeHtml(q)} <span class="m">${pdfFmtNum(rec.maxMarks)}M${rec.isChoice ? ' · OR' : ''}</span></div>${topic && topic !== '-' ? `<div class="tp">${escapeHtml(topic)}</div>` : ''}</th>`;
    });
    thead += '<th class="sum">Total</th></tr>';

    let tbody = '';
    let prevTotal = null, rank = 0;
    students.forEach((st, i) => {
        if (st.total !== prevTotal) { rank = i + 1; prevTotal = st.total; }
        let tds = '';
        questions.forEach(q => {
            const rec = qIndex.get(q);
            const resp = rec.responses.get(st.r.id);
            if (!resp) { tds += '<td class="c empty">-</td>'; return; }
            const max = resp.maxMarks || rec.maxMarks;
            const pct = max > 0 ? (resp.score / max) * 100 : 0;
            const cls = pdfCellClass(pct);
            const sym = cls === 'red' ? (resp.score <= 0 ? '✗' : '!') : (cls === 'light' ? '!' : '✓');
            const opt = rec.isChoice && resp.option ? ` <span class="opt">${escapeHtml(resp.option)}</span>` : '';
            tds += `<td class="c ${cls}">${sym} ${pdfFmtNum(resp.score)}/${pdfFmtNum(max)}${opt}</td>`;
        });
        const pct = st.max > 0 ? (st.total / st.max) * 100 : 0;
        tbody += `<tr><td class="rk">${rank}</td><td class="nm">${escapeHtml(st.r.studentName || 'Anonymous Student')}</td>${tds}
            <td class="sum"><div>${pdfFmtNum(st.total)}/${pdfFmtNum(st.max)}</div><div style="color:${pdfAvgColor(pct)}">${Math.round(pct)}%</div></td></tr>`;
    });

    let tfoot = '<tr><td class="rk"></td><td class="nm"><b>Class Avg</b></td>';
    questions.forEach(q => {
        const rec = qIndex.get(q);
        let earned = 0, possible = 0;
        rec.responses.forEach(resp => { earned += resp.score; possible += resp.maxMarks || rec.maxMarks; });
        const avg = possible > 0 ? Math.round((earned / possible) * 100) : null;
        tfoot += `<td class="c" style="color:${avg === null ? '#94a3b8' : pdfAvgColor(avg)}">${avg === null ? '-' : avg + '%'}</td>`;
    });
    const gE = students.reduce((a, s) => a + s.total, 0);
    const gP = students.reduce((a, s) => a + s.max, 0);
    const gPct = gP > 0 ? Math.round((gE / gP) * 100) : 0;
    tfoot += `<td class="sum" style="color:${pdfAvgColor(gPct)}">${gPct}%</td></tr>`;

    const body = nq
        ? `<table class="dettbl" style="font-size:${fontSize}pt">
    <colgroup>${colgroup}</colgroup>
    <thead>${thead}</thead>
    <tbody>${tbody}</tbody>
    <tfoot class="tot">${tfoot}</tfoot>
  </table>`
        : '<p class="note">No questions match the selected Question Filter for this test.</p>';

    return `<section class="exam${pageBreak ? ' newpage' : ''}">
  <h2>${escapeHtml(exam.name)}</h2>
  <p class="note">${escapeHtml(pdfDateLabel(exam.date))}${exam.date ? ' · ' : ''}Out of ${pdfFmtNum(exam.max)} marks · ${students.length} students · ${nq} questions · class average <b style="color:${pdfAvgColor(gPct)}">${gPct}%</b></p>
  ${body}
</section>`;
}

/**
 * Simple ranking (name + marks), highest first — used for single-exam reports
 */
function buildRankingHtml(exam) {
    const ranked = exam.results.map(r => ({ name: r.studentName || 'Anonymous Student', ...pdfResultTotals(r) }))
        .sort((x, y) => (y.total - x.total) || x.name.localeCompare(y.name));
    let rows = '';
    let prevTotal = null, rank = 0;
    ranked.forEach((r, i) => {
        if (r.total !== prevTotal) { rank = i + 1; prevTotal = r.total; }
        rows += `<tr><td class="rk">${rank}</td><td class="nm">${escapeHtml(r.name)}</td><td class="mk">${pdfFmtNum(r.total)} / ${pdfFmtNum(r.max)}</td></tr>`;
    });
    return `<section class="rank">
  <h2>Student Ranking (Highest to Lowest)</h2>
  <table>
    <thead><tr><th class="rk">#</th><th>Student Name</th><th style="text-align:right">Marks</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</section>`;
}

const MATRIX_PDF_CSS = `
@page { size: A4 landscape; margin: 10mm; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: Inter, "Segoe UI", Arial, sans-serif; color: #1e293b; margin: 0; font-size: 9pt; }
.hdr { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #1e3c72; padding-bottom: 6px; margin-bottom: 8px; }
.hdr h1 { margin: 0; font-size: 15pt; color: #1e3c72; }
.hdr .sub { font-size: 9pt; color: #475569; margin-top: 2px; }
.hdr .meta { text-align: right; font-size: 8pt; color: #64748b; }
.legend { font-size: 8pt; color: #475569; margin-bottom: 8px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; border: 1px solid #cbd5e1; vertical-align: middle; margin-right: 3px; }
h2 { font-size: 12pt; color: #1e3c72; margin: 0 0 2px; break-after: avoid; page-break-after: avoid; }
.rank { break-inside: avoid; page-break-inside: avoid; }
.note { font-size: 8pt; color: #64748b; margin: 0 0 6px; }
section { margin-bottom: 14px; }
section.newpage { break-before: page; page-break-before: always; }
table { width: 100%; border-collapse: collapse; }
thead { display: table-header-group; }
tfoot { display: table-row-group; }
tr { page-break-inside: avoid; break-inside: avoid; }
th, td { border: 1px solid #cbd5e1; padding: 3px 4px; text-align: center; vertical-align: middle; }
th { background: #eef2ff; color: #1e293b; font-weight: 700; }
td.rk, th.rk { width: 22px; color: #475569; font-weight: 700; }
td.nm, th.nm { text-align: left; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
td.c { font-weight: 700; }
td.white { background: #ffffff; }
td.light { background: #fef9c3; color: #854d0e; }
td.red { background: #fee2e2; color: #b91c1c; }
td.empty { background: #f1f5f9; color: #94a3b8; font-weight: 500; }
td.sum, th.sum { background: #f8fafc; font-weight: 800; white-space: nowrap; }
.tot td { background: #f1f5f9; border-top: 2px solid #1e3c72; }
.up { color: #15803d; font-weight: 800; }
.down { color: #b91c1c; font-weight: 800; }
.flat { color: #64748b; font-weight: 600; }
.sumtbl { font-size: 9pt; }
.sumtbl th .en { font-weight: 800; }
.sumtbl th .ed, .sumtbl th.sum .ed { font-weight: 500; color: #475569; font-size: 0.85em; }
.sumtbl td .mk { font-weight: 800; }
.sumtbl td .pc { font-size: 0.88em; font-weight: 700; }
.dettbl { table-layout: fixed; }
.dettbl td.c { white-space: nowrap; padding: 3px 1px; }
.dettbl th.qh { vertical-align: top; padding: 3px 2px; }
.dettbl .qn { font-weight: 800; white-space: nowrap; }
.dettbl .qn .m { background: #e2e8f0; border-radius: 3px; padding: 0 2px; font-size: 0.85em; color: #475569; }
.dettbl td.c .opt { font-size: 0.8em; font-weight: 600; color: #64748b; }
.dettbl .tp { font-weight: 500; font-size: 0.82em; line-height: 1.15; color: #475569; margin-top: 2px; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; word-break: normal; overflow-wrap: anywhere; -webkit-hyphens: auto; hyphens: auto; }
.rank table { width: auto; min-width: 260px; font-size: 10pt; }
.rank th { text-align: left; padding: 4px 10px; }
.rank td { padding: 3px 10px; }
.rank td.nm { font-weight: 600; }
.rank td.mk { text-align: right; font-weight: 800; white-space: nowrap; }
.rank tbody tr:nth-child(even) td { background: #f8fafc; }
.foot { margin-top: 6px; font-size: 7pt; color: #94a3b8; text-align: right; }
`;

/**
 * Build a clean, print-optimised report and open the browser print dialog,
 * where the user can print it or choose "Save as PDF".
 * - Several tests in view: progress summary (students x tests, % and growth),
 *   then one question-detail page per test.
 * - One test in view: question-detail page + simple ranking.
 */
// ============================================
// CHOOSE STUDENTS FOR THE MATRIX PDF
// Tick only the students who should appear in the PDF. With nobody chosen,
// the PDF includes every student in the current view (as before).
// Class averages and the ranking in the PDF are calculated over the chosen students.
// ============================================
matrixState.pdfPick = new Set();     // student keys (lower-case names)

function pdfPickCandidates() {
    const seen = new Map();
    dedupeLatestAttempts(getFilteredMatrixResults()).forEach(r => {
        const key = pdfStudentKey(r.studentName);
        if (!seen.has(key)) seen.set(key, { key, name: String(r.studentName || 'Anonymous Student').trim(), batch: r.batch || r.targetGroup || '' });
    });
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Chosen students that are still in the current view. */
function effectivePdfPick() {
    const cands = new Set(pdfPickCandidates().map(c => c.key));
    return new Set([...matrixState.pdfPick].filter(k => cands.has(k)));
}

function updatePdfPickUi() {
    const n = effectivePdfPick().size;
    const pickBtn = document.getElementById('matrixPickStudentsBtn');
    const printBtn = document.getElementById('matrixPrintBtn');
    if (pickBtn) {
        pickBtn.innerHTML = n ? `👥 ${n} chosen` : '👥 Choose students';
        pickBtn.style.background = n ? '#eef2ff' : '';
        pickBtn.style.borderColor = n ? '#6366f1' : '';
        pickBtn.style.color = n ? '#3730a3' : '';
    }
    if (printBtn) printBtn.innerHTML = n ? `📄 Print PDF (${n} student${n === 1 ? '' : 's'})` : '📄 Download / Print PDF';
    const panel = document.getElementById('matrixStudentPicker');
    if (panel && panel.style.display !== 'none') renderPdfPickPanel();
}

function renderPdfPickPanel() {
    const panel = document.getElementById('matrixStudentPicker');
    if (!panel) return;
    const q = (panel.querySelector('#matrixPickSearch')?.value || '').toLowerCase().trim();
    const cands = pdfPickCandidates();
    const picked = effectivePdfPick();
    const shown = cands.filter(c => !q || c.name.toLowerCase().includes(q));
    const list = panel.querySelector('.mp-list');
    const info = panel.querySelector('.mp-info');
    if (info) info.textContent = picked.size ? `${picked.size} of ${cands.length} chosen` : `None chosen = all ${cands.length} students`;
    if (!list) return;
    list.innerHTML = shown.length ? shown.map(c => `
        <label class="mp-item"><input type="checkbox" data-key="${escapeHtml(c.key)}" ${picked.has(c.key) ? 'checked' : ''}>
            <span>${escapeHtml(c.name)}</span>${c.batch ? `<span class="mp-batch">${escapeHtml(c.batch)}</span>` : ''}</label>`).join('')
        : '<div class="mp-empty">No students match.</div>';
}

function setupPdfStudentPicker(printBtn) {
    if (document.getElementById('matrixPickStudentsBtn')) return;
    if (!document.getElementById('mpStyles')) {
        const st = document.createElement('style');
        st.id = 'mpStyles';
        st.textContent = `
.mp-wrap { position: relative; display: inline-block; }
.mp-panel { position: absolute; right: 0; top: calc(100% + 6px); z-index: 2000; width: 290px; max-width: calc(100vw - 32px); background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; box-shadow: 0 14px 36px rgba(15,23,42,0.18); padding: 0.75rem; text-align: left; }
.mp-panel .mp-head { display: flex; justify-content: space-between; align-items: center; font-weight: 800; color: #1e293b; font-size: 0.92rem; margin-bottom: 0.4rem; }
.mp-panel .mp-info { font-size: 0.76rem; color: #64748b; margin-bottom: 0.45rem; }
.mp-panel input[type="search"] { width: 100%; box-sizing: border-box; padding: 0.4rem 0.55rem; border: 1px solid #cbd5e1; border-radius: 7px; font-size: 0.86rem; margin-bottom: 0.4rem; }
.mp-panel .mp-links { display: flex; gap: 0.75rem; margin-bottom: 0.35rem; }
.mp-panel .mp-links button { background: none; border: none; padding: 0; color: #4338ca; font-weight: 700; font-size: 0.8rem; cursor: pointer; text-decoration: underline; }
.mp-panel .mp-list { max-height: 260px; overflow-y: auto; border-top: 1px solid #f1f5f9; padding-top: 0.3rem; }
.mp-panel .mp-item { display: flex; align-items: center; gap: 0.5rem; padding: 0.3rem 0.2rem; font-size: 0.88rem; color: #1e293b; cursor: pointer; border-radius: 6px; }
.mp-panel .mp-item:hover { background: #f8fafc; }
.mp-panel .mp-item input { width: 16px; height: 16px; cursor: pointer; }
.mp-panel .mp-batch { margin-left: auto; font-size: 0.7rem; color: #0369a1; background: #e0f2fe; border-radius: 999px; padding: 0 0.45rem; }
.mp-panel .mp-empty { color: #94a3b8; font-size: 0.84rem; padding: 0.5rem 0.2rem; }
.mp-panel .mp-foot { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 0.55rem; border-top: 1px solid #f1f5f9; padding-top: 0.55rem; }
.mp-panel .mp-foot button { border-radius: 7px; padding: 0.4rem 0.8rem; font-weight: 700; font-size: 0.84rem; cursor: pointer; }
`;
        document.head.appendChild(st);
    }

    const wrap = document.createElement('span');
    wrap.className = 'mp-wrap';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'matrixPickStudentsBtn';
    btn.className = 'btn btn-secondary';
    btn.title = 'Choose which students appear in the PDF';
    btn.innerHTML = '👥 Choose students';
    const panel = document.createElement('div');
    panel.id = 'matrixStudentPicker';
    panel.className = 'mp-panel';
    panel.style.display = 'none';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Choose students for the PDF');
    panel.innerHTML = `
        <div class="mp-head"><span>Students in the PDF</span></div>
        <div class="mp-info"></div>
        <input type="search" id="matrixPickSearch" placeholder="Search name…" autocomplete="off">
        <div class="mp-links"><button type="button" data-mp="all">Select all</button><button type="button" data-mp="none">Clear</button></div>
        <div class="mp-list"></div>
        <div class="mp-foot">
            <button type="button" data-mp="close" style="background:#f1f5f9;border:1px solid #cbd5e1;color:#334155;">Done</button>
            <button type="button" data-mp="print" style="background:linear-gradient(135deg,#1e3c72,#2a5298);border:none;color:#fff;">📄 Print PDF</button>
        </div>`;
    printBtn.parentNode.insertBefore(wrap, printBtn);
    wrap.appendChild(btn);
    wrap.appendChild(panel);

    const close = () => { panel.style.display = 'none'; };
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (panel.style.display === 'none') { panel.style.display = 'block'; renderPdfPickPanel(); panel.querySelector('#matrixPickSearch')?.focus(); }
        else close();
    });
    panel.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = e.target.closest('[data-mp]')?.dataset.mp;
        if (act === 'all') { matrixState.pdfPick = new Set(pdfPickCandidates().map(c => c.key)); updatePdfPickUi(); }
        else if (act === 'none') { matrixState.pdfPick = new Set(); updatePdfPickUi(); }
        else if (act === 'close') close();
        else if (act === 'print') { close(); printMatrixPdf(); }
    });
    panel.addEventListener('change', (e) => {
        const cb = e.target.closest('input[type="checkbox"][data-key]');
        if (!cb) return;
        // keep only students still in view, then apply the tick
        matrixState.pdfPick = effectivePdfPick();
        if (cb.checked) matrixState.pdfPick.add(cb.dataset.key); else matrixState.pdfPick.delete(cb.dataset.key);
        updatePdfPickUi();
    });
    panel.addEventListener('input', (e) => { if (e.target.id === 'matrixPickSearch') renderPdfPickPanel(); });
    document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    updatePdfPickUi();
}

// ============================================
// "📋 Choose tests" picker: narrows the Combined View to the ticked tests.
// None ticked = every test. Only applies while Test Session is
// "All Test Sessions (Combined View)"; ticking a test switches to it.
// ============================================

function testPickLabel(s) {
    const setTag = s.examSet && s.examSet !== 'Standard / All' ? ` - ${s.examSet}` : '';
    return `${formatExamName(s.name)}${setTag}`;
}

function updateTestPickUi() {
    const btn = document.getElementById('matrixPickTestsBtn');
    const combined = (document.getElementById('matrixSessionFilter')?.value || 'all') === 'all';
    const n = combined ? effectiveTestPick().size : 0;
    if (btn) {
        btn.innerHTML = n ? `📋 ${n} test${n === 1 ? '' : 's'} chosen` : '📋 Choose tests';
        btn.style.background = n ? '#ecfdf5' : '';
        btn.style.borderColor = n ? '#10b981' : '';
        btn.style.color = n ? '#065f46' : '';
    }
    const panel = document.getElementById('matrixTestPicker');
    if (panel && panel.style.display !== 'none') renderTestPickPanel();
}

function renderTestPickPanel() {
    const panel = document.getElementById('matrixTestPicker');
    if (!panel) return;
    const q = (panel.querySelector('#matrixTestPickSearch')?.value || '').toLowerCase().trim();
    const combined = (document.getElementById('matrixSessionFilter')?.value || 'all') === 'all';
    const cands = testPickCandidates();
    const picked = combined ? effectiveTestPick() : new Set();

    // Students evaluated per test, so empty tests are easy to spot
    const counts = new Map();
    dedupeLatestAttempts(matrixState.results || []).forEach(r => {
        if (r.sessionId) counts.set(r.sessionId, (counts.get(r.sessionId) || 0) + 1);
    });

    const shown = cands.filter(s => !q || testPickLabel(s).toLowerCase().includes(q));
    const info = panel.querySelector('.mp-info');
    if (info) {
        info.textContent = !combined
            ? 'A single test is selected above. Ticking tests here switches to Combined View.'
            : picked.size ? `${picked.size} of ${cands.length} tests chosen` : `None chosen = all ${cands.length} tests`;
    }
    const list = panel.querySelector('.mp-list');
    if (!list) return;
    list.innerHTML = shown.length ? shown.map(s => {
        const c = counts.get(s.id) || 0;
        return `
        <label class="mp-item${c ? '' : ' mp-none'}"><input type="checkbox" data-sid="${escapeHtml(s.id)}" ${picked.has(s.id) ? 'checked' : ''}>
            <span class="mp-name">${escapeHtml(testPickLabel(s))}</span><span class="mp-count" title="Students evaluated">${c}</span></label>`;
    }).join('') : '<div class="mp-empty">No tests match.</div>';
}

function setupTestPicker() {
    if (document.getElementById('matrixPickTestsBtn')) return;
    const studentWrap = document.getElementById('matrixPickStudentsBtn')?.closest('.mp-wrap');
    if (!studentWrap) return;

    if (!document.getElementById('mpTestStyles')) {
        const st = document.createElement('style');
        st.id = 'mpTestStyles';
        st.textContent = `
#matrixTestPicker { left: 0; right: auto; width: 380px; }
#matrixTestPicker .mp-item { align-items: flex-start; }
#matrixTestPicker .mp-item input { flex-shrink: 0; margin-top: 2px; }
#matrixTestPicker .mp-name { line-height: 1.3; }
#matrixTestPicker .mp-count { margin-left: auto; flex-shrink: 0; font-size: 0.7rem; font-weight: 700; color: #065f46; background: #d1fae5; border-radius: 999px; padding: 0 0.45rem; }
#matrixTestPicker .mp-none { color: #94a3b8; }
#matrixTestPicker .mp-none .mp-count { color: #64748b; background: #f1f5f9; }
`;
        document.head.appendChild(st);
    }

    const wrap = document.createElement('span');
    wrap.className = 'mp-wrap';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'matrixPickTestsBtn';
    btn.className = 'btn btn-secondary';
    btn.title = 'Choose which tests appear in the Combined View';
    btn.innerHTML = '📋 Choose tests';
    const panel = document.createElement('div');
    panel.id = 'matrixTestPicker';
    panel.className = 'mp-panel';
    panel.style.display = 'none';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Choose tests for the matrix');
    panel.innerHTML = `
        <div class="mp-head"><span>Tests in the matrix</span></div>
        <div class="mp-info"></div>
        <input type="search" id="matrixTestPickSearch" placeholder="Search test…" autocomplete="off">
        <div class="mp-links"><button type="button" data-mt="all">Select all</button><button type="button" data-mt="none">Clear</button></div>
        <div class="mp-list"></div>
        <div class="mp-foot">
            <button type="button" data-mt="close" style="background:#f1f5f9;border:1px solid #cbd5e1;color:#334155;">Done</button>
        </div>`;
    studentWrap.parentNode.insertBefore(wrap, studentWrap);
    wrap.appendChild(btn);
    wrap.appendChild(panel);

    // Ticking tests only makes sense in Combined View
    const toCombinedView = () => {
        const sel = document.getElementById('matrixSessionFilter');
        if (sel && sel.value !== 'all') sel.value = 'all';
    };
    const apply = () => { renderQuestionMatrix(); };

    const close = () => { panel.style.display = 'none'; };
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (panel.style.display === 'none') { panel.style.display = 'block'; renderTestPickPanel(); panel.querySelector('#matrixTestPickSearch')?.focus(); }
        else close();
    });
    panel.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = e.target.closest('[data-mt]')?.dataset.mt;
        if (act === 'all') { toCombinedView(); matrixState.testPick = new Set(testPickCandidates().map(s => s.id)); apply(); }
        else if (act === 'none') { matrixState.testPick = new Set(); apply(); }
        else if (act === 'close') close();
    });
    panel.addEventListener('change', (e) => {
        const cb = e.target.closest('input[type="checkbox"][data-sid]');
        if (!cb) return;
        const wasCombined = (document.getElementById('matrixSessionFilter')?.value || 'all') === 'all';
        toCombinedView();
        // keep only tests still offered (and drop stale ticks if we just left a single-test view)
        matrixState.testPick = wasCombined ? effectiveTestPick() : new Set();
        if (cb.checked) matrixState.testPick.add(cb.dataset.sid); else matrixState.testPick.delete(cb.dataset.sid);
        apply();
    });
    panel.addEventListener('input', (e) => { if (e.target.id === 'matrixTestPickSearch') renderTestPickPanel(); });
    document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    updateTestPickUi();
}

export function printMatrixPdf() {
    let results = dedupeLatestAttempts(getFilteredMatrixResults());
    if (!results.length) {
        alert("No matrix data to print.");
        return;
    }
    // Only the students chosen with "👥 Choose students" (none chosen = everyone in view)
    const picked = effectivePdfPick();
    if (picked.size) results = results.filter(r => picked.has(pdfStudentKey(r.studentName)));

    const qTypeVal = document.getElementById('matrixQuestionTypeFilter')?.value || 'all';
    const filterLabel = (id) => {
        const el = document.getElementById(id);
        return el?.selectedOptions?.[0]?.textContent?.trim() || '';
    };
    const searchVal = document.getElementById('matrixStudentSearch')?.value?.trim();
    const filterParts = [
        filterLabel('matrixClassFilter'),
        filterLabel('matrixSubjectFilter'),
        filterLabel('matrixBatchFilter'),
        filterLabel('matrixQuestionTypeFilter'),
        searchVal ? `Search: "${searchVal}"` : '',
        (document.getElementById('matrixSessionFilter')?.value || 'all') === 'all' && effectiveTestPick().size
            ? `Tests: ${effectiveTestPick().size} chosen` : '',
        picked.size ? `Chosen: ${picked.size} student${picked.size === 1 ? '' : 's'}` : ''
    ].filter(Boolean);

    const exams = groupResultsIntoExams(results);
    const multi = exams.length > 1;
    const studentCount = new Set(results.map(r => pdfStudentKey(r.studentName))).size;

    let content = '';
    let title;
    let heading;
    if (multi) {
        const cls = document.getElementById('matrixClassFilter')?.value;
        const sub = document.getElementById('matrixSubjectFilter')?.value;
        const scope = [cls !== 'all' ? cls : '', sub !== 'all' ? sub : ''].filter(Boolean).join(' ');
        title = `Progress Report${scope ? ' - ' + scope : ''}`;
        heading = 'Student Progress Report';
        content += buildProgressSummaryHtml(exams);
        exams.forEach(ex => { content += buildExamDetailHtml(ex, qTypeVal, { pageBreak: true }); });
    } else {
        title = `Question Matrix - ${exams[0].name}`;
        heading = 'Question-Wise Performance Report';
        content += buildExamDetailHtml(exams[0], qTypeVal, { pageBreak: false });
        content += buildRankingHtml(exams[0]);
    }

    const dateStr = new Date().toLocaleString();
    const subLine = multi
        ? `${exams.length} tests: ${exams.map(e => e.name).join(' → ')}`
        : exams[0].name;

    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>${MATRIX_PDF_CSS}</style></head><body>
<div class="hdr">
  <div>
    <h1>NerdTutors · ${escapeHtml(heading)}</h1>
    <div class="sub"><b>${escapeHtml(subLine)}</b></div>
    <div class="sub">${escapeHtml(filterParts.join(' · '))}</div>
  </div>
  <div class="meta">${studentCount} students · ${exams.length} test${multi ? 's' : ''}<br>Generated ${escapeHtml(dateStr)}</div>
</div>
<div class="legend"><b>Legend:</b>
  <span><i style="background:#fff"></i>75%+</span>
  <span><i style="background:#fef9c3;border-color:#fde047"></i>50–74%</span>
  <span><i style="background:#fee2e2;border-color:#fca5a5"></i>below 50%</span>
  <span><i style="background:#f1f5f9"></i>Absent / not in paper</span>
  <span><b>OR</b> = internal choice; (i)/(ii) after a score = option the student answered</span>
  ${multi ? '<span><span class="up">▲</span>/<span class="down">▼</span> change in percentage points vs previous test</span>' : ''}
</div>
${content}
<div class="foot">NerdTutors Admin Dashboard</div>
</body></html>`;

    // Print through a hidden iframe so popup blockers don't interfere
    const old = document.getElementById('matrixPrintFrame');
    if (old) old.remove();
    const frame = document.createElement('iframe');
    frame.id = 'matrixPrintFrame';
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
    document.body.appendChild(frame);

    const doc = frame.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();

    // Browsers use the parent document's title as the default PDF filename
    const prevTitle = document.title;
    document.title = title.replace(/[\\/:*?"<>|]/g, '-');
    const restore = () => { document.title = prevTitle; };

    setTimeout(() => {
        try {
            frame.contentWindow.focus();
            frame.contentWindow.print();
        } finally {
            setTimeout(restore, 1000);
        }
    }, 300);
}

if (typeof window !== 'undefined') {
    window.printMatrixPdf = printMatrixPdf;
}


if (typeof window !== 'undefined') {
    window.setTopicAnalysisFilter = function(filter) {
        const cards = document.querySelectorAll('.topic-q-card');
        let visibleCount = 0;

        cards.forEach(card => {
            const match = filter === 'all' || card.dataset.tier === filter;
            card.style.display = match ? 'block' : 'none';
            if (match) visibleCount++;
        });

        const emptyMsg = document.getElementById('topicAnalysisEmptyMsg');
        if (emptyMsg) {
            emptyMsg.style.display = visibleCount === 0 ? 'block' : 'none';
        }

        const btns = document.querySelectorAll('.topic-filter-btn');
        btns.forEach(btn => {
            const bFilter = btn.dataset.filter;
            const isActive = bFilter === filter;
            btn.classList.toggle('active', isActive);
            const badge = btn.querySelector('span:last-child');

            if (isActive) {
                if (bFilter === 'critical') {
                    btn.style.cssText = 'padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; background: #fef2f2; color: #991b1b; border: 1.5px solid #fecaca; box-shadow: 0 2px 6px rgba(239, 68, 68, 0.15);';
                    if (badge) { badge.style.background = '#ef4444'; badge.style.color = '#ffffff'; }
                } else if (bFilter === 'developing') {
                    btn.style.cssText = 'padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; background: #fffbeb; color: #92400e; border: 1.5px solid #fde68a; box-shadow: 0 2px 6px rgba(245, 158, 11, 0.15);';
                    if (badge) { badge.style.background = '#f59e0b'; badge.style.color = '#ffffff'; }
                } else if (bFilter === 'mastered') {
                    btn.style.cssText = 'padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; background: #f0fdf4; color: #166534; border: 1.5px solid #bbf7d0; box-shadow: 0 2px 6px rgba(16, 185, 129, 0.15);';
                    if (badge) { badge.style.background = '#10b981'; badge.style.color = '#ffffff'; }
                } else {
                    btn.style.cssText = 'padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; background: #eff6ff; color: #1d4ed8; border: 1.5px solid #bfdbfe; box-shadow: 0 2px 6px rgba(59, 130, 246, 0.15);';
                    if (badge) { badge.style.background = '#3b82f6'; badge.style.color = '#ffffff'; }
                }
            } else {
                btn.style.cssText = 'padding: 0.45rem 0.95rem; border-radius: 8px; font-size: 0.8rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; transition: all 0.2s ease; background: #ffffff; color: #64748b; border: 1.5px solid #e2e8f0;';
                if (badge) { badge.style.background = '#f1f5f9'; badge.style.color = '#64748b'; }
            }
        });
    };

    window.setTopicGridLayout = function(cols) {
        const grid = document.getElementById('topicAnalysisGrid');
        const btn1 = document.getElementById('btnTopicGrid1Col');
        const btn2 = document.getElementById('btnTopicGrid2Col');
        if (!grid) return;

        if (cols === 1) {
            grid.style.gridTemplateColumns = '1fr';
            if (btn1) {
                btn1.style.background = '#ffffff';
                btn1.style.color = '#1e293b';
                btn1.style.boxShadow = '0 1px 3px rgba(0,0,0,0.1)';
            }
            if (btn2) {
                btn2.style.background = 'transparent';
                btn2.style.color = '#64748b';
                btn2.style.boxShadow = 'none';
            }
        } else {
            grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(360px, 1fr))';
            if (btn2) {
                btn2.style.background = '#ffffff';
                btn2.style.color = '#1e293b';
                btn2.style.boxShadow = '0 1px 3px rgba(0,0,0,0.1)';
            }
            if (btn1) {
                btn1.style.background = 'transparent';
                btn1.style.color = '#64748b';
                btn1.style.boxShadow = 'none';
            }
        }
    };
}
