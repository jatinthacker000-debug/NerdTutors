// ============================================
// PARTS OF A QUESTION, READ FROM THE QUESTION PAPER
// "Q12 [6 marks] (Ch 2 & Ch 3) - [(a) 3 + (b) 3 marks]" asks 3 marks on each chapter.
// The checker gives one mark for the whole of Q12, so its parts, their marks and their
// chapters are read from the teacher's own tags in the paper. Used by splitByChapter()
// in report-builder.js. Tested by tests/chapter-split.mjs.
// ============================================

const HEAD_RE = /^(?:OR\b[\s:.\-–—)]*)?(?:Q|Question)\s*\.?\s*(\d+)(?!\d)(.*)$/i;
const PART_RE = /^(OR\b[\s:.\-–—]*)?\(\s*([a-h]|[ivx]+)\s*\)\s*(.*)$/i;
const plain = (l) => String(l).replace(/\*\*|__/g, '').replace(/^[#>\s•*]+/, '').trim();

/** Chapter numbers of the first "(Ch 2)" / "(Ch 2 & Ch 3)" / "(Chapters 2 and 3)" tag in a line. */
function chapterNumbers(line) {
    const m = String(line).match(/[([]\s*Ch(?:apter)?s?\.?\s*\d[^)\]]*[)\]]/i);
    return m ? (m[0].match(/\d+/g) || []).map(Number) : [];
}

/**
 * Reads a question paper.
 *   names: chapter number -> chapter name, from a list such as "CHAPTERS: Ch 1 – … ; Ch 2 – …"
 *   byQ:   question number -> its versions in paper order (an internal choice has two), each
 *          { chapters: [numbers], parts: [{ label: 'a', marks: 3, chapter: number | null }] }
 */
export function parsePaperParts(text) {
    const names = new Map();
    const byQ = new Map();
    const paper = String(text || '');
    for (const m of paper.matchAll(/(?:^|[;:|\n])[\s*_#>•-]*Ch(?:apter)?\.?\s*(\d+)\s*[–—:.-]\s*([^;|\n]+)/gi)) {
        const name = m[2].replace(/,?\s*\bCh(?:apter)?\.?\s*\d+\s*[–—:.-].*$/i, '').replace(/[*_]+/g, '').trim();
        if (name && !names.has(Number(m[1]))) names.set(Number(m[1]), name);
    }

    let num = null;
    let cur = null;
    const start = (chapters) => {
        cur = { chapters, parts: [], fromHead: false };
        if (!byQ.has(num)) byQ.set(num, []);
        byQ.get(num).push(cur);
    };
    paper.split(/\r?\n/).forEach(raw => {
        const line = plain(raw);
        const head = line.match(HEAD_RE);
        if (head) {
            const same = Number(head[1]) === num;
            num = Number(head[1]);
            // "OR" on its own line, then "Q12 …": one version, not two
            if (same && cur && cur.afterOr && !cur.parts.length) byQ.get(num).pop();
            const tagged = chapterNumbers(head[2]);
            start(tagged.length || !same || !cur ? tagged : cur.chapters);
            const list = head[2].match(/\[[^\]]*\+[^\]]*\]/);
            if (list) cur.parts = [...list[0].matchAll(/\(\s*([a-h]|[ivx]+)\s*\)\s*(\d+(?:\.\d+)?)/gi)].map(p => ({ label: p[1].toLowerCase(), marks: Number(p[2]), chapter: null }));
            cur.fromHead = cur.parts.length > 0;
            return;
        }
        if (!cur) return;
        if (/^(?:SECTION|TEXT|TABLE)\b/i.test(line)) return;
        const part = line.match(PART_RE);
        if (/^[^a-z0-9]*or[^a-z0-9]*$/i.test(line) || (part && part[1])) {
            start(cur.chapters);
            cur.afterOr = true;
            if (!part) return;
        }
        if (!part) return;
        const label = part[2].toLowerCase();
        const chapter = chapterNumbers(part[3])[0] ?? null;
        const known = cur.parts.find(p => p.label === label);
        if (known) { known.chapter = known.chapter ?? chapter; return; }
        const marks = part[3].match(/[([]\s*(\d+(?:\.\d+)?)\s*(?:marks?|m)?\s*[)\]]\s*(?:[([]\s*Ch[^)\]]*[)\]])?\s*$/i);
        if (marks && !cur.fromHead) cur.parts.push({ label, marks: Number(marks[1]), chapter });
    });
    // Instructions such as "Q12 has an internal choice" are not a version of the question
    byQ.forEach((versions, q) => { if (versions.some(v => v.chapters.length)) byQ.set(q, versions.filter(v => v.chapters.length)); });
    return { names, byQ };
}

/** Shares marks out by weight, in steps of ½ and never above a part's own marks. The shares add up to the total. */
export function shareOut(total, weights, caps) {
    const sum = weights.reduce((a, w) => a + w, 0);
    if (!(total > 0) || !(sum > 0)) return weights.map(() => 0);
    const ideal = weights.map(w => (total * w) / sum);
    const out = ideal.map((x, i) => Math.min(caps[i], Math.floor(x * 2 + 1e-9) / 2));
    let rest = total - out.reduce((a, x) => a + x, 0);
    while (rest > 1e-9) {
        let best = -1;
        out.forEach((x, i) => { if (caps[i] - x > 1e-9 && (best < 0 || ideal[i] - x > ideal[best] - out[best] + 1e-9)) best = i; });
        if (best < 0) break;
        const step = Math.min(0.5, rest, caps[best] - out[best]);
        out[best] += step;
        rest -= step;
    }
    return out;
}
