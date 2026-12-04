'use strict';

// Prove which LFX environment and account a token belongs to, from the token
// itself. `lfx auth status` can't be trusted for this: the lfx CLI shares one
// login-state file across its credential stores (last login wins), so status
// can print one login's environment next to another login's token.
//
// The token stays in memory. It is never logged or put in an error message,
// and every message built from an error passes through redact().

// Decode a JWT's payload without verifying its signature. This is a
// wrong-environment check on a token from our own credential store, not
// authentication. Error messages never include the token.
function decodeJwtClaims(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) throw new Error('The lfx access token is not a JWT; cannot verify its environment.');
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('The lfx access token payload could not be decoded; cannot verify its environment.');
  }
}

// The custom claim carrying the LF username in an LFX access token (observed on
// a dev token, 2026-12-04).
const USERNAME_CLAIM = 'http://lfx.dev/claims/username';

// Throw unless the token's claims prove it is for `env` and the expected LF
// account. Issuer and audience are compared by exact string: the prod
// audience contains "lfx.dev", so a substring test would misclassify it.
function assertClaimsForEnv(claims, env, expectedUser) {
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const user = claims[USERNAME_CLAIM];
  const problems = [];
  if (claims.iss !== env.issuer) problems.push(`issuer is ${JSON.stringify(claims.iss)}, want ${JSON.stringify(env.issuer)}`);
  if (!aud.includes(env.audience)) problems.push(`audience does not include ${JSON.stringify(env.audience)}`);
  if (!expectedUser) problems.push('no expected LF username given (--as)');
  else if (String(user || '').toLowerCase() !== String(expectedUser).toLowerCase()) {
    problems.push(`token is for ${JSON.stringify(user || '(no username claim)')}, want ${JSON.stringify(expectedUser)}`);
  }
  if (problems.length) {
    const login = ['lfx', ...env.storeArgs, 'auth', 'login', '--env', env.lfxEnvironment].join(' ');
    throw new Error(`The lfx login is not the ${env.name} login this run expects: ${problems.join('; ')}. Log in with \`${login}\` and re-run.`);
  }
}

// Anything shaped like a JWT (three base64url segments, the first being the
// base64 of '{"'), and the value after "Bearer ". Applied to every message the
// uploader builds from an error, on top of removing the exact token.
const JWT_LIKE_RE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;
const BEARER_RE = /(Bearer\s+)[^\s"',;]+/gi;

function redact(text, secrets = []) {
  let s = String(text == null ? '' : text);
  for (const secret of secrets) {
    if (secret) s = s.split(String(secret)).join('[redacted]');
  }
  return s.replace(JWT_LIKE_RE, '[redacted]').replace(BEARER_RE, '$1[redacted]');
}

// A token with less than MIN_REMAINING_MS left is treated as stale. The lfx
// CLI refreshes a cached token once it has under CLI_REFRESH_BELOW_MS left
// (lfx-cli credstore.ValidAccessToken, 30s skew; resolveAccessToken refreshes
// and saves), so a stale token is waited out to that point and fetched again.
const MIN_REMAINING_MS = 90 * 1000;
const CLI_REFRESH_BELOW_MS = 30 * 1000;

// Returns getToken(): each call runs `lfx [store args] auth token` and resolves
// to a token proven to belong to `env` and `expectedUser`.
//   exec(argv) -> Promise<stdout>
function createTokenSource({ env, expectedUser, exec, now = Date.now, sleep }) {
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const tokenCmd = ['lfx', ...env.storeArgs, 'auth', 'token'];
  const loginCmd = ['lfx', ...env.storeArgs, 'auth', 'login', '--env', env.lfxEnvironment];

  async function fetchVerified() {
    let out;
    try {
      out = await exec(tokenCmd);
    } catch (e) {
      throw new Error(redact(
        `\`${tokenCmd.join(' ')}\` failed: ${e && e.message ? e.message : e}. Log in with \`${loginCmd.join(' ')}\` and re-run.`,
      ));
    }
    const token = String(out).trim();
    const claims = decodeJwtClaims(token);
    assertClaimsForEnv(claims, env, expectedUser);
    const remaining = Number(claims.exp) * 1000 - now();
    if (!Number.isFinite(remaining)) throw new Error('The lfx access token has no expiry claim.');
    return { token, remaining };
  }

  return async function getToken() {
    let { token, remaining } = await fetchVerified();
    if (remaining < MIN_REMAINING_MS) {
      // `lfx auth token` returns the cached token until it has under 30s
      // left, then refreshes it. Wait for that point and ask again.
      await wait(Math.max(0, remaining - CLI_REFRESH_BELOW_MS + 1000));
      ({ token, remaining } = await fetchVerified());
      if (remaining < MIN_REMAINING_MS) {
        throw new Error(`The lfx access token is about to expire and was not refreshed. Run \`${tokenCmd.join(' ')}\` once and re-run.`);
      }
    }
    return token;
  };
}

module.exports = { decodeJwtClaims, assertClaimsForEnv, redact, createTokenSource, USERNAME_CLAIM };
