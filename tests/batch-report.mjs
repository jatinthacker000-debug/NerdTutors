// Run: node tests/batch-report.mjs
import assert from 'assert';
import { normalizeReportStyle, fillShortQuestion, summarizeBatchUsage, SHORT_GRADING_RULES } from '../api/_batch-report.js';
import { parseR14, validateReport, buildReportHtml } from '../js/report-card/report-builder.js';

assert.equal(normalizeReportStyle('short'), 'short');
assert.equal(normalizeReportStyle(undefined), 'detailed');
assert(!SHORT_GRADING_RULES.includes('Otherwise set "visuallyImpairedVersion": false'));

const breakdown = [
    { questionNumber: 'Q1', score: 0, maxMarks: 1, studentOption: 'A', correctOption: 'C' },
    { questionNumber: 'Q2', score: 1.5, maxMarks: 3, feedback: 'Final value missing.' },
    { questionNumber: 'Q3', score: 0, maxMarks: 2, feedback: 'Wrong formula used.' },
    { questionNumber: 'Q4', score: 0, maxMarks: 2, attempted: false },
    { questionNumber: 'Q5', score: 3, maxMarks: 3 }
].map(fillShortQuestion);
assert.equal(breakdown[0].feedback, 'Chose (A); correct answer is (C).');
assert.equal(breakdown[3].feedback, 'Not attempted.');
assert.equal(breakdown[4].feedback, '');

const result = { studentName: 'Test', score: 4.5, maxMarks: 11, breakdown, reportStyle: 'short' };
const parsed = parseR14(result);
assert.deepEqual(parsed.questions.filter(q => q.blank).map(q => q.qNum), ['Q4'], 'wrong answers are not "left blank"');
assert.deepEqual(validateReport(parsed), [], 'no false "not linked to any point" warnings');
const html = buildReportHtml(result);
assert(html.includes('Chose (A); correct answer is (C).') && !html.includes('You wrote'));
// Detailed results keep their checks
assert.equal(validateReport(parseR14({ ...result, reportStyle: undefined })).length, 1);

assert.equal(summarizeBatchUsage([{ response: {} }]), null);
const usage = summarizeBatchUsage([{ response: { usageMetadata: { promptTokenCount: 10000, candidatesTokenCount: 1000, thoughtsTokenCount: 1000 } } }], 'gemini-4-argon');
assert.equal(usage.reportInr, 0.96);
assert.equal(usage.totalInr, 3.84);
console.log('✅ batch report tests passed');
