// ============================================
// ADMIN UTILS
// Toast notifications, tab switching, HTML escaping,
// and the shared confirmation modal.
// ============================================

import { loadTestSessionsForDropdown, loadTestSessionsForManagement } from './session-manager.js?v=283';

const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// Robust regex-based HTML escaping
export function escapeHtml(str) {
    if (!str && str !== 0) return '';
    return String(str).replace(/[&<>"']/g, c => HTML_ESCAPE_MAP[c]);
}

if (typeof window !== 'undefined') {
    window.escapeHtml = escapeHtml;
}

// Switch tabs
export function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tabName);
    });

    document.querySelectorAll('.tab-panel').forEach(panel => {
        panel.classList.toggle('active', panel.id === tabName + 'Tab');
    });

    if (tabName === 'view-results') {
        loadTestSessionsForDropdown();
    } else if (tabName === 'create-session') {
        loadTestSessionsForManagement();
    } else if (tabName === 'students') {
        // Loaded only when the tab is opened, so a problem there never affects the other tabs
        import('./student-list-manager.js?v=3').then(m => m.openStudentList())
            .catch(err => showToast('The student list could not open: ' + err.message, 'error'));
    } else if (tabName === 'backup') {
        import('./backup-manager.js?v=3').then(m => m.openBackup())
            .catch(err => showToast('The backup page could not open: ' + err.message, 'error'));
    } else if (tabName === 'bundle-eval' && window.reloadBundleSessions) {
        window.reloadBundleSessions();
    } else if (tabName === 'gate-keys' && window.reloadGateCredentials) {
        window.reloadGateCredentials();
    }
}

// Show Toast
export function showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    if (!toast) return;

    toast.textContent = message;
    toast.className = `toast ${type} show`;

    setTimeout(() => {
        toast.classList.remove('show');
    }, 3000);
}

// Confirmation Modal
let confirmCallback = null;

export function setupConfirmModal() {
    document.getElementById('confirmCancel')?.addEventListener('click', closeConfirmModal);
    document.getElementById('confirmOk')?.addEventListener('click', () => {
        if (confirmCallback) confirmCallback();
        closeConfirmModal();
    });
    document.getElementById('confirmModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'confirmModal') closeConfirmModal();
    });
}

export function showConfirmModal(icon, title, message, type, callback) {
    document.getElementById('confirmIcon').textContent = icon;
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;

    const okBtn = document.getElementById('confirmOk');
    okBtn.className = `btn-confirm ${type}`;
    okBtn.textContent = type === 'danger' ? 'Delete' : 'Confirm';

    confirmCallback = callback;
    document.getElementById('confirmModal').classList.add('show');
}

export function closeConfirmModal() {
    document.getElementById('confirmModal').classList.remove('show');
    confirmCallback = null;
}

// Sync class and subject options (CBSE Standard: Class 10th has Social Science and Mathematics; Class 12th has Economics, Business Studies, Accountancy)
export function syncClassSubjects(classElement, subjectElement, targetSubject = null) {
    if (!classElement || !subjectElement) return;
    const cls = classElement.value;
    const subjects = cls === 'Class 10th'
        ? ['Social Science', 'Mathematics']
        : ['Economics', 'Business Studies', 'Accountancy'];

    const current = targetSubject || subjectElement.value;
    subjectElement.innerHTML = subjects.map(s => `<option value="${s}">${s}</option>`).join('');
    subjectElement.value = subjects.includes(current) ? current : subjects[0];
}

