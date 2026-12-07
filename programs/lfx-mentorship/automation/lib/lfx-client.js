'use strict';

// The uploader's LFX client. This module sends every request itself (Node
// fetch) to the environment's fixed API base, with a token lib/lfx-auth.js has
// just proven belongs to that environment. The lfx CLI only logs in and
// refreshes; it never picks the host, so its shared login state can't redirect
// a call.
//
// This module owns the Authorization header. No error it produces may contain
// the token or a request header: messages pass through redact(), fetch errors
// are rebuilt rather than wrapped (no `cause` holding the request), and
// headers are never echoed.

const { redact } = require('./lfx-auth');
const routes = require('./lfx-routes');

class LfxHttpError extends Error {
  constructor({ method, path, status, body }) {
    super(`${method} ${path} -> HTTP ${status}${body ? `: ${body}` : ''}`);
    this.name = 'LfxHttpError';
    this.status = status;
  }
}

const BODY_SNIPPET = 300;

function createLfxClient({ env, getToken, fetch: fetchImpl }) {
  async function request(method, path, { json, body, contentType } = {}) {
    if (method !== 'GET' && !env.writesEnabled) {
      throw new Error(`Writes to LFX ${env.name} are disabled in lib/lfx-routes.js (${method} ${path} refused).`);
    }
    const token = await getToken();
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
    let payload;
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(json);
    } else if (body !== undefined) {
      headers['Content-Type'] = contentType || 'application/octet-stream';
      payload = body;
    }
    let res;
    let text;
    try {
      res = await fetchImpl(`${env.apiBase}${path}`, { method, headers, body: payload, redirect: 'error' });
      text = await res.text();
    } catch (e) {
      // Rebuild rather than wrap: a fetch error's cause can hold the request,
      // headers included, so only its message and error code are kept.
      const code = e && e.cause && e.cause.code ? ` (${e.cause.code})` : '';
      throw new Error(redact(`${method} ${path} failed: ${e && e.message ? e.message : e}${code}`, [token]));
    }
    if (res.status < 200 || res.status >= 300) {
      // Redact before cutting, so a token straddling the cut can't survive in part.
      const snippet = redact(String(text || ''), [token]).replace(/\s+/g, ' ').trim().slice(0, BODY_SNIPPET);
      throw new LfxHttpError({ method, path, status: res.status, body: snippet });
    }
    if (!text) return null;
    try { return JSON.parse(text); } catch { return text; }
  }

  // Run fn; return null instead of throwing when LFX answers a 4xx other than
  // 401/403 (the data can't be read). Auth and server errors still throw.
  async function orNullOnClientError(fn) {
    try { return await fn(); } catch (e) {
      if (e instanceof LfxHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 403) return null;
      throw e;
    }
  }

  // Run fn; return null instead of throwing when LFX answers 404.
  async function orNullOn404(fn) {
    try { return await fn(); } catch (e) {
      if (e instanceof LfxHttpError && e.status === 404) return null;
      throw e;
    }
  }

  return {
    request,

    async me() {
      return request('GET', routes.paths.me());
    },

    // Every LFX project uid with this slug; the caller requires exactly one.
    async projectUids(slug) {
      return routes.pickProjectUids(await request('GET', routes.paths.projectBySlug(slug)));
    },

    // true / false, or null when the response shape isn't recognized.
    async nameAvailable(name) {
      return routes.pickNameAvailable(await request('GET', routes.paths.nameAvailability(name)));
    },

    async createProgram(payload) {
      const id = routes.pickProgramId(await request('POST', routes.paths.createProgram(), { json: payload }));
      if (!id) throw new Error('LFX accepted the program but returned no recognizable id; check LFX before re-running.');
      return id;
    },

    async uploadLogo(id, bytes, contentType) {
      await request('POST', routes.paths.logoUpload(id), { body: bytes, contentType });
    },

    // { status, raw }, or null when LFX has no such program.
    async getProgram(id) {
      const raw = await orNullOn404(() => request('GET', routes.paths.program(id)));
      return raw == null ? null : { status: routes.pickProgramStatus(raw), raw };
    },

    // Every mentor on the program as { <LF username>: <status> }, from the
    // program-writer roster, or null when it can't be read. Auth and server
    // errors still throw: they stop the run.
    async roster(id) {
      return orNullOnClientError(async () => routes.pickRoster(await request('GET', routes.paths.memberManagement(id))));
    },

    // LF usernames LFX would match for this search, spelled as LFX stores them,
    // or null when the search can't be read. Auth and server errors still throw.
    async mentorCandidates(id, query) {
      return orNullOnClientError(async () => routes.pickCandidateLfids(await request('GET', routes.paths.mentorCandidates(id, query))));
    },

    async invite(id, lfid) {
      await request('POST', routes.paths.members(id), { json: routes.inviteBody(lfid) });
    },
  };
}

module.exports = { createLfxClient, LfxHttpError };
