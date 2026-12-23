// Model points in the report card: "OR" questions show only the option the student answered.
// Run: node tests/report-model-points.mjs
import assert from 'node:assert/strict';
import { getModelPoints, cleanModelPoints, getSchemeBlock, getFullSolution, buildReportHtml } from '../js/report-card/report-builder.js';

const A = ['P1 – Resources are limited and must be preserved', 'P2 – Sustainable development keeps the ecological balance', 'P3 – To prevent degradation'];
const B = ['P1 – The population of different countries is different', 'P2 – Hence average income (per capita income) is used'];
const wrap = (body) => ['Q24 [2]', 'P1 – People have different goals', ...body, 'Q26 [3]', 'P1 – Removal of trade barriers'].join('\n');
const texts = (l) => l.map(x => x.text);
const want = { a: A.map(l => l.slice(5)), b: B.map(l => l.slice(5)) };

const layouts = {
    'Q25(A) / Q25(B)': ['Q25(A) [2]', ...A, 'Q25(B) [2]', ...B],
    'Q25(A) OR Q25(B)': ['Q25(A) [2]', ...A, 'OR', 'Q25(B) [2]', ...B],
    'bold headings': ['**Q25(A)** [2]', ...A, '**OR**', '**Q25(B)** [2]', ...B],
    'Q25A / Q25B': ['Q25A [2]', ...A, 'Q25B [2]', ...B],
    '(A) / (B)': ['Q25 [2]', '(A) Why sustainable?', ...A, '(B) Why not total income?', ...B],
    '**(A)** / **(B)**': ['### Q25 [2]', '**(A)**', ...A, '**(B)**', ...B],
    'A. / B.': ['Q25 [2]', 'A. Why sustainable?', ...A, 'B. Why not total income?', ...B],
    'Option A / Option B': ['Q25 [2]', 'Option A:', ...A, 'Option B:', ...B],
    '25(A) / 25(B)': ['Q25 [2]', '25(A)', ...A, '25(B)', ...B],
    'OR (B) on one line': ['Q25 (A) [2]', ...A, 'OR (B)', ...B],
    'plain OR': ['Q25 [2]', ...A, 'OR', ...B],
    'only (A) labelled': ['Q25 (A) [2]', ...A, 'OR', ...B],
    '--- OR ---': ['Q25 [2]', ...A, '--- OR ---', ...B],
    'numbering restarts': ['Q25 [2]', ...A, 'Second question', ...B]
};
const named = {
    a: [{ id: 'P1', status: 'missing', name: 'Resources are limited and must be saved' }],
    b: [{ id: 'P1', status: 'half', name: 'Population of different countries is different, so total income misleads' }]
};
for (const [name, body] of Object.entries(layouts)) {
    for (const part of ['a', 'b']) {
        const label = `Q25${part.toUpperCase()}`;
        assert.deepEqual(texts(cleanModelPoints(wrap(body), label)), want[part], `short, ${name}, ${label}`);
        assert.deepEqual(texts(cleanModelPoints(wrap(body), label, named[part])), [want[part][0]], `detailed, ${name}, ${label}`);
    }
}
// (i)/(ii) labels for a scheme that only says OR
assert.deepEqual(texts(getModelPoints(wrap(layouts['plain OR']), 'Q25(ii)')), want.b);
assert.deepEqual(texts(getModelPoints(wrap(layouts['plain OR']), 'Q25(i)')), want.a);
// No label: the first option, as before
assert.deepEqual(texts(getModelPoints(wrap(layouts['plain OR']), 'Q25')), want.a);
// OR inside a sub-part
const inner = ['Q34 [4]', '(a) One', 'P1 – First part', '(b) Two', 'P1 – Second part', '(c) Three', 'P1 – Third, first choice', 'OR', 'P1 – Third, second choice'].join('\n');
assert.deepEqual(texts(getModelPoints(inner, 'Q34(b)')), ['Second part']);
// Bullets instead of P1, P2
assert.deepEqual(texts(getModelPoints('Q7 [2]\n- first one\nOR\n- second one', 'Q7(b)')), ['second one']);
// Cannot tell which part: nothing rather than another part's answer
assert.deepEqual(getModelPoints('Q9 [6]\nP1 – aa one\nP1 – bb two\nP1 – cc three', 'Q9(b)'), []);
const three = 'Q6 [5]\n(a) t\nP1 – six a\n(b) t\nP1 – six b\nQ7 [2]\nx = 4\nOR\ny = 5';
assert.deepEqual(getModelPoints(three, 'Q6(c)'), []);
assert.deepEqual(getModelPoints(three, 'Q6(iii)(d)'), []);
assert.deepEqual(getModelPoints(three, 'Q7(c)'), []);
assert.deepEqual(texts(getModelPoints(three, 'Q7(b)')), ['y = 5']);
assert.deepEqual(getFullSolution(three, 'Q6(c)'), []);
// Sub-questions of an unlabelled question are still numbered on
assert.deepEqual(getModelPoints('Q18 [4]\nQ18.1 [1]\nP1 – aa\nQ18.2 [1]\nP1 – bb', 'Q18').map(p => p.id), ['P1', 'P2']);
assert.equal(getSchemeBlock(wrap(layouts['Q25(A) OR Q25(B)']), 'Q25(B)').includes('Resources'), false);

// The checker numbered its points differently from the scheme: use its own description
const renum = cleanModelPoints('Q15 [2]\nP1 – Anti-defection law\nP2 – Election Commission order: parties must hold organisational elections', 'Q15',
    [{ id: 'P2', status: 'half', name: 'Supreme Court affidavit giving property details and criminal cases' }]);
assert.match(renum[0].text, /affidavit/);
// A short or non-English description keeps the scheme's fuller line
assert.match(cleanModelPoints('Q15 [2]\nP1 – Anti-defection law of 1985', 'Q15', [{ id: 'P1', status: 'half', name: 'Definition' }])[0].text, /1985/);

// Maths: the worked solution of the option asked for
const maths = 'Q8 [2]\nx = 5 (1)\nOR\ny = 9 (1)';
assert.match(getFullSolution(maths, 'Q8(ii)').join(), /y = 9/);
assert.match(getFullSolution(maths, 'Q8(i)').join(), /x = 5/);
assert.match(getFullSolution(maths, 'Q8').join(), /x = 5/);

// Short report: numbers in the sentence match numbers in the list, or are left out
const report = (scheme, questionNumber, feedback) => buildReportHtml({
    studentName: 'S', subject: 'Social Science', reportStyle: 'short', score: 1, maxMarks: 2,
    breakdown: [{ questionNumber, score: 1, maxMarks: 2, attempted: true, feedback, points: [] }]
}, null, scheme);
let html = report(wrap(layouts['Q25(A) OR Q25(B)']), 'Q25(B)', 'Missed population difference (P1).');
assert.match(html, /difference \(P1\)/);
assert.match(html, /<li><b>P1<\/b> The population/);
html = report(wrap(layouts['Q25(A) OR Q25(B)']), 'Q25(B)', 'Missed population difference.');
assert.match(html, /<li>The population/);
html = report('Q18 [2]\nQ18.1\nP1 – aa one\nQ18.2\nP1 – bb two', 'Q18', 'Second part vague (P1, P2).');
assert.match(html, /Second part vague\./);
console.log('✅ report model point tests passed');
