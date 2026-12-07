'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const util = require('node:util');
const { createLfxClient, LfxHttpError } = require('../lib/lfx-client');

const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0LXVzZXIifQ.c2lnbmF0dXJlLXZhbHVlLWZvci10ZXN0cw';

const ENV = {
  name: 'dev',
  apiBase: 'https://api.example.test',
  writesEnabled: true,
};

// A fake fetch: answers each call with the next response in `responses` (an
// Error is thrown instead) and records every call.
function fakeFetch(responses) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r instanceof Error) throw r;
    return { status: r.status, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? '')) };
  };
  return { fetch, calls };
}

function client({ responses = [{ status: 200, body: {} }], env = ENV, getToken = async () => TOKEN } = {}) {
  const f = fakeFetch(responses);
  return { lfx: createLfxClient({ env, getToken, fetch: f.fetch }), calls: f.calls };
}

test('request: a GET goes to the environment API base with a Bearer token and returns the parsed JSON', async () => {
  const { lfx, calls } = client({ responses: [{ status: 200, body: { hello: 'world' } }] });
  assert.deepEqual(await lfx.request('GET', '/mentorship/v1/me'), { hello: 'world' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.example.test/mentorship/v1/me');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].init.redirect, 'error');
});

test('request: a non-2xx response throws LfxHttpError with method, path, status and a body snippet', async () => {
  const { lfx } = client({ responses: [{ status: 401, body: '{"error":"local user is not provisioned"}' }] });
  await assert.rejects(lfx.request('GET', '/mentorship/v1/me'), (e) =>
    e instanceof LfxHttpError
    && e.status === 401
    && e.message === 'GET /mentorship/v1/me -> HTTP 401: {"error":"local user is not provisioned"}');
});

test('request: a long error body is cut to 300 characters on one line', async () => {
  const { lfx } = client({ responses: [{ status: 500, body: `line1\n${'x'.repeat(400)}` }] });
  await assert.rejects(lfx.request('GET', '/p'), (e) => e.message === `GET /p -> HTTP 500: line1 ${'x'.repeat(294)}`);
});

test('request: an empty 2xx body returns null; a non-JSON body is returned as text', async () => {
  assert.equal(await client({ responses: [{ status: 204, body: '' }] }).lfx.request('GET', '/p'), null);
  assert.equal(await client({ responses: [{ status: 200, body: 'ok' }] }).lfx.request('GET', '/p'), 'ok');
});

// Everything an error could put in front of a person: message, stack, Node's
// own rendering of it (cause and own properties included), and the console.
async function capturedFailure(run) {
  const printed = [];
  const saved = { log: console.log, error: console.error, warn: console.warn };
  for (const k of Object.keys(saved)) console[k] = (...a) => printed.push(util.format(...a));
  let err;
  try { await run(); } catch (e) { err = e; } finally { Object.assign(console, saved); }
  assert.ok(err, 'expected the call to fail');
  return [String(err.message), String(err.stack), util.inspect(err, { depth: 10, showHidden: true }), ...printed].join('\n');
}

// LOCKED: regression for token exposure (the uploader owns the Authorization header, 2026-12-04).
test('request: an HTTP error that echoes the token and headers never exposes the token', async () => {
  const echo = `{"error":"bad token ${TOKEN}","headers":{"Authorization":"Bearer ${TOKEN}"}}`;
  const { lfx } = client({ responses: [{ status: 403, body: echo }] });
  const out = await capturedFailure(() => lfx.request('GET', '/mentorship/v1/me'));
  assert.ok(out.includes('HTTP 403'), out);
  assert.ok(!out.includes(TOKEN), 'token leaked into the error output');
  assert.ok(!out.includes(TOKEN.split('.')[2]), 'token signature leaked into the error output');
});

// LOCKED: regression for token exposure (the uploader owns the Authorization header, 2026-12-04).
test('request: a fetch failure carrying the token and request headers never exposes the token', async () => {
  const boom = new TypeError(`fetch failed for Bearer ${TOKEN}`);
  boom.cause = { code: 'ECONNRESET', request: { headers: { Authorization: `Bearer ${TOKEN}` } } };
  const { lfx } = client({ responses: [boom] });
  const out = await capturedFailure(() => lfx.request('GET', '/mentorship/v1/me'));
  assert.ok(out.includes('GET /mentorship/v1/me failed'), out);
  assert.ok(out.includes('ECONNRESET'), out);
  assert.ok(!out.includes(TOKEN), 'token leaked into the error output');
  assert.ok(!out.includes(TOKEN.split('.')[2]), 'token signature leaked into the error output');
  assert.ok(!/Authorization/i.test(out), 'request headers leaked into the error output');
});

// LOCKED: regression for token exposure (a token straddling the 300-character snippet cut, 2026-12-04).
test('request: a token straddling the snippet cut is not exposed in part', async () => {
  const { lfx } = client({ responses: [{ status: 400, body: `${'x'.repeat(260)} ${TOKEN}` }] });
  const out = await capturedFailure(() => lfx.request('GET', '/p'));
  const middle = TOKEN.split('.')[1];
  assert.ok(!out.includes(middle.slice(0, 12)), 'part of the token leaked into the error output');
});

// LOCKED: regression for prod safety (no write reaches an environment whose writes are disabled, 2026-12-04).
test('request: a write to an environment with writes disabled is refused before any token or request', async () => {
  let tokenReads = 0;
  const { lfx, calls } = client({ env: { ...ENV, name: 'prod', writesEnabled: false }, getToken: async () => { tokenReads += 1; return TOKEN; } });
  for (const method of ['POST', 'PUT', 'DELETE']) {
    await assert.rejects(lfx.request(method, '/mentorship/v1/programs'), /Writes to LFX prod are disabled/);
  }
  assert.equal(tokenReads, 0);
  assert.equal(calls.length, 0);
  // Reads still work there (dry runs).
  await lfx.request('GET', '/mentorship/v1/me');
  assert.equal(calls.length, 1);
});

test('request: a JSON body is sent as application/json', async () => {
  const { lfx, calls } = client({ responses: [{ status: 201, body: { id: 'x' } }] });
  await lfx.request('POST', '/mentorship/v1/programs', { json: { name: 'A' } });
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].init.body, '{"name":"A"}');
});

test('request: a binary body is sent with its own content type', async () => {
  const { lfx, calls } = client({ responses: [{ status: 200, body: '' }] });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  await lfx.request('POST', '/logo', { body: png, contentType: 'image/png' });
  assert.equal(calls[0].init.headers['Content-Type'], 'image/png');
  assert.equal(calls[0].init.body, png);
});

test('request: the token is re-read for every request', async () => {
  let tokenReads = 0;
  const { lfx } = client({ getToken: async () => { tokenReads += 1; return TOKEN; } });
  await lfx.request('GET', '/a');
  await lfx.request('POST', '/b', { json: {} });
  assert.equal(tokenReads, 2);
});

const ID = '005db8db-7efe-4433-9605-91d14174c72c';

test('projectUids: looks the slug up on the query service', async () => {
  const { lfx, calls } = client({ responses: [{ status: 200, body: { resources: [{ id: 'project:u-1' }] } }] });
  assert.deepEqual(await lfx.projectUids('k8s'), ['u-1']);
  assert.equal(calls[0].url, 'https://api.example.test/query/resources?v=1&type=project&filters_all=slug%3Ak8s&page_size=10');
});

test('nameAvailable: true, false, or null for an unrecognized shape', async () => {
  assert.equal(await client({ responses: [{ status: 200, body: { available: true } }] }).lfx.nameAvailable('A'), true);
  assert.equal(await client({ responses: [{ status: 200, body: { available: false } }] }).lfx.nameAvailable('A'), false);
  assert.equal(await client({ responses: [{ status: 200, body: { free: 1 } }] }).lfx.nameAvailable('A'), null);
});

test('createProgram: POSTs the payload and returns the new id', async () => {
  const { lfx, calls } = client({ responses: [{ status: 201, body: { id: ID, status: 'pending' } }] });
  assert.equal(await lfx.createProgram({ name: 'A' }), ID);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].url, 'https://api.example.test/mentorship/v1/programs');
  assert.equal(calls[0].init.body, '{"name":"A"}');
});

test('createProgram: a success without a recognizable id says to check LFX before re-running', async () => {
  const { lfx } = client({ responses: [{ status: 201, body: { ok: true } }] });
  await assert.rejects(lfx.createProgram({ name: 'A' }), /no recognizable id; check LFX before re-running/);
});

test('uploadLogo: POSTs the bytes with their content type', async () => {
  const { lfx, calls } = client({ responses: [{ status: 200, body: '' }] });
  await lfx.uploadLogo(ID, Buffer.from('png'), 'image/png');
  assert.equal(calls[0].url, `https://api.example.test/mentorship/v1/programs/${ID}/logo-upload`);
  assert.equal(calls[0].init.headers['Content-Type'], 'image/png');
});

test('getProgram: returns the lowercased status, or null when LFX has no such program', async () => {
  const found = client({ responses: [{ status: 200, body: { id: ID, status: 'Approved' } }] });
  assert.deepEqual(await found.lfx.getProgram(ID), { status: 'approved', raw: { id: ID, status: 'Approved' } });
  assert.equal(await client({ responses: [{ status: 404, body: '' }] }).lfx.getProgram(ID), null);
  await assert.rejects(client({ responses: [{ status: 500, body: '' }] }).lfx.getProgram(ID), /HTTP 500/);
});

test('roster: reads member-management; null when unreadable; auth or server errors still throw', async () => {
  const ok = client({ responses: [{ status: 200, body: { data: [{ username: 'A', status: 'invited' }], meta: { total: 1 } } }] });
  assert.deepEqual(await ok.lfx.roster(ID), { a: 'invited' });
  assert.equal(ok.calls[0].url, `https://api.example.test/mentorship/v1/programs/${ID}/member-management?limit=50`);
  assert.equal(await client({ responses: [{ status: 200, body: {} }] }).lfx.roster(ID), null);
  assert.equal(await client({ responses: [{ status: 404, body: '' }] }).lfx.roster(ID), null);
  await assert.rejects(client({ responses: [{ status: 401, body: '' }] }).lfx.roster(ID), /HTTP 401/);
  await assert.rejects(client({ responses: [{ status: 503, body: '' }] }).lfx.roster(ID), /HTTP 503/);
});

test('invite: POSTs the mentor invite for an LF username', async () => {
  const { lfx, calls } = client({ responses: [{ status: 201, body: {} }] });
  await lfx.invite(ID, 'jdoe');
  assert.equal(calls[0].url, `https://api.example.test/mentorship/v1/programs/${ID}/members`);
  assert.equal(calls[0].init.body, '{"lfid":"jdoe","member_type":"mentor"}');
});

test('me: reads the caller', async () => {
  const { lfx, calls } = client({ responses: [{ status: 200, body: { lfid: 'devuser' } }] });
  assert.deepEqual(await lfx.me(), { lfid: 'devuser' });
  assert.equal(calls[0].url, 'https://api.example.test/mentorship/v1/me');
});

test('mentorCandidates: searches by LF username; null when unreadable; auth or server errors still throw', async () => {
  const ok = client({ responses: [{ status: 200, body: { data: [{ lfid: 'JaneDoe', name: 'Jane' }] } }] });
  assert.deepEqual(await ok.lfx.mentorCandidates(ID, 'janedoe'), ['JaneDoe']);
  assert.equal(ok.calls[0].url, `https://api.example.test/mentorship/v1/programs/${ID}/mentor-candidates?search=janedoe`);
  assert.equal(await client({ responses: [{ status: 400, body: '' }] }).lfx.mentorCandidates(ID, 'x'), null);
  await assert.rejects(client({ responses: [{ status: 403, body: '' }] }).lfx.mentorCandidates(ID, 'x'), /HTTP 403/);
  await assert.rejects(client({ responses: [{ status: 502, body: '' }] }).lfx.mentorCandidates(ID, 'x'), /HTTP 502/);
});
