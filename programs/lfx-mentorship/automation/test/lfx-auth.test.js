'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decodeJwtClaims, assertClaimsForEnv, redact, createTokenSource } = require('../lib/lfx-auth');

// Build an unsigned JWT-shaped token carrying `claims`.
function makeJwt(claims) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc(claims)}.c2lnbmF0dXJlLXBsYWNlaG9sZGVy`;
}

test('decodeJwtClaims: returns the payload claims', () => {
  const claims = decodeJwtClaims(makeJwt({ iss: 'https://issuer.example/', exp: 123 }));
  assert.deepEqual(claims, { iss: 'https://issuer.example/', exp: 123 });
});

test('decodeJwtClaims: rejects a non-JWT without echoing it', () => {
  const secret = 'opaque-secret-token-value';
  assert.throws(() => decodeJwtClaims(secret), (e) => /not a JWT/.test(e.message) && !e.message.includes(secret));
});

test('decodeJwtClaims: rejects an undecodable payload without echoing it', () => {
  const secret = 'eyJhbGciOiJSUzI1NiJ9.not-json-at-all.c2ln';
  assert.throws(() => decodeJwtClaims(secret), (e) => /could not be decoded/.test(e.message) && !e.message.includes(secret));
});

const DEV = {
  name: 'dev',
  lfxEnvironment: 'development',
  storeArgs: ['--insecure-storage'],
  issuer: 'https://linuxfoundation-dev.auth0.com/',
  audience: 'https://lfx-api.dev.v2.cluster.linuxfound.info/',
};
const USERNAME = 'http://lfx.dev/claims/username';
const devClaims = (over = {}) => ({
  iss: DEV.issuer,
  aud: [DEV.audience, 'https://linuxfoundation-dev.auth0.com/userinfo'],
  [USERNAME]: 'devuser',
  ...over,
});

test('assertClaimsForEnv: accepts a token for the expected environment and account', () => {
  assert.doesNotThrow(() => assertClaimsForEnv(devClaims(), DEV, 'devuser'));
});

test('assertClaimsForEnv: accepts a single-string audience', () => {
  assert.doesNotThrow(() => assertClaimsForEnv(devClaims({ aud: DEV.audience }), DEV, 'devuser'));
});

test('assertClaimsForEnv: compares the username case-insensitively', () => {
  assert.doesNotThrow(() => assertClaimsForEnv(devClaims(), DEV, 'DevUser'));
});

// LOCKED: regression for the lfx CLI sharing one login state across credential stores (2026-12-04).
// A production token must never pass as a dev token, whatever `lfx auth status` says.
test('assertClaimsForEnv: rejects a production token when dev is expected', () => {
  const prod = devClaims({ iss: 'https://sso.linuxfoundation.org/', aud: ['https://lfx-api.v2.cluster.lfx.dev/'] });
  assert.throws(() => assertClaimsForEnv(prod, DEV, 'devuser'), /not the dev login/);
});

test('assertClaimsForEnv: matches the audience exactly, not by substring', () => {
  const near = devClaims({ aud: [`${DEV.audience}extra`, 'https://lfx-api.dev.v2.cluster.linuxfound.info'] });
  assert.throws(() => assertClaimsForEnv(near, DEV, 'devuser'), /audience/);
});

test('assertClaimsForEnv: rejects a token for a different account', () => {
  assert.throws(() => assertClaimsForEnv(devClaims(), DEV, 'someoneelse'), /token is for "devuser", want "someoneelse"/);
});

test('assertClaimsForEnv: rejects when no expected account is given', () => {
  assert.throws(() => assertClaimsForEnv(devClaims(), DEV, ''), /--as/);
});

test('assertClaimsForEnv: the error says how to log in to the expected environment', () => {
  assert.throws(
    () => assertClaimsForEnv(devClaims({ iss: 'https://other/' }), DEV, 'devuser'),
    /lfx --insecure-storage auth login --env development/,
  );
});

test('redact: removes a known secret wherever it appears', () => {
  assert.equal(redact('a s3cr3t-value b s3cr3t-value', ['s3cr3t-value']), 'a [redacted] b [redacted]');
});

test('redact: removes anything shaped like a JWT, known or not', () => {
  const jwt = makeJwt({ sub: 'x' });
  assert.equal(redact(`token=${jwt};`), 'token=[redacted];');
});

test('redact: removes Bearer header values', () => {
  assert.equal(redact('Authorization: Bearer abc.def-123 sent'), 'Authorization: Bearer [redacted] sent');
});

test('redact: leaves ordinary text alone and tolerates null', () => {
  assert.equal(redact('POST /mentorship/v1/programs -> HTTP 400'), 'POST /mentorship/v1/programs -> HTTP 400');
  assert.equal(redact(null), '');
});

const NOW = Date.parse('2026-12-04T20:00:00Z');
const inSeconds = (n) => Math.floor(NOW / 1000) + n;

// A fake exec that returns the next token in `tokens` for each call and
// records every argv it was given.
function fakeExec(tokens) {
  const calls = [];
  const exec = async (argv) => {
    calls.push(argv);
    const next = tokens[Math.min(calls.length - 1, tokens.length - 1)];
    if (next instanceof Error) throw next;
    return `${next}\n`;
  };
  return { exec, calls };
}

test('createTokenSource: runs lfx auth token with the env store args and returns the verified token', async () => {
  const token = makeJwt(devClaims({ exp: inSeconds(3600) }));
  const { exec, calls } = fakeExec([token]);
  const getToken = createTokenSource({ env: DEV, expectedUser: 'devuser', exec, now: () => NOW });
  assert.equal(await getToken(), token);
  assert.deepEqual(calls, [['lfx', '--insecure-storage', 'auth', 'token']]);
});

// LOCKED: regression for token exposure (the uploader owns the Authorization header, 2026-12-04).
// A token for the wrong environment is rejected, and the error never contains the token.
test('createTokenSource: a wrong-environment token is rejected without appearing in the error', async () => {
  const token = makeJwt(devClaims({ iss: 'https://sso.linuxfoundation.org/', exp: inSeconds(3600) }));
  const { exec } = fakeExec([token]);
  const getToken = createTokenSource({ env: DEV, expectedUser: 'devuser', exec, now: () => NOW });
  await assert.rejects(getToken(), (e) => /not the dev login/.test(e.message) && !String(e.stack).includes(token));
});

// LOCKED: regression for token exposure (the uploader owns the Authorization header, 2026-12-04).
// When `lfx auth token` fails, the error names the login command and carries no token-shaped text.
test('createTokenSource: an lfx failure is reported with the login hint and redacted', async () => {
  const leaked = makeJwt({ sub: 'leak' });
  const { exec } = fakeExec([new Error(`exit 1: not logged in (stale ${leaked})`)]);
  const getToken = createTokenSource({ env: DEV, expectedUser: 'devuser', exec, now: () => NOW });
  await assert.rejects(getToken(), (e) =>
    /lfx --insecure-storage auth token` failed/.test(e.message)
    && /lfx --insecure-storage auth login --env development/.test(e.message)
    && !String(e.stack).includes(leaked));
});

test('createTokenSource: a token with under 90s left is waited out until the CLI refreshes it, then fetched again', async () => {
  const stale = makeJwt(devClaims({ exp: inSeconds(60) }));
  const fresh = makeJwt(devClaims({ exp: inSeconds(3600) }));
  const { exec, calls } = fakeExec([stale, fresh]);
  const sleeps = [];
  const getToken = createTokenSource({ env: DEV, expectedUser: 'devuser', exec, now: () => NOW, sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(await getToken(), fresh);
  assert.equal(calls.length, 2);
  // The CLI refreshes below 30s left: wait 60s - 30s + 1s.
  assert.deepEqual(sleeps, [31000]);
});

test('createTokenSource: fails if the token is still about to expire after the retry', async () => {
  const stale = makeJwt(devClaims({ exp: inSeconds(60) }));
  const { exec } = fakeExec([stale, stale]);
  const getToken = createTokenSource({ env: DEV, expectedUser: 'devuser', exec, now: () => NOW, sleep: async () => {} });
  await assert.rejects(getToken(), /about to expire/);
});

test('createTokenSource: rejects a token with no expiry claim', async () => {
  const { exec } = fakeExec([makeJwt(devClaims())]);
  const getToken = createTokenSource({ env: DEV, expectedUser: 'devuser', exec, now: () => NOW });
  await assert.rejects(getToken(), /no expiry/);
});
