// ============================================
// CBSE SYLLABUS: NCERT chapters per subject (rationalised books)
// Used by Teacher Insights → Syllabus coverage, and given to the AI chapter
// matcher so tested topics are filed under these exact chapter names.
//
// Edit here when the syllabus changes. Each chapter can list aliases: other
// names the AI or a paper may use for it (matched ignoring case and small words).
// Class 10 Social Science leaves out "Consumer Rights" (project work only).
// ============================================

export const SYLLABUS = {
    'Class 10th': {
        'Social Science': [
            { book: 'History', chapters: [
                { name: 'The Rise of Nationalism in Europe', aliases: ['Nationalism in Europe'] },
                { name: 'Nationalism in India' },
                { name: 'The Making of a Global World', aliases: ['Global World'] },
                { name: 'The Age of Industrialisation', aliases: ['Age of Industrialization', 'Industrialisation'] },
                { name: 'Print Culture and the Modern World', aliases: ['Print Culture'] }
            ] },
            { book: 'Geography', chapters: [
                { name: 'Resources and Development' },
                { name: 'Forest and Wildlife Resources', aliases: ['Forests and Wildlife'] },
                { name: 'Water Resources' },
                { name: 'Agriculture' },
                { name: 'Minerals and Energy Resources' },
                { name: 'Manufacturing Industries' },
                { name: 'Lifelines of National Economy' }
            ] },
            { book: 'Political Science', chapters: [
                { name: 'Power Sharing' },
                { name: 'Federalism' },
                { name: 'Gender, Religion and Caste' },
                { name: 'Political Parties' },
                { name: 'Outcomes of Democracy' }
            ] },
            { book: 'Economics', chapters: [
                { name: 'Development' },
                { name: 'Sectors of the Indian Economy' },
                { name: 'Money and Credit' },
                { name: 'Globalisation and the Indian Economy', aliases: ['Globalization and the Indian Economy', 'Globalisation'] }
            ] }
        ],
        'Mathematics': [
            { book: 'Mathematics', chapters: [
                { name: 'Real Numbers' },
                { name: 'Polynomials' },
                { name: 'Pair of Linear Equations in Two Variables', aliases: ['Linear Equations'] },
                { name: 'Quadratic Equations' },
                { name: 'Arithmetic Progressions', aliases: ['Arithmetic Progression', 'AP'] },
                { name: 'Triangles' },
                { name: 'Coordinate Geometry' },
                { name: 'Introduction to Trigonometry', aliases: ['Trigonometry'] },
                { name: 'Some Applications of Trigonometry', aliases: ['Applications of Trigonometry', 'Heights and Distances'] },
                { name: 'Circles' },
                { name: 'Areas Related to Circles' },
                { name: 'Surface Areas and Volumes' },
                { name: 'Statistics' },
                { name: 'Probability' }
            ] }
        ]
    },
    'Class 12th': {
        'Economics': [
            { book: 'Introductory Macroeconomics', chapters: [
                { name: 'National Income Accounting', aliases: ['National Income and Related Aggregates', 'National Income'] },
                { name: 'Money and Banking' },
                { name: 'Determination of Income and Employment', aliases: ['Income Determination'] },
                { name: 'Government Budget and the Economy', aliases: ['Government Budget'] },
                { name: 'Open Economy Macroeconomics', aliases: ['Balance of Payments', 'Foreign Exchange Rate'] }
            ] },
            { book: 'Indian Economic Development', chapters: [
                { name: 'Indian Economy on the Eve of Independence' },
                { name: 'Indian Economy 1950–1990', aliases: ['Indian Economy 1950-1990', 'Five Year Plans'] },
                { name: 'Liberalisation, Privatisation and Globalisation: An Appraisal', aliases: ['LPG', 'Economic Reforms since 1991', 'Liberalisation Privatisation and Globalisation'] },
                { name: 'Human Capital Formation in India', aliases: ['Human Capital Formation'] },
                { name: 'Rural Development' },
                { name: 'Employment: Growth, Informalisation and Other Issues', aliases: ['Employment'] },
                { name: 'Environment and Sustainable Development', aliases: ['Sustainable Development'] },
                { name: 'Comparative Development Experiences of India and its Neighbours', aliases: ['Comparative Development Experience', 'India and its Neighbours', 'India China Pakistan'] }
            ] }
        ],
        'Business Studies': [
            { book: 'Principles and Functions of Management', chapters: [
                { name: 'Nature and Significance of Management' },
                { name: 'Principles of Management' },
                { name: 'Business Environment' },
                { name: 'Planning' },
                { name: 'Organising', aliases: ['Organizing'] },
                { name: 'Staffing' },
                { name: 'Directing' },
                { name: 'Controlling' }
            ] },
            { book: 'Business Finance and Marketing', chapters: [
                { name: 'Financial Management' },
                { name: 'Financial Markets' },
                { name: 'Marketing Management', aliases: ['Marketing'] },
                { name: 'Consumer Protection' }
            ] }
        ],
        'Accountancy': [
            { book: 'Partnership Accounts', chapters: [
                { name: 'Accounting for Partnership: Basic Concepts', aliases: ['Partnership Fundamentals', 'Fundamentals of Partnership'] },
                { name: 'Change in Profit Sharing Ratio among the Existing Partners', aliases: ['Change in Profit Sharing Ratio', 'Reconstitution of Partnership'] },
                { name: 'Admission of a Partner' },
                { name: 'Retirement and Death of a Partner', aliases: ['Retirement of a Partner', 'Death of a Partner'] },
                { name: 'Dissolution of Partnership Firm', aliases: ['Dissolution of a Partnership Firm'] }
            ] },
            { book: 'Company Accounts and Analysis of Financial Statements', chapters: [
                { name: 'Accounting for Share Capital', aliases: ['Share Capital', 'Issue of Shares'] },
                { name: 'Issue and Redemption of Debentures', aliases: ['Debentures'] },
                { name: 'Financial Statements of a Company' },
                { name: 'Analysis of Financial Statements' },
                { name: 'Accounting Ratios', aliases: ['Ratio Analysis'] },
                { name: 'Cash Flow Statement' }
            ] }
        ]
    }
};

const SMALL_WORDS = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'to', 'its', 'for', 'on', 'with', 'among', 'chapter']);

/** "Ch 3: Water Resources (Geography)" -> ['water', 'resources']. Exported for tests. */
export function chapterWords(name) {
    return String(name || '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/\([^)]*\)/g, ' ')
        .replace(/^\s*(?:ch(?:apter)?\.?\s*\d+\s*[:.\-–]?\s*)/, ' ')
        .replace(/isation/g, 'ization').replace(/ise\b/g, 'ize')
        .replace(/[^a-z0-9]+/g, ' ')
        .split(' ')
        .filter(w => w && !SMALL_WORDS.has(w));
}

/** Chapters of a subject, flat: [{ name, book, aliases }]. */
export function syllabusChapters(grade, subject) {
    const books = (SYLLABUS[grade] || {})[subject] || [];
    return books.flatMap(b => b.chapters.map(c => ({ name: c.name, book: b.book, aliases: c.aliases || [] })));
}

/**
 * The syllabus chapter a chapter or topic name belongs to, or null.
 * Exact words (ignoring case and small words) first, then the closest by shared words:
 * all of the shorter name's words must appear in the other (so "Federalism" never
 * matches "Power Sharing", but "Rise of Nationalism in Europe" matches its chapter).
 */
export function matchSyllabusChapter(name, chapters) {
    const w = chapterWords(name);
    if (!w.length) return null;
    const key = w.join(' ');
    let best = null;
    let bestScore = 0;
    for (const c of chapters) {
        for (const label of [c.name, ...c.aliases]) {
            const cw = chapterWords(label);
            if (!cw.length) continue;
            if (cw.join(' ') === key) return c;
            const [short, long] = cw.length <= w.length ? [cw, w] : [w, cw];
            const longSet = new Set(long);
            if (!short.every(x => longSet.has(x))) continue;
            const score = short.length / long.length;
            if (score > bestScore) { bestScore = score; best = c; }
        }
    }
    return bestScore >= 0.5 ? best : null;
}
