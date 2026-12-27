// ============================================
// BUNDLE EVALUATOR MODULE (STUDENT SEGMENTED)
// Allows teachers to create student segments, attach
// multiple pages per student, and evaluate in sequential
// batches with Gemini Context Caching (75% savings).
// ============================================

import { db } from '../../firebase-config.js';
import { getNerdAuthHeaders } from '../client-auth.js';
import {
    collection,
    getDocs,
    doc,
    getDoc,
    setDoc,
    updateDoc,
    addDoc,
    deleteDoc,
    onSnapshot,
    serverTimestamp,
    query,
    where,
    orderBy
} from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";
import { showToast, escapeHtml } from './admin-utils.js';
import { testGroups } from '../group-utils.js?v=2';
import { groupsShort, renameFields } from './test-groups.js?v=1';
import { groupKey, groupLabel, matchStudent, studentResultFields } from '../student-list.js?v=2';
import { loadStudents } from '../student-store.js?v=1';

let bundleSessionsList = [];
let selectedBundleSession = null;
let bundleStudentList = []; // the student list, loaded when a test given to ticked groups is chosen
let queuedBundleStudents = []; // Array of { id, studentName, pages: [{ id, fileName, mimeType, base64, preview }], status, result, resultId, errorMessage }
let isEvaluatingBundle = false;
let bundleScheduleTimer = null;
let scheduledTimeStr = null;

// Returns the session's real (explicit) context cache ID, or null when there is none,
// it is the "implicit" placeholder, or it has expired / expires within 5 minutes.
function usableCacheId(session) {
    const id = session?.cachedContentId || '';
    if (!id.includes('cachedContents/')) return null;
    const expiresMs = session.cacheExpiresAt ? Date.parse(session.cacheExpiresAt) : NaN;
    if (!Number.isNaN(expiresMs) && expiresMs - Date.now() < 5 * 60 * 1000) return null;
    return id;
}

// "detailed" or "short" report for the next batch; the last choice is remembered on this device.
const REPORT_STYLE_KEY = 'nt_bundle_report_style';
function selectedReportStyle() {
    return document.querySelector('input[name="bundleReportStyle"]:checked')?.value === 'short' ? 'short' : 'detailed';
}
function setupReportStyleChoice() {
    let saved = '';
    try { saved = localStorage.getItem(REPORT_STYLE_KEY) || ''; } catch (_) {}
    document.querySelectorAll('input[name="bundleReportStyle"]').forEach(input => {
        if (saved) input.checked = input.value === saved;
        input.addEventListener('change', () => {
            try { localStorage.setItem(REPORT_STYLE_KEY, selectedReportStyle()); } catch (_) {}
            renderBundleQueue();
        });
    });
}

const batchMetaKey = (batchId) => 'nt_batch_job_' + String(batchId).replace(/[^a-zA-Z0-9_-]/g, '_');

/** The names and students this batch was sent with (only this device knows the chosen students). */
function submittedStudents(batchId, job) {
    let local = null;
    try { local = JSON.parse(localStorage.getItem(batchMetaKey(batchId)) || 'null'); } catch (_) {}
    return local?.studentsMetadata?.length ? local.studentsMetadata : (job.studentsMetadata || []);
}

/** Keeps the token cost Google reported for a finished batch, so its card can show it. */
function rememberBatchUsage(batchId, syncData) {
    if (!syncData?.usage) return;
    try {
        const key = batchMetaKey(batchId);
        const meta = JSON.parse(localStorage.getItem(key) || '{}');
        localStorage.setItem(key, JSON.stringify({ ...meta, batchId, usage: syncData.usage, reportStyle: syncData.reportStyle }));
    } catch (_) {}
}

export function setupBundleEvaluator() {
    const sessionSelect = document.getElementById('bundleSessionSelect');
    const fileInput = document.getElementById('bundleFileInput');
    const btnQuickDrop = document.getElementById('btnQuickDropTrigger');
    const emptyDropZone = document.getElementById('bundleEmptyDropZone');
    const btnAddSegment = document.getElementById('btnAddStudentSegment');
    const btnSubmitBatch = document.getElementById('btnSubmitBatchJob');
    const btnClearBundle = document.getElementById('btnClearBundle');
    const btnRefreshBatchJobs = document.getElementById('btnRefreshBatchJobs');

    setupReportStyleChoice();

    // 1. Load Sessions into Dropdown & load active Batch Jobs
    loadBundleSessions();
    loadBatchJobs();

    sessionSelect?.addEventListener('change', (e) => {
        const sessionId = e.target.value;
        selectedBundleSession = bundleSessionsList.find(s => s.id === sessionId) || null;
        renderSessionCacheStatus();
        prepareStudentMatching();
    });

    // 2. Add Student Segment button
    btnAddSegment?.addEventListener('click', () => {
        if (isEvaluatingBundle) return;
        addStudentSegment();
    });

    // 3. Quick drop / upload triggers
    btnQuickDrop?.addEventListener('click', () => fileInput?.click());
    emptyDropZone?.addEventListener('click', () => {
        if (queuedBundleStudents.length === 0) {
            addStudentSegment();
        } else {
            fileInput?.click();
        }
    });

    // Drag and drop on empty dropzone
    emptyDropZone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        emptyDropZone.style.borderColor = '#4f46e5';
        emptyDropZone.style.backgroundColor = '#f5f3ff';
    });
    emptyDropZone?.addEventListener('dragleave', () => {
        emptyDropZone.style.borderColor = '#cbd5e1';
        emptyDropZone.style.backgroundColor = '#fafafa';
    });
    emptyDropZone?.addEventListener('drop', async (e) => {
        e.preventDefault();
        emptyDropZone.style.borderColor = '#cbd5e1';
        emptyDropZone.style.backgroundColor = '#fafafa';
        if (e.dataTransfer.files?.length) {
            await handleBulkFilesIngest(Array.from(e.dataTransfer.files));
        }
    });

    fileInput?.addEventListener('change', async (e) => {
        if (e.target.files?.length) {
            await handleBulkFilesIngest(Array.from(e.target.files));
            fileInput.value = '';
        }
    });

    // 4. Clear All Students
    btnClearBundle?.addEventListener('click', () => {
        if (isEvaluatingBundle) return;
        queuedBundleStudents = [];
        renderBundleQueue();
        showToast("All student segments cleared.", "info");
    });

    // 5. Submit Batch Job Trigger (Asynchronous 50% discount)
    btnSubmitBatch?.addEventListener('click', () => {
        submitGoogleBatchJob();
    });

    btnRefreshBatchJobs?.addEventListener('click', () => {
        loadBatchJobs(true);
    });

    // Global window handlers for student card and batch registry interactions
    window.addBundleStudentSegment = () => addStudentSegment();
    window.removeBundleStudent = (studentId) => removeStudent(studentId);
    window.updateBundleStudentName = (studentId, name) => updateStudentName(studentId, name);
    window.pickBundleStudent = (studentId, key) => pickStudent(studentId, key);
    window.handleStudentPagesUpload = (studentId, files) => handleStudentPages(studentId, Array.from(files));
    window.removePageFromStudent = (studentId, pageId) => removePage(studentId, pageId);
    window.checkAndSyncBatchJob = (batchId, docId) => checkAndSyncBatch(batchId, docId);
    window.downloadBatchPredictionsDoc = (batchId, docId) => downloadBatchPredictions(batchId, docId);
    window.deleteBatchJobDoc = (docId) => deleteBatchJob(docId);
}

export async function loadBundleSessions() {
    const sessionSelect = document.getElementById('bundleSessionSelect');
    if (!sessionSelect) return;

    try {
        const q = query(collection(db, 'testSessions'), orderBy('createdAt', 'desc'));
        const snap = await getDocs(q);

        bundleSessionsList = [];
        sessionSelect.innerHTML = '<option value="">-- Choose an Exam Session --</option>';

        snap.forEach(d => {
            const data = d.data();
            const sObj = { id: d.id, ...data };
            bundleSessionsList.push(sObj);

            const opt = document.createElement('option');
            opt.value = d.id;
            const groups = groupsShort(data);
            const groupTag = groups !== 'Both' ? ` · ${groups}` : '';
            opt.textContent = `${data.name || 'Untitled Exam'} (${data.subject || 'General'} · Max: ${data.maxMarks || 0}M${groupTag})`;
            sessionSelect.appendChild(opt);
        });

        if (bundleSessionsList.length > 0) {
            sessionSelect.value = bundleSessionsList[0].id;
            selectedBundleSession = bundleSessionsList[0];
            renderSessionCacheStatus();
            prepareStudentMatching();
        }
    } catch (err) {
        console.error("Failed to load sessions for bundle evaluator:", err);
    }
}

function renderSessionCacheStatus() {
    const cacheStatusWrap = document.getElementById('bundleCacheStatusWrap');
    if (!cacheStatusWrap) return;

    if (!selectedBundleSession) {
        cacheStatusWrap.innerHTML = '';
        return;
    }

    const hasCache = Boolean(usableCacheId(selectedBundleSession));
    cacheStatusWrap.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: space-between; background: ${hasCache ? '#f0fdf4' : '#fffbeb'}; border: 1.5px solid ${hasCache ? '#bbf7d0' : '#fde68a'}; border-radius: 10px; padding: 0.75rem 1.25rem; margin-top: 0.75rem;">
            <div style="display: flex; align-items: center; gap: 0.65rem;">
                <span style="font-size: 1.3rem;">${hasCache ? '⚡' : '⚠️'}</span>
                <div>
                    <div style="font-weight: 700; color: ${hasCache ? '#166534' : '#92400e'}; font-size: 0.95rem;">
                        ${hasCache ? 'Context Cache Active (75% Token Discount Guaranteed)' : 'Context Cache Not Yet Provisioned'}
                    </div>
                    <div style="font-size: 0.8rem; color: #64748b;">
                        Subject: <strong>${escapeHtml(selectedBundleSession.subject || 'General')}</strong> · Max Marks: <strong>${selectedBundleSession.maxMarks || 0}</strong>
                    </div>
                </div>
            </div>
            <div>
                ${hasCache ? `
                    <span style="background: #dcfce7; color: #166534; font-size: 0.75rem; font-weight: 700; padding: 4px 10px; border-radius: 999px;">
                        READY FOR BATCH RUN
                    </span>
                ` : `
                    <button type="button" onclick="window.cacheTestSession('${selectedBundleSession.id}')" style="background: #f59e0b; color: white; border: none; padding: 0.4rem 0.85rem; border-radius: 6px; font-weight: 700; font-size: 0.8rem; cursor: pointer;">
                        ⚡ Build Cache (75% Off)
                    </button>
                `}
            </div>
        </div>
    `;
}

// ==================== PAPERS AND THE STUDENT LIST ====================
// Only for a test given to ticked groups: the name on each paper is looked up in the student
// list, so the result is saved in that student's own group.

/** Loads the student list for the chosen test and fills the name suggestions. */
async function prepareStudentMatching() {
    const session = selectedBundleSession;
    const groups = testGroups(session);
    if (groups.length && !bundleStudentList.length) bundleStudentList = await loadStudents();
    if (session !== selectedBundleSession) return; // another test was chosen meanwhile
    let names = document.getElementById('bundleStudentNames');
    if (!names) {
        names = document.createElement('datalist');
        names.id = 'bundleStudentNames';
        document.body.append(names);
    }
    const keys = new Set(groups.map(groupKey));
    names.innerHTML = bundleStudentList.filter(s => s.status === 'active' && keys.has(groupKey(s)))
        .map(s => `<option value="${escapeHtml(s.name)}">${escapeHtml(groupLabel(s))}</option>`).join('');
    if (queuedBundleStudents.length) renderBundleQueue();
}

/** The student a paper in the queue belongs to; null when the test does not use the student list. */
function matchForPaper(paper) {
    const groups = testGroups(selectedBundleSession);
    if (!groups.length || !bundleStudentList.length) return null;
    const picked = paper.studentRef && bundleStudentList.find(s => s.key === paper.studentRef);
    return picked ? { status: 'match', student: picked } : matchStudent(paper.studentName, bundleStudentList, groups);
}

function matchLineHtml(paper) {
    const found = matchForPaper(paper);
    if (!found) return '';
    const button = (s, text) => `<button type="button" data-key="${escapeHtml(s.key)}" onclick="window.pickBundleStudent('${paper.id}', this.dataset.key)">${escapeHtml(text)}</button>`;
    if (found.status === 'match') return `<div class="tg-match">✓ ${escapeHtml(found.student.name)}, ${escapeHtml(groupLabel(found.student))}</div>`;
    if (found.status === 'maybe') return `<div class="tg-match maybe">Is this ${escapeHtml(found.student.name)}, ${escapeHtml(groupLabel(found.student))}? ${button(found.student, 'Yes, this student')}</div>`;
    if (found.status === 'many') return `<div class="tg-match maybe">More than one student has this name. Which group? ${found.students.map(s => button(s, groupLabel(s))).join(' · ')}</div>`;
    return `<div class="tg-match none">Not in your student list. Type or choose the student's name above. You can also do this later in View Results.</div>`;
}

function pickStudent(paperId, key) {
    const paper = queuedBundleStudents.find(s => s.id === paperId);
    const student = bundleStudentList.find(s => s.key === key);
    if (!paper || !student || isEvaluatingBundle) return;
    paper.studentName = student.name;
    paper.studentRef = key;
    renderBundleQueue();
}

const sameText = (a, b) => String(a || '').toLowerCase().trim() === String(b || '').toLowerCase().trim();

/**
 * What a checked paper saves about its student ({} when the student is not known for sure).
 * `submitted` = the names and students the batch was sent with. Google may return the papers in
 * another order, so the paper is found there by name, never by position.
 */
async function studentFieldsForResult(name, submitted, session) {
    const groups = testGroups(session);
    if (!groups.length) return {};
    const students = await loadStudents();
    const sent = (submitted || []).filter(m => m?.studentRef && sameText(m.studentName, name));
    const picked = sent.length === 1 && students.find(s => s.key === sent[0].studentRef);
    const found = picked ? { status: 'match', student: picked } : matchStudent(name, students, groups);
    return found.status === 'match' ? studentResultFields(found.student) : {};
}

// ==================== STUDENT SEGMENT ACTIONS ====================

function addStudentSegment(name = '') {
    const newStudent = {
        id: 'std_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        studentName: name.trim() || `Student ${queuedBundleStudents.length + 1}`,
        pages: [],
        status: 'ready',
        result: null,
        resultId: null,
        errorMessage: null
    };

    queuedBundleStudents.push(newStudent);
    renderBundleQueue();
    showToast(`Added segment for ${newStudent.studentName}`, "info");

    // Focus input
    setTimeout(() => {
        const inp = document.getElementById(`name_${newStudent.id}`);
        if (inp) inp.focus();
    }, 50);
}

function removeStudent(studentId) {
    if (isEvaluatingBundle) return;
    queuedBundleStudents = queuedBundleStudents.filter(s => s.id !== studentId);
    renderBundleQueue();
}

function updateStudentName(studentId, newName) {
    const std = queuedBundleStudents.find(s => s.id === studentId);
    if (std && newName.trim()) {
        std.studentName = newName.trim();
        std.studentRef = null;
        if (testGroups(selectedBundleSession).length) renderBundleQueue();
    }
}

async function handleStudentPages(studentId, fileList) {
    const std = queuedBundleStudents.find(s => s.id === studentId);
    if (!std || fileList.length === 0) return;

    const validFiles = fileList.filter(f => f.type.startsWith('image/') || f.type === 'application/pdf');
    if (validFiles.length === 0) {
        showToast("Please upload images (JPEG/PNG) or PDFs", "warning");
        return;
    }

    showToast(`Adding ${validFiles.length} page(s) to ${std.studentName}...`, "info");

    for (const f of validFiles) {
        try {
            const compressed = await readAndCompressImage(f, 1200, 0.75);
            std.pages.push({
                id: 'p_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
                fileName: f.name,
                mimeType: compressed.mimeType,
                base64: compressed.base64,
                preview: compressed.preview
            });
        } catch (err) {
            console.error("Error reading student page file:", f.name, err);
        }
    }

    renderBundleQueue();
    showToast(`${std.studentName} now has ${std.pages.length} page(s).`, "success");
}

function removePage(studentId, pageId) {
    if (isEvaluatingBundle) return;
    const std = queuedBundleStudents.find(s => s.id === studentId);
    if (std) {
        std.pages = std.pages.filter(p => p.id !== pageId);
        renderBundleQueue();
    }
}

// Ingest multiple files dropped all at once
// Ingest multiple files dropped all at once
async function handleBulkFilesIngest(fileList) {
    if (fileList.length === 0) return;

    const validFiles = fileList.filter(f => f.type.startsWith('image/') || f.type === 'application/pdf');
    if (validFiles.length === 0) {
        showToast("Please upload images (JPEG/PNG) or PDF papers", "warning");
        return;
    }

    showToast(`Processing ${validFiles.length} file(s)...`, "info");

    // Helper to determine if a filename is a generic camera/whatsapp/screenshot export
    const isGenericCaptureName = (fileName) => {
        const lower = fileName.toLowerCase().replace(/\.[^/.]+$/, "");
        return lower.startsWith('whatsapp') ||
               lower.startsWith('img') ||
               lower.startsWith('dsc') ||
               lower.startsWith('photo') ||
               lower.startsWith('scan') ||
               lower.startsWith('screenshot') ||
               lower.startsWith('camera') ||
               /^\d+$/.test(lower) ||
               /\d{4}[-_]\d{2}[-_]\d{2}/.test(lower);
    };

    // Check if filename has an explicit student + page pattern like "Rahul_page1.jpg", "Aman_p2.png"
    const parseExplicitStudentPage = (fileName) => {
        if (isGenericCaptureName(fileName)) return null;
        const base = fileName.replace(/\.[^/.]+$/, "");
        const match = base.match(/^(.+?)[-_\s]+(?:page|p|scan|sheet)[-_\s]*(\d+)$/i);
        if (match && match[1].trim().length > 2) {
            return {
                studentName: match[1].replace(/[_-]+/g, " ").trim(),
                pageNum: parseInt(match[2], 10)
            };
        }
        return null;
    };

    // Group files: distinct student for generic files, grouped for explicit multi-page
    const groups = {};

    for (const file of validFiles) {
        const explicit = parseExplicitStudentPage(file.name);
        if (explicit) {
            // Group by the explicit student name
            if (!groups[explicit.studentName]) groups[explicit.studentName] = [];
            groups[explicit.studentName].push(file);
        } else {
            // Generic camera/whatsapp/single file -> THIS IS A DISTINCT STUDENT!
            const studentIdx = Object.keys(groups).length + queuedBundleStudents.length + 1;
            const singleStudentName = `Student ${studentIdx}`;
            groups[singleStudentName] = [file];
        }
    }

    for (const [studentName, files] of Object.entries(groups)) {
        let std = {
            id: 'std_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            studentName: studentName,
            pages: [],
            status: 'ready',
            result: null,
            resultId: null,
            errorMessage: null
        };
        queuedBundleStudents.push(std);

        for (const f of files) {
            try {
                const compressed = await readAndCompressImage(f, 1200, 0.75);
                std.pages.push({
                    id: 'p_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
                    fileName: f.name,
                    mimeType: compressed.mimeType,
                    base64: compressed.base64,
                    preview: compressed.preview
                });
            } catch (err) {
                console.error("Error reading bulk file:", f.name, err);
            }
        }
    }

    renderBundleQueue();
    showToast(`🎉 Created ${Object.keys(groups).length} distinct student segments (${validFiles.length} pages total)!`, "success");
}

function readAndCompressImage(file, maxDim = 768, quality = 0.80) {
    return new Promise((resolve, reject) => {
        if (!file.type || !file.type.startsWith('image/')) {
            const reader = new FileReader();
            reader.onload = () => {
                const res = reader.result;
                const b64 = typeof res === 'string' ? res.split(',')[1] : '';
                resolve({ base64: b64, mimeType: file.type || 'application/octet-stream', preview: null });
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
            return;
        }

        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                let { width, height } = img;
                if (width > maxDim || height > maxDim) {
                    if (width > height) {
                        height = Math.round((height * maxDim) / width);
                        width = maxDim;
                    } else {
                        width = Math.round((width * maxDim) / height);
                        height = maxDim;
                    }
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(img, 0, 0, width, height);

                const dataUrl = canvas.toDataURL('image/jpeg', quality);
                const b64 = dataUrl.split(',')[1];
                resolve({
                    base64: b64,
                    mimeType: 'image/jpeg',
                    preview: dataUrl
                });
            };
            img.onerror = () => {
                const res = e.target.result;
                const b64 = typeof res === 'string' ? res.split(',')[1] : '';
                resolve({ base64: b64, mimeType: file.type, preview: typeof res === 'string' ? res : null });
            };
            img.src = e.target.result;
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

// ==================== RENDER QUEUE UI ====================

function renderBundleQueue() {
    const container = document.getElementById('bundleStudentsContainer');
    const emptyDropZone = document.getElementById('bundleEmptyDropZone');
    const queueCard = document.getElementById('bundleQueueCard');
    const queueCountBadge = document.getElementById('bundleQueueCountBadge');
    const btnEvaluateNow = document.getElementById('btnEvaluateBundleNow');

    if (!container) return;

    const totalStudents = queuedBundleStudents.length;
    const totalPages = queuedBundleStudents.reduce((sum, s) => sum + s.pages.length, 0);

    const btnSubmitBatch = document.getElementById('btnSubmitBatchJob');
    if (totalStudents === 0) {
        if (emptyDropZone) emptyDropZone.style.display = 'block';
        if (container) {
            container.style.display = 'none';
            container.innerHTML = '';
        }
        if (queueCard) queueCard.style.display = 'none';
        if (btnSubmitBatch) {
            btnSubmitBatch.disabled = true;
            btnSubmitBatch.innerHTML = `⚡ Submit Google Batch Job (0 Students)`;
        }
        return;
    }

    if (emptyDropZone) emptyDropZone.style.display = 'none';
    if (container) container.style.display = 'flex';
    if (queueCard) queueCard.style.display = 'block';

    const totalBytes = queuedBundleStudents.reduce((sum, s) => {
        return sum + s.pages.reduce((pSum, p) => pSum + (p.base64 ? p.base64.length : 0), 0);
    }, 0);
    const totalMB = (totalBytes / (1024 * 1024)).toFixed(1);
    const isPayloadTooLarge = totalBytes > 4.2 * 1024 * 1024;

    if (btnSubmitBatch) {
        btnSubmitBatch.disabled = isEvaluatingBundle || totalPages === 0 || isPayloadTooLarge;
        if (isPayloadTooLarge) {
            btnSubmitBatch.innerHTML = `⚠️ Payload Too Large (${totalMB} MB / Max 4.2 MB) - Split Into 2 Batches`;
            btnSubmitBatch.style.background = '#dc2626';
        } else {
            btnSubmitBatch.innerHTML = `⚡ Submit Google Batch Job (${totalStudents} Students · ${totalPages} Pages · ~${totalMB} MB${selectedReportStyle() === 'short' ? ' · Short report' : ''})`;
            btnSubmitBatch.style.background = 'linear-gradient(135deg, #4f46e5 0%, #3730a3 100%)';
        }
    }
    if (queueCountBadge) {
        queueCountBadge.textContent = `${totalStudents} Students (${totalPages} Pages · ~${totalMB} MB)`;
    }

    let html = '';
    queuedBundleStudents.forEach((student, idx) => {
        let statusBadge = `<span style="background: #e0f2fe; color: #0369a1; padding: 4px 10px; border-radius: 6px; font-size: 0.75rem; font-weight: 700;">READY</span>`;
        let borderColor = '#e2e8f0';

        if (student.status === 'evaluating') {
            statusBadge = `<span style="background: #fef3c7; color: #92400e; padding: 4px 10px; border-radius: 6px; font-size: 0.75rem; font-weight: 700;">⚙️ GRADING...</span>`;
            borderColor = '#f59e0b';
        } else if (student.status === 'completed') {
            statusBadge = `<span style="background: #dcfce7; color: #166534; padding: 4px 10px; border-radius: 6px; font-size: 0.75rem; font-weight: 700;">✓ DONE (${student.result?.totalScore || 0}/${student.result?.maxMarks || 0})</span>`;
            borderColor = '#22c55e';
        } else if (student.status === 'error') {
            statusBadge = `<span style="background: #fee2e2; color: #991b1b; padding: 4px 10px; border-radius: 6px; font-size: 0.75rem; font-weight: 700;">❌ FAILED</span>`;
            borderColor = '#ef4444';
        }

        html += `
            <div class="bundle-student-card" style="background: #ffffff; border: 1.5px solid ${borderColor}; border-radius: 12px; padding: 1.25rem 1.5rem; box-shadow: 0 2px 6px rgba(0,0,0,0.03);">
                <!-- Header: Name, Page Count, Status, Action -->
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem; flex-wrap: wrap; gap: 0.75rem;">
                    <div style="display: flex; align-items: center; gap: 0.75rem; flex: 1; min-width: 260px;">
                        <span style="font-size: 1.35rem;">🧑</span>
                        <input type="text" id="name_${student.id}" list="bundleStudentNames" autocomplete="off" value="${escapeHtml(student.studentName)}" 
                            placeholder="Student Name (e.g. Saurabh)" 
                            onchange="window.updateBundleStudentName('${student.id}', this.value)"
                            style="padding: 0.45rem 0.75rem; border: 1.5px solid #cbd5e1; border-radius: 8px; font-weight: 700; font-size: 0.95rem; width: 100%; max-width: 280px;"
                            ${isEvaluatingBundle || student.status === 'completed' ? 'disabled' : ''}>
                        <span style="font-size: 0.8rem; font-weight: 700; color: #64748b; background: #f1f5f9; padding: 4px 10px; border-radius: 999px;">
                            ${student.pages.length} Page(s)
                        </span>
                        ${matchLineHtml(student)}
                    </div>
                    <div style="display: flex; align-items: center; gap: 0.75rem;">
                        ${statusBadge}
                        ${student.status === 'completed' && student.resultId ? `
                            <a href="ocr-scan.html?resultId=${student.resultId}" target="_blank" style="background: #e0f2fe; color: #0284c7; padding: 4px 10px; border-radius: 6px; font-weight: 700; font-size: 0.8rem; text-decoration: none;">View Report ↗</a>
                        ` : ''}
                        ${!isEvaluatingBundle && student.status !== 'completed' ? `
                            <button type="button" onclick="window.removeBundleStudent('${student.id}')" style="background: none; border: none; color: #ef4444; cursor: pointer; font-size: 1.15rem; padding: 4px;" title="Remove this student">🗑️</button>
                        ` : ''}
                    </div>
                </div>

                <!-- Page Thumbnails Gallery -->
                <div style="display: flex; gap: 0.75rem; flex-wrap: wrap; align-items: center;">
                    ${student.pages.map((page, pIdx) => `
                        <div style="position: relative; width: 85px; height: 110px; border: 1.5px solid #cbd5e1; border-radius: 8px; overflow: hidden; background: #f8fafc; display: flex; flex-direction: column; align-items: center; justify-content: center; box-shadow: 0 1px 3px rgba(0,0,0,0.05);">
                            ${page.preview ? `
                                <img src="${page.preview}" style="width: 100%; height: 100%; object-fit: cover;">
                            ` : `
                                <span style="font-size: 1.8rem;">📄</span>
                            `}
                            <span style="position: absolute; bottom: 2px; left: 2px; right: 2px; background: rgba(15, 23, 42, 0.8); color: white; font-size: 0.65rem; font-weight: 700; text-align: center; border-radius: 4px; padding: 1px 0;">
                                Page ${pIdx + 1}
                            </span>
                            ${!isEvaluatingBundle && student.status !== 'completed' ? `
                                <button type="button" onclick="window.removePageFromStudent('${student.id}', '${page.id}')" style="position: absolute; top: 3px; right: 3px; background: #ef4444; color: white; border: none; border-radius: 50%; width: 18px; height: 18px; font-size: 11px; cursor: pointer; display: flex; align-items: center; justify-content: center; line-height: 1;" title="Remove page">×</button>
                            ` : ''}
                        </div>
                    `).join('')}

                    <!-- Add Page Button for this specific student -->
                    ${!isEvaluatingBundle && student.status !== 'completed' ? `
                        <label style="width: 85px; height: 110px; border: 1.5px dashed #4f46e5; border-radius: 8px; background: #f5f3ff; display: flex; flex-direction: column; align-items: center; justify-content: center; cursor: pointer; transition: all 0.2s; color: #4f46e5; gap: 0.25rem;">
                            <span style="font-size: 1.3rem;">➕</span>
                            <span style="font-size: 0.72rem; font-weight: 700;">Add Page</span>
                            <input type="file" multiple accept="image/*,application/pdf" style="display: none;" onchange="window.handleStudentPagesUpload('${student.id}', this.files); this.value='';">
                        </label>
                    ` : ''}
                </div>
            </div>
        `;
    });

    container.innerHTML = html;
}
// ==================== BUNDLE BATCH RUNNER (ASYNCHRONOUS) ====================
async function submitGoogleBatchJob() {
        if (isEvaluatingBundle) return;
        if (!selectedBundleSession) {
            showToast("Please select an Exam Session first.", "warning");
            return;
        }

        const pendingStudents = queuedBundleStudents.filter(s => s.pages && s.pages.length > 0);
        if (pendingStudents.length === 0) {
            showToast("Please add at least 1 student with answer sheet pages before submitting.", "warning");
            return;
        }

        const linked = new Map(pendingStudents.map(st => [st, matchForPaper(st)]).filter(([, m]) => m?.status === 'match').map(([st, m]) => [st, m.student]));
        const twice = [...linked.values()].find((s, i, all) => all.findIndex(o => o.key === s.key) !== i);
        if (twice) {
            showToast(`Two papers are for ${twice.name}. Correct the name on one of them.`, "error");
            return;
        }

        const btnSubmit = document.getElementById('btnSubmitBatchJob');
        if (btnSubmit) {
            btnSubmit.disabled = true;
            btnSubmit.innerHTML = `⏳ Submitting Batch to Google Cloud...`;
        }
        isEvaluatingBundle = true;
        const reportStyle = selectedReportStyle();

        try {
            showToast("⚡ Connecting to Google Gemini Batch API...", "info");

            // Format payload for /api/batch-evaluate
            const studentsPayload = pendingStudents.map(st => ({
                studentName: linked.get(st)?.name || st.studentName || "Student",
                pages: st.pages.map(p => ({
                    base64: p.base64,
                    mimeType: p.mimeType || "image/jpeg"
                }))
            }));

            const requestBody = {
                action: 'create',
                sessionId: selectedBundleSession.id,
                examName: selectedBundleSession.name,
                subject: selectedBundleSession.subject,
                class: selectedBundleSession.class || '',
                questions: selectedBundleSession.questions,
                markingScheme: selectedBundleSession.markingScheme,
                maxMarks: Number(selectedBundleSession.maxMarks) || 40,
                otherInstructions: selectedBundleSession.otherInstructions || "",
                cachedContentId: usableCacheId(selectedBundleSession),
                model: 'gemini-4-argon',
                reportStyle,
                students: studentsPayload
            };

            const res = await fetch('/api/batch-evaluate', {
                method: 'POST',
                headers: await getNerdAuthHeaders(),
                body: JSON.stringify(requestBody)
            });

            const rawText = await res.text();
            let data = {};
            try { data = JSON.parse(rawText); } catch (_) {}

            if (data.authAudit) {
                console.group("%c🔐 VERTEX AI SERVICE ACCOUNT AUDIT", "background: #0f172a; color: #38bdf8; font-size: 13px; font-weight: bold; padding: 4px 8px; border-radius: 4px;");
                console.log("%c🔑 SA Key Loaded in Vercel:  ", "font-weight: bold; color: " + (data.authAudit.serviceAccountFetched ? "#10b981" : "#ef4444") + ";", data.authAudit.serviceAccountFetched ? "✅ YES (Key parsed successfully)" : "❌ NO (Missing)");
                console.log("%c🛡️ Authorization Key (API): ", "font-weight: bold; color: " + (data.authAudit.hasApiKey ? "#10b981" : "#f59e0b") + ";", data.authAudit.hasApiKey ? "✅ ACTIVE (GCP Vertex/Gemini Auth Key)" : "⚠️ Not found");
                console.log("%c📧 Service Account Principal:", "font-weight: bold; color: #0284c7;", data.authAudit.serviceAccountEmail || "None");
                console.log("%c🆔 GCP Project ID:          ", "font-weight: bold;", data.authAudit.projectId || "None");
                console.log("%c🎫 OAuth2 Token Active:     ", "font-weight: bold; color: " + (data.authAudit.tokenActive ? "#10b981" : "#ef4444") + ";", data.authAudit.tokenActive ? "✅ YES (Handshake approved)" : "❌ FAILED");
                console.log("%c🏛️ Cloud Infrastructure:    ", "font-weight: bold; color: #8b5cf6;", data.authAudit.cloudProvider);
                if (data.authAudit.authError) {
                    console.error("Token Handshake Error:", data.authAudit.authError);
                }
                console.groupEnd();
            }

            if (!res.ok || !data.batchId) {
                const errMsg = data.error || (typeof data.details === 'string' ? data.details : JSON.stringify(data.details)) || (rawText.startsWith('<') ? "Server returned HTML error page. Check function logs." : rawText) || "Failed to submit Google Batch Job";
                const errObj = new Error(errMsg);
                errObj.authAudit = data.authAudit;
                throw errObj;
            }

            // 📦 Authentic Google Batch Verification Log
            console.group("%c📦 VERTEX AI BATCH AUDIT - JOB SUBMISSION RECEIPT", "background: #4f46e5; color: #ffffff; font-size: 13px; font-weight: bold; padding: 4px 8px; border-radius: 4px;");
            console.log("%c🆔 Google Batch Job ID:", "font-weight: bold; color: #0284c7;", data.batchId);
            console.log("%c📚 Exam Session:      ", "font-weight: bold;", selectedBundleSession.name);
            console.log("%c👥 Students Queued:   ", "font-weight: bold; color: #16a34a;", pendingStudents.length);
            console.log("%c💰 Pricing Tier:      ", "font-weight: bold; color: #d97706;", "Official Google 50% Batch Discount");
            console.log("%c🕒 Current State:     ", "font-weight: bold;", data.state || "JOB_STATE_PENDING");
            console.log("%c📡 Lifecycle Notice:  ", "color: #64748b;", "Job is queued asynchronously on Google Cloud. Click 'Sync' in the registry when completed.");
            console.groupEnd();

            // Clear the upper segment inputs smoothly without full page refresh
            queuedBundleStudents = [];
            renderBundleQueue();

            try {
                const cleanDocId = String(data.batchId).replace(/[^a-zA-Z0-9_-]/g, '_');
                const jobMeta = {
                    batchId: data.batchId,
                    sessionId: selectedBundleSession?.id || null,
                    sessionName: selectedBundleSession?.name || 'Exam Assessment',
                    class: selectedBundleSession?.class || '',
                    subject: selectedBundleSession?.subject || '',
                    maxMarks: Number(selectedBundleSession?.maxMarks) || 30,
                    targetGroup: selectedBundleSession?.targetGroup || 'Both',
                    reportStyle,
                    studentsMetadata: pendingStudents.map(st => ({
                        studentName: linked.get(st)?.name || st.studentName || "Student",
                        ...(linked.has(st) ? { studentRef: linked.get(st).key } : {})
                    }))
                };
                localStorage.setItem('nt_batch_job_' + cleanDocId, JSON.stringify(jobMeta));
                console.log("%c💾 Batch Job metadata saved to persistent local storage!", "color: #10b981; font-weight: bold;");
            } catch (storageErr) {
                console.warn("Notice: Local storage cache:", storageErr);
            }

            showToast(`🎉 Batch Job created: ${data.batchId}! Track progress in registry below.`, "success");
            await loadBatchJobs(true);

        } catch (err) {
            console.group("%c❌ VERTEX AI BATCH DISPATCH FAILED", "background: #dc2626; color: #ffffff; font-size: 13px; font-weight: bold; padding: 4px 8px; border-radius: 4px;");
            console.error("Error Message:", err.message);
            if (err.authAudit?.serviceAccountFetched) {
                console.log("%c🔑 Key Check:", "color: #10b981; font-weight: bold;", "✅ The Service Account Key IS successfully loaded and recognized by Vercel!");
                console.log("%c📧 Principal:", "font-weight: bold;", err.authAudit.serviceAccountEmail);
            } else {
                console.warn("%c🔑 Key Check:", "color: #ef4444; font-weight: bold;", "❌ Vercel has NOT fetched the key. Check GCP_SERVICE_ACCOUNT_KEY in Vercel Environment Variables.");
            }

            if (err.message.includes("403") || err.message.includes("permission") || err.message.includes("IAM") || err.message.includes("denied")) {
                console.warn("%c👉 ROOT CAUSE DIAGNOSIS:", "color: #f59e0b; font-weight: bold;", "The key was loaded by Vercel, but GCP IAM denied access. Please go to GCP Console -> IAM & Admin and assign the role 'Vertex AI User' to " + (err.authAudit?.serviceAccountEmail || "the service account") + ".");
            } else if (err.message.includes("insufficient") || err.message.includes("scopes")) {
                console.warn("%c👉 ROOT CAUSE DIAGNOSIS:", "color: #f59e0b; font-weight: bold;", "Ensure the service account has Vertex AI permissions enabled.");
            }
            console.groupEnd();
            showToast(err.message, "error");
        } finally {
            isEvaluatingBundle = false;
            if (btnSubmit) {
                btnSubmit.disabled = false;
                btnSubmit.innerHTML = `⚡ Submit Google Batch Job (${queuedBundleStudents.length} Students)`;
            }
        }
    }

    // ==================== BATCH JOBS REGISTRY & SYNC ====================
    let cachedBatchJobs = [];
    let batchAutoPollTimer = null;
    let isPollingBatch = false;
    // Date sections the teacher has opened or closed, kept across re-renders (auto polling re-renders the list)
    const batchDateSectionState = new Map();

    function startBatchAutoPolling() {
        if (batchAutoPollTimer) return;
        console.log("⏱️ Batch auto-poller activated (monitoring active Google Vertex jobs every 12s)...");

        batchAutoPollTimer = setInterval(async () => {
            if (document.hidden || isPollingBatch) return;

            const hasActive = cachedBatchJobs.some(j => {
                const s = j.status || j.state || '';
                return s === 'JOB_STATE_PENDING' || s === 'JOB_STATE_RUNNING';
            });

            if (!hasActive) {
                stopBatchAutoPolling();
                return;
            }

            try {
                isPollingBatch = true;
                const prevStatuses = new Map(cachedBatchJobs.map(j => [(j.batchId || j.name || j.id || '').split('/').pop(), j.status || j.state]));

                await loadBatchJobs(false);

                cachedBatchJobs.forEach(j => {
                    const sId = (j.batchId || j.name || j.id || '').split('/').pop();
                    const prev = prevStatuses.get(sId);
                    const curr = j.status || j.state;
                    if (prev && prev !== curr) {
                        if (curr === 'JOB_STATE_RUNNING' && prev === 'JOB_STATE_PENDING') {
                            showToast(`🔄 Batch #${sId} is now RUNNING on Google Cloud!`, "info");
                        } else if (curr === 'JOB_STATE_SUCCEEDED' && prev !== 'JOB_STATE_SUCCEEDED') {
                            showToast(`🎉 Batch #${sId} SUCCEEDED! Ready to sync.`, "success");
                        } else if (curr === 'JOB_STATE_FAILED') {
                            showToast(`⚠️ Batch #${sId} FAILED on Google Cloud.`, "error");
                        }
                    }
                });
            } catch (_) {
            } finally {
                isPollingBatch = false;
            }
        }, 12000);
    }

    function stopBatchAutoPolling() {
        if (batchAutoPollTimer) {
            clearInterval(batchAutoPollTimer);
            batchAutoPollTimer = null;
            console.log("⏹️ Batch auto-poller stopped (no pending or running jobs).");
        }
    }

    // Auto-resume poller when user tabs back into the browser
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            const hasActive = cachedBatchJobs.some(j => {
                const s = j.status || j.state || '';
                return s === 'JOB_STATE_PENDING' || s === 'JOB_STATE_RUNNING';
            });
            if (hasActive) {
                loadBatchJobs(false);
                startBatchAutoPolling();
            }
        }
    });

    // Google lists batches in pages, newest first. The newest page is fetched on every load and poll;
    // the older pages once per visit, and again with "Refresh All Jobs".
    let knownBatchJobs = new Map();        // short id -> job, from every page fetched so far
    let batchMetadata = {};                // names and sessions kept in the browser
    let batchMetaFromResults = new Map();  // short id -> names and test read from saved results (see lookUpBatchNames)
    let olderBatches = 'none';             // 'none' | 'loading' | 'done' | 'failed'
    const shortBatchId = (j) => String(j.batchId || j.name || j.id || '').split('/').pop();
    const isWaiting = (j) => ['JOB_STATE_PENDING', 'JOB_STATE_RUNNING', 'JOB_STATE_QUEUED'].includes(j.status || j.state || '');

    async function fetchBatchPage(pageToken = '') {
        const res = await fetch(`/api/batch-evaluate?action=list${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { headers: await getNerdAuthHeaders() });
        const data = await res.json();
        return { ok: res.ok && Array.isArray(data.jobs), jobs: Array.isArray(data.jobs) ? data.jobs : [], next: data.nextPageToken || '' };
    }

    function addBatchJobs(map, jobs) {
        jobs.forEach(j => {
            const old = map.get(shortBatchId(j));
            // A finished batch never goes back to waiting: that would be an outdated copy
            if (!(old && !isWaiting(old) && isWaiting(j))) map.set(shortBatchId(j), j);
        });
        return map;
    }

    /**
     * Student names for finished batches that have none on Google or in this browser are read
     * from their saved results. Each batch is looked up once per visit, and only its own results
     * are read: the list refreshes every 12 seconds while a batch is waiting, so it must never
     * download every result.
     */
    async function lookUpBatchNames(jobs) {
        const wanted = jobs.filter(j => {
            const local = batchMetadata[j.batchId] || batchMetadata[shortBatchId(j)];
            return shortBatchId(j) && !isWaiting(j) && !batchMetaFromResults.has(shortBatchId(j))
                && !j.studentsMetadata?.length && !local?.studentsMetadata?.length;
        });
        wanted.forEach(j => batchMetaFromResults.set(shortBatchId(j), null));
        for (let i = 0; i < wanted.length; i += 5) {
            const part = wanted.slice(i, i + 5);
            // Results keep the batch's full Google name; very old ones may hold the short id
            const ids = [...new Set(part.flatMap(j => [j.batchId, shortBatchId(j)]).filter(Boolean))];
            try {
                const snap = await getDocs(query(collection(db, 'testResults'), where('batchId', 'in', ids)));
                snap.forEach(docSnap => {
                    const data = docSnap.data();
                    if (!data.studentName) return;
                    const id = String(data.batchId).split('/').pop();
                    const meta = batchMetaFromResults.get(id) || { studentsMetadata: [], subject: data.subject || '', sessionName: data.sessionName || '' };
                    if (!meta.studentsMetadata.some(s => s.studentName.toLowerCase() === data.studentName.toLowerCase())) {
                        meta.studentsMetadata.push({ studentName: data.studentName });
                    }
                    batchMetaFromResults.set(id, meta);
                });
            } catch (err) {
                part.forEach(j => batchMetaFromResults.delete(shortBatchId(j)));   // try again on the next load
                console.warn('Notice: batch names from saved results:', err.message);
                return;
            }
        }
    }

    async function loadOlderBatchJobs(firstToken, fresh) {
        olderBatches = 'loading';
        showBatchJobs();
        const seen = new Set();
        try {
            for (let token = firstToken; token && !seen.has(token);) {
                seen.add(token);
                const page = await fetchBatchPage(token);
                if (!page.ok) throw new Error('older batches page failed');
                addBatchJobs(fresh, page.jobs);
                addBatchJobs(knownBatchJobs, page.jobs);
                await lookUpBatchNames(page.jobs);
                showBatchJobs();
                token = page.next;
            }
            // Every page is in: drop batches Google no longer has, keep any submitted meanwhile
            const newest = Math.max(0, ...[...fresh.values()].map(j => new Date(j.createdAt || 0).getTime() || 0));
            knownBatchJobs.forEach((j, id) => { if (!fresh.has(id) && new Date(j.createdAt || 0).getTime() <= newest) knownBatchJobs.delete(id); });
            olderBatches = 'done';
        } catch (err) {
            console.warn('Older batches:', err.message);
            olderBatches = 'failed';
        }
        showBatchJobs();
    }

    export async function loadBatchJobs(forceToast = false) {
        const container = document.getElementById('batchJobsListContainer');
        if (!container) return;

        try {
            console.log("🔄 Fetching batch jobs from Google Cloud Vertex AI...");
            const newestPage = await fetchBatchPage();
            addBatchJobs(knownBatchJobs, newestPage.jobs);

            // Fetch persistent session metadata from localStorage
            let fsMetadataMap = {};
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key && key.startsWith('nt_batch_job_')) {
                    try {
                        const parsed = JSON.parse(localStorage.getItem(key));
                        if (parsed?.batchId) {
                            fsMetadataMap[parsed.batchId] = parsed;
                            const shortId = parsed.batchId.split('/').pop();
                            fsMetadataMap[shortId] = parsed;
                        }
                    } catch (_) {}
                }
            }

            batchMetadata = fsMetadataMap;
            if (forceToast) batchMetaFromResults = new Map();   // "Refresh All Jobs" looks the names up again
            await lookUpBatchNames(newestPage.jobs);
            showBatchJobs();
            if (newestPage.next && olderBatches !== 'loading' && (forceToast || olderBatches === 'none')) {
                loadOlderBatchJobs(newestPage.next, addBatchJobs(new Map(), newestPage.jobs));
            }
            if (forceToast) showToast("Batch jobs registry refreshed.", "info");
        } catch (err) {
            console.warn("Batch jobs fetch error:", err.message);
            container.innerHTML = `<div style="text-align: center; color: #ef4444; padding: 1rem;">Failed to load batch jobs: ${escapeHtml(err.message)}</div>`;
        }
    }

    /** Draws every batch fetched so far, completed with the names and sessions kept in the browser and Firestore. */
    function showBatchJobs() {
            const fsMetadataMap = batchMetadata;
            // Exclude client-side deleted blacklisted batch IDs
            let clientDeletedIds = [];
            try {
                clientDeletedIds = JSON.parse(localStorage.getItem('nt_deleted_batch_ids') || '[]');
            } catch (_) {}
            const liveJobs = [...knownBatchJobs.values()].filter(j =>
                !clientDeletedIds.includes(shortBatchId(j)) && !clientDeletedIds.includes(j.batchId) && !clientDeletedIds.includes(j.id));

            // Merge Firestore metadata so sessionId and sessionName are NEVER lost
            cachedBatchJobs = liveJobs.map(job => {
                const shortId = (job.batchId || job.id || '').split('/').pop();
                const local = fsMetadataMap[job.batchId] || fsMetadataMap[shortId] || {};
                const saved = batchMetaFromResults.get(shortId);
                const meta = saved ? { ...local, subject: local.subject || saved.subject, sessionName: local.sessionName || saved.sessionName, studentsMetadata: saved.studentsMetadata } : local;
                return {
                    ...job,
                    sessionId: job.sessionId || meta.sessionId || null,
                    sessionName: (job.sessionName && job.sessionName !== 'Vertex AI Batch Job') ? job.sessionName : (meta.sessionName || job.sessionName),
                    class: job.class || meta.class || '',
                    subject: job.subject || meta.subject || '',
                    maxMarks: job.maxMarks || meta.maxMarks || 30,
                    targetGroup: job.targetGroup || meta.targetGroup || 'Both',
                    reportStyle: job.reportStyle || meta.reportStyle || undefined,
                    usage: meta.usage || null,
                    studentsMetadata: (job.studentsMetadata && job.studentsMetadata.length) ? job.studentsMetadata : (meta.studentsMetadata || [])
                };
            }).map(job => {
                // Name, class, subject and maximum marks always come from the job's own test session
                const sess = job.sessionId && Array.isArray(bundleSessionsList) ? bundleSessionsList.find(s => s.id === job.sessionId) : null;
                if (!sess) return job;
                return {
                    ...job,
                    sessionName: sess.name || job.sessionName,
                    class: sess.class || job.class,
                    subject: sess.subject || job.subject,
                    maxMarks: Number(sess.maxMarks) || job.maxMarks
                };
            });

            // Sort jobs chronologically in ascending order as requested (earliest test -> latest test)
            cachedBatchJobs.sort((a, b) => {
                const timeA = new Date(a.createdAt || a.createTime || 0).getTime();
                const timeB = new Date(b.createdAt || b.createTime || 0).getTime();
                return timeB - timeA;
            });

            console.log("📋 Current Batch Jobs with Firestore Metadata:", cachedBatchJobs);
            renderBatchJobs(cachedBatchJobs);
            const note = olderBatches === 'loading' ? '⏳ Loading older batches…'
                : olderBatches === 'failed' ? '⚠️ Some older batches could not be loaded. Click "Refresh All Jobs" to try again.' : '';
            if (note) document.getElementById('batchJobsListContainer')?.insertAdjacentHTML('beforeend',
                `<div style="text-align: center; color: #64748b; padding: 0.75rem; font-size: 0.85rem;">${note}</div>`);
    }

    function parseBatchSessionDetails(job) {
        let rawName = job.sessionName || job.displayName || 'Exam Assessment';
        
        // 1. Detect Subject accurately from title & metadata
        let subject = job.subject || '';
        const allText = (rawName + ' ' + (job.displayName || '')).toLowerCase();
        if (!subject || subject === 'General' || subject.toLowerCase() === 'none' || subject === 'General Subject') {
            // Check maths first: short keys like 'eco' also match words such as "second".
            if (allText.includes('math')) subject = 'Mathematics';
            else if (allText.includes('account') || allText.includes('acc')) subject = 'Accountancy';
            else if (allText.includes('economics') || allText.includes('eco')) subject = 'Economics';
            else if (allText.includes('business') || allText.includes('bst')) subject = 'Business Studies';
            else if (allText.includes('social') || allText.includes('sst') || allText.includes('civic') || allText.includes('history')) subject = 'Social Science';
            else subject = 'General Subject';
        }

        // 2. Clean out machine wrappers & timestamps
        let clean = rawName
            .replace(/^NT_/i, '')
            .replace(/^NerdTutors_/i, '')
            .replace(/Class[_-]?\d+th?/i, '')
            .replace(/\b(Accountancy|Economics|Business_Studies|Social_Science|Mathematics)\b/gi, '')
            .replace(/__\d+$/g, '')
            .replace(/_\d{10,}$/g, '')
            .replace(/[-_]\d+$/, '')
            .trim();

        // 3. Extract Exam Date (supports e.g. 25/10/2026, 25-10-2026, 25_10, 25 10)
        let examDateStr = null;
        const dmyMatch = clean.match(/\b(\d{1,2})[-_.\/ ](\d{1,2})(?:[-_.\/ ](\d{2,4}))?\b/);
        const ymdMatch = clean.match(/\b(\d{4})[-_.\/ ](\d{1,2})[-_.\/ ](\d{1,2})\b/);

        if (dmyMatch) {
            const day = parseInt(dmyMatch[1], 10);
            const month = parseInt(dmyMatch[2], 10);
            if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
                let year = dmyMatch[3] ? parseInt(dmyMatch[3], 10) : 2026;
                if (year < 100) year += 2000;
                examDateStr = `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
                clean = clean.replace(dmyMatch[0], '');
            }
        } else if (ymdMatch) {
            const year = parseInt(ymdMatch[1], 10);
            const month = parseInt(ymdMatch[2], 10);
            const day = parseInt(ymdMatch[3], 10);
            if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
                examDateStr = `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
                clean = clean.replace(ymdMatch[0], '');
            }
        }

        // 4. Remove redundant subject from title if already shown in the subject badge
        if (subject && subject !== 'General Subject') {
            const subRegex = new RegExp(`^${subject}[-_\\s]*`, 'i');
            clean = clean.replace(subRegex, '');
        }

        // 5. Clean remaining punctuation, underscores, and extra spaces
        clean = clean
            .replace(/[()\[\]]/g, '')
            .replace(/[_-]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        // If title became empty or just a number like "1", give it proper title
        if (!clean || /^\d+$/.test(clean)) {
            clean = `Test ${clean || '1'}`;
        }

        // Format "test 1" -> "Test 1"
        clean = clean.replace(/\btest\s*(\d+)/i, 'Test $1');

        let grade = job.class || '';
        return {
            cleanTestTitle: clean,
            examDateStr: examDateStr,
            subject: subject,
            grade: grade
        };
    }

    function resolveStudentNames(job) {
        const shortId = (job.batchId || job.name || job.id || '').split('/').pop();
        
        let candidateNames = [];

        // 1. From job.studentsMetadata if present
        if (Array.isArray(job.studentsMetadata) && job.studentsMetadata.length > 0) {
            candidateNames.push(...job.studentsMetadata.map(s => typeof s === 'string' ? s : s.studentName).filter(Boolean));
        }

        // 2. Check localStorage cache for this specific batch
        try {
            const cachedNamesRaw = localStorage.getItem('nt_batch_students_' + shortId);
            if (cachedNamesRaw) {
                const cachedNames = JSON.parse(cachedNamesRaw);
                if (Array.isArray(cachedNames)) candidateNames.push(...cachedNames.filter(Boolean));
            }
        } catch (_) {}

        // 3. Check if stored in localStorage job cache
        try {
            const cleanDocId = String(shortId).replace(/[^a-zA-Z0-9_-]/g, '_');
            const localRaw = localStorage.getItem('nt_batch_job_' + cleanDocId);
            if (localRaw) {
                const localData = JSON.parse(localRaw);
                if (Array.isArray(localData.studentsMetadata)) {
                    candidateNames.push(...localData.studentsMetadata.map(s => typeof s === 'string' ? s : s.studentName).filter(Boolean));
                }
            }
        } catch (_) {}

        // Case-insensitive deduplication
        const seen = new Set();
        const uniqueNames = [];
        for (const raw of candidateNames) {
            const trimmed = String(raw).trim();
            const lower = trimmed.toLowerCase();
            if (trimmed && !seen.has(lower)) {
                seen.add(lower);
                uniqueNames.push(trimmed);
            }
        }

        // Priority 1: If real student names exist, DISCARD all generic 'Student 1' fallbacks!
        const realNames = uniqueNames.filter(n => !/^student\s*\d+$/i.test(n));
        if (realNames.length > 0) {
            return realNames;
        }

        // Priority 2: Deduplicated generic fallbacks
        if (uniqueNames.length > 0) {
            return uniqueNames;
        }

        // Priority 3: Dynamic generic fallback based on student count
        const count = Number(job.studentCount) || 1;
        if (count > 1) {
            return Array.from({ length: count }, (_, i) => `Student ${i + 1}`);
        }
        return ['Student 1'];
    }

    // Real cost of a finished batch, from the token counts Google returned
    function batchCostHtml(usage) {
        if (!usage || !usage.papers) return '';
        const rs = (n) => '₹' + (Number(n) || 0).toFixed(2);
        const each = (n) => Math.round((Number(n) || 0) / usage.papers).toLocaleString('en-IN');
        return `
                    <div class="batch-cost" style="color: #334155; font-size: 0.8rem; margin-top: 0.6rem; line-height: 1.55;">
                        💰 <strong>${rs(usage.perPaperInr)} per paper</strong> (${rs(usage.totalInr)} for ${usage.papers} paper${usage.papers === 1 ? '' : 's'}, estimated from Google's token count)<br>
                        <span style="color: #64748b;">Report ${rs(usage.reportInr)} · AI thinking ${rs(usage.thinkingInr)} · Reading pages and scheme ${rs(usage.inputInr)}. Per paper: ${each(usage.reportTokens)} report, ${each(usage.thinkingTokens)} thinking, ${each(usage.inputTokens)} input tokens.</span>
                    </div>`;
    }

    function renderBatchJobs(jobs) {
        const container = document.getElementById('batchJobsListContainer');
        if (!container) return;

        if (!jobs || jobs.length === 0) {
            container.innerHTML = `
            <div style="text-align: center; color: #94a3b8; padding: 2rem 1rem; background: #fafafa; border-radius: 8px; border: 1.5px dashed #e2e8f0; font-family: 'Plus Jakarta Sans', sans-serif;">
                <div style="font-size: 1.8rem; margin-bottom: 0.25rem;">📦</div>
                <strong style="color: #475569; font-size: 0.95rem;">No Batch Jobs Found</strong>
                <p style="margin: 0.25rem 0 0 0; font-size: 0.82rem; color: #64748b;">Add students above and click "Submit Google Batch Job" to create an asynchronous batch.</p>
            </div>
        `;
            return;
        }

        // Group the job cards by the day they were dispatched (jobs are already sorted newest first)
        const dateGroups = [];
        const dateGroupMap = new Map();
        jobs.forEach(job => {
            let html = '';
            const batchId = job.batchId || job.name || 'batches/unknown';
            const shortId = (batchId || '').split('/').pop();
            const { cleanTestTitle, examDateStr, subject, grade } = parseBatchSessionDetails(job);
            const studentNames = resolveStudentNames(job);
            const status = job.status || 'JOB_STATE_PENDING';

            let statusPill = `<span style="background: #fef3c7; color: #92400e; border: 1px solid #fde68a; padding: 3px 9px; border-radius: 12px; font-size: 0.74rem; font-weight: 700;">⏳ PENDING</span>`;
            if (status === 'JOB_STATE_RUNNING') {
                statusPill = `<span style="background: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd; padding: 3px 9px; border-radius: 12px; font-size: 0.74rem; font-weight: 700;">🔄 RUNNING ON GOOGLE</span>`;
            } else if (status === 'JOB_STATE_SUCCEEDED') {
                statusPill = `<span style="background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; padding: 3px 9px; border-radius: 12px; font-size: 0.74rem; font-weight: 700;">🎉 SUCCEEDED (READY)</span>`;
            } else if (status === 'SYNCED') {
                statusPill = `<span style="background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; padding: 3px 9px; border-radius: 12px; font-size: 0.74rem; font-weight: 700;">✅ SYNCED TO RESULTS</span>`;
            } else if (status === 'JOB_STATE_FAILED') {
                statusPill = `<span style="background: #fee2e2; color: #991b1b; border: 1px solid #fecaca; padding: 3px 9px; border-radius: 12px; font-size: 0.74rem; font-weight: 700;">❌ FAILED</span>`;
            }

            // Subject Theme Colors
            let theme = {
                badgeBg: '#fef3c7',
                badgeText: '#92400e',
                badgeBorder: '#fde68a',
                accentColor: '#f59e0b',
                icon: '📙'
            };
            const sLower = subject.toLowerCase();
            if (sLower.includes('eco')) {
                theme = { badgeBg: '#ede9fe', badgeText: '#5b21b6', badgeBorder: '#ddd6fe', accentColor: '#6366f1', icon: '📘' };
            } else if (sLower.includes('account')) {
                theme = { badgeBg: '#ecfdf5', badgeText: '#065f46', badgeBorder: '#a7f3d0', accentColor: '#10b981', icon: '📗' };
            } else if (sLower.includes('business')) {
                theme = { badgeBg: '#fffbeb', badgeText: '#b45309', badgeBorder: '#fef3c7', accentColor: '#f59e0b', icon: '📙' };
            } else if (sLower.includes('social')) {
                theme = { badgeBg: '#e0f2fe', badgeText: '#0369a1', badgeBorder: '#bae6fd', accentColor: '#0284c7', icon: '🌍' };
            } else if (sLower.includes('math')) {
                theme = { badgeBg: '#ffe4e6', badgeText: '#9f1239', badgeBorder: '#fecdd3', accentColor: '#e11d48', icon: '📐' };
            }

            // Clean formatted Date & Time
            const dateRaw = job.createdAt || job.createTime;
            let dateStr = 'Recently submitted';
            if (dateRaw) {
                const dateObj = new Date(dateRaw);
                if (!isNaN(dateObj)) {
                    dateStr = dateObj.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' at ' + dateObj.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
                }
            }

            html += `
            <div class="batch-job-card" style="
                background: #ffffff;
                border: 1.5px solid #e2e8f0;
                border-left: 5px solid ${theme.accentColor};
                border-radius: 14px;
                padding: 1.35rem 1.6rem;
                display: flex;
                justify-content: space-between;
                align-items: flex-start;
                flex-wrap: wrap;
                gap: 1.25rem;
                box-shadow: 0 4px 14px rgba(15, 23, 42, 0.04), 0 1px 3px rgba(15, 23, 42, 0.02);
                margin-bottom: 0.35rem;
                font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif;
            ">
                <div style="min-width: 280px; flex: 1;">
                    <!-- Top Badge Row: Subject, Grade, Status, Short Batch ID -->
                    <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.65rem; flex-wrap: wrap;">
                        <span style="background: ${theme.badgeBg}; color: ${theme.badgeText}; border: 1px solid ${theme.badgeBorder}; padding: 3px 10px; border-radius: 999px; font-size: 0.78rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.35rem; letter-spacing: -0.01em;">
                            ${theme.icon} ${escapeHtml(subject)}
                        </span>
                        <span style="background: #f8fafc; color: #475569; border: 1.5px solid #e2e8f0; padding: 2px 9px; border-radius: 999px; font-size: 0.75rem; font-weight: 600;">
                            ${escapeHtml(grade)}
                        </span>
                        ${statusPill}
                        ${job.reportStyle === 'short' ? '<span style="background: #eef2ff; color: #4338ca; border: 1px solid #c7d2fe; padding: 3px 9px; border-radius: 12px; font-size: 0.74rem; font-weight: 700;">📝 Short report</span>' : ''}
                        <span style="font-family: 'JetBrains Mono', monospace; font-size: 0.74rem; font-weight: 600; color: #64748b; background: #f1f5f9; border: 1px solid #e2e8f0; padding: 2px 7px; border-radius: 6px; cursor: pointer;" 
                            onclick="navigator.clipboard.writeText('${escapeHtml(batchId)}'); showToast('Batch ID copied!', 'info');"
                            title="Click to copy full Batch ID: ${escapeHtml(batchId)}">
                            #${escapeHtml(shortId)}
                        </span>
                    </div>

                    <!-- Test Name & Exam Date Row (Calligraphy Typography) -->
                    <div style="display: flex; align-items: baseline; gap: 0.75rem; flex-wrap: wrap; margin-bottom: 0.55rem;">
                        <h3 style="margin: 0; font-family: 'Outfit', 'Plus Jakarta Sans', sans-serif; font-weight: 800; color: #0f172a; font-size: 1.35rem; letter-spacing: -0.025em; line-height: 1.25;">
                            ${escapeHtml(cleanTestTitle)}
                        </h3>
                        ${examDateStr ? `
                            <span style="background: #eef2ff; color: #4338ca; border: 1px solid #c7d2fe; padding: 3px 11px; border-radius: 999px; font-size: 0.78rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.35rem; box-shadow: 0 1px 2px rgba(99, 102, 241, 0.08);">
                                📅 Exam Date: <strong style="color: #312e81;">${escapeHtml(examDateStr)}</strong>
                            </span>
                        ` : ''}
                    </div>

                    <!-- Enrolled Students (Chips with Avatars) -->
                    <div style="margin-top: 0.65rem; display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap;">
                        <span style="font-size: 0.76rem; font-weight: 700; color: #64748b; letter-spacing: 0.02em; text-transform: uppercase;">
                            👥 Students Enrolled:
                        </span>
                        ${studentNames.map(name => {
                            const isFallback = /^student\s*\d+$/i.test(name);
                            if (isFallback) {
                                return `
                                    <span style="background: #f8fafc; color: #64748b; border: 1.5px dashed #cbd5e1; padding: 3px 11px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; display: inline-flex; align-items: center; gap: 0.35rem; cursor: pointer;" title="Click to rename student" onclick="window.editBatchStudentName('${escapeHtml(batchId)}', '${escapeHtml(name)}')">
                                        <span style="font-size: 0.85rem;">📝</span> ${escapeHtml(name)} <span style="font-size: 0.7rem; color: #6366f1;">✏️</span>
                                    </span>
                                `;
                            }
                            return `
                                <span style="background: linear-gradient(135deg, #ffffff 0%, #f8fafc 100%); color: #0f172a; border: 1.5px solid #cbd5e1; padding: 3px 11px; border-radius: 999px; font-size: 0.8rem; font-weight: 700; display: inline-flex; align-items: center; gap: 0.4rem; box-shadow: 0 1px 2px rgba(0,0,0,0.04); cursor: pointer;" title="Click to rename student" onclick="window.editBatchStudentName('${escapeHtml(batchId)}', '${escapeHtml(name)}')">
                                    <span style="font-size: 0.9rem;">🧑‍🎓</span> ${escapeHtml(name)} <span style="font-size: 0.72rem; color: #6366f1;">✏️</span>
                                </span>
                            `;
                        }).join('')}
                    </div>

                    <!-- Dispatch Timestamp -->
                    <div style="color: #64748b; font-size: 0.78rem; margin-top: 0.6rem; display: flex; align-items: center; gap: 0.35rem;">
                        <span>🕒</span>
                        <span>Dispatched: <strong style="color: #334155; font-weight: 700;">${dateStr}</strong></span>
                    </div>
                    ${batchCostHtml(job.usage)}
                </div>

                <!-- Action Buttons: Download JSON, Check & Sync, Delete -->
                <div style="display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; margin-top: 0.2rem;">
                    <button type="button" onclick="window.downloadBatchPredictionsDoc('${escapeHtml(batchId)}', '${job.id}')"
                        style="background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%); color: white; border: none; padding: 0.55rem 1.05rem; border-radius: 8px; font-size: 0.82rem; font-weight: 700; font-family: 'Plus Jakarta Sans', sans-serif; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; box-shadow: 0 2px 6px rgba(2, 132, 199, 0.3); transition: all 0.15s ease;"
                        title="Download raw prediction output JSON">
                        📥 Download JSON
                    </button>
                    <button type="button" onclick="window.checkAndSyncBatchJob('${escapeHtml(batchId)}', '${job.id}')"
                        style="background: linear-gradient(135deg, #4f46e5 0%, #3730a3 100%); color: white; border: none; padding: 0.55rem 1.05rem; border-radius: 8px; font-size: 0.82rem; font-weight: 700; font-family: 'Plus Jakarta Sans', sans-serif; cursor: pointer; display: flex; align-items: center; gap: 0.45rem; box-shadow: 0 2px 6px rgba(79, 70, 229, 0.3); transition: all 0.15s ease;">
                        🔄 Check Status & Sync
                    </button>
                    <button type="button" onclick="window.deleteBatchJobDoc('${job.id}')"
                        style="background: #f8fafc; color: #dc2626; border: 1.5px solid #fee2e2; padding: 0.55rem 0.75rem; border-radius: 8px; font-size: 0.85rem; font-weight: 600; cursor: pointer; transition: all 0.15s ease;"
                        title="Delete batch record from registry">
                        🗑️
                    </button>
                </div>
            </div>
        `;

            const dayObj = dateRaw ? new Date(dateRaw) : null;
            const hasDay = dayObj && !isNaN(dayObj);
            const dayKey = hasDay
                ? `${dayObj.getFullYear()}-${String(dayObj.getMonth() + 1).padStart(2, '0')}-${String(dayObj.getDate()).padStart(2, '0')}`
                : 'unknown';
            let group = dateGroupMap.get(dayKey);
            if (!group) {
                group = {
                    key: dayKey,
                    label: hasDay ? dayObj.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) : 'Date not recorded',
                    batches: 0, papers: 0, checked: 0, pending: 0, failed: 0,
                    subjects: new Set(), cards: ''
                };
                dateGroupMap.set(dayKey, group);
                dateGroups.push(group);
            }
            const paperCount = studentNames.length;
            group.batches += 1;
            group.papers += paperCount;
            if (status === 'SYNCED' || status === 'JOB_STATE_SUCCEEDED') group.checked += paperCount;
            else if (status === 'JOB_STATE_FAILED') group.failed += paperCount;
            else group.pending += paperCount;
            if (subject) group.subjects.add(subject);
            group.cards += html;
        });

        const todayObj = new Date();
        const todayKey = `${todayObj.getFullYear()}-${String(todayObj.getMonth() + 1).padStart(2, '0')}-${String(todayObj.getDate()).padStart(2, '0')}`;
        const totalPapers = dateGroups.reduce((n, g) => n + g.papers, 0);
        const totalChecked = dateGroups.reduce((n, g) => n + g.checked, 0);

        let html = `
            <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; padding: 0.7rem 1rem; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; font-size: 0.85rem; color: #334155; font-family: 'Plus Jakarta Sans', sans-serif;">
                <strong style="color: #0f172a;">📊 Summary:</strong>
                <span><strong>${totalChecked}</strong> of <strong>${totalPapers}</strong> papers checked</span>
                <span style="color: #cbd5e1;">•</span>
                <span><strong>${jobs.length}</strong> batch${jobs.length === 1 ? '' : 'es'}</span>
                <span style="color: #cbd5e1;">•</span>
                <span><strong>${dateGroups.length}</strong> day${dateGroups.length === 1 ? '' : 's'}</span>
                <span style="color: #94a3b8; font-size: 0.78rem; margin-left: auto;">Click a date to see its batches</span>
            </div>
        `;

        dateGroups.forEach((group, idx) => {
            // Newest date starts open, the rest start closed; the teacher's own choice wins after that
            const isOpen = batchDateSectionState.has(group.key) ? batchDateSectionState.get(group.key) : idx === 0;
            const dayLabel = group.key === todayKey ? `Today · ${group.label}` : group.label;
            const subjectsText = Array.from(group.subjects).join(', ');
            html += `
            <details class="batch-date-section" data-day-key="${escapeHtml(group.key)}" ${isOpen ? 'open' : ''} style="border: 1.5px solid #e2e8f0; border-radius: 12px; background: #ffffff; overflow: hidden; font-family: 'Plus Jakarta Sans', sans-serif;">
                <summary style="list-style: none; cursor: pointer; padding: 0.85rem 1.1rem; display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; background: #f8fafc; user-select: none;">
                    <span class="batch-date-chevron" style="display: inline-block; color: #64748b; font-size: 0.8rem; transition: transform 0.15s; transform: rotate(${isOpen ? '90deg' : '0deg'});">▶</span>
                    <strong style="color: #0f172a; font-size: 0.98rem;">📅 ${escapeHtml(dayLabel)}</strong>
                    <span style="background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; padding: 2px 9px; border-radius: 999px; font-size: 0.76rem; font-weight: 700;">✅ ${group.checked} paper${group.checked === 1 ? '' : 's'} checked</span>
                    ${group.pending ? `<span style="background: #fef3c7; color: #92400e; border: 1px solid #fde68a; padding: 2px 9px; border-radius: 999px; font-size: 0.76rem; font-weight: 700;">⏳ ${group.pending} pending</span>` : ''}
                    ${group.failed ? `<span style="background: #fee2e2; color: #991b1b; border: 1px solid #fecaca; padding: 2px 9px; border-radius: 999px; font-size: 0.76rem; font-weight: 700;">❌ ${group.failed} failed</span>` : ''}
                    <span style="color: #64748b; font-size: 0.8rem;">${group.batches} batch${group.batches === 1 ? '' : 'es'}${subjectsText ? ' · ' + escapeHtml(subjectsText) : ''}</span>
                </summary>
                <div style="display: flex; flex-direction: column; gap: 0.85rem; padding: 0.9rem; border-top: 1px solid #e2e8f0;">
                    ${group.cards}
                </div>
            </details>
            `;
        });

        container.innerHTML = html;

        container.querySelectorAll('details.batch-date-section').forEach(section => {
            section.addEventListener('toggle', () => {
                batchDateSectionState.set(section.dataset.dayKey, section.open);
                const chevron = section.querySelector('.batch-date-chevron');
                if (chevron) chevron.style.transform = section.open ? 'rotate(90deg)' : 'rotate(0deg)';
            });
        });

        // Auto-detect if background poller should be active
        const hasPendingOrRunning = jobs && jobs.some(j => {
            const s = j.status || j.state || '';
            return s === 'JOB_STATE_PENDING' || s === 'JOB_STATE_RUNNING';
        });
        if (hasPendingOrRunning) {
            startBatchAutoPolling();
        } else {
            stopBatchAutoPolling();
        }
    }

    async function checkAndSyncBatch(batchId, docId) {
        console.group(`%c🚀 BATCH SYNC PROCESSOR: ${batchId}`, "background: #1e3c72; color: #ffffff; font-size: 13px; font-weight: bold; padding: 4px 8px; border-radius: 4px;");
        console.log("Job ID / Short ID:", docId);
        console.log("Full Batch Resource Name:", batchId);

        try {
            showToast(`Checking status of ${batchId}...`, "info");

            // 1. Check status on Google Vertex AI
            console.log("📡 Step 1: Polling Vertex AI batch status...");
            const statusRes = await fetch(`/api/batch-evaluate?action=status&batchId=${encodeURIComponent(batchId)}`, { headers: await getNerdAuthHeaders() });
            const statusData = await statusRes.json();
            console.log("📡 Status Response from Google Cloud:", statusData);

            if (!statusRes.ok) {
                throw new Error(statusData.error || "Failed to check batch status");
            }

            const currentState = statusData.state || 'JOB_STATE_PENDING';
            console.log("📊 Batch State on Google Cloud:", currentState);

            if (currentState === 'JOB_STATE_RUNNING' || currentState === 'JOB_STATE_PENDING') {
                showToast(`⏳ Batch is still processing in Google's queue (${currentState}). Check back in a few minutes.`, "info");
                await loadBatchJobs(false);
                console.groupEnd();
                return;
            }

            if (currentState === 'JOB_STATE_FAILED') {
                console.error("❌ Batch failed on Google Cloud:", statusData.error);
                showToast(`⚠️ Batch job failed on Google Cloud: ${statusData.error?.message || 'Unknown error'}`, "error");
                await loadBatchJobs(false);
                console.groupEnd();
                return;
            }

            if (currentState === 'JOB_STATE_SUCCEEDED') {
                showToast("🎉 Batch completed by Google! Syncing parsed report cards to Firestore...", "info");

                // Find existing job metadata
                let batchJobData = cachedBatchJobs.find(j => j.batchId === batchId || j.id === batchId || j.id === docId) || {};
                console.log("🔍 Initial Cached Batch Job Data:", batchJobData);

                // If sessionId is missing, try reading from localStorage
                if (!batchJobData.sessionId) {
                    try {
                        const cleanDocId = String(batchId).replace(/[^a-zA-Z0-9_-]/g, '_');
                        const localRaw = localStorage.getItem('nt_batch_job_' + cleanDocId);
                        if (localRaw) {
                            const localData = JSON.parse(localRaw);
                            console.log("📂 Retrieved metadata from localStorage cache:", localData);
                            batchJobData = { ...batchJobData, ...localData };
                        }
                    } catch (_) {}
                }

                // Never guess the test from whatever is selected on the page: that saved maths
                // results into an Economics test. Only ask, naming the test, and refuse a subject mismatch.
                if (!batchJobData.sessionId) {
                    const chosen = selectedBundleSession;
                    const jobSubject = (batchJobData.subject || '').trim().toLowerCase();
                    const chosenSubject = (chosen?.subject || '').trim().toLowerCase();
                    if (!chosen) {
                        throw new Error("This batch job does not record which test it belongs to. Select the correct test in the Bundle Evaluation dropdown, then click Check Status & Sync again.");
                    }
                    if (jobSubject && jobSubject !== 'general' && chosenSubject && jobSubject !== chosenSubject) {
                        throw new Error(`This batch job is ${batchJobData.subject}, but the selected test "${chosen.name}" is ${chosen.subject}. Select the correct ${batchJobData.subject} test in the Bundle Evaluation dropdown, then sync again.`);
                    }
                    const ok = window.confirm(`This batch job does not record which test it belongs to.\n\nSave its results into "${chosen.name}" (${chosen.class || 'class not set'} - ${chosen.subject || 'subject not set'})?\n\nClick Cancel if this is not the test these papers were written for.`);
                    if (!ok) {
                        showToast("Sync cancelled. Nothing was saved.", "info");
                        await loadBatchJobs(false);
                        return;
                    }
                    batchJobData.sessionId = chosen.id;
                }

                // Class & subject ALWAYS come from the test session itself (never a hard-coded fallback)
                let sessDoc = null;
                if (batchJobData.sessionId) {
                    sessDoc = Array.isArray(bundleSessionsList) ? bundleSessionsList.find(s => s.id === batchJobData.sessionId) : null;
                    if (!sessDoc) {
                        try {
                            const sSnap = await getDoc(doc(db, 'testSessions', batchJobData.sessionId));
                            if (sSnap.exists()) sessDoc = { id: sSnap.id, ...sSnap.data() };
                        } catch (_) {}
                    }
                    if (sessDoc) {
                        if (sessDoc.name) batchJobData.sessionName = sessDoc.name;
                        if (sessDoc.class) batchJobData.class = sessDoc.class;
                        if (sessDoc.subject) batchJobData.subject = sessDoc.subject;
                        if (Number(sessDoc.maxMarks)) batchJobData.maxMarks = Number(sessDoc.maxMarks);
                        // The test's current group wins, so results land in the group the test is for
                        if (sessDoc.targetGroup) batchJobData.targetGroup = sessDoc.targetGroup;
                    }
                }
                if (!batchJobData.class) console.warn("⚠️ Could not resolve class from the test session; saving class as 'N/A'.");

                console.log("📋 Resolved Job Metadata for Firestore Insertion:", {
                    sessionId: batchJobData.sessionId,
                    sessionName: batchJobData.sessionName,
                    subject: batchJobData.subject,
                    class: batchJobData.class,
                    maxMarks: batchJobData.maxMarks
                });

                console.log("📥 Step 2: Requesting parsed results from /api/batch-evaluate (action: sync)...");
                const syncRes = await fetch('/api/batch-evaluate', {
                    method: 'POST',
                    headers: await getNerdAuthHeaders(),
                    body: JSON.stringify({
                        action: 'sync',
                        batchId: batchId,
                        maxMarks: batchJobData.maxMarks || 30,
                        reportStyle: batchJobData.reportStyle,
                        studentsMetadata: batchJobData.studentsMetadata || []
                    })
                });

                const syncData = await syncRes.json();
                console.log("📦 Sync Response from API:", syncData);

                if (!syncRes.ok) {
                    throw new Error(syncData.error || "Failed to parse batch results from Google Cloud");
                }

                batchJobData.usage = syncData.usage || batchJobData.usage || null;
                batchJobData.reportStyle = syncData.reportStyle || batchJobData.reportStyle;
                const parsedResults = syncData.parsedResults || [];
                console.log(`📑 Total Students Parsed from Batch: ${parsedResults.length}`);

                const submitted = submittedStudents(batchId, batchJobData);
                let resolvedStudentNames = [];
                let syncedCount = 0;
                const sessionDetails = parseBatchSessionDetails(batchJobData);
                const resolvedSubject = (batchJobData.subject && batchJobData.subject !== 'General' && batchJobData.subject !== 'General Subject')
                    ? batchJobData.subject
                    : (sessionDetails.subject || 'N/A');

                // Check already-synced students for this batch to prevent duplicate Firestore entries
                const existingBatchDocs = [];
                try {
                    const qBatch = query(collection(db, 'testResults'), where('batchId', '==', batchId));
                    const snap = await getDocs(qBatch);
                    snap.forEach(d => existingBatchDocs.push({ id: d.id, ...d.data() }));
                } catch (_) {}

                // Results from this batch that an earlier sync saved under a different test are
                // misfiled (a batch is always one paper). Remove them so they are saved again here.
                let movedCount = 0;
                for (let k = existingBatchDocs.length - 1; k >= 0; k--) {
                    const d = existingBatchDocs[k];
                    if (batchJobData.sessionId && d.sessionId && d.sessionId !== batchJobData.sessionId) {
                        try {
                            await deleteDoc(doc(db, 'testResults', d.id));
                            console.warn(`🧹 Removed ${d.studentName}'s result from "${d.sessionName}" (wrong test); saving it under "${batchJobData.sessionName}".`);
                            existingBatchDocs.splice(k, 1);
                            movedCount++;
                        } catch (delErr) {
                            throw new Error(`Could not remove ${d.studentName}'s misfiled result from "${d.sessionName}": ${delErr.message}`);
                        }
                    }
                }

                for (let i = 0; i < parsedResults.length; i++) {
                    const item = parsedResults[i];
                    let studentName = item.studentName || `Student ${i + 1}`;
                    if ((/^student\s*\d+$/i.test(studentName) || !studentName) && item.result?.studentName) {
                        studentName = item.result.studentName;
                        item.studentName = studentName;
                    }
                    if ((/^student\s*\d+$/i.test(studentName) || !studentName) && item.result?.overallFeedback) {
                        const nameMatch = item.result.overallFeedback.match(/^([A-Z][a-z]+)\s+(?:demonstrates|shows|has|presents|scored|performed|exhibits|struggles|excels|needs|displays)/i);
                        if (nameMatch) {
                            studentName = nameMatch[1];
                            item.studentName = studentName;
                        }
                    }
                    resolvedStudentNames.push(studentName);

                    console.group(`👤 Processing Student [${i + 1}/${parsedResults.length}]: ${studentName}`);
                    console.log("Student Evaluation Object:", item.result);

                    if (item.result) {
                        // paperName = the name this paper came back with; studentName may have been corrected since
                        const alreadySaved = existingBatchDocs.find(d => sameText(d.paperName || d.studentName, studentName));

                        if (alreadySaved) {
                            console.log(`%cℹ️ ALREADY SYNCED: ${studentName} already exists in testResults (Doc ID: ${alreadySaved.id}). Skipping duplicate insert.`, "color: #3b82f6; font-weight: bold;");
                            syncedCount++;
                        } else {
                            const lockedMax = Number(batchJobData.maxMarks) || Number(item.result.totalMaxMarks) || 30;
                            const clampedScore = Math.min(Math.max(0, Number(item.result.totalScore) || 0), lockedMax);

                            const payload = {
                                studentName: studentName,
                                studentId: null,
                                batch: batchJobData.targetGroup || 'Both',
                                class: batchJobData.class || 'N/A',
                                subject: resolvedSubject,
                                sessionId: batchJobData.sessionId || null,
                                sessionName: sessionDetails.cleanTestTitle || batchJobData.sessionName || 'Batch Exam',
                                score: clampedScore,
                                maxMarks: lockedMax,
                                overallFeedback: item.result.overallFeedback || '',
                                improvements: item.result.improvements || [],
                                breakdown: item.result.results || [],
                                extraPoints: Array.isArray(item.result.extraPoints) ? item.result.extraPoints : [],
                                rawOutput: typeof item.rawOutput === 'string' ? item.rawOutput.slice(0, 200000) : '',
                                modelUsed: 'gemini-4-argon',
                                isBatchEvaluated: true,
                                ...(syncData.reportStyle === 'short' ? { reportStyle: 'short' } : {}),
                                batchId: batchId,
                                paperName: studentName,
                                ...(await studentFieldsForResult(studentName, submitted, sessDoc)),
                                createdAt: serverTimestamp()
                            };

                            console.log("💾 Writing record to Firestore 'testResults':", payload);
                            const docRef = await addDoc(collection(db, 'testResults'), payload);
                            console.log(`%c✅ SUCCESS: Document inserted into testResults with ID: ${docRef.id}`, "color: #10b981; font-weight: bold;");
                            syncedCount++;
                        }
                    } else if (item.error) {
                        console.error("❌ Student evaluation contained an error:", item.error);
                    }
                    console.groupEnd();
                }

                // Update batch status and resolved student names in localStorage
                try {
                    const cleanDocId = String(batchId).replace(/[^a-zA-Z0-9_-]/g, '_');
                    const updatedMeta = {
                        ...batchJobData,
                        subject: resolvedSubject,
                        status: 'SYNCED',
                        studentsMetadata: resolvedStudentNames.map(name => ({ ...submitted.find(m => sameText(m?.studentName, name)), studentName: name })),
                        syncedCount: syncedCount,
                        syncedAt: new Date().toISOString()
                    };
                    localStorage.setItem('nt_batch_job_' + cleanDocId, JSON.stringify(updatedMeta));
                    const shortId = (batchId || '').split('/').pop();
                    localStorage.setItem('nt_batch_students_' + shortId, JSON.stringify(resolvedStudentNames));
                } catch (_) {}

                // If on Admin page, refresh resultSessionSelect if matched
                const resultSessionSelect = document.getElementById('resultSessionSelect');
                if (resultSessionSelect && batchJobData.sessionId) {
                    resultSessionSelect.value = batchJobData.sessionId;
                    resultSessionSelect.dispatchEvent(new Event('change'));
                }

                await loadBatchJobs(false);
                showToast(`🎉 Success! ${syncedCount} student papers synced into "${batchJobData.sessionName || 'the test'}"${movedCount ? ` (${movedCount} moved from the wrong test)` : ''}.`, "success");
                console.log(`%c🎉 BATCH SYNC COMPLETE: ${syncedCount} records written to testResults.`, "color: #10b981; font-weight: bold; font-size: 14px;");
            }
        } catch (err) {
            console.error("❌ Check & sync error:", err);
            showToast(err.message, "error");
        } finally {
            console.groupEnd();
        }
    }

    async function deleteBatchJob(docId) {
        if (!confirm("Are you sure you want to delete this batch job record from the registry?")) return;

        const shortId = (docId || '').split('/').pop();
        const cleanDocId = String(shortId).replace(/[^a-zA-Z0-9_-]/g, '_');

        // 1. Instantly remove from localStorage and blacklist ID from client resurrecting
        try {
            localStorage.removeItem('nt_batch_job_' + cleanDocId);
            localStorage.removeItem('nt_batch_students_' + shortId);
            const deletedIdsRaw = localStorage.getItem('nt_deleted_batch_ids') || '[]';
            const deletedIds = JSON.parse(deletedIdsRaw);
            if (!deletedIds.includes(shortId)) deletedIds.push(shortId);
            if (docId && !deletedIds.includes(docId)) deletedIds.push(docId);
            localStorage.setItem('nt_deleted_batch_ids', JSON.stringify(deletedIds));
        } catch (_) {}

        // 2. Optimistic 0ms UI deletion: filter array and re-render immediately
        cachedBatchJobs = cachedBatchJobs.filter(j => {
            const sId = (j.batchId || j.name || j.id || '').split('/').pop();
            return sId !== shortId && j.batchId !== docId && j.id !== docId;
        });
        renderBatchJobs(cachedBatchJobs);
        showToast("Batch job removed.", "info");

        // 3. Fire server deletion in background
        try {
            const res = await fetch('/api/batch-evaluate', {
                method: 'POST',
                headers: await getNerdAuthHeaders(),
                body: JSON.stringify({ action: 'delete', batchId: docId })
            });
            if (!res.ok) throw new Error("Failed to delete batch job on server");
        } catch (e) {
            console.warn("Notice: Background delete on cloud:", e.message);
        }
    }

    async function downloadBatchPredictions(batchId, docId) {
        try {
            showToast("Fetching batch prediction records...", "info");
            const res = await fetch('/api/batch-evaluate', {
                method: 'POST',
                headers: await getNerdAuthHeaders(),
                body: JSON.stringify({
                    action: 'sync',
                    batchId: batchId,
                    reportStyle: cachedBatchJobs.find(j => j.batchId === batchId)?.reportStyle
                })
            });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || "Failed to fetch batch predictions from server");
            }
            rememberBatchUsage(batchId, data);
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            const shortId = (batchId || '').split('/').pop();
            a.href = url;
            a.download = `batch_predictions_${shortId}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            showToast("🎉 Batch predictions downloaded successfully!", "success");

            // Extract and cache student names if present in parsedResults
            if (data.parsedResults && Array.isArray(data.parsedResults)) {
                const names = data.parsedResults.map((item, i) => {
                    let studentName = item.studentName || `Student ${i + 1}`;
                    if ((/^student\s*\d+$/i.test(studentName) || !studentName) && item.result?.overallFeedback) {
                        const nameMatch = item.result.overallFeedback.match(/^([A-Z][a-z]+)\s+(?:demonstrates|shows|has|presents|scored|performed|exhibits|struggles|excels|needs|displays)/i);
                        if (nameMatch) studentName = nameMatch[1];
                    }
                    return studentName;
                });
                try {
                    localStorage.setItem('nt_batch_students_' + shortId, JSON.stringify(names));
                    loadBatchJobs(false);
                } catch (_) {}
            }
        } catch (err) {
            console.error("❌ Download error:", err);
            showToast("Download failed: " + err.message, "error");
        }
    }

    window.editBatchStudentName = async function(batchId, currentName) {
        const newName = prompt(`Rename student "${currentName}" for this batch:`, currentName);
        if (!newName || !newName.trim() || newName.trim() === currentName) return;
        const cleanName = newName.trim();
        const shortId = (batchId || '').split('/').pop();

        try {
            // 1. Update localStorage student names cache
            try {
                const raw = localStorage.getItem('nt_batch_students_' + shortId);
                if (raw) {
                    let names = JSON.parse(raw);
                    if (Array.isArray(names)) {
                        names = names.map(n => n === currentName ? cleanName : n);
                        localStorage.setItem('nt_batch_students_' + shortId, JSON.stringify(names));
                    }
                }
            } catch (_) {}

            // 2. Update localStorage batch job metadata
            try {
                const cleanDocId = String(batchId).replace(/[^a-zA-Z0-9_-]/g, '_');
                const metaRaw = localStorage.getItem('nt_batch_job_' + cleanDocId);
                if (metaRaw) {
                    const meta = JSON.parse(metaRaw);
                    if (Array.isArray(meta.studentsMetadata)) {
                        meta.studentsMetadata = meta.studentsMetadata.map(s => (s.studentName === currentName ? { ...s, studentName: cleanName, studentRef: null } : s));
                        localStorage.setItem('nt_batch_job_' + cleanDocId, JSON.stringify(meta));
                    }
                }
            } catch (_) {}

            // 3. Update any already-synced testResults in Firestore
            try {
                const q = query(collection(db, 'testResults'), where('batchId', '==', batchId));
                const snap = await getDocs(q);
                for (const docSnap of snap.docs) {
                    const data = docSnap.data();
                    if (data.studentName === currentName || snap.docs.length === 1) {
                        await updateDoc(doc(db, 'testResults', docSnap.id), await renameFields(cleanName, data, bundleSessionsList.find(s => s.id === data.sessionId)));
                        console.log(`✅ Updated studentName in Firestore testResults (Doc: ${docSnap.id}) to ${cleanName}`);
                    }
                }
            } catch (fErr) {
                console.warn("Firestore sync update notice:", fErr.message);
            }

            showToast(`Student renamed to "${cleanName}".`, "success");
            loadBatchJobs(false);
        } catch (err) {
            showToast("Error renaming student: " + err.message, "error");
        }
    };
