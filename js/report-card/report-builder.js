// ==========================================================================
// NERD TUTORS — SHARED EVALUATION REPORT CARD BUILDER (R14 point-wise format)
// --------------------------------------------------------------------------
// Single source of truth for the student report card, the teacher report card
// and the class (batch) summary. Used by the admin portal (session-manager.js)
// and by the student pages (results.html, settings.html).
//
// This module ONLY reads evaluation results that were already marked. It never
// changes a score: validation problems are reported as warnings in the teacher
// version, nothing is "corrected".
//
// Pure functions, no Firebase / DOM dependencies, so it can be unit-tested in Node.
// ==========================================================================

import { parsePaperParts, shareOut } from './paper-parts.js?v=1';
import { syllabusChapters, matchSyllabusChapter } from '../syllabus.js?v=1';
import { pointMarksLost } from '../analysis-rules.js?v=1';

// ---------- small helpers ----------
export function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const toNum = (v, d = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
};

// 2 -> "2", 2.5 -> "2.5", 0.30000000004 -> "0.3"
export function fmtMarks(n) {
    const v = Math.round(toNum(n) * 100) / 100;
    return String(v);
}

const near = (a, b) => Math.abs(toNum(a) - toNum(b)) < 0.011;
const isHalfStep = (v) => near(toNum(v) * 2, Math.round(toNum(v) * 2));

function stripQuotes(s) {
    let t = String(s == null ? '' : s).trim();
    while (t.length >= 2 && /^["“”'‘’]/.test(t) && /["“”'‘’]$/.test(t)) t = t.slice(1, -1).trim();
    return t;
}

function stripMarkdown(s) {
    return String(s || '')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/__(.+?)__/g, '$1')
        .replace(/^#{1,6}\s*/gm, '')
        .replace(/[*_]{2,}/g, '')
        .trim();
}

// ---------- maths text for display ----------
const SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '−': '⁻', 'n': 'ⁿ', '(': '⁽', ')': '⁾' };
const SUB = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', 'n': 'ₙ' };
const LATEX_SYMBOLS = {
    times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', neq: '≠', ne: '≠', leq: '≤', le: '≤', geq: '≥', ge: '≥',
    approx: '≈', sim: '~', cong: '≅', equiv: '≡', pi: 'π', theta: 'θ', alpha: 'α', beta: 'β', gamma: 'γ', phi: 'φ',
    Delta: 'Δ', delta: 'δ', angle: '∠', triangle: '△', therefore: '∴', because: '∵', Rightarrow: '⇒', implies: '⇒',
    rightarrow: '→', to: '→', Leftrightarrow: '⇔', iff: '⇔', infty: '∞', circ: '°', degree: '°', parallel: '∥', perp: '⊥',
    sum: 'Σ', sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', cosec: 'cosec', csc: 'cosec', log: 'log',
    quad: ' ', qquad: ' ', left: '', right: ''
};
const mapChars = (s, table) => [...s].every(c => table[c]) ? [...s].map(c => table[c]).join('') : null;

/**
 * Turns LaTeX or caret notation that slipped into model output into plain Unicode for the report:
 *   "\frac{3 \pm \sqrt{13}}{2}" -> "(3 ± √13)/2",  "x^2" -> "x²",  "a_{11}" -> "a₁₁".
 * Text without any of these markers is returned unchanged.
 */
export function prettyMath(input) {
    let s = String(input == null ? '' : input);
    if (!/[\\$^_\f\t\b]/.test(s)) return s;
    // JSON turned "\frac" into a form-feed + "rac", "\times" into a tab + "imes", "\beta" into a backspace + "eta"
    s = s.replace(/\f(?=rac\b)/g, '\\f')
        .replace(/\t(?=(?:imes|heta|an|ext|riangle|herefore|o)\b)/g, '\\t')
        .replace(/\x08(?=(?:eta|ecause|ar)\b)/g, '\\b')
        .replace(/[\f\b]/g, '');
    s = s.replace(/\$+/g, '');
    s = s.replace(/\\(?:text|mathrm|mathbf|operatorname)\s*\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\[,;:! ]/g, ' ');
    const wrap = (x) => (/^[\w.√²³⁰-⁹π]+$/.test(x.trim()) ? x.trim() : `(${x.trim()})`);
    for (let i = 0; i < 5 && /\\[dt]?frac|\\sqrt/.test(s); i++) {
        s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, a) => `√${wrap(a)}`)
            .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => `${wrap(a)}/${wrap(b)}`);
    }
    s = s.replace(/\\sqrt\s*(\w)/g, '√$1');
    s = s.replace(/\^\s*\\circ/g, '°');
    s = s.replace(/\\([A-Za-z]+)/g, (m, name) => (name in LATEX_SYMBOLS ? LATEX_SYMBOLS[name] : name));
    s = s.replace(/\\([{}()[\]])/g, '$1');
    s = s.replace(/\^\s*\{([^{}]*)\}/g, (m, a) => mapChars(a.replace(/\s+/g, ''), SUP) ?? `^(${a})`)
        .replace(/\^\s*([0-9n+\-−]+)/g, (m, a) => mapChars(a, SUP) ?? m)
        .replace(/([A-Za-z])_\s*\{([0-9n]+)\}/g, (m, v, a) => v + mapChars(a, SUB))
        .replace(/([A-Za-z])_([0-9n])(?![A-Za-z0-9])/g, (m, v, a) => v + SUB[a]);
    return s.replace(/[ \t]{2,}/g, ' ').trim();
}

const escM = (s) => esc(prettyMath(s));

/**
 * Canonical question label so "Question 3", "Q.3", "q3" and "Q 3" all match.
 * Sub-parts become "Q3(a)", "Q5(ii)".
 */
export function normQ(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^\d+/.test(s)) s = 'Q' + s;
    s = s.replace(/^(?:question|ques|qn|q)\s*\.?\s*/i, 'Q');
    const m = s.match(/^Q(\d+)\s*(.*)$/i);
    if (!m) return s.toUpperCase().replace(/\s+/g, '');
    let rest = m[2].replace(/\s+/g, '').toLowerCase();
    // "a", ".a", "-a", "(a)" -> "(a)"; "a(i)" -> "(a)(i)"
    rest = rest.replace(/^[.\-:]+/, '');
    const parts = [];
    const re = /\(?([ivx]+|[a-z])\)?/g;
    let mm;
    while ((mm = re.exec(rest)) !== null) {
        if (!mm[0]) { re.lastIndex++; continue; }
        parts.push(`(${mm[1]})`);
    }
    return `Q${parseInt(m[1], 10)}${parts.join('')}`;
}

export function naturalQSort(a, b) {
    const pa = String(a).match(/\d+/);
    const pb = String(b).match(/\d+/);
    const na = pa ? parseInt(pa[0], 10) : 0;
    const nb = pb ? parseInt(pb[0], 10) : 0;
    if (na !== nb) return na - nb;
    return String(a).localeCompare(String(b));
}

// ---------- point status ----------
const STATUS = {
    full: { icon: '✓', label: 'Full', cls: 'full' },
    half: { icon: '½', label: 'Half', cls: 'half' },
    missing: { icon: '✗', label: 'Missing', cls: 'missing' }
};

function normStatus(status, marks, pointMax = 1) {
    const s = String(status || '').toLowerCase();
    if (/half|½|partial/.test(s)) return 'half';
    if (/miss|absent|not\s*(?:found|present|written|attempted)|none|wrong|incorrect|✗|^x$/.test(s)) return 'missing';
    if (/full|✓|correct|present|yes/.test(s)) return 'full';
    if (marks === undefined || marks === null || marks === '') return 'missing';
    const m = toNum(marks);
    if (m <= 0) return 'missing';
    if (m >= pointMax) return 'full';
    return 'half';
}

function defaultMarksFor(status) {
    return status === 'full' ? 1 : status === 'half' ? 0.5 : 0;
}

function normPoint(p, idx) {
    if (!p || typeof p !== 'object') return null;
    const rawId = String(p.id || p.point || p.pointId || p.code || `P${idx + 1}`).trim();
    const idNum = rawId.match(/\d+/);
    const id = idNum ? `P${parseInt(idNum[0], 10)}` : rawId.toUpperCase();
    const hasMarks = p.marks !== undefined && p.marks !== null && p.marks !== '';
    const pointMax = toNum(p.max !== undefined ? p.max : p.maxMarks, 0);
    const status = normStatus(p.status || p.result || p.verdict, hasMarks ? p.marks : undefined, pointMax || 1);
    return {
        id,
        max: pointMax > 0 ? pointMax : null,
        name: stripMarkdown(p.name || p.title || p.point_name || p.label || p.description || ''),
        status,
        marks: hasMarks ? toNum(p.marks) : defaultMarksFor(status),
        marksGiven: hasMarks,
        quote: stripQuotes(p.quote || p.studentQuote || p.studentWords || p.evidence || ''),
        reason: stripMarkdown(p.reason || p.why || p.note || '')
    };
}

// ---------- R14 plain-text fallback parser ----------
/**
 * Parses R14-style text such as:
 *   Q6 (2 marks)
 *   P1 – Exchange of food crops – Full – "potatoes came from America"
 *   P2: Spread of maize | Half | "maize spread" | only named, not explained
 *   EXTRA POINTS: Q4 – "traders also carried ideas" – 0.5
 *   TOTAL: 31.5
 * Returns { byQ: Map(qNum -> points[]), extraPoints: [], total: number|null }
 */
export function parseR14Text(text) {
    const out = { byQ: new Map(), extraPoints: [], total: null };
    if (!text || typeof text !== 'string') return out;
    // If this is JSON we have nothing to parse here (structured fields are used instead)
    const lines = text.split(/\r?\n/);
    let curQ = null;
    let inExtra = false;
    const qHead = /^[\s#*>\-•]*(?:Q|Question)\s*\.?\s*(\d+\s*(?:\(?[a-z]{1,4}\)?)*)\b/i;
    const pLine = /^[\s#*>\-•]*\(?P\s*(\d+)\)?\s*[:.)\-–—|]?\s*(.*)$/i;
    const statusRe = /\b(full|half|missing)\b|[✓½✗]/i;
    const quoteRe = /["“]([^"”]*)["”]/;

    lines.forEach(raw => {
        const line = stripMarkdown(raw).trim();
        if (!line) return;

        const totalM = line.match(/^(?:grand\s*)?total\s*(?:marks|score)?\s*[:=\-–]\s*(\d+(?:\.\d+)?)/i);
        if (totalM) { out.total = toNum(totalM[1]); inExtra = false; return; }

        if (/^extra\s*points?/i.test(line)) {
            inExtra = true;
            const rest = line.replace(/^extra\s*points?\s*[:\-–]?\s*/i, '').trim();
            if (!rest || /^none\.?$/i.test(rest)) return;
            parseExtraLine(rest);
            return;
        }
        if (inExtra) {
            if (/^none\.?$/i.test(line)) return;
            if (qHead.test(line) || /\b0?\.5\b/.test(line)) { parseExtraLine(line); return; }
            inExtra = false;
        }

        const pm = line.match(pLine);
        if (pm && curQ && statusRe.test(pm[2] || '')) {
            const body = pm[2] || '';
            const sm = body.match(statusRe);
            const tok = sm[0];
            const status = /half|½/i.test(tok) ? 'half' : /miss|✗/i.test(tok) ? 'missing' : 'full';
            const before = body.slice(0, sm.index).replace(/[\s:|\-–—,(]+$/, '').trim();
            const after = body.slice(sm.index + tok.length);
            const qm = after.match(quoteRe) || body.match(quoteRe);
            let reason = '';
            if (qm) {
                reason = after.slice(after.indexOf(qm[0]) + qm[0].length);
            } else {
                reason = after;
            }
            reason = reason.replace(/^[\s:|\-–—,).]+/, '').replace(/^reason\s*[:\-–]\s*/i, '').replace(/\(?\b\d+(?:\.\d+)?\s*(?:marks?|m)\)?\s*$/i, '').trim();
            const marksM = after.match(/\(?\b(1|0\.5|0|½)\s*(?:marks?|m)?\)?/);
            const p = {
                id: `P${parseInt(pm[1], 10)}`,
                name: before.replace(/^[(\[]|[)\]]$/g, ''),
                status,
                marks: marksM && !qm?.[0]?.includes(marksM[0]) ? (marksM[1] === '½' ? 0.5 : toNum(marksM[1])) : defaultMarksFor(status),
                marksGiven: false,
                quote: qm ? qm[1].trim() : '',
                reason: status === 'full' ? '' : reason
            };
            if (!out.byQ.has(curQ)) out.byQ.set(curQ, []);
            out.byQ.get(curQ).push(p);
            return;
        }

        const qm = line.match(qHead);
        if (qm) curQ = normQ('Q' + qm[1]);
    });

    function parseExtraLine(line) {
        const qm = line.match(/(?:Q|Question)\s*\.?\s*(\d+\s*(?:\(?[a-z]{1,4}\)?)*)/i);
        const quote = line.match(quoteRe);
        const marksM = line.match(/(\d+(?:\.\d+)?|½)\s*(?:marks?|m)?\s*\)?\s*$/i) || line.match(/\b(0\.5|½|1)\b/);
        out.extraPoints.push({
            questionNumber: qm ? normQ('Q' + qm[1]) : '',
            quote: quote ? quote[1].trim() : stripQuotes(line.replace(/(?:Q|Question)\s*\.?\s*\d+\S*/i, '').replace(/[-–—:|]?\s*(\d+(?:\.\d+)?|½)\s*(?:marks?|m)?\s*$/i, '').replace(/^[\s:\-–—|]+/, '')),
            marks: marksM ? (marksM[1] === '½' ? 0.5 : toNum(marksM[1])) : 0.5
        });
    }

    return out;
}

// ---------- marking-scheme helpers ----------
const SCHEME_NOISE = [
    /MARKS\s*CHECK/i,
    /END\s*OF\s*(?:THE\s*)?MARKING\s*SCHEME/i,
    /^\s*Topic\s*[:\-–]/i,
    /\bx\s*\d+(?:\.\d+)?\s*marks?\s*=\s*\d+/i,
    /=\s*\d+(?:\.\d+)?\s*marks?\s*$/i,
    /^\s*(?:Note|Rule|R\d+|Instruction|Examiner|Marking\s*(?:rule|note|instruction)s?|Keywords?|Key\s*words?)\b/i,
    /^\s*(?:Award|Deduct|Do\s+not|Don'?t|Give|Allot|Accept\s+any|Any\s+\w+\s+points?)\b/i,
    /^\s*(?:Chapter|NCERT)\b/i,
    /^\s*(?:\(|\[)?\s*\d+(?:\.\d+)?\s*marks?\s*(?:\)|\])?\s*$/i,
    /^[=\-_*#~]{3,}$/,
    /^\s*Marks?\s*(?:split|distribution|break\s*-?\s*up)\b/i,                 // "Marks split: 3 points × 1 mark"
    /^\s*(?:Main|OR)\s+question\s*:?\s*$/i,                                     // "Main question:" / "OR question:"
    /^[–—-]\s.*\(\s*Ch(?:apter)?\.?\s*\d+\b[^)]*\)\s*$/i                        // "– How MNCs interlink production (Ch 4 …)"
];

const isNoiseLine = (l) => SCHEME_NOISE.some(re => re.test(l));

/** Removes keyword brackets, mark tags and markdown from one model-answer line. */
export function cleanSchemeLine(line) {
    let t = stripMarkdown(line);
    // [keywords: ...], [1 mark], [½], [NCERT p. 54] — but keep maths brackets such as "n/2 [2a + (n − 1)d]"
    t = t.replace(/\[(?:[^\]]*\b(?:marks?|keywords?|key\s*words?|ncert|page|pg|ch(?:apter)?|award|accept|deduct|note|any)\b[^\]]*|\s*(?:\d*½|\d+(?:\.\d+)?)\s*)\]/gi, '');
    t = t.replace(/\{[^}]*\}/g, '');
    t = t.replace(/\(\s*(?:\d+(?:\.\d+)?|½)\s*(?:marks?|m)\s*\)/gi, '');    // (1 mark)
    t = t.replace(/[-–—:|]\s*(?:\d+(?:\.\d+)?|½)\s*marks?\s*$/i, '');      // – 1 mark
    t = t.replace(/\s+x\s*\d+(?:\.\d+)?\s*marks?.*$/i, '');
    t = t.replace(/\(?\s*\bKeywords?\s*[:\-–].*$/i, '');
    // Bare mark tags at the end of a line, as in maths schemes: "(½)", "(1)", "(½ + ½)", "(1½ + ½)", "(3×½)"
    t = t.replace(/\s+\(\s*(?:\d*½|\d+(?:\.\d+)?)(?:\s*[+×x*]\s*(?:\d*½|\d+(?:\.\d+)?))*\s*\)\s*$/i, '');
    t = t.replace(/\s*\(\s*$/, '');
    t = t.replace(/^[\s\-*•·>]+/, '');
    t = t.replace(/\s{2,}/g, ' ').replace(/[\s,;:\-–—|]+$/, '').trim();
    return t;
}

// Board schemes add a version of some questions "for Visually Impaired candidates only, in lieu of Q…".
// Its answer is not the key for the regular question. "VI" is matched in capitals only, so the
// roman sub-part "(vi)" is never mistaken for it.
const VI_WORDS_RE = /visually[\s-]*(?:impaired|challenged|handicapped)/i;
const VI_ABBR_RE = /\bV\.?I\.?\s+(?:[Cc]andidates?|[Ss]tudents?|[Vv]ersion|[Qq]uestions?)\b|\b[Ff]or\s+V\.?I\.?(?![A-Za-z])/;
export const isVisuallyImpairedLine = (l) => VI_WORDS_RE.test(String(l || '')) || VI_ABBR_RE.test(String(l || ''));
// "Ans: (b) 12 [For VI candidates: (c) 5]" -> "Ans: (b) 12". Brackets may hold one level of "( )".
const VI_INLINE = '(?:[Vv]isually[\\s-]*(?:[Ii]mpaired|[Cc]hallenged)|\\bV\\.?I\\.?\\s+[Cc]andidates?|\\b[Ff]or\\s+V\\.?I\\.?(?![A-Za-z]))';
const VI_INLINE_RES = [
    new RegExp(`\\s*\\[(?:[^\\[\\]])*?${VI_INLINE}[^\\[\\]]*\\]`, 'g'),
    new RegExp(`\\s*\\{(?:[^{}])*?${VI_INLINE}[^{}]*\\}`, 'g'),
    new RegExp(`\\s*\\((?:[^()]|\\([^()]*\\))*?${VI_INLINE}(?:[^()]|\\([^()]*\\))*\\)`, 'g')
];
const stripInlineVi = (l) => VI_INLINE_RES.reduce((t, re) => t.replace(re, ''), String(l || ''));

/**
 * Cuts out one question's block from the marking scheme (Q-heading based).
 * The visually impaired (VI) version of the question is left out: from its first marker line
 * to the end of the block.
 */
export function getSchemeBlock(schemeText, qNum) {
    return findSchemeBlock(schemeText, qNum).text;
}

/**
 * getSchemeBlock plus what it could not settle:
 *   text:  the question's (or sub-part's) block
 *   lines: the lines to search for alternatives
 *   alt:   for "Q25(b)" when no "(b)" marker was found in the scheme: 1 (0 = first alternative), otherwise -1
 */
function findSchemeBlock(schemeText, qNum) {
    const none = { text: '', lines: [], alt: -1 };
    if (!schemeText || typeof schemeText !== 'string') return none;
    const digits = String(qNum || '').match(/\d+/);
    if (!digits) return none;
    const target = parseInt(digits[0], 10);
    const lines = schemeText.split(/\r?\n/);
    const qHead = /^[#*\s>\-•\[(]*(?:Q|Question|Ans(?:wer)?)\s*\.?\s*(\d+)(?!\d)/i;
    const stopHead = /^[#*\s>\-]*(?:SECTION\s+[A-Z0-9]\b|MARKS\s*SUMMARY|MARKS\s*CHECK|GRAND\s*TOTAL|TOTAL\s*MARKS|END\s*OF\s*(?:THE\s*)?MARKING|QUESTION[\s\-–]*(?:TO|WISE)?[\s\-–]*TOPIC)/i;
    for (let i = 0; i < lines.length; i++) {
        const rawHead = lines[i].trim();
        const m = rawHead.match(qHead);
        if (!m || parseInt(m[1], 10) !== target) continue;
        const head = stripInlineVi(rawHead);
        // A heading that is itself the VI version ("Q9 (For VI candidates in lieu of Q9)"): look for the regular one
        if (isVisuallyImpairedLine(head)) continue;
        const block = [head];
        for (let j = i + 1; j < lines.length; j++) {
            const nl = lines[j].trim();
            const nm = nl.match(qHead);
            // Sub-question headings of the same question ("Q18.1 [1]", "Q18(a)") stay inside the block
            if ((nm && parseInt(nm[1], 10) !== target) || stopHead.test(nl)) break;
            const clean = stripInlineVi(nl);
            if (isVisuallyImpairedLine(clean)) break; // the rest of the block is the VI version
            block.push(clean);
        }
        return narrowToSubPart(block, qNum);
    }
    return none;
}

const ROMANS = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii'];
const partIndex = (part) => (/^[ivx]+$/.test(part) ? ROMANS.indexOf(part) : part.charCodeAt(0) - 97);

/**
 * Reads the sub-part marker at the start of a scheme line, as { part, rest }, or null.
 * strict: "(b)", "b)", "Q25(B)", "25 (b)", "OR (b)"
 * loose:  also "B. …", "Q25 B", "Option B:", "Part B", which could be ordinary text
 */
function readPartMarker(line, num, roman, loose) {
    const id = roman ? '[ivx]+' : '[a-h]';
    const lead = '^[\\s>#*•\\-–—\\[]*(?:\\(?OR\\)?[\\s:\\-–—]+)?';
    const q = `(?:(?:Q|Question|Ans(?:wer)?)?\\s*\\.?\\s*${num}\\s*[.:)]?\\s*)`;
    const strict = new RegExp(`${lead}${q}?(?:\\(\\s*(${id})\\s*\\)|(${id})\\s*\\))`, 'i');
    let m = String(line).match(strict);
    if (!m && loose) {
        const end = '(?=\\s*(?:[.:)\\]\\-–—\\[(*]|$))';
        m = String(line).match(new RegExp(`${lead}(?:${q}|(?:Option|Part|Alternative|Choice)\\s*[:.\\-]?\\s*)\\(?(${id})\\)?${end}`, 'i'))
            || String(line).match(new RegExp(`${lead}(${id.replace('a-h', 'A-H')})[.:](?=\\s|\\*|$)`));
    }
    return m ? { part: (m[1] || m[2]).toLowerCase(), rest: String(line).slice(m[0].length).trim() } : null;
}

/**
 * For a sub-part label such as "Q8(ii)" or "Q8(iii)(a)", keeps only the lines of that sub-part
 * (from a line starting "(ii)" up to the next sub-part marker at the same level).
 * If the question block has no sub-part markers, the whole block is kept.
 */
function narrowToSubPart(blockLines, qNum) {
    const parts = (normQ(qNum).match(/\(([a-z]+)\)/g) || []).map(p => p.slice(1, -1));
    const whole = blockLines.join('\n');
    if (!parts.length) return { text: whole, lines: blockLines, alt: -1 };
    const num = parseInt(String(qNum).match(/\d+/)[0], 10);
    const headLine = blockLines[0];
    const qPrefix = /^[#*\s>\-•\[(]*(?:Q|Question|Ans(?:wer)?)\s*\.?\s*\d+\s*[.:)]?\s*/i;
    let current = [headLine.replace(qPrefix, ''), ...blockLines.slice(1)];
    let narrowed = false;
    let alt = -1;
    for (const part of parts) {
        const roman = /^[ivx]+$/.test(part);
        const collect = (loose) => {
            const marks = current.map(l => readPartMarker(l, num, roman, loose));
            const seen = new Set(marks.filter(Boolean).map(m => m.part));
            const out = [];
            let collecting = false;
            current.forEach((l, i) => {
                if (marks[i]) collecting = marks[i].part === part;
                else if (isOrLine(l)) { collecting = false; return; }
                if (collecting) out.push(marks[i] ? marks[i].rest : l);
            });
            return { seen, out };
        };
        let found = collect(false);
        if (!found.out.length) {
            // "Option B:" or "B." is trusted only when the block marks at least two parts that way
            const loose = collect(true);
            if (loose.out.length && loose.seen.size > 1) found = loose;
        }
        alt = found.out.length ? -1 : partIndex(part);
        if (!found.seen.size) continue; // no sub-part markers at this level: keep everything
        if (!found.out.length) {
            // The block has sub-parts but not this one: another part's answer would mislead.
            // Only "(A) … OR …", where the second option has no label of its own, can still be told apart.
            const secondUnlabelled = found.seen.size === 1 && alt === partIndex([...found.seen][0]) + 1 && alt === 1 && current.some(isOrLine);
            return secondUnlabelled ? { text: '', lines: [headLine, ...current.slice(1)], alt } : { text: '', lines: [], alt };
        }
        current = found.out;
        narrowed = true;
    }
    if (!narrowed) return { text: whole, lines: blockLines, alt };
    // Keep only the "Q8." label of the heading: the parent's question text is not this part's answer.
    const label = (headLine.match(qPrefix) || ['Q'])[0].trim();
    const lines = [label, ...current.filter(l => l !== '')];
    return { text: lines.join('\n'), lines, alt };
}

/**
 * Model points for one question as { id -> text }, in order.
 * Uses explicit "P1 ..." lines when the scheme has them; otherwise bullet / numbered lines.
 */
// A scheme point line. All of these give P1 + its text:
//   "P1 – Anti-defection law: …", "P1: …", "1. P1 – …", "- (P1) …", "P1 (1 mark) Joint ventures: …", "P1 Joint ventures: …"
const POINT_LINE_RE = /^[\s\-*•·>]*(?:\d+[.)]\s+)?[[(]?P(?:oint)?\s*(\d+)(?!\d)[\])]?\s*(?:[([]\s*(?:\d*½|\d+(?:\.\d+)?)\s*(?:marks?|m)?\s*[)\]]\s*)?(?:[:.)\-–—|]\s*|\s+)(\S.*)$/i;
// A line that starts an alternative answer: "OR", "OR question:", "(OR)"
const OR_LINE_RE = /^[\s*#>\-–—=_(\[]*OR\b/;   // capital "OR" only, so "Or any correct example" does not split
function isOrLine(l) { return /^[^a-z0-9]*or[^a-z0-9]*$/i.test(String(l)); }   // nothing but "OR": "**OR**", "--- OR ---", "[Or]"
const splitsAlternatives = (l) => OR_LINE_RE.test(l) || isOrLine(l);

const nameWords = (s) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 2));
function nameOverlap(a, b) {
    const A = nameWords(a), B = nameWords(b);
    if (!A.size || !B.size) return 0;
    let n = 0;
    A.forEach(w => { if (B.has(w)) n++; });
    return n / Math.min(A.size, B.size);
}

/**
 * Model points for one question as { id -> text }, in order.
 * Uses explicit "P1 ..." lines when the scheme has them; otherwise bullet / numbered lines.
 * pointNames (optional): the names the checker gave the points. When the question has
 * alternatives ("Main question" / "OR question"), the alternative whose point names match
 * best is returned; without names, the one the label asks for ("Q25(b)" = the second), else the first.
 * When the label asks for one part and the scheme does not show which lines are its own, nothing is
 * returned: another part's answer would mislead the student.
 */
export function getModelPoints(schemeText, qNum, pointNames = []) {
    const { lines: blockLines, alt } = findSchemeBlock(schemeText, qNum);
    const result = [];
    if (!blockLines.length) return result;
    let head = blockLines[0];
    let lines = blockLines.slice(1); // drop the heading line
    const hasP = lines.some(l => POINT_LINE_RE.test(stripMarkdown(l)));
    if (hasP) {
        // Split into alternatives at "OR" lines; each keeps its own P1, P2 …
        const groups = [[]];
        lines.forEach(l => {
            const raw = stripMarkdown(l);
            if (splitsAlternatives(raw) && groups[groups.length - 1].length) { groups.push([]); return; }
            const m = raw.match(POINT_LINE_RE);
            if (!m) return;
            const text = cleanSchemeLine(m[2]);
            if (text && !isNoiseLine(text)) groups[groups.length - 1].push({ id: `P${parseInt(m[1], 10)}`, text });
        });
        let filled = groups.filter(g => g.length);
        if (!filled.length) return result;
        if (alt >= 0 && filled.length === 1) {
            // "Q25(b)", but the scheme marks neither "(b)" nor "OR": its points starting again at P1 show the parts
            const runs = [];
            filled[0].forEach(p => { if (p.id === 'P1' || !runs.length) runs.push([]); runs[runs.length - 1].push(p); });
            if (runs.length > 1) {
                if (runs.length !== 2 && !pointNames.some(Boolean)) return result;
                filled = runs;
            }
        }
        // Sub-parts that restart at P1 (Q18.1 P1, Q18.2 P1, Q18.3 P1 …) are numbered on: P1, P2, P3 …
        filled.forEach(g => {
            const ids = g.map(p => p.id);
            if (new Set(ids).size !== ids.length) { g.forEach((p, i) => { p.id = `P${i + 1}`; }); g.renumbered = true; }
        });
        if (filled.length > 1 && alt >= filled.length && !pointNames.some(Boolean)) return result;
        const best = pickAlternative(filled, pointNames, alt);
        best.explicit = true; // the scheme numbers its own points: they line up by P#
        return best;
    }
    if (alt >= 0) {
        const sections = [[]];
        lines.forEach(l => { if (splitsAlternatives(stripMarkdown(l))) sections.push([]); else sections[sections.length - 1].push(l); });
        if (sections.length > 1) {
            lines = sections[alt] || [];
            if (alt > 0) head = ''; // the answer on the heading line belongs to the first option
        }
    }
    const bulletRe = /^\s*(?:[-*•·]|\d+[.)]|\(?[ivx]+\)|\(?[a-h]\))\s+(.+)$/i;
    let n = 0;
    lines.forEach(l => {
        const raw = stripMarkdown(l);
        if (!raw || isNoiseLine(raw)) return;
        const m = raw.match(bulletRe);
        if (!m) return;
        const text = cleanSchemeLine(m[1]);
        if (text && !isNoiseLine(text)) result.push({ id: `P${++n}`, text });
    });
    if (result.length === 0) {
        // Single-line answer (e.g. MCQ key on the heading line or the next line)
        const headText = head.replace(/^[#*\s>\-•\[(]*(?:Q|Question|Ans(?:wer)?)\s*\.?\s*\d+\S*\s*/i, '');
        const ansRe = /^[\s>*\-•]*(?:ans(?:wer)?|correct\s*(?:answer|option)|key)\s*[:.\-–]/i;
        const ansLine = [head, ...lines].map(stripMarkdown).find(l => ansRe.test(l) || /^[#*\s>\-•\[(]*Ans(?:wer)?\b/i.test(l));
        // Prefer an explicit "Ans:" line; otherwise keep the old behaviour (heading text first).
        const candidates = ansLine
            ? [ansLine.replace(/^[#*\s>\-•\[(]*(?:Q|Question)\s*\.?\s*\d+\S*\s*/i, '')]
            : [headText, ...lines];
        candidates.forEach(c => {
            const t = cleanSchemeLine(c).replace(/^(?:ans(?:wer)?|correct\s*(?:answer|option)|key)\s*[:.\-–]?\s*/i, '');
            if (t && !isNoiseLine(t) && result.length < 3) result.push({ id: `P${result.length + 1}`, text: t });
        });
    }
    return result;
}

/**
 * Of several alternatives ("Main" / "OR"), the one whose lines best match the checker's point names.
 * Without names, or when they do not decide it, the one the label asks for (alt), else the first.
 */
function pickAlternative(groups, pointNames = [], alt = -1) {
    let best = groups[alt] || groups[0];
    const names = (pointNames || []).filter(Boolean);
    if (groups.length > 1 && names.length) {
        const scoreOf = (g) => names.reduce((s, nm) => s + Math.max(0, ...g.map(p => nameOverlap(nm, p.text.split(':')[0]))), 0);
        let bestScore = scoreOf(best);
        groups.forEach(g => {
            const score = scoreOf(g);
            if (score > bestScore + 1e-9) { bestScore = score; best = g; }
        });
    }
    return best;
}

/**
 * Text for each checked point's "what you missed" line:
 *  - the scheme numbers its points (P1, P2 …): that point's own scheme line, by P#;
 *  - otherwise (maths schemes mark steps instead of numbering them): the checker's own
 *    description of the step, which carries the expected answer ("(i) x = 10"). Guessing a scheme
 *    line here picked sub-part headings such as "(iii) (A)" and lost the answers.
 */
function alignModelPoints(schemeText, qNum, points) {
    const model = getModelPoints(schemeText, qNum, points.map(p => p.name));
    if (model.explicit) {
        const byId = new Map(model.map(m => [m.id, m.text]));
        return points.map(p => {
            const text = byId.get(p.id);
            // The checker sometimes numbers its points differently from the scheme. When its own
            // description clearly speaks of something else, that is the point it marked.
            if (text && nameWords(p.name).size >= 4 && nameWords(text).size >= 2 && nameOverlap(p.name, text) < 0.2) return p.name;
            return text || p.name || '';
        });
    }
    return points.map(p => p.name || '');
}

/**
 * Only the model points the student MISSED or got HALF on, as short bullets.
 * Never returns raw scheme text with marks checks / rule notes.
 */
export function cleanModelPoints(schemeText, qNum, points = []) {
    if (points.length) {
        const texts = alignModelPoints(schemeText, qNum, points);
        return points
            .map((p, i) => (p.status !== 'full' && texts[i]) ? { id: p.id, status: p.status, text: texts[i] } : null)
            .filter(Boolean);
    }
    const model = getModelPoints(schemeText, qNum, []);
    // No point-wise data (older results): show the cleaned model points
    const out = model.map(m => ({ id: m.id, status: 'missing', text: m.text }));
    out.schemeIds = Boolean(model.explicit && !model.renumbered); // the ids are the scheme's own P1, P2 …
    return out;
}

/** Subjects whose report shows the scheme's whole worked solution instead of P1/P2 bullets. */
export function isFullSolutionSubject(subject) {
    return /\bmath(?:s|ematics)?\b/i.test(String(subject || ''));
}

/**
 * The scheme's own worked solution for one question (or sub-part), line by line as the scheme
 * writes it, for subjects where students need every step (maths). Only the "Q12." label,
 * markdown, the VI version and examiner notes ("Award …", "Note …", "Topic: …") are left out;
 * step mark tags such as "(1)" or "(½)" stay, so students see what each step is worth.
 * With alternatives ("OR"), the one whose lines match the checker's point names best.
 */
export function getFullSolution(schemeText, qNum, pointNames = []) {
    const { lines, alt } = findSchemeBlock(schemeText, qNum);
    if (!lines.length) return [];
    const blockLines = [...lines];
    // The first step often sits on the heading line itself ("Q37. (i) Area = … (1)")
    blockLines[0] = blockLines[0].replace(/^[#*\s>\-•\[(]*(?:Q|Question|Ans(?:wer)?)\s*\.?\s*\d+\s*(?:\([a-z]{1,4}\))*\s*[.:)\]]?\s*/i, '');
    const groups = [[]];
    blockLines.forEach(l => {
        const line = stripMarkdown(l).replace(/^>\s*/, '').trim();
        if (!line) return;
        if (isOrLine(line) || (OR_LINE_RE.test(line) && /^\s*\(?OR\)?\s*(?:question|method|alternative)/i.test(line))) {
            if (groups[groups.length - 1].length) groups.push([]);
            return;
        }
        if (isNoiseLine(line)) return;
        groups[groups.length - 1].push({ text: line });
    });
    const filled = groups.filter(g => g.length);
    // The block marks its sub-parts, but not this one, and has no "OR" to tell them apart
    if (!filled.length || (filled.length < 2 && !getSchemeBlock(schemeText, qNum))) return [];
    if (filled.length > 1 && alt >= filled.length && !pointNames.some(Boolean)) return [];
    // Score each alternative on whole lines (words and numbers), not just the text before a ":"
    const names = (pointNames || []).filter(Boolean);
    const words = (s) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9.\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 || /\d/.test(w)));
    const score = (g) => names.reduce((sum, nm) => {
        const A = words(nm);
        return sum + Math.max(0, ...g.map(x => { const B = words(x.text); let n = 0; A.forEach(w => { if (B.has(w)) n++; }); return A.size ? n / A.size : 0; }));
    }, 0);
    let best = filled[alt] || filled[0], bestScore = names.length ? score(best) : 0;
    if (names.length) filled.forEach(g => { const sc = score(g); if (sc > bestScore + 1e-9) { best = g; bestScore = sc; } });
    return best.map(x => x.text);
}

/**
 * Question -> { topic, ncertPage } from the marking scheme.
 * Supports per-question "Topic: X" lines and a "question-to-topic mapping" section
 * with lines such as "Silk Route – Q11, Q14" or "Q1–Q10: MCQs".
 */
const NUM_WORDS = 'one|two|three|four|five|six|seven|eight|nine|ten';

/**
 * Removes marking notes from a topic name:
 *   "Self-Help Groups (Ch 3) - FIVE points x 1 mark" -> "Self-Help Groups"
 *   "Trade barriers (Ch 4) - Any TWO points x 1 mark" -> "Trade barriers"
 */
export function tidyTopicName(t) {
    let s = String(t || '');
    s = s.replace(new RegExp(`\\s*[-–—:|,]?\\s*\\(?\\s*(?:any\\s+)?(?:\\d+|${NUM_WORDS})\\s+(?:value\\s+|key\\s+)?points?\\s*(?:x|×|\\*)\\s*\\d+(?:\\.\\d+)?\\s*marks?\\)?.*$`, 'i'), '');
    s = s.replace(/\(\s*(?:ch(?:apter)?\.?\s*\d+[a-z]?)\s*\)/gi, '');
    s = s.replace(/\(\s*\d+(?:\.\d+)?\s*marks?\s*\)/gi, '');
    s = s.replace(/\s{2,}/g, ' ').replace(/[\s:;,\-–—|]+$/, '').replace(/^[\s:;,\-–—|]+/, '').trim();
    return s || String(t || '').trim();
}

/** "48, 44, 67, 64, 61-64" -> "44, 48, 61-64, 67" (unique, sorted, pages inside a range dropped) */
export function formatPages(pages) {
    const tokens = [];
    Array.from(pages || []).forEach(p => String(p).split(/\s*,\s*/).forEach(x => { const v = x.trim().replace(/\s*[-–]\s*/, '-'); if (v) tokens.push(v); }));
    const uniq = [...new Set(tokens)];
    const ranges = uniq.filter(x => x.includes('-')).map(x => x.split('-').map(Number));
    const kept = uniq.filter(x => x.includes('-') || !ranges.some(([a, b]) => Number(x) >= a && Number(x) <= b));
    return kept.sort((a, b) => parseFloat(a) - parseFloat(b)).join(', ');
}

export function parseSchemeTopicMap(schemeText) {
    const map = new Map();
    if (!schemeText || typeof schemeText !== 'string') return map;
    const ncertRe = /NCERT[^\n]*?\b(?:p(?:age|g|p)?s?\.?)\s*(\d+(?:\s*[-–]\s*\d+)?)/i;
    const cleanTopic = t => tidyTopicName(stripMarkdown(t))
        .replace(ncertRe, '')
        .replace(/\(\s*\)/g, '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/\|.*$/, '')
        .replace(/\s*[-–(]?\s*\d+\s*(?:points?|questions?)?\s*(?:x|×)\s*\d+(?:\.\d+)?\s*marks?.*$/i, '')
        .replace(/=\s*\d+(?:\.\d+)?\s*marks?.*$/i, '')
        .replace(/\(\s*\d+(?:\.\d+)?\s*marks?\s*\)/i, '')
        .replace(/[\s:;,\-–—|()]+$/, '')
        .replace(/^[\s:;,\-–—|]+/, '')
        .trim();

    const expandRefs = (refText) => {
        const out = [];
        const rangeRe = /Q\s*\.?\s*(\d+)\s*(?:[-–—]|to)\s*Q?\s*\.?\s*(\d+)/gi;
        let r;
        const consumed = [];
        while ((r = rangeRe.exec(refText)) !== null) {
            const a = parseInt(r[1], 10), b = parseInt(r[2], 10);
            if (b >= a && b - a < 60) for (let k = a; k <= b; k++) out.push(`Q${k}`);
            consumed.push([r.index, r.index + r[0].length]);
        }
        const single = /Q\s*\.?\s*(\d+\s*(?:\([a-z]{1,4}\))*)/gi;
        while ((r = single.exec(refText)) !== null) {
            if (consumed.some(([s, e]) => r.index >= s && r.index < e)) continue;
            out.push(normQ('Q' + r[1]));
        }
        return out;
    };

    const setTopic = (q, topic, page) => {
        if (!q || !topic) return;
        const prev = map.get(q) || {};
        map.set(q, { topic: prev.topic || topic, ncertPage: prev.ncertPage || page || '' });
    };

    const lines = schemeText.split(/\r?\n/);
    const qHead = /^[#*\s>\-•\[(]*(?:Q|Question)\s*\.?\s*(\d+\s*(?:\([a-z]{1,4}\))*)/i;
    let curQ = null;
    let inMapSection = false;
    lines.forEach(raw => {
        const line = stripMarkdown(raw).trim();
        if (!line) { return; }

        // Mapping section heading, e.g. "QUESTION-TO-TOPIC MAPPING" / "Topic map:"
        if (/topic/i.test(line) && /(map|wise|mapping|distribution|coverage)/i.test(line) && !/Q\s*\.?\s*\d/i.test(line)) {
            inMapSection = true;
            return;
        }

        const refsOnly = /^(?:Q\s*\.?\s*\d+[^\n]*?)$/i;
        if (inMapSection) {
            // "Topic – Q1, Q2"  or  "Q1, Q2 – Topic"  or  "Q1–Q10: MCQs"
            const sepIdx = line.search(/\s[-–—:→|]\s|:\s|→/);
            if (sepIdx > 0) {
                const left = line.slice(0, sepIdx).trim();
                const right = line.slice(sepIdx).replace(/^[\s\-–—:→|]+/, '').trim();
                const pageM = line.match(ncertRe);
                const leftRefs = expandRefs(left);
                const rightRefs = expandRefs(right);
                const leftIsRefs = leftRefs.length && left.replace(/Q\s*\.?\s*\d+\s*(?:\([a-z]{1,4}\))*|,|&|and|to|[-–—\s]/gi, '') === '';
                if (leftIsRefs && cleanTopic(right)) {
                    leftRefs.forEach(q => setTopic(q, cleanTopic(right), pageM ? pageM[1] : ''));
                    return;
                }
                if (rightRefs.length && cleanTopic(left)) {
                    rightRefs.forEach(q => setTopic(q, cleanTopic(left), pageM ? pageM[1] : ''));
                    return;
                }
            }
            if (!refsOnly.test(line)) inMapSection = false;
        }

        const qm = line.match(qHead);
        if (qm && !/^\s*topic/i.test(line)) curQ = normQ('Q' + qm[1]);

        const tm = line.match(/\bTopic\s*[:\-–]\s*(.+)$/i);
        if (tm && curQ) {
            const pageM = line.match(ncertRe);
            setTopic(curQ, cleanTopic(tm[1]), pageM ? pageM[1] : '');
            return;
        }
        if (curQ) {
            const pageM = line.match(ncertRe);
            if (pageM) {
                const prev = map.get(curQ) || {};
                map.set(curQ, { topic: prev.topic || '', ncertPage: prev.ncertPage || pageM[1] });
            }
        }
    });
    return map;
}

const normTopicStr = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * True when the AI topic analysis put (almost) every question under the same broad heading
 * (e.g. all "The Pre-modern World" on a short chapter) while its subtopics are more specific.
 * Then the subtopic is the useful topic for analysis.
 */
export function isTopicMapCollapsed(topicMap) {
    if (!topicMap || typeof topicMap !== 'object') return false;
    const byQ = new Map();
    Object.entries(topicMap).forEach(([k, v]) => {
        const q = normQ(k);
        if (!/^Q\d+/.test(q) || !v || typeof v !== 'object') return;
        if (!byQ.has(q)) byQ.set(q, v);
    });
    const entries = Array.from(byQ.values());
    const n = entries.length;
    if (n < 4) return false;
    const topics = new Set(entries.map(v => normTopicStr(v.topic)).filter(Boolean));
    const subs = new Set(entries.map(v => normTopicStr(v.subtopic)).filter(Boolean));
    const chapters = new Set(entries.map(v => normTopicStr(v.chapter)).filter(Boolean));
    const topicIsChapter = topics.size === 1 && chapters.size === 1 && [...topics][0] === [...chapters][0];
    return subs.size > topics.size && (topics.size <= Math.max(1, Math.ceil(n / 5)) || topicIsChapter);
}

const collapseCache = new WeakMap();
const schemeTopicCache = new Map();

function schemeTopicsFor(session) {
    const scheme = session && typeof session.markingScheme === 'string' ? session.markingScheme : '';
    if (!scheme) return null;
    if (!schemeTopicCache.has(scheme)) {
        if (schemeTopicCache.size > 50) schemeTopicCache.clear();
        schemeTopicCache.set(scheme, parseSchemeTopicMap(scheme));
    }
    return schemeTopicCache.get(scheme);
}

function topicFromSession(qNum, session) {
    const tMap = session && session.topicMap;
    if (!tMap || typeof tMap !== 'object') return null;
    const q = normQ(qNum) || qNum;
    const base = (q.match(/^Q\d+/) || [q])[0];
    const info = tMap[q] || tMap[qNum] || tMap[base] || tMap[base.slice(1)] || tMap[`Question ${base.slice(1)}`];
    if (!info) return null;
    if (typeof info === 'string') return { topic: info, chapter: '', subtopic: '' };
    let collapsed = collapseCache.get(tMap);
    if (collapsed === undefined) { collapsed = isTopicMapCollapsed(tMap); collapseCache.set(tMap, collapsed); }
    const useSub = collapsed && info.subtopic;
    return {
        topic: (useSub ? info.subtopic : info.topic) || info.chapter || '',
        subtopic: useSub ? (info.topic || '') : (info.subtopic || ''),
        chapter: info.chapter || '',
        ncertPage: info.ncertPage || info.page || ''
    };
}

/**
 * The one place that decides a question's topic, used by the matrix, analytics and reports:
 *   1. the teacher's own question-to-topic mapping in the marking scheme (free, most accurate)
 *   2. the saved AI topic analysis — using its subtopic when every question got the same topic
 * Returns { topic, subtopic, chapter, ncertPage, source } or null.
 */
export function getQuestionTopic(qNum, session) {
    if (!qNum || !session) return null;
    const q = normQ(qNum) || qNum;
    const ai = topicFromSession(q, session);
    const sMap = schemeTopicsFor(session);
    const fromScheme = sMap ? lookupSchemeTopic(sMap, q) : null;
    if (fromScheme && fromScheme.topic) {
        return {
            topic: tidyTopicName(fromScheme.topic),
            subtopic: ai ? (ai.topic !== fromScheme.topic ? ai.topic : ai.subtopic) : '',
            chapter: (ai && ai.chapter) || '',
            ncertPage: fromScheme.ncertPage || (ai && ai.ncertPage) || '',
            source: 'scheme'
        };
    }
    if (ai && ai.topic) return { ...ai, topic: tidyTopicName(ai.topic), ncertPage: ai.ncertPage || (fromScheme && fromScheme.ncertPage) || '', source: 'ai' };
    return null;
}

function lookupSchemeTopic(map, qNum) {
    if (map.has(qNum)) return map.get(qNum);
    const base = (qNum.match(/^Q\d+/) || [qNum])[0];
    return map.get(base) || null;
}

// ---------- meta ----------
/** Class, subject and chapter come from the TEST SESSION, never a hard-coded value. */
export function resolveMeta(res = {}, session = null, schemeText = '') {
    const cls = (session && session.class) || res.class || 'N/A';
    const subject = (session && session.subject) || res.subject || 'N/A';
    let chapter = (session && (session.chapter || session.chapterName)) || res.chapter || '';
    const firstThree = (list) => list.slice(0, 3).join(', ') + (list.length > 3 ? ` + ${list.length - 3} more` : '');
    if (!chapter && session && Array.isArray(session.chaptersCovered) && session.chaptersCovered.length) {
        chapter = firstThree(session.chaptersCovered);
    }
    if (!chapter && schemeText) {
        const m = String(schemeText).match(/^\s*[#*]*\s*Chapter\s*(?:name)?\s*[:\-–]\s*(.+)$/im);
        if (m) chapter = stripMarkdown(m[1]).replace(/[\s|]+$/, '');
    }
    if (!chapter && session && session.topicMap && typeof session.topicMap === 'object') {
        const chs = [...new Set(Object.values(session.topicMap).map(v => (v && v.chapter) || '').filter(Boolean))];
        if (chs.length) chapter = firstThree(chs);
    }
    return {
        studentName: res.studentName || 'Student',
        batch: res.batch || res.targetGroup || 'Both',
        cls,
        subject,
        chapter,
        testName: (session && session.name) || res.sessionName || ''
    };
}

// ---------- one question on two chapters ----------
const paperCache = new Map();
function paperPartsOf(session) {
    const text = session && typeof session.questions === 'string' ? session.questions : '';
    if (!text) return null;
    if (!paperCache.has(text)) {
        if (paperCache.size > 50) paperCache.clear();
        paperCache.set(text, parsePaperParts(text));
    }
    return paperCache.get(text);
}

/** The AI's chapter and topic for a sub-part, e.g. "(b)" of Q12(ii): Q12(ii)(b), Q12(b)(ii), then Q12(b). */
function aiPart(session, base, version, label) {
    const tMap = session && session.topicMap;
    if (!tMap || typeof tMap !== 'object') return null;
    const wanted = [`${base}${version}(${label})`, `${base}(${label})${version}`, `${base}(${label})`];
    for (const w of wanted) {
        const key = Object.keys(tMap).find(k => normQ(k) === w);
        if (key && tMap[key] && tMap[key].chapter) return topicFromSession(w, { topicMap: { ...tMap, [w]: tMap[key] } });
    }
    return null;
}

/** One spelling per chapter: the name the test's other questions already use, else the syllabus name. */
function sameChapterName(name, session) {
    const used = [...new Set(Object.values((session && session.topicMap) || {}).map(v => (v && v.chapter) || '').filter(Boolean))];
    const list = syllabusChapters(session && session.class, session && session.subject);
    const inSyllabus = (n) => (matchSyllabusChapter(n, list) || {}).name || null;
    const mine = inSyllabus(name);
    return tidyTopicName(used.find(u => normTopicStr(u) === normTopicStr(name)) || (mine && used.find(u => inSyllabus(u) === mine)) || mine || name);
}

/** The points of a list that belong to one part of a question (by their place in the scheme's order). */
export function pointsInPart(points, part) {
    if (!part || !part.ranges) return points;
    return points.filter((p, i) => part.ranges.some(([from, to]) => (i + 0.5) / points.length > from && (i + 0.5) / points.length <= to));
}

/**
 * A question whose parts belong to different chapters ("Q12: (a) Ch 2, (b) Ch 3"), as one entry per
 * chapter: { topic, chapter, part, score, max, points, ranges }. Null for every other question.
 * Marks and chapters of the parts come from the question paper; a part's chapter can also come from
 * the saved AI topic analysis. Lost marks go to the part whose points were missed; without a point
 * list (short report) they are shared in proportion. The entries always add up to the question.
 */
function splitByChapter(q, session, schemeText, schemeTopics) {
    const paper = q.max > 1 ? paperPartsOf(session) : null;
    if (!paper) return null;
    const base = (q.qNum.match(/^Q\d+/) || [''])[0];
    const versions = paper.byQ.get(Number(base.slice(1))) || [];
    const version = q.qNum.slice(base.length);
    const last = (version.match(/\(([a-z]+)\)$/) || [])[1];
    const spec = versions[last ? partIndex(last) : 0] || versions[0];
    if (!spec || spec.parts.length < 2 || !near(spec.parts.reduce((s, p) => s + p.marks, 0), q.max)) return null;

    const parts = spec.parts.map((p, i) => {
        const no = p.chapter ?? (spec.chapters.length === spec.parts.length ? spec.chapters[i] : spec.chapters.length === 1 ? spec.chapters[0] : null);
        const ai = aiPart(session, base, version, p.label);
        const name = paper.names.get(no) || (ai && ai.chapter);
        const chapter = name ? sameChapterName(name, session) : '';
        const fromScheme = schemeTopics.get(`${base}${version}(${p.label})`) || schemeTopics.get(`${base}(${p.label})`);
        const aiFits = ai && normTopicStr(sameChapterName(ai.chapter, session)) === normTopicStr(chapter);
        return { ...p, chapter, ownTopic: tidyTopicName((fromScheme && fromScheme.topic) || (aiFits && ai.topic) || ''), page: (fromScheme && fromScheme.ncertPage) || (aiFits && ai.ncertPage) || (i ? '' : q.ncertPage) };
    });
    const chapters = new Set(parts.map(p => normTopicStr(p.chapter)));
    if (chapters.has('') || chapters.size < 2) return null;
    // Grouped by chapter: the part's chapter is its topic. Otherwise its own topic, if the parts have different ones.
    const chapterOfOwn = new Map(parts.map(p => [normTopicStr(p.ownTopic), p.chapter]));
    const own = q.topic !== q.chapter && parts.every(p => p.ownTopic && chapterOfOwn.get(normTopicStr(p.ownTopic)) === p.chapter);
    parts.forEach(p => { p.topic = own ? p.ownTopic : p.chapter; });

    // Which part each point belongs to: its "(b)" label, the part of the scheme that has its words, or its place in the list
    const blocks = parts.map(p => getSchemeBlock(schemeText, `${base}(${p.label})`));
    const weights = q.points.map(p => (p.max > 0 ? p.max : 1));
    const all = weights.reduce((a, w) => a + w, 0);
    const ends = parts.map((p, i) => parts.slice(0, i + 1).reduce((s, x) => s + x.marks, 0) / q.max);
    let before = 0;
    const partOf = q.points.map((p, i) => {
        const place = (before + weights[i] / 2) / all;
        before += weights[i];
        const label = (String(p.name).match(/^\(?([a-h])\)/i) || [])[1];
        const labelled = label ? parts.findIndex(x => x.label === label.toLowerCase()) : -1;
        if (labelled >= 0) return labelled;
        const fit = blocks.map(b => nameOverlap(p.name, b));
        const best = fit.indexOf(Math.max(...fit));
        if (fit[best] >= 0.6 && fit.every((x, k) => k === best || fit[best] - x >= 0.25)) return best;
        return Math.max(0, ends.findIndex(e => place <= e + 1e-9));
    });
    const lostOn = parts.map(() => 0);
    q.points.forEach((p, i) => { lostOn[partOf[i]] += pointMarksLost(p); });
    const marks = parts.map(p => p.marks);
    const lost = shareOut(Math.min(q.max, Math.max(0, q.max - q.score)), lostOn.some(x => x > 0) ? lostOn : marks, marks);

    const out = new Map();
    parts.forEach((p, i) => {
        const e = out.get(p.topic) || { topic: p.topic, chapter: p.chapter, ncertPage: p.page, part: '', score: 0, max: 0, points: [], ranges: [] };
        e.part += `(${p.label})`;
        e.max += p.marks;
        e.score += p.marks - lost[i];
        e.points.push(...q.points.filter((x, k) => partOf[k] === i));
        e.ranges.push([i ? ends[i - 1] : 0, ends[i]]);
        out.set(p.topic, e);
    });
    return [...out.values()];
}

/** A question as the entries to add up by topic: one, or one per chapter when its parts are on different chapters. */
export function byTopic(q) {
    return q.parts ? q.parts.map(p => ({ ...q, ...p, parts: undefined })) : [q];
}

// ---------- main parser ----------
// Papers covering at least this many chapters are summarised chapter by chapter.
export const CHAPTER_GROUPING_MIN = 4;

const BLANK_RE = /\b(?:not\s+attempted|unattempted|did\s+not\s+attempt|left\s+blank|no\s+answer|not\s+answered|blank)\b/i;
const POINT_CODE_RE = /\bP\d+\b/;
/** "Missing diversity (P1, P2)." -> "Missing diversity." */
const dropPointCodes = (s) => String(s || '').replace(/\s*\(\s*P\d+(?:\s*(?:,|\/|&|and)\s*P\d+)*\s*\)/g, '');

/** What to show as the student's answer when a short report recorded no quote. */
export function shortAnswerNote(q = {}) {
    if (q.studentOption) return `Option (${q.studentOption})`;
    return q.attempted === false ? 'Not attempted' : '(Not recorded in a short report)';
}
/** True when the student wrote nothing for a question (not just a wrong answer). */
export function isLeftBlank(q) {
    if (!q || q.score > 0) return false;
    // A short report has no quotes; the checker marks blank answers itself
    if (q.shortReport) return q.attempted === false;
    // The checker quotes the student's words wherever marks were lost ("" only when nothing was written)
    const quoted = (t) => { const v = String(t || '').trim(); return Boolean(v) && !BLANK_RE.test(v); };
    return !(quoted(q.studentAnswer) || quoted(q.studentOption)
        || q.points.some(p => quoted(p.quote))
        || q.incorrectPhrases.some(ph => quoted(ph && ph.wrongText)));
}
/**
 * Turns a saved testResults document into a normalised, point-wise structure.
 */
export function parseR14(res = {}, schemeText = '', session = null) {
    const items = Array.isArray(res.breakdown) ? res.breakdown : (Array.isArray(res.results) ? res.results : []);
    const textSource = typeof res.rawOutput === 'string' ? res.rawOutput : '';
    const textParsed = parseR14Text(textSource);
    const schemeTopics = parseSchemeTopicMap(schemeText);
    // Checked with "Short report": marks and one line per question, no points or quotes
    const shortReport = res.reportStyle === 'short';

    const questions = items.map((q, idx) => {
        const qNum = normQ(q.questionNumber || q.qNum || q.number || `Q${idx + 1}`) || `Q${idx + 1}`;
        const max = toNum(q.maxMarks !== undefined ? q.maxMarks : q.marks, 1);
        const score = toNum(q.score !== undefined ? q.score : q.earnedMarks, 0);

        let points = Array.isArray(q.points) ? q.points.map(normPoint).filter(Boolean) : [];
        let pointsSource = points.length ? 'structured' : '';
        if (!points.length) {
            const fromText = textParsed.byQ.get(qNum) || parseR14Text(String(q.feedback || '')).byQ.get(qNum);
            if (fromText && fromText.length) { points = fromText; pointsSource = 'text'; }
        }

        const sTopic = lookupSchemeTopic(schemeTopics, qNum);
        const sessTopic = topicFromSession(qNum, session);
        const chapter = tidyTopicName((sessTopic && sessTopic.chapter) || q.chapter || '');
        let topic = (sTopic && sTopic.topic) || q.topic || (sessTopic && sessTopic.topic) || '';
        if (!topic && max <= 1) topic = 'MCQs';
        if (!topic) topic = 'General';
        topic = tidyTopicName(topic);
        const ncertPage = (sTopic && sTopic.ncertPage) || (sessTopic && sessTopic.ncertPage) || '';

        return {
            qNum,
            index: idx,
            teacherEdited: q.teacherEdited || null,
            shortReport,
            attempted: q.attempted,
            originalLabel: q.questionNumber || qNum,
            questionText: q.questionText || '',
            max,
            score,
            points,
            pointsSource,
            topic,
            chapter,
            topicFromScheme: Boolean(sTopic && sTopic.topic),
            ncertPage,
            studentOption: q.studentOption || '',
            viVersion: q.visuallyImpairedVersion === true || q.visuallyImpairedVersion === 'true',
            feedback: q.feedback || '',
            improvements: Array.isArray(q.improvements) ? q.improvements : [],
            studentAnswer: q.studentAnswerText || q.studentAnswer || q.extractedAnswer || '',
            incorrectPhrases: Array.isArray(q.incorrectPhrases) ? q.incorrectPhrases : []
        };
    });

    // A paper spanning many chapters (a full board paper) is summarised by chapter: dozens of
    // sub-topics would not show where the student is weak. The teacher's own scheme topics still win.
    const chapterSet = new Set(questions.map(q => q.chapter).filter(Boolean));
    if (chapterSet.size >= CHAPTER_GROUPING_MIN && !questions.some(q => q.topicFromScheme)) {
        questions.forEach(q => { if (q.chapter) q.topic = q.chapter; });
    }
    questions.forEach(q => {
        q.blank = isLeftBlank(q);
        const parts = splitByChapter(q, session, schemeText, schemeTopics);
        if (parts) q.parts = parts;
    });

    let extraPoints = Array.isArray(res.extraPoints) ? res.extraPoints : [];
    if (!extraPoints.length && textParsed.extraPoints.length) extraPoints = textParsed.extraPoints;
    extraPoints = extraPoints
        .filter(e => e && typeof e === 'object')
        .map(e => ({
            questionNumber: normQ(e.questionNumber || e.question || e.qNum || ''),
            quote: stripQuotes(e.quote || e.studentWords || e.text || e.point || ''),
            marks: toNum(e.marks !== undefined ? e.marks : 0.5, 0.5)
        }));

    const sumQ = questions.reduce((s, q) => s + q.score, 0);
    const maxQ = questions.reduce((s, q) => s + q.max, 0);
    const total = res.score !== undefined && res.score !== null && res.score !== '' ? toNum(res.score) : (textParsed.total !== null ? textParsed.total : sumQ);
    const maxTotal = toNum(res.maxMarks, 0) || maxQ || 1;

    return { questions, extraPoints, total, maxTotal, sumQ, stated: textParsed.total, shortReport };
}

// ---------- validation ----------
export function validateReportDetailed(parsed) {
    const w = [];
    const add = (qNum, kind, message) => w.push({ qNum: qNum || null, kind, message });
    const extraByQ = new Map();
    parsed.extraPoints.forEach(e => {
        if (!e.questionNumber) add(null, 'extra-unlinked', `Extra point "${e.quote || '(no words quoted)'}" is not linked to a question.`);
        if (!isHalfStep(e.marks)) add(e.questionNumber, 'step', `Extra point on ${e.questionNumber || '?'} has ${fmtMarks(e.marks)} marks (only steps of 0.5 allowed).`);
        const key = e.questionNumber;
        extraByQ.set(key, (extraByQ.get(key) || 0) + e.marks);
    });

    parsed.questions.forEach(q => {
        if (q.score > q.max + 0.001) add(q.qNum, 'over-max', `${q.qNum}: marks ${fmtMarks(q.score)} are more than the maximum ${fmtMarks(q.max)}.`);
        if (q.score < 0) add(q.qNum, 'over-max', `${q.qNum}: negative marks (${fmtMarks(q.score)}).`);
        if (!isHalfStep(q.score)) add(q.qNum, 'step', `${q.qNum}: marks ${fmtMarks(q.score)} are not in steps of 1 or 0.5.`);
        if (q.viVersion) add(q.qNum, 'vi', `${q.qNum}: the student answered the version for visually impaired candidates instead of the regular question. Check that this was allowed and confirm the marks.`);

        const extra = extraByQ.get(q.qNum) || extraByQ.get((q.qNum.match(/^Q\d+/) || [''])[0]) || 0;
        // A teacher who typed the question's marks in directly has the final word on them.
        const teacherSetMarks = Boolean(q.teacherEdited && q.teacherEdited.manual);
        if (q.points.length) {
            q.points.forEach(p => {
                if (!isHalfStep(p.marks)) add(q.qNum, 'step', `${q.qNum} ${p.id}: ${fmtMarks(p.marks)} marks is not a step of 1 or 0.5.`);
            });
            const pSum = q.points.reduce((s, p) => s + p.marks, 0);
            // Points beyond the maximum are capped ("any TWO points": a student who writes 3 still
            // gets 2), so the expected mark is the point total limited to the question maximum.
            const expected = Math.min(pSum + extra, q.max);
            if (!teacherSetMarks && !near(expected, q.score)) {
                const extraTxt = extra ? ` + extra ${fmtMarks(extra)}` : '';
                add(q.qNum, 'sum', `${q.qNum}: point marks add to ${fmtMarks(pSum)}${extraTxt}, but the question was given ${fmtMarks(q.score)}.`);
            }
        } else if (!q.shortReport && !teacherSetMarks && q.score > 0 && q.max > 1 && q.score < q.max - 0.001 && !near(extra, q.score)) {
            // MCQs (1 mark) are a single answer key, so they need no P# breakdown.
            // Full-mark questions carry no points (the grader lists them only where marks were lost).
            const unlinked = q.score - extra;
            add(q.qNum, 'unlinked', `${q.qNum}: ${fmtMarks(unlinked)} mark(s) not linked to any point (P#) or extra point.`);
        }
    });

    if (!near(parsed.total, parsed.sumQ)) {
        add(null, 'total', `Total ${fmtMarks(parsed.total)} does not equal the sum of question marks ${fmtMarks(parsed.sumQ)}.`);
    }
    if (parsed.stated !== null && parsed.stated !== undefined && !near(parsed.stated, parsed.sumQ)) {
        add(null, 'total', `AI-stated total ${fmtMarks(parsed.stated)} does not equal the sum of question marks ${fmtMarks(parsed.sumQ)}.`);
    }
    return w;
}

/**
 * Checks R14 consistency. Returns a list of human-readable warnings (teacher version only).
 * Nothing is changed.
 */
export function validateReport(parsed) {
    return validateReportDetailed(parsed).map(x => x.message);
}

// ---------- topic summary ----------
// A topic is "Strong" at or above this share of its marks, otherwise "Revise".
export const STRONG_THRESHOLD = 0.75;
export function topicSummary(parsed) {
    const map = new Map();
    const entries = parsed.questions.flatMap(byTopic);
    entries.forEach(q => {
        const t = map.get(q.topic) || { topic: q.topic, got: 0, max: 0, pages: new Set(), questions: [] };
        t.got += q.score;
        t.max += q.max;
        if (q.ncertPage) t.pages.add(q.ncertPage);
        t.questions.push(q.qNum);
        map.set(q.topic, t);
    });
    return Array.from(map.values()).map(t => {
        const pct = t.max > 0 ? t.got / t.max : 0;
        // A question left blank is a gap in that topic, however well the rest went
        const hasBlank = entries.some(q => q.topic === t.topic && q.blank);
        return { topic: t.topic, got: t.got, max: t.max, pct, status: pct >= STRONG_THRESHOLD && !hasBlank ? 'Strong' : 'Revise', pages: t.pages.size ? [formatPages(t.pages)] : [], questions: t.questions };
    });
}

/**
 * "What to Revise": every topic where marks were lost, built from the questions themselves
 * (not from a percentage cut-off), most marks lost first. Blank questions are named as such.
 */
export function revisionList(parsed) {
    const map = new Map();
    parsed.questions.flatMap(byTopic).forEach(q => {
        const lost = q.max - q.score;
        if (lost <= 0.001) return;
        const t = map.get(q.topic) || { topic: q.topic, lost: 0, items: [], pages: new Set(), first: q.index };
        t.lost += lost;
        t.items.push({ qNum: q.qNum, lost, max: q.max, blank: Boolean(q.blank) });
        if (q.ncertPage) t.pages.add(q.ncertPage);
        map.set(q.topic, t);
    });
    return Array.from(map.values())
        .sort((a, b) => (b.lost - a.lost) || (a.first - b.first))
        .map(t => ({ topic: t.topic, lost: t.lost, items: t.items, pages: t.pages.size ? [formatPages(t.pages)] : [] }));
}

// ---------- grade ----------
function gradeFor(pct) {
    if (pct >= 90) return ['A+', 'Excellent'];
    if (pct >= 80) return ['A', 'Very Good'];
    if (pct >= 70) return ['B', 'Good'];
    if (pct >= 50) return ['C', 'Average'];
    if (pct >= 33) return ['D', 'Below Average'];
    return ['F', 'Needs Work'];
}

function toDate(v) {
    if (!v) return null;
    if (typeof v.toDate === 'function') return v.toDate();
    if (v.seconds) return new Date(v.seconds * 1000);
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
}

function textBlock(raw) {
    if (!raw) return '';
    let safe = esc(prettyMath(stripMarkdown(String(raw)).trim()));
    safe = safe.replace(/\n\n+/g, '<br>').replace(/\n/g, '<br>');
    return safe;
}

// ---------- HTML rendering ----------
function renderPointRow(p) {
    const st = STATUS[p.status] || STATUS.missing;
    return `
        <tr class="pt-${st.cls}">
            <td class="pt-id">${esc(p.id)}</td>
            <td class="pt-name">${escM(p.name || '—')}</td>
            <td class="pt-status"><span class="chip ${st.cls}">${st.icon} ${st.label}</span></td>
            <td class="pt-marks">${fmtMarks(p.marks)}${p.max && !near(p.max, 1) ? `<span class="pt-max">/${fmtMarks(p.max)}</span>` : ''}</td>
            <td class="pt-quote">${p.quote ? `<em>"${escM(p.quote)}"</em>` : ''}${p.status !== 'full' && p.reason ? (p.quote ? `<div class="pt-reason">↳ ${escM(p.reason)}</div>` : `<span class="pt-reason">${escM(p.reason)}</span>`) : (p.quote ? '' : '<span class="muted">—</span>')}</td>
        </tr>`;
}

function renderFullLine(q, extras, tag = '') {
    const pts = q.points.length
        ? q.points.map(p => `${esc(p.id)} ${(STATUS[p.status] || STATUS.missing).icon}`).join(' &nbsp;')
        : '';
    const ex = extras.length ? ` &nbsp;<span class="extra-tag">+${fmtMarks(extras.reduce((s, e) => s + e.marks, 0))} extra</span>` : '';
    return `
        <div class="q-line">
            <span class="q-line-num">${esc(q.qNum)}</span>
            <span class="q-line-tick">✓</span>
            <span class="q-line-score">${fmtMarks(q.score)}/${fmtMarks(q.max)}</span>
            ${pts ? `<span class="q-line-pts">— ${pts}</span>` : ''}${ex}${tag}
            <span class="q-line-topic">${esc(q.topic)}</span>
        </div>`;
}

function renderMcqLine(q, schemeText, tag = '') {
    const key = cleanModelPoints(schemeText, q.qNum, []).map(m => m.text)[0] || '';
    const p = q.points[0];
    const chose = p && p.quote ? p.quote : (stripQuotes(q.studentAnswer || '') || (q.shortReport && key ? q.studentOption : ''));
    const why = p && p.reason ? p.reason : (q.feedback ? stripMarkdown(q.feedback) : '');
    // Without a quote, a wrong answer in a short report must not read as "Not attempted"
    const noQuote = q.shortReport && !q.blank ? `— ${escM(why) || 'Wrong answer'}` : '— Not attempted';
    return `
        <div class="q-line wrong-line">
            <span class="q-line-num">${esc(q.qNum)}</span>
            <span class="q-line-tick">✗</span>
            <span class="q-line-score">${fmtMarks(q.score)}/${fmtMarks(q.max)}</span>
            <span class="q-line-pts">${chose ? `— You wrote <em>"${escM(chose)}"</em>` : noQuote}${key ? ` · <strong>Correct: ${escM(key)}</strong>` : (why && (chose || !q.shortReport) ? ` · ${escM(why)}` : '')}</span>${tag}
            <span class="q-line-topic">${esc(q.topic)}</span>
        </div>`;
}

function renderQuestionCard(q, extras, schemeText, tag = '', fullSolution = false) {
    if (q.max <= 1 && q.points.length <= 1 && !extras.length) return renderMcqLine(q, schemeText, tag);
    const lost = q.score <= 0 ? 'zero' : 'partial';
    // Maths: the whole worked solution from the scheme, step by step (P1/P2 bullets don't teach the method)
    const solution = fullSolution ? getFullSolution(schemeText, q.qNum, q.points.map(p => p.name)) : [];
    const modelPts = solution.length ? [] : cleanModelPoints(schemeText, q.qNum, q.points);
    const isMcq = q.max <= 1 && !q.points.length;
    // A short report may name points by number ("missing P1, P3"): number the model points to match,
    // or leave the numbers out of the sentence when the list cannot show the same ones
    const namesPoints = q.shortReport && POINT_CODE_RE.test(q.feedback);
    const showIds = q.points.length > 0 || Boolean(namesPoints && modelPts.schemeIds);
    const feedback = namesPoints && !showIds ? dropPointCodes(q.feedback) : q.feedback;

    let body = '';
    if (q.points.length) {
        body += `
            <table class="pt-table">
                <thead><tr><th>Point</th><th>What the scheme asks</th><th>Status</th><th>Marks</th><th>Your words / why</th></tr></thead>
                <tbody>${q.points.map(renderPointRow).join('')}</tbody>
            </table>`;
    } else {
        if (q.studentAnswer) body += `<p class="q-ans"><strong>Your answer:</strong> <em>"${escM(stripQuotes(q.studentAnswer))}"</em></p>`;
        if (q.incorrectPhrases.length) {
            body += `<p class="q-mistake"><strong>Mistake:</strong> ${q.incorrectPhrases.map(ph => `<span class="wrong">"${escM(stripQuotes(ph && ph.wrongText))}"</span> — ${escM(ph && ph.explanation)}`).join('; ')}</p>`;
        }
        if (feedback) body += `<p class="q-feedback"><strong>Why marks were lost:</strong> ${escM(stripMarkdown(feedback))}</p>`;
    }

    if (extras.length) {
        body += `<p class="q-extra">${extras.map(e => `<span class="extra-tag">+${fmtMarks(e.marks)} extra point</span> "${escM(e.quote)}"`).join('<br>')}</p>`;
    }

    if (solution.length) {
        body += `
            <div class="model-box solution-box">
                <strong>🔑 Correct solution (from marking scheme):</strong>
                <div class="sol-lines">${solution.map(l => `<div class="sol-line">${escM(l)}</div>`).join('')}</div>
            </div>`;
    } else if (modelPts.length) {
        body += `
            <div class="model-box">
                <strong>🔑 ${q.points.length ? 'What you missed (model points)' : (isMcq ? 'Correct answer' : 'Model points')}:</strong>
                <ul>${modelPts.map(m => `<li>${showIds ? `<b>${esc(m.id)}</b> ${m.status === 'half' ? '<span class="chip half mini">½</span> ' : ''}` : ''}${escM(m.text)}</li>`).join('')}</ul>
            </div>`;
    }

    return `
        <div class="question-mistake-card q-card ${lost}">
            <div class="q-card-head">
                <span><strong>${esc(q.qNum)}</strong> <span class="q-topic">· ${esc(q.topic)}</span>${tag}</span>
                <span class="q-badge ${lost}">${q.score <= 0 ? '✗' : '!'} ${fmtMarks(q.score)} / ${fmtMarks(q.max)}</span>
            </div>
            ${q.questionText ? `<div class="q-text">${escM(stripMarkdown(q.questionText))}</div>` : ''}
            ${body}
        </div>`;
}

/**
 * Full report card body (header, meta, score box, topic table, every question).
 * mode: 'student' | 'teacher'
 */
export function buildReportHtml(res = {}, session = null, schemeText = '', options = {}) {
    const mode = options.mode === 'teacher' ? 'teacher' : 'student';
    const meta = resolveMeta(res, session, schemeText);
    const parsed = parseR14(res, schemeText, session);
    const warnings = mode === 'teacher' ? validateReport(parsed) : [];
    const topics = topicSummary(parsed);

    const earned = parsed.total;
    const totalMarks = Math.max(1, parsed.maxTotal);
    const pct = Math.round((earned / totalMarks) * 100);
    const [grade, performance] = gradeFor(pct);

    let correctCount = 0, partialCount = 0, incorrectCount = 0;
    parsed.questions.forEach(q => {
        if (q.score >= q.max) correctCount++;
        else if (q.score <= 0) incorrectCount++;
        else partialCount++;
    });

    const d = toDate(res.createdAt) || toDate(res.submittedAt) || new Date();
    const dateStr = d.toLocaleDateString();
    const timeStr = d.toLocaleTimeString();

    const extrasFor = (qNum) => parsed.extraPoints.filter(e => e.questionNumber === qNum);
    const fullSolution = isFullSolutionSubject(meta.subject);
    // Maths-style steps can be worth more than 1 mark; the legend then explains "given/worth".
    const hasWeightedPoints = parsed.questions.some(q => q.points.some(p => (p.max && !near(p.max, 1)) || p.marks > 1));

    const questionsHtml = parsed.questions.map(q => {
        const extras = extrasFor(q.qNum);
        let tag = (mode === 'teacher' && q.teacherEdited)
            ? ` <span class="edit-tag">✏️ Teacher edited${q.teacherEdited.originalScore !== undefined ? ` (AI gave ${fmtMarks(q.teacherEdited.originalScore)}/${fmtMarks(q.max)})` : ''}</span>`
            : '';
        if (mode === 'teacher' && q.viVersion) tag += ' <span class="vi-tag">⚠️ Answered VI version</span>';
        return q.score >= q.max ? renderFullLine(q, extras, tag) : renderQuestionCard(q, extras, schemeText, tag, fullSolution);
    }).join('');

    const topicTable = topics.length ? `
                <div class="topic-inline">
                    <div class="card-title" style="color: #1e3c72; margin-top: 0.15rem;">📚 Topic-wise Summary</div>
                    <table class="topic-table">
                        <thead><tr><th>Topic</th><th>Marks</th><th>Status</th></tr></thead>
                        <tbody>
                            ${topics.map(t => `<tr><td>${esc(t.topic)}</td><td>${fmtMarks(t.got)} / ${fmtMarks(t.max)}</td><td><span class="chip ${t.status === 'Strong' ? 'full' : 'missing'}">${t.status === 'Strong' ? '✓ Strong' : '↻ Revise'}</span></td></tr>`).join('')}
                        </tbody>
                    </table>
                </div>` : '';

    const revise = revisionList(parsed);
    const lostItem = (it) => it.blank
        ? `${esc(it.qNum)} <span class="blank-tag">left blank</span> (−${fmtMarks(it.lost)})`
        : `${esc(it.qNum)} (−${fmtMarks(it.lost)})`;
    const reviseHtml = `
        <div class="report-block revise-box">
            <h3 class="section-title compact">📖 What to Revise</h3>
            ${revise.length ? `<ul>${revise.map(t => `<li><strong>${esc(t.topic)}</strong> — lost ${fmtMarks(t.lost)} mark${near(t.lost, 1) ? '' : 's'}: ${t.items.map(lostItem).join(', ')}${t.pages.length ? ` · NCERT page ${esc(t.pages.join(', '))}` : ''}</li>`).join('')}</ul>` : '<p class="muted" style="margin:0.25rem 0 0;">No marks lost. Keep practising full answers with every point.</p>'}
            ${res.improvements && res.improvements.length ? `<ul class="tips">${res.improvements.slice(0, 3).map(i => `<li>${escM(stripMarkdown(i))}</li>`).join('')}</ul>` : ''}
        </div>`;

    let teacherHtml = '';
    if (mode === 'teacher') {
        teacherHtml = `
        <div class="report-block teacher-box">
            <h3 class="section-title compact teacher">🧑‍🏫 EXTRA POINTS FOR TEACHER REVIEW</h3>
            ${parsed.extraPoints.length ? `
                <table class="topic-table">
                    <thead><tr><th>Question</th><th>Student's words</th><th>Given</th></tr></thead>
                    <tbody>${parsed.extraPoints.map(e => `<tr><td>${esc(e.questionNumber || '?')}</td><td><em>"${esc(e.quote)}"</em></td><td>${fmtMarks(e.marks)}</td></tr>`).join('')}</tbody>
                </table>` : `<p class="muted" style="margin:0.25rem 0 0;">${parsed.shortReport ? 'Not listed: this paper was checked with a short report.' : 'None.'}</p>`}
        </div>
        <div class="report-block warn-box ${warnings.length ? 'has-warn' : 'ok'}">
            <h3 class="section-title compact teacher">${warnings.length ? '⚠️ Validation Warnings' : '✅ Validation Checks Passed'}</h3>
            ${warnings.length ? `<ul>${warnings.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted" style="margin:0.25rem 0 0;">Point marks, question marks and total all add up; all marks are in steps of 0.5.</p>'}
        </div>`;
    }

    let appealHtml = '';
    if (mode === 'teacher' && res.totalAppealPotential && res.totalAppealPotential !== 'Low') {
        appealHtml = `
            <div class="report-block appeal-box">
                <strong>⚖️ Re-evaluation Appeal Advisor — ${esc(res.totalAppealPotential)}</strong>
                <p style="margin:0.25rem 0 0;">${esc(res.appealSummary || '')}</p>
            </div>`;
    }

    return `
        <div class="header">
            <h1>NERD TUTORS</h1>
            <p>EVALUATION REPORT CARD${mode === 'teacher' ? ' · TEACHER COPY' : ''}</p>
        </div>

        <div class="meta-grid">
            <div class="meta-item"><span class="label">Student Name</span><span class="value">${esc(meta.studentName)}</span></div>
            <div class="meta-item"><span class="label">Batch / Group</span><span class="value">${esc(meta.batch)}</span></div>
            <div class="meta-item"><span class="label">Date Evaluated</span><span class="value">${esc(dateStr)}</span></div>
            <div class="meta-item"><span class="label">Class</span><span class="value">${esc(meta.cls)}</span></div>
            <div class="meta-item"><span class="label">Subject</span><span class="value">${esc(meta.subject)}</span></div>
            ${meta.chapter ? `<div class="meta-item meta-wide"><span class="label">Chapter</span><span class="value">${esc(meta.chapter)}</span></div>` : ''}
            ${meta.testName ? `<div class="meta-item meta-wide"><span class="label">Test</span><span class="value">${esc(meta.testName)}</span></div>` : ''}
        </div>

        <div class="dashboard-split">
            <div class="score-card-left report-block">
                <div class="card-title">🏆 Final Score</div>
                <div class="score-display">${fmtMarks(earned)} / ${fmtMarks(totalMarks)}</div>
                <div class="score-stats">
                    <div class="stat-row"><span>Grade:</span><strong>${grade}</strong></div>
                    <div class="stat-row"><span>Performance:</span><strong style="color: #dd6b20;">${performance}</strong></div>
                    <div class="stat-row"><span>Maximum Marks:</span><strong>${fmtMarks(totalMarks)}</strong></div>
                    <div class="stat-row"><span>Marks Lost:</span><strong style="color: #c53030;">${fmtMarks(Math.max(0, totalMarks - earned))}</strong></div>
                </div>
                <div class="badge-row">
                    <div class="badge-box correct"><span class="badge-num">${correctCount}</span><span>Correct</span></div>
                    <div class="badge-box partial"><span class="badge-num">${partialCount}</span><span>Partial</span></div>
                    <div class="badge-box incorrect"><span class="badge-num">${incorrectCount}</span><span>Incorrect</span></div>
                </div>
                <div class="time-note">Time Evaluated: ${esc(timeStr)}</div>
            </div>

            <div class="perf-card-right">
                <div class="card-title" style="color: #1e3c72;">📋 Question Performance</div>
                <div class="perf-grid">
                    ${parsed.questions.map(q => {
                        const cls = q.score >= q.max ? 'correct' : (q.score <= 0 ? 'incorrect' : 'partial');
                        const icon = cls === 'correct' ? '✓' : (cls === 'incorrect' ? '✗' : '!');
                        return `<div class="perf-badge ${cls}"><span style="font-weight:700;">${esc(q.qNum)}</span><span style="font-size:0.9rem;">${icon}</span><span style="opacity:0.85;">${fmtMarks(q.score)}/${fmtMarks(q.max)}</span></div>`;
                    }).join('')}
                </div>
                ${topicTable}
                <div class="legend-row">
                    <div><span style="color: #15803d;">✓</span> Full</div>
                    <div><span style="color: #b7791f;">!</span> Partial</div>
                    <div><span style="color: #c53030;">✗</span> No marks</div>
                    <div>${hasWeightedPoints ? 'Points: ✓ Full · ½ Part marks · ✗ Missing · marks shown as given/worth' : 'Points: ✓ Full 1 · ½ Half 0.5 · ✗ Missing 0'}</div>
                </div>
            </div>
        </div>

        ${res.overallFeedback ? `
        <div class="report-block summary-box">
            <strong>📋 Performance Summary:</strong> ${textBlock(res.overallFeedback)}
        </div>` : ''}

        <h3 class="section-title">🔍 Question-by-Question Breakdown</h3>
        <div class="q-list">${questionsHtml || '<p class="muted">No question data recorded.</p>'}</div>

        ${reviseHtml}
        ${teacherHtml}
        ${appealHtml}
    `;
}

// ---------- class summary (teacher, whole batch) ----------
export function buildClassSummaryHtml(results = [], session = null, schemeText = '', options = {}) {
    const meta = resolveMeta(results[0] || {}, session, schemeText);
    const parsedAll = results.map(r => ({ r, p: parseR14(r, schemeText, session) }));
    const qStats = new Map();
    const topicStats = new Map();
    const extras = [];
    let warnCount = 0;
    const studentsWithWarnings = [];

    parsedAll.forEach(({ r, p }) => {
        const warns = validateReportDetailed(p);
        if (warns.length) { warnCount += warns.length; studentsWithWarnings.push({ name: r.studentName || 'Student', count: warns.length, messages: warns.map(x => x.message) }); }
        p.questions.forEach(q => {
            const s = qStats.get(q.qNum) || { qNum: q.qNum, topic: q.topic, max: q.max, sum: 0, n: 0, lost: 0, missedPoints: new Map() };
            s.max = Math.max(s.max, q.max);
            s.sum += q.score;
            s.n += 1;
            if (q.score < q.max) s.lost += 1;
            q.points.forEach(pt => {
                if (pt.status === 'full') return;
                const key = `${pt.id}${pt.name ? ' ' + pt.name : ''}`;
                s.missedPoints.set(key, (s.missedPoints.get(key) || 0) + 1);
            });
            qStats.set(q.qNum, s);

            byTopic(q).forEach(x => {
                const t = topicStats.get(x.topic) || { topic: x.topic, got: 0, max: 0, pages: new Set() };
                t.got += x.score;
                t.max += x.max;
                if (x.ncertPage) t.pages.add(x.ncertPage);
                topicStats.set(x.topic, t);
            });
        });
        p.extraPoints.forEach(e => extras.push({ student: r.studentName || 'Student', ...e }));
    });

    const qRows = Array.from(qStats.values()).sort((a, b) => naturalQSort(a.qNum, b.qNum));
    const topicRows = Array.from(topicStats.values())
        .map(t => ({ ...t, pct: t.max ? t.got / t.max : 0 }))
        .sort((a, b) => a.pct - b.pct);

    const n = results.length;
    const classTotal = parsedAll.reduce((s, x) => s + x.p.total, 0);
    const maxTotal = parsedAll.length ? parsedAll[0].p.maxTotal : 0;
    const avg = n ? classTotal / n : 0;

    const pctCls = (pct) => pct >= STRONG_THRESHOLD ? 'full' : (pct >= 0.4 ? 'half' : 'missing');

    return `
        <div class="header">
            <h1>NERD TUTORS</h1>
            <p>CLASS SUMMARY · TEACHER COPY</p>
        </div>
        <div class="meta-grid">
            <div class="meta-item"><span class="label">Test</span><span class="value">${esc(meta.testName || 'Exam')}</span></div>
            <div class="meta-item"><span class="label">Class</span><span class="value">${esc(meta.cls)}</span></div>
            <div class="meta-item"><span class="label">Subject</span><span class="value">${esc(meta.subject)}</span></div>
            <div class="meta-item"><span class="label">Students</span><span class="value">${n}</span></div>
            <div class="meta-item"><span class="label">Class Average</span><span class="value">${fmtMarks(Math.round(avg * 10) / 10)} / ${fmtMarks(maxTotal)}</span></div>
            ${meta.chapter ? `<div class="meta-item meta-wide"><span class="label">Chapter</span><span class="value">${esc(meta.chapter)}</span></div>` : ''}
        </div>

        <div class="report-block">
            <h3 class="section-title compact">📚 Topic Weakness (weakest first)</h3>
            <table class="topic-table">
                <thead><tr><th>Topic</th><th>Class marks</th><th>Accuracy</th><th>Status</th></tr></thead>
                <tbody>${topicRows.map(t => `<tr><td>${esc(t.topic)}${t.pages.size ? ` <span class="muted">(NCERT p. ${esc(formatPages(t.pages))})</span>` : ''}</td><td>${fmtMarks(t.got)} / ${fmtMarks(t.max)}</td><td>${Math.round(t.pct * 100)}%</td><td><span class="chip ${pctCls(t.pct)}">${t.pct >= STRONG_THRESHOLD ? 'Strong' : 'Revise'}</span></td></tr>`).join('')}</tbody>
            </table>
        </div>

        <h3 class="section-title compact">📊 Question-wise Analysis</h3>
        <table class="topic-table qwise">
            <thead><tr><th>Q</th><th>Topic</th><th>Max</th><th>Avg marks</th><th>% lost marks</th><th>Most-missed points</th></tr></thead>
            <tbody>${qRows.map(s => {
                const avgQ = s.n ? s.sum / s.n : 0;
                const lostPct = s.n ? s.lost / s.n : 0;
                const missed = Array.from(s.missedPoints.entries()).sort((a, b) => b[1] - a[1]).slice(0, 2)
                    .map(([k, c]) => `${esc(k)} (${c})`).join('; ');
                return `<tr><td><strong>${esc(s.qNum)}</strong></td><td>${esc(s.topic)}</td><td>${fmtMarks(s.max)}</td><td><span class="chip ${pctCls(s.max ? avgQ / s.max : 0)}">${fmtMarks(Math.round(avgQ * 100) / 100)}</span></td><td>${Math.round(lostPct * 100)}% <span class="muted">(${s.lost}/${s.n})</span></td><td class="muted">${missed || '—'}</td></tr>`;
            }).join('')}</tbody>
        </table>

        <div class="report-block teacher-box">
            <h3 class="section-title compact teacher">🧑‍🏫 All Extra Points Awarded (one-time review)</h3>
            ${extras.length ? `
                <table class="topic-table">
                    <thead><tr><th>Student</th><th>Question</th><th>Student's words</th><th>Given</th></tr></thead>
                    <tbody>${extras.map(e => `<tr><td>${esc(e.student)}</td><td>${esc(e.questionNumber || '?')}</td><td><em>"${esc(e.quote)}"</em></td><td>${fmtMarks(e.marks)}</td></tr>`).join('')}</tbody>
                </table>` : '<p class="muted" style="margin:0.25rem 0 0;">No extra points were awarded in this batch.</p>'}
        </div>

        <div class="report-block warn-box ${warnCount ? 'has-warn' : 'ok'}">
            <h3 class="section-title compact teacher">${warnCount ? `⚠️ ${warnCount} Validation Warning(s)` : '✅ All Reports Passed Validation'}</h3>
            ${studentsWithWarnings.length ? `<ul>${studentsWithWarnings.map(s => `<li><b>${esc(s.name)}</b> — ${s.messages.map(m => esc(m)).join(' · ')}</li>`).join('')}</ul><p class="muted" style="margin:0.25rem 0 0;">Fix these in Admin → Results → ⚠️ Review Warnings.</p>` : ''}
        </div>
    `;
}

// ---------- CSS ----------
export function getReportCss() {
    return `
        *, *:before, *:after { box-sizing: border-box !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        .report-pdf-page { font-family: 'Poppins', 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; color: #2d3748; background: #ffffff; line-height: 1.4; padding: 0; width: 100%; margin: 0 auto; }
        .header { border-bottom: 4px solid #1e3c72; padding-bottom: 0.35rem; margin-bottom: 0.6rem; text-align: center; break-inside: avoid; page-break-inside: avoid; }
        .header h1 { margin: 0; color: #1e3c72; font-size: 1.8rem; font-weight: 800; letter-spacing: 1px; }
        .header p { margin: 4px 0 0 0; color: #718096; font-size: 0.8rem; letter-spacing: 2px; text-transform: uppercase; font-weight: 600; }

        .meta-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 0.4rem 0.75rem; margin-bottom: 0.6rem; background: #f8fafc; padding: 0.55rem 0.75rem; border-radius: 12px; border: 1px solid #e2e8f0; break-inside: avoid; page-break-inside: avoid; }
        .meta-item { display: flex; flex-direction: column; gap: 0.1rem; font-size: 0.88rem; min-width: 0; overflow-wrap: anywhere; }
        .meta-item.meta-wide { grid-column: span 5; flex-direction: row; gap: 0.5rem; align-items: baseline; }
        .meta-item .label { font-weight: 500; color: #718096; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.5px; }
        .meta-item .value { font-weight: 700; color: #2d3748; }

        .dashboard-split { display: flex; gap: 0.75rem; margin-bottom: 0.6rem; align-items: stretch; break-inside: avoid; page-break-inside: avoid; }
        .score-card-left { flex: 1; min-width: 0; background: #ffffff; border: 1.5px solid #e2e8f0; border-radius: 14px; padding: 0.7rem; display: flex; flex-direction: column; align-items: center; justify-content: space-between; }
        .perf-card-right { flex: 1.5; min-width: 0; background: #ffffff; border: 1.5px solid #e2e8f0; border-radius: 14px; padding: 0.7rem; display: flex; flex-direction: column; }
        .card-title { font-weight: 700; font-size: 0.75rem; color: #c53030; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 0.35rem; }
        .score-display { font-size: 2.4rem; font-weight: 900; color: #c53030; line-height: 1; margin: 0.15rem 0 0.35rem 0; text-align: center; }
        .score-stats { width: 100%; border-top: 1px solid #edf2f7; padding-top: 0.3rem; margin-bottom: 0.45rem; }
        .stat-row { display: flex; justify-content: space-between; align-items: center; padding: 0.12rem 0; font-size: 0.8rem; color: #4a5568; }
        .badge-row { display: flex; gap: 0.4rem; width: 100%; justify-content: space-between; margin-top: auto; }
        .badge-box { flex: 1; display: flex; flex-direction: column; align-items: center; padding: 0.3rem 0.2rem; border-radius: 8px; font-size: 0.68rem; font-weight: 600; text-align: center; }
        .badge-box.correct { background-color: #f0fdf4; border: 1px solid #bbf7d0; color: #15803d; }
        .badge-box.partial { background-color: #fffaf0; border: 1px solid #fef3c7; color: #b7791f; }
        .badge-box.incorrect { background-color: #fff5f5; border: 1px solid #fed7d7; color: #c53030; }
        .badge-num { font-size: 0.95rem; font-weight: 900; }
        .time-note { text-align: center; color: #718096; font-size: 0.68rem; margin-top: 0.45rem; border-top: 1px dashed #e2e8f0; padding-top: 0.3rem; width: 100%; }

        .perf-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 0.3rem; margin-bottom: 0.45rem; }
        .perf-badge { display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: 7px; border: 1px solid transparent; padding: 0.25rem 0.15rem; font-size: 0.66rem; }
        .perf-badge.correct { background-color: #f0fdf4; border-color: #bbf7d0; color: #15803d; }
        .perf-badge.partial { background-color: #fffaf0; border-color: #fef3c7; color: #b7791f; }
        .perf-badge.incorrect { background-color: #fff5f5; border-color: #fed7d7; color: #c53030; }
        .topic-inline { margin-bottom: 0.35rem; }
        .topic-inline .topic-table td, .topic-inline .topic-table th { padding: 0.12rem 0.4rem; }
        .legend-row { display: flex; gap: 0.6rem; font-size: 0.64rem; font-weight: 600; color: #718096; margin-top: auto; border-top: 1px solid #edf2f7; padding-top: 0.35rem; flex-wrap: wrap; }

        .section-title { color: #1e3c72; border-bottom: 2px solid #e2e8f0; padding-bottom: 0.25rem; margin: 0.8rem 0 0.45rem 0; font-size: 1.02rem; font-weight: 700; break-after: avoid; page-break-after: avoid; }
        .section-title.compact { margin: 0 0 0.35rem 0; font-size: 0.92rem; }
        .section-title.teacher { color: #7c2d12; }
        ul { padding-left: 1.15rem; margin: 0.2rem 0; }
        li { margin-bottom: 0.2rem; font-size: 0.82rem; color: #4a5568; }
        p { font-size: 0.84rem; color: #4a5568; }
        .muted { color: #94a3b8; font-size: 0.78rem; }
        .report-block { display: block; width: 100%; break-inside: avoid; page-break-inside: avoid; margin-bottom: 0.55rem; }

        .topic-box, .revise-box, .summary-box, .teacher-box, .warn-box, .appeal-box { border: 1px solid #e2e8f0; border-radius: 10px; padding: 0.5rem 0.7rem; background: #ffffff; }
        .summary-box { font-size: 0.82rem; color: #4a5568; background: #f8fafc; }
        .revise-box { background: #fffbeb; border-color: #fde68a; }
        .revise-box ul.tips li { color: #92400e; }
        .teacher-box { background: #fff7ed; border-color: #fed7aa; }
        .warn-box.has-warn { background: #fef2f2; border-color: #fecaca; }
        .warn-box.has-warn li { color: #991b1b; }
        .warn-box.ok { background: #f0fdf4; border-color: #bbf7d0; }
        .appeal-box { background: #fffaf0; border-left: 4px solid #dd6b20; font-size: 0.82rem; color: #7b341e; }

        .topic-table { width: 100%; max-width: 100%; border-collapse: collapse; font-size: 0.78rem; }
        .topic-table td, .topic-table th, .pt-table td { overflow-wrap: anywhere; }
        .topic-table th { text-align: left; background: #f1f5f9; color: #475569; font-weight: 700; padding: 0.25rem 0.45rem; border-bottom: 1px solid #e2e8f0; }
        .topic-table td { padding: 0.22rem 0.45rem; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
        .topic-table tr { break-inside: avoid; page-break-inside: avoid; }

        .chip { display: inline-block; padding: 0 0.4rem; border-radius: 10px; font-weight: 700; font-size: 0.72rem; white-space: nowrap; border: 1px solid transparent; }
        .chip.full { background: #f0fdf4; color: #15803d; border-color: #bbf7d0; }
        .chip.half { background: #fffaf0; color: #b7791f; border-color: #fde68a; }
        .chip.missing { background: #fff5f5; color: #c53030; border-color: #fed7d7; }
        .chip.mini { font-size: 0.64rem; padding: 0 0.25rem; }
        .extra-tag { display: inline-block; background: #ede9fe; color: #5b21b6; border: 1px solid #ddd6fe; border-radius: 10px; font-size: 0.68rem; font-weight: 700; padding: 0 0.4rem; }
        .blank-tag { display: inline-block; background: #fee2e2; color: #b91c1c; border: 1px solid #fecaca; border-radius: 10px; font-size: 0.68rem; font-weight: 700; padding: 0 0.4rem; }
        .vi-tag { display: inline-block; background: #fef3c7; color: #92400e; border: 1px solid #fde68a; border-radius: 10px; font-size: 0.68rem; font-weight: 700; padding: 0 0.4rem; margin-left: 0.3rem; }

        .q-list { display: block; }
        .q-line { display: flex; align-items: baseline; gap: 0.45rem; padding: 0.22rem 0.6rem; margin-bottom: 0.25rem; border: 1px solid #bbf7d0; background: #f0fdf4; border-radius: 8px; font-size: 0.8rem; color: #166534; break-inside: avoid; page-break-inside: avoid; }
        .q-line-num { font-weight: 800; min-width: 2.6rem; }
        .q-line-tick { font-weight: 900; }
        .q-line-score { font-weight: 700; }
        .q-line-pts { color: #15803d; }
        .q-line-topic { margin-left: auto; color: #64748b; font-size: 0.72rem; white-space: nowrap; }
        .q-line.wrong-line { border-color: #fecaca; background: #fff5f5; color: #9b2c2c; }
        .q-line.wrong-line .q-line-pts { color: #7f1d1d; }

        .q-card { background: #ffffff; border: 1px solid #e2e8f0; border-left: 4px solid #f59e0b; border-radius: 8px; padding: 0.45rem 0.7rem; margin-bottom: 0.4rem; break-inside: auto; page-break-inside: auto; }
        .q-card-head, .pt-table thead { break-after: avoid; page-break-after: avoid; }
        .pt-table tr, .model-box li { break-inside: avoid; page-break-inside: avoid; }
        .q-card.zero { border-left-color: #dc2626; }
        .q-card-head { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; border-bottom: 1px solid #edf2f7; padding-bottom: 0.25rem; margin-bottom: 0.35rem; font-size: 0.86rem; }
        .q-topic { color: #64748b; font-weight: 500; font-size: 0.78rem; }
        .q-badge { font-weight: 800; padding: 0.05rem 0.6rem; border-radius: 12px; white-space: nowrap; font-size: 0.8rem; }
        .q-badge.partial { background: #fef3c7; color: #92400e; }
        .q-badge.zero { background: #fed7d7; color: #9b2c2c; }
        .q-text { font-size: 0.78rem; color: #475569; margin-bottom: 0.3rem; }
        .q-ans, .q-mistake, .q-feedback, .q-extra { margin: 0.15rem 0; font-size: 0.8rem; }
        .q-feedback { color: #c53030; }
        .wrong { background: #fecaca; color: #991b1b; font-weight: 700; padding: 0 3px; border-radius: 3px; }

        .pt-table { width: 100%; border-collapse: collapse; font-size: 0.76rem; margin: 0.1rem 0 0.3rem; }
        .pt-table th { text-align: left; color: #64748b; font-weight: 600; font-size: 0.68rem; text-transform: uppercase; letter-spacing: 0.3px; padding: 0.1rem 0.35rem; border-bottom: 1px solid #e2e8f0; }
        .pt-table td { padding: 0.12rem 0.35rem; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
        .pt-id { font-weight: 800; color: #1e3c72; width: 2.2rem; }
        .pt-name { width: 30%; }
        .pt-status { width: 5.2rem; }
        .pt-marks { width: 2.8rem; font-weight: 800; text-align: center; white-space: nowrap; }
        .pt-max { font-weight: 600; opacity: 0.6; font-size: 0.85em; }
        .pt-reason { color: #b45309; font-size: 0.72rem; margin-top: 0.1rem; }
        tr.pt-missing .pt-marks { color: #c53030; }
        tr.pt-half .pt-marks { color: #b7791f; }
        tr.pt-full .pt-marks { color: #15803d; }

        .model-box { margin-top: 0.25rem; background: #f0fdf4; border: 1px solid #bbf7d0; padding: 0.35rem 0.6rem; border-radius: 6px; font-size: 0.78rem; color: #15803d; }
        .model-box ul { margin: 0.15rem 0 0; }
        .model-box li { color: #166534; font-size: 0.78rem; margin-bottom: 0.1rem; }
        .solution-box .sol-lines { margin-top: 0.2rem; }
        .solution-box .sol-line { color: #166534; font-size: 0.78rem; line-height: 1.45; white-space: pre-wrap; break-inside: avoid; page-break-inside: avoid; }

        .qwise td:first-child { white-space: nowrap; }
        .class-summary-page .header p { color: #7c2d12; }

        @media (max-width: 640px) {
            .meta-grid { grid-template-columns: repeat(2, 1fr); }
            .meta-item.meta-wide { grid-column: span 2; }
            .dashboard-split { flex-direction: column; }
            .perf-grid { grid-template-columns: repeat(4, 1fr); }
            .pt-table th:nth-child(2), .pt-table td.pt-name { display: none; }
        }
    `;
}

/** Wraps report body HTML in a complete printable document. */
export function buildPrintableDocument(bodyHtml, title = 'Report Card', options = {}) {
    const toolbar = options.toolbar === false ? '' : `
    <div class="no-print" style="position: fixed; top: 14px; right: 18px; z-index: 99999; display: flex; gap: 10px; background: rgba(255,255,255,0.95); padding: 8px 12px; border-radius: 10px; box-shadow: 0 4px 16px rgba(0,0,0,0.18); border: 1px solid #cbd5e1;">
        <button onclick="window.print()" style="background: linear-gradient(135deg, #1e3c72, #2a5298); color: white; border: none; padding: 8px 16px; border-radius: 6px; font-weight: 700; font-size: 0.9rem; cursor: pointer;">🖨️ Print / Save PDF</button>
        <button onclick="window.close()" style="background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1; padding: 8px 14px; border-radius: 6px; font-weight: 600; font-size: 0.85rem; cursor: pointer;">✕ Close</button>
    </div>`;
    return `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${esc(title)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
    <style>
        @page { size: A4 portrait; margin: 6mm 7mm; }
        body { font-family: 'Poppins', 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; padding: 6mm; margin: 0 auto; max-width: 210mm; color: #2d3748; line-height: 1.4; background: #ffffff; }
        ${getReportCss()}
        .student-report-page { break-after: page; page-break-after: always; }
        .student-report-page:last-child { break-after: auto; page-break-after: auto; }
        @media print {
            .no-print, .no-print * { display: none !important; }
            body { padding: 0 !important; margin: 0 !important; max-width: none; }
        }
    </style>
</head>
<body>
    ${toolbar}
    ${bodyHtml}
</body>
</html>`;
}
