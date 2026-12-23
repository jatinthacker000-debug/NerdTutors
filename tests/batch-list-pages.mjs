// The batch list returns every page Google has, not only the newest one.
// Run: node tests/batch-list-pages.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
process.env.GCP_SERVICE_ACCOUNT_KEY = JSON.stringify({ client_email: 't@example.com', private_key: privateKey, project_id: 'p' });
process.env.GATE_SECRET = crypto.randomBytes(32).toString('hex');
process.env.GATE_CREDENTIALS = `tester:Zx9${crypto.randomBytes(8).toString('hex')}`;

const { createSignedGateToken } = await import('../api/_security.js');
const { default: handler } = await import('../api/batch-evaluate.js');
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'nt-list-'))); // the handler writes its job list here

const signed = createSignedGateToken('tester');
const token = typeof signed === 'string' ? signed : signed.token;
const job = (n) => ({ name: `projects/p/locations/global/batchPredictionJobs/${n}`, state: 'JOB_STATE_SUCCEEDED', createTime: new Date(1e12 + n * 1e6).toISOString() });
const range = (a, b) => Array.from({ length: a - b + 1 }, (_, i) => job(a - i));
const pages = { '': [range(250, 151), 'a+b/='], 'a+b/=': [range(150, 51), 'c'], c: [range(50, 1), undefined] };
let busy = 0, most = 0, failOlder = false;
globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
    if (u.host.includes('oauth2')) return json({ access_token: 'x', expires_in: 3600 });
    if (u.pathname.includes('manifests')) {
        most = Math.max(most, ++busy);
        await new Promise(r => setTimeout(r, 5));
        busy--;
        const id = decodeURIComponent(u.pathname).match(/manifests\/(\d+)/)[1];
        return json({ sessionId: `s${id}`, sessionName: `Test ${id}`, subject: 'Economics', studentsMetadata: [{ studentName: `Student ${id}` }] });
    }
    if (u.pathname.endsWith('batchPredictionJobs')) {
        const t = u.searchParams.get('pageToken') || '';
        if (t && failOlder) return json({ error: {} }, 500);
        return json({ batchPredictionJobs: pages[t][0], nextPageToken: pages[t][1] });
    }
    throw new Error(`unexpected ${u}`);
};
const list = async (pageToken) => {
    let code = 200, out;
    const res = { setHeader() { return this; }, status(c) { code = c; return this; }, json(d) { out = d; return this; }, end() { return this; } };
    await handler({ method: 'GET', headers: { 'x-gate-token': token }, query: { action: 'list', ...(pageToken ? { pageToken } : {}) }, socket: {} }, res);
    return { code, ...out };
};

const seen = [];
let next = '', calls = 0;
do {
    const r = await list(next);
    assert.equal(r.code, 200);
    assert.ok(r.jobs.length <= 100, 'one page per request');
    seen.push(...r.jobs);
    next = r.nextPageToken;
} while (next && ++calls < 10);
assert.equal(next, null);
assert.equal(new Set(seen.map(j => j.id)).size, 250);
assert.ok(seen.every(j => j.sessionId === `s${j.id}` && j.studentsMetadata[0].studentName === `Student ${j.id}`), 'each job keeps its own details');
assert.ok(most > 1 && most <= 10, `manifests are read together, at most 10 at once (${most})`);
// The newest page again: older pages did not leak into the saved list
assert.equal((await list()).jobs.length, 100);
failOlder = true;
assert.equal((await list('c')).code, 502);
console.log('✅ batch list page tests passed');
