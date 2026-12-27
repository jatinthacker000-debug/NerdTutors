// Firebase imports
import { auth, db, googleProvider, isAdmin } from './firebase-config.js';
import {
    onAuthStateChanged,
    signInWithEmailAndPassword,
    signInWithPopup,
    signOut
} from "https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js";
import {
    collection,
    query,
    where,
    orderBy,
    limit,
    getDocs,
    onSnapshot,
    updateDoc,
    doc
} from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";
import { initQuestionMatrix, renderQuestionMatrix, populateMatrixSessionDropdown } from './js/matrix-manager.js?v=281';
import { parseR14, shortAnswerNote } from './js/report-card/report-builder.js?v=13';
import { renderAnalyticsPage } from './js/analytics-insights.js?v=14';
import { renderTeacherInsights } from './js/teacher-insights.js?v=35';
import { renderWeaknessReport } from './js/weakness-report.js?v=12';
import { apiUrl, getNerdAuthHeaders } from './js/client-auth.js';
import { ALL_GROUPS, collectGroups, groupCanonicalizer, groupOfResult, fillGroupSelect } from './js/group-utils.js?v=1';
import { studentKey as nameKey, resultPct, resultMarks, overallPct as overallPct_, latestAttempts, bandOf, BAND_LABEL, BAND_COLOR, WEAK_BELOW, STRONG_FROM } from './js/analysis-rules.js?v=1';
import { initStudentProgressChart, loadRealDataIntoProgressChart, formatExamName } from './js/student-progress-chart.js?v=264';

// Robust HTML escaping
const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtml(str) {
    if (!str && str !== 0) return '';
    return String(str).replace(/[&<>"']/g, c => HTML_ESCAPE_MAP[c]);
}
if (typeof window !== 'undefined') {
    window.escapeHtml = escapeHtml;
}

// ==================== APP STATE ==================== 
const appState = {
    testResults: [],
    filteredResults: [],
    charts: {},
    sortField: 'date',
    sortOrder: 'desc',
    chartMetric: 'percentage'
};

// ==================== DOM ELEMENTS ====================
const elements = {
    sidebar: document.getElementById('sidebar'),
    mobileMenuBtn: document.getElementById('mobileMenuBtn'),
    mobileMenuOverlay: document.getElementById('mobileMenuOverlay'),
    menuIcon: document.getElementById('menuIcon'),
    refreshBtn: document.getElementById('refreshBtn'),
    exportBtn: document.getElementById('exportBtn'),
    loadingState: document.getElementById('loadingState'),
    dashboardContent: document.getElementById('dashboardContent'),

    // Pages
    dashboardPage: document.getElementById('dashboardPage'),
    studentsPage: document.getElementById('studentsPage'),
    resultsPage: document.getElementById('resultsPage'),
    analyticsPage: document.getElementById('analyticsPage'),
    exportPage: document.getElementById('exportPage'),
    matrixPage: document.getElementById('matrixPage'),
    insightsPage: document.getElementById('insightsPage'),
    weaknessPage: document.getElementById('weaknessPage'),

    // Stats
    totalStudents: document.getElementById('totalStudents'),
    totalTests: document.getElementById('totalTests'),
    avgScore: document.getElementById('avgScore'),
    recentActivity: document.getElementById('recentActivity'),

    // Dashboard recent results
    recentResultsBody: document.getElementById('recentResultsBody'),

    // Students page
    studentsGrid: document.getElementById('studentsGrid'),
    studentSearchInput: document.getElementById('studentSearchInput'),
    studentClassFilter: document.getElementById('studentClassFilter'),
    studentGroupFilter: document.getElementById('studentGroupFilter'),
    studentSubjectFilter: document.getElementById('studentSubjectFilter'),
    studentSortFilter: document.getElementById('studentSortFilter'),

    // Results page filters
    searchInput: document.getElementById('searchInput'),
    batchFilter: document.getElementById('batchFilter'),
    scoreFilter: document.getElementById('scoreFilter'),
    dateFilter: document.getElementById('dateFilter'),
    testTypeFilter: document.getElementById('testTypeFilter'),

    // Table
    resultsTableBody: document.getElementById('resultsTableBody'),
    emptyState: document.getElementById('emptyState'),

    // Analytics
    typeBreakdownBody: document.getElementById('typeBreakdownBody'),
    analyticsClassFilter: document.getElementById('analyticsClassFilter'),
    analyticsSubjectFilter: document.getElementById('analyticsSubjectFilter'),
    analyticsSessionFilter: document.getElementById('analyticsSessionFilter'),
    btnToggleChartMetric: document.getElementById('btnToggleChartMetric'),

    // Modal
    detailModal: document.getElementById('detailModal'),
    closeModal: document.getElementById('closeModal'),

    // View All
    viewAllBtn: document.getElementById('viewAllBtn')
};

// Current page state
let currentPage = 'dashboard';

// ==================== AUTHENTICATION ====================
const LOGIN_ERRORS = {
    'auth/popup-closed-by-user': 'The Google window was closed. Please try again.',
    'auth/cancelled-popup-request': 'The Google window was closed. Please try again.',
    'auth/popup-blocked': 'Your browser blocked the Google window. Allow popups for this site and try again.',
    'auth/unauthorized-domain': 'Google login is not allowed on this web address. Add the address in Firebase → Authentication → Settings → Authorized domains.',
    'auth/wrong-password': 'Wrong email or password.',
    'auth/user-not-found': 'Wrong email or password.',
    'auth/invalid-login-credentials': 'Wrong email or password.',
    'auth/network-request-failed': 'No internet connection. Please try again.'
};

/**
 * Waits until an admin is signed in, and shows the login box until then. A teacher already
 * signed in on the admin page goes straight through. This only decides what the page shows:
 * the Firestore rules are what stop other people from reading the results.
 */
function setupAuth() {
    const message = document.getElementById('dashLoginMessage');
    const form = document.getElementById('dashLoginForm');

    const signIn = async (method) => {
        message.textContent = 'Signing in…';
        try {
            await method();
        } catch (error) {
            console.error('❌ Login error:', error);
            message.textContent = LOGIN_ERRORS[error.code] || `Login failed: ${error.message}`;
        }
    };
    document.getElementById('dashGoogleLogin').addEventListener('click', () => signIn(() => signInWithPopup(auth, googleProvider)));
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        signIn(() => signInWithEmailAndPassword(auth, document.getElementById('dashEmail').value.trim(), document.getElementById('dashPassword').value));
    });
    document.getElementById('logoutBtn').addEventListener('click', () => signOut(auth));

    return new Promise((resolve) => {
        let open = false;
        onAuthStateChanged(auth, (user) => {
            if (user && isAdmin(user.email)) {
                open = true;
                document.body.classList.remove('dash-locked');
                resolve(user);
                return;
            }
            // Signed out (here or in another tab): reload, so no marks stay on the page
            if (open) { window.location.reload(); return; }
            message.textContent = user?.email
                ? `${user.email} is not a teacher account. Please sign in with a teacher account.`
                : 'Only teachers can open this page.';
            form.hidden = false;
        });
    });
}

// ==================== LOAD TEST RESULTS ====================
async function loadTestResults() {
    try {
        console.log('📊 Loading test results...');

        const resultsRef = collection(db, 'testResults');
        const q = query(resultsRef);
        const snapshot = await getDocs(q);

        newestSaved.createdAt = null;
        newestSaved.submittedAt = null;
        appState.testResults = snapshot.docs.map(toDashboardResult);
        showLoadedResults();

    } catch (error) {
        console.error('❌ Error loading results:', error);
        throw error;
    }
}

// Save time of the newest result loaded so far, so live updates fetch only what came after it
const newestSaved = { createdAt: null, submittedAt: null };

/** One saved result in the form every dashboard page uses. */
function toDashboardResult(docSnap) {
    const data = docSnap.data();
    ['createdAt', 'submittedAt'].forEach(field => {
        const t = data[field];
        if (t?.toMillis && (!newestSaved[field] || t.toMillis() > newestSaved[field].toMillis())) newestSaved[field] = t;
    });

    const dateObj = data.submittedAt || data.createdAt;
    let pct = data.percentage;
    let totScore = data.totalScore;

    // Standardize OCR score fields
    if (pct === undefined && data.score !== undefined && data.maxMarks) {
        pct = `${Math.round((data.score / data.maxMarks) * 100)}%`;
    }
    if (totScore === undefined && data.score !== undefined && data.maxMarks) {
        totScore = `${data.score}/${data.maxMarks}`;
    }

    return {
        id: docSnap.id,
        ...data,
        percentage: pct || '0%',
        totalScore: totScore || '0/0',
        submittedAt: dateObj?.toDate?.() || dateObj?.toDate || new Date(),
        _noDate: !dateObj
    };
}

/** Prepares appState.testResults (class, group, latest attempts) and redraws every page. */
function showLoadedResults() {
    // Class & subject come from the result's test session (source of truth). Older batch
    // syncs stored a fallback "Class 12th" on Class 10 results, which hid them from filters.
    if (Array.isArray(analyticsSessions) && analyticsSessions.length) {
        const sessById = new Map(analyticsSessions.map(s => [s.id, s]));
        appState.testResults.forEach(r => {
            const sess = r.sessionId ? sessById.get(r.sessionId) : null;
            if (!sess) return;
            if (sess.class && r.class !== sess.class) { r.storedClass = r.class; r.class = sess.class; }
            if (sess.subject && r.subject !== sess.subject) { r.storedSubject = r.subject; r.subject = sess.subject; }
        });
    }

    // Group of each result: a test made for one group puts all its results in that group.
    // Kept in memory only (the stored value is kept as storedBatch); nothing is written back.
    assignResultGroups();

    // Sort in memory by date descending
    appState.testResults.sort((a, b) => b.submittedAt - a.submittedAt);

    // Only the latest attempt per student per test counts in the analysis (shared rule).
    // Older attempts stay in the Results list, marked "Older attempt".
    const { latest, superseded } = latestAttempts(appState.testResults);
    appState.latestResults = latest;
    appState.testResults.forEach(r => { r._olderAttempt = superseded.has(r); });

    appState.filteredResults = [...appState.testResults];

    updateStats();
    renderTable();
    renderRecentResults();
    renderStudentsPage();

    // Only update charts if they exist
    if (appState.charts.scoreDistribution && appState.charts.dailyActivity) {
        updateCharts();
    }

    // Update Question Performance Matrix
    renderQuestionMatrix(appState.testResults);

    if (currentPage === 'analytics') initAnalyticsCharts();
    if (currentPage === 'insights') renderInsightsPage();
    if (currentPage === 'weakness') renderWeaknessPage();

    // Update Student Progress Chart with real data
    loadRealDataIntoProgressChart(appState.latestResults);
}

// ==================== GROUPS ====================
/**
 * Set result.batch to the result's group, spelled the same way everywhere
 * (so every filter, table, chart and report that reads result.batch agrees).
 */
function assignResultGroups() {
    const sessions = analyticsSessions || [];
    const sessById = new Map(sessions.map(s => [s.id, s]));
    const canon = groupCanonicalizer(collectGroups(sessions, appState.testResults));
    appState.testResults.forEach(r => {
        if (r.storedBatch === undefined) r.storedBatch = r.batch ?? null;
        const sess = r.sessionId ? sessById.get(r.sessionId) : null;
        r.batch = canon(groupOfResult({ batch: r.storedBatch, targetGroup: r.targetGroup }, sess)) || ALL_GROUPS;
    });
    refreshGroupFilters();
}

/** Fill every group filter on the dashboard with the groups found in the results. */
function refreshGroupFilters() {
    const groups = collectGroups([], appState.testResults);
    const hasShared = appState.testResults.some(r => r.batch === ALL_GROUPS);
    const opts = { allLabel: 'All Groups', bothLabel: hasShared ? 'Both / no group' : undefined };
    ['batchFilter', 'analyticsBatchFilter', 'exportBatchFilter', 'matrixBatchFilter', 'studentGroupFilter']
        .forEach(id => fillGroupSelect(document.getElementById(id), groups, opts));
}

// ==================== UPDATE STATISTICS ====================
function updateStats() {
    // Total unique students - aggregate by normalized student name with fallback
    const latestResults = appState.latestResults || appState.testResults;
    const uniqueStudents = new Set(latestResults.map(r => {
        const name = (r.studentName || r.name || r.student || '').trim();
        return name ? nameKey(name) : (r.studentId ? 'id_' + r.studentId : 'res_' + r.id);
    }));
    elements.totalStudents.textContent = uniqueStudents.size;

    // Total tests (latest attempt per student per test)
    elements.totalTests.textContent = latestResults.length;

    // Average score (latest attempts, exact % from the saved marks)
    if (latestResults.length > 0) {
        const avgPercentage = latestResults.reduce((sum, r) => sum + resultPct(r), 0) / latestResults.length;

        elements.avgScore.textContent = `${avgPercentage.toFixed(1)}%`;
    } else {
        elements.avgScore.textContent = '0%';
    }

    // Today's activity
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const todaysTests = appState.testResults.filter(r => {
        const testDate = new Date(r.submittedAt);
        testDate.setHours(0, 0, 0, 0);
        return testDate.getTime() === today.getTime();
    });

    elements.recentActivity.textContent = todaysTests.length;
}

// ==================== RENDER TABLE ====================
function renderTable() {
    const tbody = elements.resultsTableBody;
    tbody.innerHTML = '';

    if (appState.filteredResults.length === 0) {
        elements.emptyState.style.display = 'block';
        return;
    }

    elements.emptyState.style.display = 'none';

    // Show only first 10 results in dashboard view
    const resultsToShow = appState.filteredResults.slice(0, 10);

    resultsToShow.forEach(result => {
        const row = document.createElement('tr');

        // Parse percentage
        const percentage = resultPct(result);
        const scoreClass = { strong: 'score-high', average: 'score-medium', weak: 'score-low' }[bandOf(percentage)] || 'score-medium';

        // Format date
        const date = new Date(result.submittedAt);
        const dateStr = date.toLocaleDateString();
        const timeStr = date.toLocaleTimeString();

        row.innerHTML = `
                <td class="student-name">${escapeHtml(result.studentName || 'Anonymous')}${result._olderAttempt ? ' <span title="This student has a newer result for the same test. Only the newest one counts in the analysis." style="display:inline-block;margin-left:0.35rem;padding:0.05rem 0.4rem;border-radius:999px;background:#f1f5f9;color:#64748b;font-size:0.7rem;font-weight:700;">Older attempt</span>' : ''}</td>
                <td><span style="background: #e0f2fe; color: #0369a1; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700; font-size: 0.8rem;">${escapeHtml(result.batch || result.targetGroup || 'Both')}</span></td>
                <td>${escapeHtml(result.studentId?.substring(0, 8) || '-')}</td>
                <td>${dateStr}<br><small style="color: #94a3b8;">${timeStr}</small></td>
                <td>${escapeHtml(result.totalScore || '0/0')}</td>
                <td><span class="score-badge ${scoreClass}">${escapeHtml(result.percentage || '0%')}</span></td>
                <td>${result.totalQuestions || 0}</td>
                <td>
                    <button class="action-btn" onclick="window.viewDetails('${escapeHtml(result.id)}')">👁️ View</button>
                    <button class="action-btn" onclick="window.exportResult('${escapeHtml(result.id)}')">📥 Export</button>
                </td>
            `;

        tbody.appendChild(row);
    });
}

// ==================== INITIALIZE CHARTS ====================
function initCharts() {
    // Check if Chart.js is loaded and canvas elements exist
    if (typeof Chart === 'undefined') {
        console.warn('Chart.js not loaded, skipping charts');
        return;
    }

    const scoreCanvas = document.getElementById('scoreDistributionChart');

    if (!scoreCanvas) return;

    // Score Distribution Chart
    const scoreCtx = scoreCanvas.getContext('2d');
    appState.charts.scoreDistribution = new Chart(scoreCtx, {
        type: 'doughnut',
        data: {
            labels: [BAND_LABEL.strong, BAND_LABEL.average, BAND_LABEL.weak],
            datasets: [{
                data: [0, 0, 0],
                backgroundColor: [
                    '#10b981',
                    '#f59e0b',
                    '#ef4444'
                ],
                borderWidth: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'bottom'
                }
            }
        }
    });

    // DELETE ALL THE DAILY ACTIVITY CHART CODE THAT WAS HERE
}

// ==================== UPDATE CHARTS ====================
function updateCharts() {
    if (!appState.charts.scoreDistribution) {
        console.log('Chart not initialized yet');
        return;
    }

    // Score distribution in the shared bands, latest attempt per student per test
    const latestResults = appState.latestResults || appState.testResults;
    const strong = latestResults.filter(r => bandOf(resultPct(r)) === 'strong').length;
    const improving = latestResults.filter(r => bandOf(resultPct(r)) === 'average').length;
    const critical = latestResults.filter(r => bandOf(resultPct(r)) === 'weak').length;

    appState.charts.scoreDistribution.data.datasets[0].data = [strong, improving, critical];
    appState.charts.scoreDistribution.update();
}

// ==================== FILTERS ====================
function applyFilters() {
    const searchTerm = elements.searchInput?.value?.toLowerCase() || '';
    const batchFilter = elements.batchFilter?.value || 'all';
    const scoreFilter = elements.scoreFilter?.value || 'all';
    const dateFilter = elements.dateFilter?.value || 'all';
    const typeFilter = elements.testTypeFilter?.value || 'all';

    appState.filteredResults = appState.testResults.filter(result => {
        // Search filter
        if (searchTerm && !result.studentName?.toLowerCase().includes(searchTerm)) {
            return false;
        }

        // Batch filter
        if (batchFilter !== 'all') {
            const studentBatch = result.batch || result.targetGroup || 'Both';
            if (batchFilter === 'Nerd Tutors Nalanda') {
                if (studentBatch !== 'Nerd Tutors Nalanda' && studentBatch !== 'Nalanda') return false;
            } else if (studentBatch !== batchFilter) {
                return false;
            }
        }

        // Test type filter
        if (typeFilter === 'mcq' && result.testType !== 'mcq') return false;
        if (typeFilter === 'text' && result.testType === 'mcq') return false;

        // Score filter
        const scoreBand = bandOf(resultPct(result));
        if (scoreFilter === 'high' && scoreBand !== 'strong') return false;
        if (scoreFilter === 'medium' && scoreBand !== 'average') return false;
        if (scoreFilter === 'low' && scoreBand !== 'weak') return false;

        // Date filter
        const testDate = new Date(result.submittedAt);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        if (dateFilter === 'today') {
            testDate.setHours(0, 0, 0, 0);
            if (testDate.getTime() !== today.getTime()) return false;
        }

        if (dateFilter === 'week') {
            const weekAgo = new Date(today);
            weekAgo.setDate(weekAgo.getDate() - 7);
            if (testDate < weekAgo) return false;
        }

        if (dateFilter === 'month') {
            const monthAgo = new Date(today);
            monthAgo.setMonth(monthAgo.getMonth() - 1);
            if (testDate < monthAgo) return false;
        }

        return true;
    });

    renderTable();
}

// ==================== VIEW DETAILS ====================
function viewDetails(resultId) {
    const result = appState.testResults.find(r => r.id === resultId);
    if (!result) return;

    // Populate modal
    document.getElementById('modalStudentName').textContent = result.studentName || 'Anonymous';
    document.getElementById('modalStudentId').textContent = `ID: ${result.studentId || '-'}`;
    document.getElementById('modalScore').textContent = result.totalScore || '0/0';
    document.getElementById('modalPercentage').textContent = result.percentage || '0%';

    const date = new Date(result.submittedAt);
    document.getElementById('modalDate').textContent =
        `${date.toLocaleDateString()} ${date.toLocaleTimeString()}`;

    // Show answers
    const answersContainer = document.getElementById('modalAnswersList');
    answersContainer.innerHTML = '';

    const resultsArray = result.results || result.breakdown;
    if (resultsArray && resultsArray.length > 0) {
        resultsArray.forEach((item, index) => {
            const answerDiv = document.createElement('div');
            answerDiv.className = 'answer-item';

            // Get student answer — handle both text and OCR field names
            const studentAnswer = item.studentAnswer || item.extractedAnswer || item.studentAnswerText || (result.reportStyle === 'short' ? shortAnswerNote(item) : 'No answer provided');

            // Handle score/marks mapping (MCQ uses earnedMarks/marks, OCR uses score/maxMarks)
            const earned = item.earnedMarks !== undefined ? item.earnedMarks : (item.score || 0);
            const max = item.marks !== undefined ? item.marks : (item.maxMarks || 1);

            // Build improvements/suggestions HTML
            let suggestionsHtml = '';
            if (item.improvements && item.improvements.length > 0) {
                suggestionsHtml = `
                    <div style="margin-top: 0.75rem; background: #fef9c3; border-radius: 8px; padding: 0.75rem; border-left: 3px solid #f59e0b;">
                        <div style="font-weight: 600; color: #92400e; font-size: 0.8rem; margin-bottom: 0.4rem;">💡 Suggestions for Improvement</div>
                        <ul style="margin: 0; padding-left: 1.2rem; color: #78350f; font-size: 0.85rem;">
                            ${item.improvements.map(s => `<li style="margin-bottom: 0.25rem;">${escapeHtml(s)}</li>`).join('')}
                        </ul>
                    </div>`;
            }

            // Build feedback HTML
            let feedbackHtml = '';
            if (item.feedback) {
                feedbackHtml = `
                    <div style="margin-top: 0.75rem; background: #eff6ff; border-radius: 8px; padding: 0.75rem; border-left: 3px solid #3b82f6;">
                        <div style="font-weight: 600; color: #1e40af; font-size: 0.8rem; margin-bottom: 0.3rem;">🤖 AI Review</div>
                        <div style="color: #1e3a5f; font-size: 0.85rem;">${escapeHtml(item.feedback)}</div>
                    </div>`;
            }

            answerDiv.innerHTML = `
                <div class="answer-question">
                    <strong style="color: #1e3c72;">Q${index + 1}:</strong> ${escapeHtml(item.questionText || 'Question text not available')}
                </div>
                <div style="margin-top: 0.5rem; background: #f1f5f9; border-radius: 8px; padding: 0.75rem; border-left: 3px solid #6366f1;">
                    <div style="font-weight: 600; color: #475569; font-size: 0.8rem; margin-bottom: 0.3rem;">📝 Student's Answer</div>
                    <div style="color: #334155; font-size: 0.9rem; white-space: pre-wrap;">${escapeHtml(studentAnswer)}</div>
                </div>
                <div class="answer-score" style="margin-top: 0.5rem; display: flex; align-items: center; gap: 0.5rem;">
                    <span style="font-weight: 600;">Score: ${earned}/${max}</span>
                    <div style="flex: 1; height: 6px; background: #e2e8f0; border-radius: 3px; overflow: hidden;">
                        <div style="height: 100%; width: ${Math.min(100, (earned / max) * 100)}%; background: ${(earned / max) >= 0.7 ? '#22c55e' : (earned / max) >= 0.4 ? '#f59e0b' : '#ef4444'}; border-radius: 3px;"></div>
                    </div>
                </div>
                ${feedbackHtml}
                ${suggestionsHtml}
            `;
            answersContainer.appendChild(answerDiv);
        });
    } else {
        answersContainer.innerHTML = '<p>No detailed results available</p>';
    }

    // Show modal
    elements.detailModal.classList.add('active');
}

// ==================== EXPORT FUNCTIONS ====================
function exportResult(resultId) {
    const result = appState.testResults.find(r => r.id === resultId);
    if (!result) return;

    // Create CSV content
    let csv = 'Student Test Result\n\n';
    csv += `Student Name,${result.studentName || 'Anonymous'}\n`;
    csv += `Student ID,${result.studentId || '-'}\n`;
    csv += `Date,"${new Date(result.submittedAt).toLocaleString().replace(/"/g, '""')}"\n`;
    csv += `Total Score,${result.totalScore || '0/0'}\n`;
    csv += `Percentage,${result.percentage || '0%'}\n`;
    csv += `Total Questions,${result.totalQuestions || 0}\n\n`;

    csv += 'Question,Student Answer,Score,Feedback\n';

    const resultsArrayToExport = result.results || result.breakdown;
    if (resultsArrayToExport) {
        resultsArrayToExport.forEach((item, index) => {
            const question = `"${(item.questionText || '').replace(/"/g, '""')}"`;
            const answerTxt = item.studentAnswer || item.extractedAnswer || item.studentAnswerText || '';
            const answer = `"${answerTxt.replace(/"/g, '""')}"`;
            const feedback = `"${(item.feedback || '').replace(/"/g, '""')}"`;
            const earned = item.earnedMarks !== undefined ? item.earnedMarks : (item.score || 0);
            const max = item.marks !== undefined ? item.marks : (item.maxMarks || 1);
            csv += `${question},${answer},${earned}/${max},${feedback}\n`;
        });
    }

    // Download CSV
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${result.studentName || 'student'}_${result.id}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
}

// Export all results
function exportAllResults() {
    let csv = 'Student Name,Batch,Student ID,Date,Score,Percentage,Questions\n';

    appState.filteredResults.forEach(result => {
        const name = `"${(result.studentName || 'Anonymous').replace(/"/g, '""')}"`;
        const batch = `"${(result.batch || result.targetGroup || 'Both').replace(/"/g, '""')}"`;
        const id = result.studentId || '-';
        const date = `"${new Date(result.submittedAt).toLocaleString().replace(/"/g, '""')}"`;
        const score = result.totalScore || '0/0';
        const percentage = result.percentage || '0%';
        const questions = result.totalQuestions || 0;

        csv += `${name},${batch},${id},${date},${score},${percentage},${questions}\n`;
    });

    // Download CSV
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `test_results_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
}

// ==================== RENDER FULL TABLE ====================
function renderFullTable() {
    const tbody = elements.resultsTableBody;
    tbody.innerHTML = '';

    if (appState.filteredResults.length === 0) {
        elements.emptyState.style.display = 'block';
        return;
    }

    elements.emptyState.style.display = 'none';

    appState.filteredResults.forEach(result => {
        const row = document.createElement('tr');

        const percentage = resultPct(result);
        const scoreClass = { strong: 'score-high', average: 'score-medium', weak: 'score-low' }[bandOf(percentage)] || 'score-medium';

        const date = new Date(result.submittedAt);
        const dateStr = date.toLocaleDateString();
        const timeStr = date.toLocaleTimeString();

        row.innerHTML = `
                <td class="student-name">${escapeHtml(result.studentName || 'Anonymous')}${result._olderAttempt ? ' <span title="This student has a newer result for the same test. Only the newest one counts in the analysis." style="display:inline-block;margin-left:0.35rem;padding:0.05rem 0.4rem;border-radius:999px;background:#f1f5f9;color:#64748b;font-size:0.7rem;font-weight:700;">Older attempt</span>' : ''}</td>
                <td><span style="background: #e0f2fe; color: #0369a1; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700; font-size: 0.8rem;">${escapeHtml(result.batch || result.targetGroup || 'Both')}</span></td>
                <td>${escapeHtml(result.studentId?.substring(0, 8) || '-')}</td>
                <td>${dateStr}<br><small style="color: #94a3b8;">${timeStr}</small></td>
                <td>${escapeHtml(result.totalScore || '0/0')}</td>
                <td><span class="score-badge ${scoreClass}">${escapeHtml(result.percentage || '0%')}</span></td>
                <td>${result.totalQuestions || 0}</td>
                <td>
                    <button class="action-btn" onclick="window.viewDetails('${escapeHtml(result.id)}')">👁️ View</button>
                    <button class="action-btn" onclick="window.exportResult('${escapeHtml(result.id)}')">📥 Export</button>
                </td>
            `;

        tbody.appendChild(row);
    });
}

// ==================== SORT TABLE ====================
function sortTable(field) {
    if (appState.sortField === field) {
        appState.sortOrder = appState.sortOrder === 'asc' ? 'desc' : 'asc';
    } else {
        appState.sortField = field;
        appState.sortOrder = 'asc';
    }

    appState.filteredResults.sort((a, b) => {
        let aVal, bVal;

        if (field === 'name') {
            aVal = a.studentName || '';
            bVal = b.studentName || '';
        } else if (field === 'date') {
            aVal = new Date(a.submittedAt).getTime();
            bVal = new Date(b.submittedAt).getTime();
        } else if (field === 'score') {
            aVal = parseFloat(a.percentage) || 0;
            bVal = parseFloat(b.percentage) || 0;
        }

        if (appState.sortOrder === 'asc') {
            return aVal > bVal ? 1 : -1;
        } else {
            return aVal < bVal ? 1 : -1;
        }
    });

    renderTable();
}

// ==================== TEACHER INSIGHTS ====================
function renderInsightsPage() {
    try {
        renderTeacherInsights({
            results: appState.testResults,
            sessions: appState.sessions || analyticsSessions || [],
            // "✨ Simple explanation" for a remedial topic: low-cost Flash model, once per topic per test
            generateNotes: async (payload) => {
                const res = await fetch(apiUrl('/api/teaching-notes'), {
                    method: 'POST',
                    headers: await getNerdAuthHeaders(),
                    body: JSON.stringify(payload)
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.success) throw new Error(data.error || `Request failed (${res.status})`);
                // one topic -> its notes; "all" mode -> { overview, topics }
                return payload && payload.mode === 'all' ? { overview: data.overview || null, topics: data.topics || {} } : data.notes;
            },
            // Saved on the test so the explanation is never generated twice
            saveNotes: (sessionId, key, notes) => updateDoc(doc(db, 'testSessions', sessionId), { [`teachingNotes.${key}`]: notes }),
            // Comparing tests: Flash puts each topic under its NCERT chapter (once per topic, saved on the test)
            matchTopics: async (payload) => {
                const res = await fetch(apiUrl('/api/match-topics'), {
                    method: 'POST',
                    headers: await getNerdAuthHeaders(),
                    body: JSON.stringify(payload)
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.success) throw new Error(data.error || `Request failed (${res.status})`);
                return data.topics || {};
            },
            saveTopicChapters: (sessionId, map) => {
                const update = {};
                Object.entries(map || {}).forEach(([k, ch]) => { update[`topicChapters.${k}`] = ch; });
                return Object.keys(update).length ? updateDoc(doc(db, 'testSessions', sessionId), update) : Promise.resolve();
            }
        });
    } catch (err) {
        console.error('Teacher Insights render error:', err);
        const root = document.getElementById('insightsRoot');
        if (root) root.innerHTML = `<div style="color:#b91c1c;padding:1rem;">Could not build Teacher Insights: ${escapeHtml(err.message)}</div>`;
    }
}

// ==================== STUDENT WEAKNESS REPORT ====================
function renderWeaknessPage() {
    try {
        renderWeaknessReport({ results: appState.testResults, sessions: appState.sessions || analyticsSessions || [] });
    } catch (err) {
        console.error('Weakness Report render error:', err);
        const root = document.getElementById('weaknessRoot');
        if (root) root.innerHTML = `<div style="color:#b91c1c;padding:1rem;">Could not build the Weakness Report: ${escapeHtml(err.message)}</div>`;
    }
}

// ==================== PAGE NAVIGATION ====================
function showPage(pageName) {
    currentPage = pageName;

    // Hide all pages
    const pages = ['dashboardPage', 'studentsPage', 'resultsPage', 'analyticsPage', 'exportPage', 'matrixPage', 'insightsPage', 'weaknessPage'];
    pages.forEach(page => {
        const el = elements[page];
        if (el) {
            el.style.display = 'none';
            el.classList.remove('active');
        }
    });

    // Show selected page
    const pageMap = {
        'dashboard': 'dashboardPage',
        'students': 'studentsPage',
        'results': 'resultsPage',
        'analytics': 'analyticsPage',
        'export': 'exportPage',
        'matrix': 'matrixPage',
        'insights': 'insightsPage',
        'weakness': 'weaknessPage'
    };

    const targetPage = elements[pageMap[pageName]];
    if (targetPage) {
        targetPage.style.display = 'block';
        targetPage.classList.add('active');
    }
}

// ==================== RENDER RECENT RESULTS (DASHBOARD) ====================
function renderRecentResults() {
    const tbody = elements.recentResultsBody;
    if (!tbody) return;

    tbody.innerHTML = '';

    // Show only first 5 results
    const recentResults = appState.testResults.slice(0, 5);

    recentResults.forEach(result => {
        const row = document.createElement('tr');
        const date = new Date(result.submittedAt);
        const testType = result.testType || 'text';

        const percentage = resultPct(result);
        const scoreClass = { strong: 'score-high', average: 'score-medium', weak: 'score-low' }[bandOf(percentage)] || 'score-medium';

        row.innerHTML = `
            <td class="student-name">${escapeHtml(result.studentName || 'Anonymous')}${result._olderAttempt ? ' <span title="This student has a newer result for the same test. Only the newest one counts in the analysis." style="display:inline-block;margin-left:0.35rem;padding:0.05rem 0.4rem;border-radius:999px;background:#f1f5f9;color:#64748b;font-size:0.7rem;font-weight:700;">Older attempt</span>' : ''}</td>
            <td>${date.toLocaleDateString()}</td>
            <td><span class="score-badge ${scoreClass}">${escapeHtml(result.percentage || '0%')}</span></td>
            <td><span class="type-badge ${escapeHtml(testType)}">${escapeHtml(testType.toUpperCase())}</span></td>
        `;

        tbody.appendChild(row);
    });
}

// ==================== STUDENTS HUB & COHORT ROSTER ====================

// Cache aggregated students for drawer access
let cachedAggregatedStudents = new Map();

export 
/**
 * Computes recurring critical learning gaps & weak topics for a student across all tests
 */
function extractStudentCriticalGaps(student) {
    if (!student || !student.tests || student.tests.length === 0) {
        return { weakTopics: [], allGaps: [] };
    }

    const topicStats = new Map();

    const allSessions = appState.sessions || analyticsSessions || [];
    const newStat = (name) => ({
        name,
        totalEarned: 0,
        totalPossible: 0,
        failCount: 0,
        testAttempts: new Set(),
        questions: []
    });

    student.tests.forEach(test => {
        // The test session holds the marking scheme and topic map
        const testSession = allSessions.find(s => s.id === test.sessionId) || null;
        const examName = formatExamName(test.sessionName || test.name || (testSession ? testSession.name : 'Test'));
        const testSubject = test.subject || (testSession ? testSession.subject : '') || student.subject || 'Curriculum';

        // Same question topics as the report card and weakness report (no keyword guessing)
        let parsed = null;
        try {
            parsed = parseR14(test, (testSession && testSession.markingScheme) || '', testSession);
        } catch (e) {
            console.warn('Could not read question topics for', examName, e);
        }

        if (parsed && parsed.questions.length > 0) {
            parsed.questions.forEach(q => {
                const earned = Number(q.score) || 0;
                const maxM = Number(q.max) || 0;
                if (maxM <= 0) return;

                const topicName = q.topic || 'General';
                if (!topicStats.has(topicName)) topicStats.set(topicName, newStat(topicName));

                const stat = topicStats.get(topicName);
                stat.totalEarned += earned;
                stat.totalPossible += maxM;
                stat.testAttempts.add(test.id || examName);

                const pct = (earned / maxM) * 100;
                if (pct < WEAK_BELOW) {
                    stat.failCount += 1;
                    stat.questions.push({
                        qNum: q.qNum,
                        earned,
                        maxM,
                        examName,
                        feedback: q.feedback || ''
                    });
                }
            });
        } else {
            // Tests saved without question-level marks: use the saved total
            const marks = resultMarks(test);
            const testPct = resultPct(test);
            if (testPct !== null && testPct < WEAK_BELOW) {
                const topicName = `${testSubject}: ${examName}`;
                if (!topicStats.has(topicName)) topicStats.set(topicName, newStat(topicName));
                const stat = topicStats.get(topicName);
                const got = marks ? marks.score : testPct;
                const max = marks ? marks.max : 100;
                stat.totalEarned += got;
                stat.totalPossible += max;
                stat.failCount += 1;
                stat.testAttempts.add(test.id || examName);
                stat.questions.push({
                    qNum: 'Overall',
                    earned: got,
                    maxM: max,
                    examName,
                    feedback: test.overallFeedback || (Array.isArray(test.improvements) ? test.improvements.join('; ') : `Score below ${WEAK_BELOW}%.`)
                });
            }
        }
    });

    const allGaps = [];
    topicStats.forEach(stat => {
        const accuracy = stat.totalPossible > 0 ? Math.round((stat.totalEarned / stat.totalPossible) * 100) : 0;
        if (accuracy < WEAK_BELOW || stat.failCount > 0) {
            allGaps.push({
                name: stat.name,
                accuracy,
                failCount: stat.failCount,
                testCount: stat.testAttempts.size,
                totalEarned: stat.totalEarned,
                totalPossible: stat.totalPossible,
                questions: stat.questions
            });
        }
    });

    allGaps.sort((a, b) => a.accuracy - b.accuracy || b.failCount - a.failCount);
    const weakTopics = allGaps.slice(0, 2);

    return { weakTopics, allGaps };
}

function aggregateStudentsData(results) {
    const studentMap = new Map();

    results.forEach(res => {
        const rawName = (res.studentName || 'Anonymous Student').trim().replace(/\s+/g, ' ');
        const key = nameKey(rawName);

        // Extract roll number from dedicated fields or parse from studentName
        let detectedRoll = res.rollNumber || res.studentRoll || '';
        if (!detectedRoll) {
            const rollMatch = rawName.match(/\b(?:Roll|RN|No|#)\s*[:.-]?\s*(\d+)\b/i);
            if (rollMatch) {
                detectedRoll = rollMatch[1];
            } else if (res.studentId) {
                detectedRoll = res.studentId.substring(0, 6).toUpperCase();
            } else {
                detectedRoll = 'N/A';
            }
        }

        if (!studentMap.has(key)) {
            studentMap.set(key, {
                key: key,
                name: rawName,
                studentId: res.studentId || null,
                rollNumber: detectedRoll,
                class: res.class || 'N/A',
                subject: res.subject || 'N/A',
                batch: res.batch || res.targetGroup || 'Both',
                tests: [],
                totalPointsEarned: 0,
                totalPointsPossible: 0,
                latestDate: new Date(0)
            });
        }

        const student = studentMap.get(key);
        student.tests.push(res);

        const mk = resultMarks(res);
        const earned = mk ? mk.score : (resultPct(res) || 0);
        const maxM = mk ? mk.max : 100;
        student.totalPointsEarned += earned;
        student.totalPointsPossible += maxM;

        const subDate = new Date(res.submittedAt || res.createdAt || 0);
        if (subDate > student.latestDate) {
            student.latestDate = subDate;
            if (res.class) student.class = res.class;
            if (res.subject) student.subject = res.subject;
            if (res.batch) student.batch = res.batch;
            if (detectedRoll && detectedRoll !== 'N/A') student.rollNumber = detectedRoll;
        }
    });

    const students = Array.from(studentMap.values()).map(s => {
        // Shared rule: all saved marks ÷ all marks available (quiz results saved as "7/10" count too)
        const overallPct = Math.round(overallPct_(s.tests) ?? 0);

        // Shared bands. Internal tier names are kept: critical = Weak, improving = Average, strong = Strong.
        let tier = 'critical';
        let badgeLabel = BAND_LABEL.weak;
        let badgeColor = BAND_COLOR.weak;
        let badgeBg = '#fee2e2';
        let badgeBorder = '#fca5a5';

        const studentBand = bandOf(overallPct);
        if (studentBand === 'average') {
            tier = 'improving';
            badgeLabel = BAND_LABEL.average;
            badgeColor = BAND_COLOR.average;
            badgeBg = '#fef3c7';
            badgeBorder = '#fde68a';
        } else if (studentBand === 'strong') {
            tier = 'strong';
            badgeLabel = BAND_LABEL.strong;
            badgeColor = BAND_COLOR.strong;
            badgeBg = '#dcfce7';
            badgeBorder = '#a7f3d0';
        }

        // Sort tests chronologically
        s.tests.sort((a, b) => new Date(a.submittedAt || a.createdAt || 0) - new Date(b.submittedAt || b.createdAt || 0));

        const peakScore = s.tests.length > 0
            ? Math.max(...s.tests.map(t => Math.round(resultPct(t))))
            : 0;

        const firstTest = s.tests[0];
        const latestTest = s.tests[s.tests.length - 1];
        const firstScorePct = firstTest ? Math.round(resultPct(firstTest)) : 0;
        const latestScorePct = latestTest ? Math.round(resultPct(latestTest)) : 0;
        const trajectoryDelta = latestScorePct - firstScorePct;

        const { weakTopics, allGaps } = extractStudentCriticalGaps(s);

        return {
            ...s,
            overallPercentage: overallPct,
            tier,
            badgeLabel,
            badgeColor,
            badgeBg,
            badgeBorder,
            peakScore,
            trajectoryDelta,
            weakTopics,
            allGaps,
            avgScore: s.tests.length > 0 ? (s.totalPointsEarned / s.tests.length).toFixed(1) : 0
        };
    });

    // Populate lookup cache
    cachedAggregatedStudents.clear();
    students.forEach(st => cachedAggregatedStudents.set(st.key, st));

    return students;
}

function syncStudentSubjectFilter() {
    const subFilter = document.getElementById('studentSubjectFilter');
    if (!subFilter) return;

    const classVal = document.getElementById('studentClassFilter')?.value || 'all';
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
    }
}

function renderStudentsPage() {
    const grid = elements.studentsGrid;
    if (!grid) return;

    const allStudents = aggregateStudentsData(appState.latestResults || appState.testResults);

    // Update Quick Tier Counter Pills
    const countCritical = allStudents.filter(s => s.tier === 'critical').length;
    const countImproving = allStudents.filter(s => s.tier === 'improving').length;
    const countStrong = allStudents.filter(s => s.tier === 'strong').length;

    const elTotal = document.getElementById('tierCountAll');
    const elCrit = document.getElementById('tierCountCritical');
    const elImp = document.getElementById('tierCountImproving');
    const elStr = document.getElementById('tierCountStrong');

    if (elTotal) elTotal.textContent = allStudents.length;
    if (elCrit) elCrit.textContent = countCritical;
    if (elImp) elImp.textContent = countImproving;
    if (elStr) elStr.textContent = countStrong;

    // Filter by Search, Class, Subject, Tier, and Sort
    const searchVal = (elements.studentSearchInput?.value || '').toLowerCase().trim();
    const classVal = elements.studentClassFilter?.value || 'all';
    const groupVal = elements.studentGroupFilter?.value || 'all';
    const subjectVal = elements.studentSubjectFilter?.value || 'all';
    const sortBy = elements.studentSortFilter?.value || 'name';
    const activeTier = appState.studentTierFilter || 'all';

    let filtered = allStudents;

    if (activeTier !== 'all') {
        filtered = filtered.filter(s => s.tier === activeTier);
    }
    if (classVal !== 'all') {
        filtered = filtered.filter(s => 
            (s.class && s.class.toLowerCase() === classVal.toLowerCase()) || 
            (s.tests && s.tests.some(t => t.class && t.class.toLowerCase() === classVal.toLowerCase()))
        );
    }
    if (groupVal !== 'all') {
        // A student is in a group when any of their tests is for that group
        filtered = filtered.filter(s => s.batch === groupVal || (s.tests && s.tests.some(t => t.batch === groupVal)));
    }
    if (subjectVal !== 'all') {
        filtered = filtered.filter(s => 
            (s.subject && s.subject.toLowerCase() === subjectVal.toLowerCase()) || 
            (s.tests && s.tests.some(t => t.subject && t.subject.toLowerCase() === subjectVal.toLowerCase()))
        );
    }
    if (searchVal) {
        filtered = filtered.filter(s =>
            s.name.toLowerCase().includes(searchVal)
        );
    }

    // Sort
    filtered.sort((a, b) => {
        switch (sortBy) {
            case 'score-desc': return b.overallPercentage - a.overallPercentage;
            case 'score-asc': return a.overallPercentage - b.overallPercentage;
            case 'tests-desc': return b.tests.length - a.tests.length;
            case 'recent': return new Date(b.latestDate) - new Date(a.latestDate);
            default: return a.name.localeCompare(b.name);
        }
    });

    grid.innerHTML = '';

    if (filtered.length === 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column: 1/-1; text-align: center; padding: 3rem 1rem;">
                <div class="empty-icon" style="font-size: 3rem; margin-bottom: 0.5rem;">👥</div>
                <div class="empty-title" style="font-weight: 700; color: #1e293b; font-size: 1.2rem;">No Students Found</div>
                <div style="color: #64748b; font-size: 0.9rem; margin-top: 0.25rem;">Try adjusting your search terms or filter criteria.</div>
            </div>
        `;
        return;
    }

    // Render Bento Cards
    filtered.forEach(student => {
        const card = document.createElement('div');
        card.className = 'student-card student-bento-card';
        card.dataset.studentKey = student.key;
        card.style.cssText = `
            background: #ffffff;
            border-radius: 14px;
            padding: 1.35rem 1.4rem;
            border: 1.5px solid rgba(226, 232, 240, 0.9);
            box-shadow: 0 2px 6px rgba(0,0,0,0.04);
            cursor: pointer;
            transition: transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.25s ease;
        `;

        card.onmouseenter = () => {
            card.style.transform = 'translateY(-4px) scale(1.01)';
            card.style.boxShadow = '0 12px 24px -4px rgba(15, 23, 42, 0.1)';
        };
        card.onmouseleave = () => {
            card.style.transform = 'none';
            card.style.boxShadow = '0 2px 6px rgba(0,0,0,0.04)';
        };

        const initial = student.name.charAt(0).toUpperCase();
        const latestExam = student.tests[student.tests.length - 1];
        const latestExamName = latestExam ? formatExamName(latestExam.sessionName || latestExam.name || 'Test') : 'Exam';

        const rollLabel = student.rollNumber && student.rollNumber !== 'N/A' 
            ? 'Roll: ' + escapeHtml(student.rollNumber) 
            : 'Roll: —';

        const tierShortLabel = student.tier === 'strong' 
            ? '🟢 Strong' 
            : (student.tier === 'improving' ? '🟡 Average' : '🔴 Weak');

        // Focus areas markup
        let focusAreasHtml = '';
        if (student.weakTopics && student.weakTopics.length > 0) {
            focusAreasHtml = `
                <div style="margin-bottom: 0.85rem;">
                    <div style="font-size: 0.7rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; color: #b45309; display: flex; align-items: center; gap: 4px; margin-bottom: 5px;">
                        <span>⚠️</span> Focus Areas (${student.allGaps.length}):
                    </div>
                    <div style="display: flex; gap: 5px; flex-wrap: wrap;">
                        ${student.weakTopics.map(t => `
                            <span style="background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; font-size: 0.72rem; font-weight: 700; padding: 2px 8px; border-radius: 6px; max-width: 135px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: inline-block;" title="${escapeHtml(t.name)} (${t.accuracy}%)">
                                ${escapeHtml(t.name)}
                            </span>
                        `).join('')}
                        ${student.allGaps.length > 2 ? `<span style="font-size: 0.7rem; color: #64748b; font-weight: 700; align-self: center;">+${student.allGaps.length - 2} more</span>` : ''}
                    </div>
                </div>
            `;
        } else {
            focusAreasHtml = `
                <div style="margin-bottom: 0.85rem; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 0.4rem 0.65rem; display: flex; align-items: center; gap: 5px; font-size: 0.72rem; color: #166534; font-weight: 700;">
                    <span>✨</span> Consistent Concept Mastery
                </div>
            `;
        }

        card.innerHTML = `
            <!-- Card Header: Avatar, Name, Metadata Pills & Tier -->
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem; margin-bottom: 0.75rem;">
                <div style="display: flex; align-items: center; gap: 0.75rem; min-width: 0; flex: 1;">
                    <div class="student-avatar" style="width: 44px; height: 44px; border-radius: 50%; background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); color: white; display: flex; align-items: center; justify-content: center; font-size: 1.25rem; font-weight: 800; flex-shrink: 0; box-shadow: 0 4px 10px rgba(79, 70, 229, 0.25);">
                        ${escapeHtml(initial)}
                    </div>
                    <div style="min-width: 0; flex: 1;">
                        <h4 style="margin: 0; font-size: 1.05rem; font-weight: 800; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.25;" title="${escapeHtml(student.name)}">
                            ${escapeHtml(student.name)}
                        </h4>
                        <div style="display: flex; gap: 4px; align-items: center; margin-top: 4px; flex-wrap: wrap;">
                            <span style="background: #f1f5f9; color: #475569; font-size: 0.72rem; font-weight: 700; padding: 2px 7px; border-radius: 6px;">${escapeHtml(student.class)}</span>
                            <span style="background: #eef2ff; color: #4f46e5; font-size: 0.72rem; font-weight: 700; padding: 2px 7px; border-radius: 6px;">${escapeHtml(student.batch || 'Batch')}</span>
                        </div>
                    </div>
                </div>
                <div style="flex-shrink: 0;">
                    <span style="background: ${student.badgeBg}; color: ${student.badgeColor}; border: 1px solid ${student.badgeBorder}; padding: 3px 8px; border-radius: 20px; font-weight: 800; font-size: 0.72rem; display: inline-flex; align-items: center; gap: 3px; white-space: nowrap;">
                        ${tierShortLabel}
                    </span>
                </div>
            </div>

            <!-- Sleek Mastery Bar -->
            <div style="margin: 0.75rem 0 0.65rem 0;">
                <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.74rem; margin-bottom: 4px;">
                    <span style="color: #64748b; font-weight: 700; text-transform: uppercase; font-size: 0.68rem; letter-spacing: 0.3px;">Overall Mastery</span>
                    <span style="font-weight: 800; font-size: 0.88rem; color: ${student.badgeColor};">${student.overallPercentage}%</span>
                </div>
                <div style="height: 6px; background: #f1f5f9; border-radius: 999px; overflow: hidden;">
                    <div style="height: 100%; width: ${Math.min(100, Math.max(5, student.overallPercentage))}%; background: ${student.badgeColor}; border-radius: 999px;"></div>
                </div>
            </div>

            <!-- Bento Stats Strip -->
            <div style="display: flex; justify-content: space-between; align-items: center; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 0.45rem 0.85rem; margin-bottom: 0.85rem;">
                <div style="font-size: 0.76rem; color: #64748b;">
                    <strong style="color: #1e293b; font-size: 0.88rem;">${student.tests.length}</strong> ${student.tests.length === 1 ? 'Exam' : 'Exams'}
                </div>
                <div style="font-size: 0.76rem; color: #64748b;">
                    Peak: <strong style="color: #0284c7; font-size: 0.88rem;">${student.peakScore}%</strong>
                </div>
            </div>

            <!-- Recurring Focus Areas (The Core Feature) -->
            ${focusAreasHtml}

            <!-- Recent Activity Footer -->
            <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.74rem; color: #64748b; border-top: 1px solid #f1f5f9; padding-top: 0.65rem;">
                <span title="${escapeHtml(latestExamName)}" style="display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; max-width: 140px;">
                    Last: ${escapeHtml(latestExamName)}
                </span>
                <span style="font-weight: 800; color: #4f46e5; display: flex; align-items: center; gap: 3px;">
                    Diagnostic Profile &rarr;
                </span>
            </div>
        `;

        card.addEventListener('click', () => {
            openStudentProfileDrawer(student.key);
        });

        grid.appendChild(card);
    });
}

/**
 * Interactive Student Profile Slide-Over Drawer
 */
export function openStudentProfileDrawer(studentKey) {
    if (!studentKey) return;
    const student = cachedAggregatedStudents.get(studentKey);
    if (!student) return;

    // Dynamically re-evaluate critical learning gaps so drawer is 100% accurate
    const { weakTopics, allGaps } = extractStudentCriticalGaps(student);
    student.weakTopics = weakTopics;
    student.allGaps = allGaps;

    const backdrop = document.getElementById('studentProfileDrawerBackdrop');
    if (!backdrop) return;

    // Header Details
    const avatarEl = document.getElementById('drawerStudentAvatar');
    if (avatarEl) avatarEl.textContent = student.name.charAt(0).toUpperCase();

    const nameEl = document.getElementById('drawerStudentFullName');
    if (nameEl) nameEl.textContent = student.name;

    const metaEl = document.getElementById('drawerStudentMeta');
    if (metaEl) {
        metaEl.textContent = `${student.class} · ${student.subject} · Batch: ${student.batch}`;
    }

    const badgeEl = document.getElementById('drawerMasteryBadge');
    if (badgeEl) {
        badgeEl.textContent = `${student.tier === 'strong' ? '🟢' : (student.tier === 'improving' ? '🟡' : '🔴')} ${student.badgeLabel}`;
        badgeEl.style.background = student.badgeBg;
        badgeEl.style.color = student.badgeColor;
        badgeEl.style.border = `1px solid ${student.badgeBorder}`;
    }

    // Trajectory KPI Strip
    const testsEl = document.getElementById('drawerStatTests');
    if (testsEl) testsEl.textContent = student.tests.length;

    const avgEl = document.getElementById('drawerStatAvg');
    if (avgEl) avgEl.textContent = `${student.overallPercentage}%`;

    const peakEl = document.getElementById('drawerStatPeak');
    if (peakEl) peakEl.textContent = `${student.peakScore}%`;

    const deltaEl = document.getElementById('drawerStatDelta');
    if (deltaEl) {
        const delta = student.trajectoryDelta;
        const isUp = delta >= 0;
        deltaEl.textContent = `${isUp ? '▲ +' : '▼ '}${delta}%`;
        deltaEl.style.color = isUp ? '#10b981' : '#ef4444';
    }

    // Render Trajectory Plot Curve
    const plotEl = document.getElementById('drawerTrajectoryPlot');
    if (plotEl) {
        renderDrawerTrajectoryPlot(plotEl, student.tests);
    }

    // Render Historical Reports List
    const reportsEl = document.getElementById('drawerReportsList');
    if (reportsEl) {
        reportsEl.innerHTML = student.tests.map(t => {
            const marks = resultMarks(t);
            const sc = marks ? marks.score : 0;
            const mm = marks ? marks.max : 0;
            const pct = Math.round(resultPct(t) ?? 0);
            const examTitle = formatExamName(t.sessionName || t.name || 'Exam');
            const dateStr = t.submittedAt || t.createdAt
                ? (new Date(t.submittedAt || t.createdAt)).toLocaleDateString()
                : 'Recent';

            let pillBg = '#fee2e2';
            let pillCol = '#991b1b';
            if (bandOf(pct) === 'average') {
                pillBg = '#fef3c7';
                pillCol = '#92400e';
            } else if (bandOf(pct) === 'strong') {
                pillBg = '#dcfce7';
                pillCol = '#166534';
            }

            return `
                <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 0.95rem 1.1rem; display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; box-shadow: 0 1px 3px rgba(0,0,0,0.02); transition: all 0.2s ease;">
                    <div style="flex: 1; min-width: 0;">
                        <h5 style="margin: 0; font-size: 0.92rem; font-weight: 700; color: #1e293b; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden;" title="${escapeHtml(examTitle)}">
                            ${escapeHtml(examTitle)}
                        </h5>
                        <div style="font-size: 0.74rem; color: #64748b; margin-top: 2px;">
                            ${escapeHtml(dateStr)} · ${escapeHtml(t.subject || 'Syllabus')} · Set ${escapeHtml(t.examSet || 'Standard')}
                        </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 0.75rem;">
                        <span style="background: ${pillBg}; color: ${pillCol}; font-weight: 800; font-size: 0.78rem; padding: 2px 8px; border-radius: 6px;">
                            ${pct}%
                        </span>
                        <div style="font-weight: 800; color: #1e293b; font-size: 0.92rem; min-width: 48px; text-align: right;">
                            ${mm ? `${sc} / ${mm}` : `${pct}%`}
                        </div>
                        ${t.id ? `
                            <button type="button" class="btn-view-report" onclick="window.viewTestResultFromDrawer('${escapeHtml(t.id)}')" style="background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; border-radius: 6px; padding: 4px 8px; font-size: 0.75rem; font-weight: 700; cursor: pointer;">
                                Report
                            </button>
                        ` : ''}
                    </div>
                </div>
            `;
        }).join('');
    }

    // Populate Recurring Critical Gaps & Weak Topics
    const weakSection = document.getElementById('drawerWeakTopicsSection');
    const weakList = document.getElementById('drawerWeakTopicsList');
    const weakCount = document.getElementById('drawerWeakTopicsCount');

    if (weakSection && weakList) {
        const gaps = student.allGaps || [];
        if (weakCount) weakCount.textContent = `${gaps.length} Gaps Detected`;

        if (gaps.length === 0) {
            weakList.innerHTML = `
                <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 0.85rem; color: #166534; font-size: 0.85rem; display: flex; align-items: center; gap: 0.5rem;">
                    <span style="font-size: 1.2rem;">✨</span>
                    <div>
                        <strong>Exceptional Concept Mastery:</strong> This student has scored ${WEAK_BELOW}% or more on every evaluated question.
                    </div>
                </div>
            `;
        } else {
            weakList.innerHTML = gaps.map(g => {
                const accColor = g.accuracy < 40 ? '#ef4444' : '#d97706';
                const accBg = g.accuracy < 40 ? '#fee2e2' : '#fef3c7';
                const sampleMistake = (g.questions && g.questions.find(q => q.feedback)) ? g.questions.find(q => q.feedback).feedback : '';

                return `
                    <div style="background: #ffffff; border: 1.5px solid #fed7aa; border-left: 4px solid #f97316; border-radius: 8px; padding: 0.75rem 0.95rem; box-shadow: 0 1px 3px rgba(0,0,0,0.02);">
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.35rem; flex-wrap: wrap; gap: 0.5rem;">
                            <strong style="color: #9a3412; font-size: 0.88rem; display: flex; align-items: center; gap: 0.35rem;">
                                <span>⚠️</span> ${escapeHtml(g.name)}
                            </strong>
                            <span style="background: ${accBg}; color: ${accColor}; font-weight: 800; font-size: 0.74rem; padding: 2px 7px; border-radius: 6px;">
                                ${g.accuracy}% Mastery (${g.totalEarned}/${g.totalPossible}M)
                            </span>
                        </div>
                        <div style="font-size: 0.78rem; color: #475569; line-height: 1.4; margin-bottom: 0.3rem;">
                            <strong>Frequency:</strong> Marked below board standards in ${g.failCount} question(s) across ${g.testCount} exam session(s).
                        </div>
                        ${sampleMistake ? `
                            <div style="font-size: 0.75rem; color: #7c2d12; background: #fff7ed; border-left: 2px solid #fdba74; padding: 4px 8px; border-radius: 4px; font-style: italic;">
                                "${escapeHtml(sampleMistake.slice(0, 120))}${sampleMistake.length > 120 ? '...' : ''}"
                            </div>
                        ` : ''}
                    </div>
                `;
            }).join('');
        }
    }

    backdrop.style.display = 'flex';
    requestAnimationFrame(() => {
        backdrop.classList.add('active');
    });
}

function renderDrawerTrajectoryPlot(container, tests) {
    if (!container || !tests || tests.length === 0) {
        container.innerHTML = '<div style="margin: auto; color: #64748b; font-style: italic; font-size: 0.85rem;">No test history recorded yet.</div>';
        return;
    }

    container.innerHTML = '';
    const H = 140;
    const colsWrap = document.createElement('div');
    colsWrap.style.cssText = 'display: flex; align-items: flex-end; justify-content: space-around; width: 100%; height: 100%; gap: 12px; position: relative; z-index: 2;';

    tests.forEach((t, i) => {
        const sc = Number(t.score) || 0;
        const mm = Number(t.maxMarks) || 40;
        const pct = mm > 0 ? Math.round((sc / mm) * 100) : 0;
        const col = document.createElement('div');
        col.style.cssText = 'display: flex; flex-direction: column; align-items: center; flex: 1; min-width: 44px;';

        const labelTop = document.createElement('div');
        labelTop.style.cssText = 'font-size: 0.72rem; font-weight: 800; color: #1e293b; margin-bottom: 4px;';
        labelTop.textContent = `${pct}%`;

        const bar = document.createElement('div');
        const barH = Math.max(8, Math.round((pct / 100) * (H - 30)));
        bar.style.cssText = `
            width: 24px;
            height: ${barH}px;
            background: linear-gradient(180deg, #6366f1 0%, #4f46e5 100%);
            border-radius: 6px 6px 0 0;
            box-shadow: 0 4px 10px rgba(79, 70, 229, 0.25);
            transition: height 0.4s cubic-bezier(0.16, 1, 0.3, 1);
        `;

        const labelBottom = document.createElement('div');
        labelBottom.style.cssText = 'font-size: 0.68rem; color: #64748b; margin-top: 6px; text-align: center; max-width: 50px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
        labelBottom.textContent = `T${i + 1}`;
        labelBottom.title = formatExamName(t.sessionName || t.name || `Test ${i + 1}`);

        col.appendChild(labelTop);
        col.appendChild(bar);
        col.appendChild(labelBottom);
        colsWrap.appendChild(col);
    });

    container.appendChild(colsWrap);

    // Draw SVG trendline connecting bar tops
    requestAnimationFrame(() => {
        const plotRect = container.getBoundingClientRect();
        const cols = colsWrap.children;
        const pts = [];

        for (let i = 0; i < cols.length; i++) {
            const bar = cols[i].children[1];
            if (!bar) continue;
            const barRect = bar.getBoundingClientRect();
            const x = (barRect.left + barRect.width / 2) - plotRect.left;
            const y = barRect.top - plotRect.top;
            pts.push({ x: Math.round(x), y: Math.round(y) });
        }

        if (pts.length >= 2) {
            const ns = "http://www.w3.org/2000/svg";
            const svg = document.createElementNS(ns, "svg");
            svg.setAttribute("style", "position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; z-index: 5;");

            const defs = document.createElementNS(ns, "defs");
            defs.innerHTML = `
                <marker id="drawerTrendArrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#4f46e5" />
                </marker>
            `;
            svg.appendChild(defs);

            const polyline = document.createElementNS(ns, "polyline");
            polyline.setAttribute("points", pts.map(p => `${p.x},${p.y}`).join(" "));
            polyline.setAttribute("fill", "none");
            polyline.setAttribute("stroke", "#4f46e5");
            polyline.setAttribute("stroke-width", "2.5");
            polyline.setAttribute("stroke-dasharray", "5 3");
            polyline.setAttribute("stroke-linecap", "round");
            polyline.setAttribute("marker-end", "url(#drawerTrendArrow)");
            svg.appendChild(polyline);

            pts.forEach(p => {
                const circle = document.createElementNS(ns, "circle");
                circle.setAttribute("cx", p.x);
                circle.setAttribute("cy", p.y);
                circle.setAttribute("r", "4.5");
                circle.setAttribute("fill", "#ffffff");
                circle.setAttribute("stroke", "#4f46e5");
                circle.setAttribute("stroke-width", "2.5");
                svg.appendChild(circle);
            });

            container.appendChild(svg);
        }
    });
}

if (typeof window !== 'undefined') {
    window.openStudentProfileDrawer = openStudentProfileDrawer;
    window.viewTestResultFromDrawer = function(resultId) {
        if (!resultId) return;
        viewDetails(resultId);
    };
}

// Filtered results for analytics
let analyticsSessions = [];

async function loadSessionsForAnalyticsFilter() {
    const sessionFilter = document.getElementById('analyticsSessionFilter');
    if (!sessionFilter) return;

    try {
        const q = query(collection(db, 'testSessions'), orderBy('createdAt', 'desc'));
        const querySnapshot = await getDocs(q);
        analyticsSessions = [];
        querySnapshot.forEach(docSnap => {
            analyticsSessions.push({ id: docSnap.id, ...docSnap.data() });
        });
        appState.sessions = analyticsSessions;

        syncAnalyticsSubjectFilter();
        updateAnalyticsSessionDropdown();
        populateMatrixSessionDropdown(analyticsSessions);
    } catch (error) {
        console.error("Error loading sessions for analytics filter:", error);
    }
}

function updateAnalyticsSessionDropdown() {
    const sessionFilter = document.getElementById('analyticsSessionFilter');
    if (!sessionFilter) return;

    const classVal = document.getElementById('analyticsClassFilter')?.value || 'all';
    const subjectVal = document.getElementById('analyticsSubjectFilter')?.value || 'all';

    let filtered = analyticsSessions;
    if (classVal !== 'all') {
        filtered = filtered.filter(s => s.class === classVal);
    }
    if (subjectVal !== 'all') {
        filtered = filtered.filter(s => s.subject === subjectVal);
    }

    let html = '<option value="all">All Test Sessions</option>';
    filtered.forEach(s => {
        const setTag = s.examSet && s.examSet !== 'Standard / All' ? ` [${s.examSet}]` : '';
        html += `<option value="${escapeHtml(s.id)}">${escapeHtml(formatExamName(s.name))}${escapeHtml(setTag)} (${escapeHtml(s.class)} - ${escapeHtml(s.subject)})</option>`;
    });

    sessionFilter.innerHTML = html;

}

function syncAnalyticsSubjectFilter() {
    const subFilter = document.getElementById('analyticsSubjectFilter');
    if (!subFilter) return;

    const classVal = document.getElementById('analyticsClassFilter')?.value || 'all';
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


// ==================== ANALYTICS PAGE ====================
function initAnalyticsCharts() {
    if (typeof Chart === 'undefined') {
        console.warn('Chart.js not loaded, skipping analytics');
        return;
    }
    renderAnalyticsPage({ results: appState.testResults, sessions: analyticsSessions });
}

// ==================== SETUP EXPORT BUTTONS ====================
function setupExportButtons() {
    // Populate session dropdown initially
    updateExportSessionDropdown();

    // Event listener for Class filter change
    document.getElementById('exportClassFilter')?.addEventListener('change', () => {
        updateExportSessionDropdown();
    });

    // Event listener for Export Button click
    document.getElementById('btnExecuteExport')?.addEventListener('click', () => {
        executeFilteredExport();
    });
}

// ==================== UPDATE EXPORT SESSION DROPDOWN ====================
function updateExportSessionDropdown() {
    const sessionFilter = document.getElementById('exportSessionFilter');
    if (!sessionFilter) return;

    const classVal = document.getElementById('exportClassFilter')?.value || 'all';

    // Reuse the analyticsSessions loaded from FireStore during init
    let filtered = analyticsSessions || [];
    if (classVal !== 'all') {
        filtered = filtered.filter(s => s.class === classVal);
    }

    let html = '<option value="all">All Test Sessions</option>';
    filtered.forEach(s => {
        html += `<option value="${escapeHtml(s.id)}">${escapeHtml(formatExamName(s.name))} (${escapeHtml(s.class)} - ${escapeHtml(s.subject)})</option>`;
    });

    sessionFilter.innerHTML = html;
}

// ==================== EXECUTE FILTERED EXPORT ====================
function executeFilteredExport() {
    const batchVal = document.getElementById('exportBatchFilter')?.value || 'all';
    const classVal = document.getElementById('exportClassFilter')?.value || 'all';
    const sessionVal = document.getElementById('exportSessionFilter')?.value || 'all';

    let filtered = [...appState.testResults];

    if (batchVal !== 'all') {
        filtered = filtered.filter(r => {
            const b = r.batch || r.targetGroup || 'Both';
            if (batchVal === 'Nerd Tutors Nalanda') {
                return b === 'Nerd Tutors Nalanda' || b === 'Nalanda';
            }
            return b === batchVal;
        });
    }
    if (classVal !== 'all') {
        filtered = filtered.filter(r => r.class === classVal);
    }
    if (sessionVal !== 'all') {
        filtered = filtered.filter(r => r.sessionId === sessionVal);
    }

    if (filtered.length === 0) {
        alert("No results match the selected filters.");
        return;
    }

    // CSV headers including Test Name, Batch, Class, Subject, Student ID, score metrics
    let csv = 'Test Name,Batch,Class,Subject,Student Name,Student ID,Date,Score,Percentage,Type\n';
    filtered.forEach(result => {
        const testName = `"${(result.testSessionName || result.testName || 'General Evaluation').replace(/"/g, '""')}"`;
        const batch = `"${(result.batch || result.targetGroup || 'Both').replace(/"/g, '""')}"`;
        const cls = result.class || '-';
        const sub = result.subject || '-';
        const studentName = `"${(result.studentName || 'Anonymous').replace(/"/g, '""')}"`;
        const studentId = result.studentId || '-';
        const date = `"${new Date(result.submittedAt).toLocaleString().replace(/"/g, '""')}"`;
        const score = result.totalScore || '0/0';
        const percentage = result.percentage || '0%';
        const type = result.testType || 'text';

        csv += `${testName},${batch},${cls},${sub},${studentName},${studentId},${date},${score},${percentage},${type}\n`;
    });

    const sanitizedClass = classVal.replace(/\s+/g, '_');
    const filename = `filtered_export_${sanitizedClass}_session_${sessionVal}`;
    downloadCSV(csv, filename);
}

// ==================== DOWNLOAD CSV HELPER ====================
function downloadCSV(csv, filename) {
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${filename}_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
}

// ==================== LOADING STATE ====================
function showLoading(show) {
    if (show) {
        elements.loadingState.style.display = 'block';
        elements.dashboardContent.style.display = 'none';
    } else {
        elements.loadingState.style.display = 'none';
        elements.dashboardContent.style.display = 'block';
    }
}

// ==================== REALTIME UPDATES ====================
// Bundle and scan results save `createdAt`; quiz results save `submittedAt`.
// One small listener per field watches only the newest result. The first snapshot of
// each listener is the data already loaded at start, so it is skipped (no double load).
// A new result downloads only the results saved since the last one loaded. Every result
// is downloaded again only after a deletion, or with the Refresh button.
let realtimeTimer = null;
const realtimePending = { fields: new Set(), changed: new Map(), reload: false };

function scheduleRealtimeUpdate() {
    clearTimeout(realtimeTimer);
    realtimeTimer = setTimeout(async () => {
        console.log('📊 Real-time update received');
        const fields = [...realtimePending.fields];
        const fresh = new Map([...realtimePending.changed].map(([id, d]) => [id, toDashboardResult(d)]));
        const reload = realtimePending.reload || fields.some(f => !newestSaved[f]);
        realtimePending.fields.clear();
        realtimePending.changed.clear();
        realtimePending.reload = false;
        try {
            if (reload) { await loadTestResults(); return; }
            for (const field of fields) {
                const snap = await getDocs(query(collection(db, 'testResults'), where(field, '>', newestSaved[field])));
                snap.docs.forEach(d => fresh.set(d.id, toDashboardResult(d)));
            }
            appState.testResults = [...appState.testResults.filter(r => !fresh.has(r.id)), ...fresh.values()];
            showLoadedResults();
        } catch (err) {
            console.warn('Live update failed:', err);
        }
    }, 1500);
}

/** Notes what a listener reported: a new result, a change to the newest one, or a deletion. */
function onNewestResult(field, snap) {
    const change = snap.docChanges().find(c => c.type !== 'removed');
    const savedAt = change?.doc.data()[field];
    if (change?.type === 'modified') {
        realtimePending.changed.set(change.doc.id, change.doc);
    } else if (savedAt?.toMillis && newestSaved[field] && savedAt.toMillis() > newestSaved[field].toMillis()) {
        realtimePending.fields.add(field);
    } else if (!change || !newestSaved[field] || appState.testResults.some(r => r.id === change.doc.id)) {
        realtimePending.reload = true;   // the newest result was deleted, so an older one took its place
    } else {
        realtimePending.changed.set(change.doc.id, change.doc);   // same save time as the newest one loaded
    }
    scheduleRealtimeUpdate();
}

function setupRealtimeUpdates() {
    const resultsRef = collection(db, 'testResults');
    ['createdAt', 'submittedAt'].forEach(field => {
        let first = true;
        onSnapshot(query(resultsRef, orderBy(field, 'desc'), limit(1)), (snap) => {
            if (first) { first = false; return; }
            onNewestResult(field, snap);
        }, (err) => console.warn(`Live updates (${field}) stopped:`, err));
    });
}

// ==================== EVENT LISTENERS ====================
function setupEventListeners() {
    // Hamburger menu toggle for both desktop (collapsible) and mobile
    const toggleSidebar = () => {
        if (window.innerWidth <= 1024) {
            elements.sidebar.classList.toggle('active');
            elements.mobileMenuOverlay.classList.toggle('active');
            elements.menuIcon.textContent = elements.sidebar.classList.contains('active') ? '✕' : '☰';
        } else {
            const isCollapsed = document.body.classList.toggle('sidebar-collapsed');
            try {
                localStorage.setItem('nt_sidebar_collapsed', isCollapsed ? 'true' : 'false');
            } catch (_) { }
        }
    };

    elements.mobileMenuBtn.addEventListener('click', toggleSidebar);

    // Restore saved sidebar preference for desktop
    try {
        if (localStorage.getItem('nt_sidebar_collapsed') === 'true' && window.innerWidth > 1024) {
            document.body.classList.add('sidebar-collapsed');
        }
    } catch (_) { }

    // Close menu when clicking on overlay
    elements.mobileMenuOverlay.addEventListener('click', () => {
        elements.sidebar.classList.remove('active');
        elements.mobileMenuOverlay.classList.remove('active');
        elements.menuIcon.textContent = '☰';
    });

    // Refresh button
    elements.refreshBtn.addEventListener('click', () => {
        loadTestResults();
    });

    // Export button
    elements.exportBtn.addEventListener('click', exportAllResults);

    // Filters
    if (elements.searchInput) {
        elements.searchInput.addEventListener('input', applyFilters);
    }
    if (elements.batchFilter) {
        elements.batchFilter.addEventListener('change', applyFilters);
    }
    if (elements.scoreFilter) {
        elements.scoreFilter.addEventListener('change', applyFilters);
    }
    if (elements.dateFilter) {
        elements.dateFilter.addEventListener('change', applyFilters);
    }
    if (elements.testTypeFilter) {
        elements.testTypeFilter.addEventListener('change', applyFilters);
    }

    // Student page filters
    if (elements.studentSearchInput) {
        elements.studentSearchInput.addEventListener('input', renderStudentsPage);
    }
    if (elements.studentClassFilter) {
        elements.studentClassFilter.addEventListener('change', () => {
            syncStudentSubjectFilter();
            renderStudentsPage();
        });
    }
    if (elements.studentSubjectFilter) {
        elements.studentSubjectFilter.addEventListener('change', renderStudentsPage);
    }
    if (elements.studentGroupFilter) {
        elements.studentGroupFilter.addEventListener('change', renderStudentsPage);
    }
    if (elements.studentSortFilter) {
        elements.studentSortFilter.addEventListener('change', renderStudentsPage);
    }

    // Quick tier pill click handlers
    const tierPills = document.querySelectorAll('.tier-pill');
    tierPills.forEach(pill => {
        pill.addEventListener('click', () => {
            tierPills.forEach(p => p.classList.remove('active'));
            pill.classList.add('active');
            appState.studentTierFilter = pill.dataset.filterTier || 'all';
            renderStudentsPage();
        });
    });

    // Student Profile Drawer close events
    const closeStudentDrawerBtn = document.getElementById('btnCloseStudentDrawer');
    const studentDrawerBackdrop = document.getElementById('studentProfileDrawerBackdrop');
    if (closeStudentDrawerBtn && studentDrawerBackdrop) {
        const hideStudentDrawer = () => {
            studentDrawerBackdrop.classList.remove('active');
            setTimeout(() => { studentDrawerBackdrop.style.display = 'none'; }, 250);
        };
        closeStudentDrawerBtn.addEventListener('click', hideStudentDrawer);
        studentDrawerBackdrop.addEventListener('click', (e) => {
            if (e.target === studentDrawerBackdrop) hideStudentDrawer();
        });
    }

    // Escape key closes student profile drawer
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && studentDrawerBackdrop?.classList.contains('active')) {
            studentDrawerBackdrop.classList.remove('active');
            setTimeout(() => { studentDrawerBackdrop.style.display = 'none'; }, 250);
        }
    });

    // Analytics Filters
    if (elements.analyticsClassFilter) {
        elements.analyticsClassFilter.addEventListener('change', () => {
            syncAnalyticsSubjectFilter();
            updateAnalyticsSessionDropdown();
            initAnalyticsCharts();
        });
    }
    if (elements.analyticsSubjectFilter) {
        elements.analyticsSubjectFilter.addEventListener('change', () => {
            updateAnalyticsSessionDropdown();
            initAnalyticsCharts();
        });
    }
    if (elements.analyticsSessionFilter) {
        elements.analyticsSessionFilter.addEventListener('change', initAnalyticsCharts);
    }
    document.getElementById('analyticsBatchFilter')?.addEventListener('change', initAnalyticsCharts);

    // Modal close button
    elements.closeModal.addEventListener('click', () => {
        elements.detailModal.classList.remove('active');
    });

    // Click outside modal to close
    elements.detailModal.addEventListener('click', (e) => {
        if (e.target === elements.detailModal) {
            elements.detailModal.classList.remove('active');
        }
    });

    // ESC key to close modal
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && elements.detailModal.classList.contains('active')) {
            elements.detailModal.classList.remove('active');
        }
    });

    // View all button
    elements.viewAllBtn.addEventListener('click', () => {
        appState.filteredResults = [...appState.testResults];
        renderFullTable();
    });

    // Sort table headers
    document.querySelectorAll('.sortable').forEach(header => {
        header.addEventListener('click', () => {
            const field = header.dataset.sort;
            sortTable(field);
        });
    });

    // Navigation items
    document.querySelectorAll('.nav-item').forEach(item => {
        item.addEventListener('click', (e) => {
            const href = item.getAttribute('href');

            if (href === 'index.html') {
                // Allow normal navigation for home
                return;
            }

            e.preventDefault();

            // Handle navigation
            switch (href) {
                case '#dashboard':
                    showPage('dashboard');
                    break;
                case '#students':
                    showPage('students');
                    renderStudentsPage();
                    break;
                case '#results':
                    showPage('results');
                    renderFullTable();
                    break;
                case '#analytics':
                    showPage('analytics');
                    initAnalyticsCharts();
                    break;
                case '#matrix':
                    showPage('matrix');
                    renderQuestionMatrix(appState.testResults);
                    break;
                case '#export':
                    showPage('export');
                    break;
                case '#insights':
                    showPage('insights');
                    renderInsightsPage();
                    break;
                case '#weakness':
                    showPage('weakness');
                    renderWeaknessPage();
                    break;
            }

            // Update active state
            document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
            item.classList.add('active');

            // Close mobile menu
            elements.sidebar.classList.remove('active');
            elements.mobileMenuOverlay.classList.remove('active');
            elements.menuIcon.textContent = '☰';

            window.scrollTo(0, 0);
        });
    });

    // Export buttons
    setupExportButtons();

    // View all button - go to results page
    if (elements.viewAllBtn) {
        elements.viewAllBtn.addEventListener('click', () => {
            showPage('results');
            renderFullTable();
            document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
            document.querySelector('.nav-item[href="#results"]').classList.add('active');
        });
    }

    // Go to Matrix button from Analytics
    const btnGoToMatrix = document.getElementById('btnGoToMatrix');
    if (btnGoToMatrix) {
        btnGoToMatrix.addEventListener('click', () => {
            showPage('matrix');
            renderQuestionMatrix(appState.testResults);
            document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
            document.querySelector('.nav-item[href="#matrix"]')?.classList.add('active');
        });
    }
}

// ==================== MAKE FUNCTIONS GLOBAL ====================
window.viewDetails = viewDetails;
window.exportResult = exportResult;

// ==================== INITIALIZATION (SINGLE DECLARATION) ====================
async function init() {
    console.log('🚀 Initializing Dashboard...');

    showLoading(true);

    try {
        // Setup authentication
        await setupAuth();

        // Initialize charts FIRST
        initCharts();

        // Load sessions list FIRST so topicMap and sessions are ready in memory
        await loadSessionsForAnalyticsFilter();

        // Load test results and render students
        await loadTestResults();

        // Initialize Question Performance Matrix
        initQuestionMatrix(appState, analyticsSessions, db, { updateDoc, doc });

        // Initialize Student Multi-Exam Progress Chart with real data
        initStudentProgressChart(appState.latestResults || appState.testResults);

        // Setup event listeners
        setupEventListeners();

        // Setup real-time updates
        setupRealtimeUpdates();

        // Update charts after data is loaded
        if (appState.testResults.length > 0) {
            updateCharts();
        }

        showLoading(false);
        console.log('✅ Dashboard initialized successfully');

    } catch (error) {
        console.error('❌ Initialization error:', error);
        showLoading(false);
        alert('Failed to load dashboard. Please refresh.');
    }
}

// ==================== START APP ====================
init();
if (typeof window !== 'undefined') {
    window.renderStudentsPage = renderStudentsPage;
}
