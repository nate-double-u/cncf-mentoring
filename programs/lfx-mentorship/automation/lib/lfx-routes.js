'use strict';

const { UUID_PATTERN } = require('./lfx-url');

// Every LFX-specific detail the uploader depends on lives in this one module:
// the environment table, API paths, and the response fields it reads. LFX APIs
// carry no contract-stability guarantee, so when a route or a response shape
// changes, the fix belongs here and nowhere else.
//
// The mentorship shapes below were checked against the mentorship API source
// (linuxfoundation/lfx-mentorship) and confirmed by its maintainer in the
// review of PR 260 (2026-12-05). Because the routes carry no stability
// guarantee, run one program with --only before each bulk run.

// ── Environments ────────────────────────────────────────────────────────────
// Each environment is bound to exactly one GitHub repository, so a run can
// never pair a dev LFX login with prod issues (or the reverse). lib/lfx-auth.js
// compares `issuer` and `audience` to the token's claims by exact string.
// storeArgs picks the lfx CLI credential store the token is read from.
// writesEnabled: production writes stay off until they are deliberately turned
// on in a reviewed change; reads (dry runs) work everywhere.
// siteBase: where program pages live (<siteBase><program id>). While an
// environment's siteBase is null, its programs can be created but not recorded
// on GitHub.
const ENVIRONMENTS = {
  dev: {
    name: 'dev',
    lfxEnvironment: 'development',
    storeArgs: ['--insecure-storage'],
    issuer: 'https://linuxfoundation-dev.auth0.com/',
    audience: 'https://lfx-api.dev.v2.cluster.linuxfound.info/',
    apiBase: 'https://lfx-api.dev.v2.cluster.linuxfound.info',
    siteBase: 'https://mentorship.dev.lfx.dev/programs/',
    repo: 'nate-double-u/cncf-mentoring',
    writesEnabled: true,
  },
  prod: {
    name: 'prod',
    lfxEnvironment: 'production',
    storeArgs: [],
    issuer: 'https://sso.linuxfoundation.org/',
    audience: 'https://lfx-api.v2.cluster.lfx.dev/',
    apiBase: 'https://lfx-api.v2.cluster.lfx.dev',
    siteBase: 'https://mentorship.linuxfoundation.org/programs/',
    repo: 'cncf/mentoring',
    writesEnabled: false,
  },
};

function getEnvironment(name) {
  const env = Object.hasOwn(ENVIRONMENTS, String(name)) ? ENVIRONMENTS[name] : null;
  if (!env) {
    throw new Error(`Unknown --env "${name}" (want one of: ${Object.keys(ENVIRONMENTS).join(', ')})`);
  }
  return env;
}

// ── Paths ───────────────────────────────────────────────────────────────────
const PROGRAM_ID_RE = new RegExp(`^${UUID_PATTERN}$`);

function programId(id) {
  if (!PROGRAM_ID_RE.test(String(id))) throw new Error(`Not an LFX program id: ${id}`);
  return String(id).toLowerCase();
}

const enc = encodeURIComponent;

const paths = {
  // Query service (from the lfx-v2-query-service design, used by `lfx query-svc`).
  projectBySlug: (slug) => `/query/resources?v=1&type=project&filters_all=${enc(`slug:${slug}`)}&page_size=10`,
  me: () => '/mentorship/v1/me',
  nameAvailability: (name) => `/mentorship/v1/programs/name-availability?name=${enc(name)}`,
  createProgram: () => '/mentorship/v1/programs',
  program: (id) => `/mentorship/v1/programs/${programId(id)}`,
  // Takes the raw image bytes, PNG or JPEG, at most 2 MB.
  logoUpload: (id) => `/mentorship/v1/programs/${programId(id)}/logo-upload`,
  members: (id) => `/mentorship/v1/programs/${programId(id)}/members`,
  // The program-writer roster; the API caps a page at 50 rows.
  memberManagement: (id) => `/mentorship/v1/programs/${programId(id)}/member-management?limit=50`,
  // People a program writer can invite, LF usernames spelled as LFX stores them.
  mentorCandidates: (id, query) => `/mentorship/v1/programs/${programId(id)}/mentor-candidates?search=${enc(query)}`,
};

// Request body for a mentor invite. Creates the mentor as "invited" and emails
// them; allowed only on a published program, by anyone with writer access to it
// (the account that created it has that).
function inviteBody(lfid) {
  return { lfid, member_type: 'mentor' };
}

// ── Response pickers ────────────────────────────────────────────────────────
// Each returns null (or []) for a shape it doesn't recognize, so a changed
// response surfaces as a clear error instead of a wrong value.

// Query service, observed on LFX dev: { resources: [{ id: "project:<uid>", data: {...} }] }.
// Every matching project uid; the caller requires exactly one.
function pickProjectUids(resp) {
  const list = resp && Array.isArray(resp.resources) ? resp.resources : [];
  return list.map((r) => {
    if (r && r.data && r.data.uid) return String(r.data.uid);
    const id = String((r && r.id) || '');
    return id.startsWith('project:') ? id.slice('project:'.length) : null;
  }).filter(Boolean);
}

// The mentor-candidates search: { data: [{ lfid, name, avatar_url }] } (up to
// 10). The LF usernames exactly as LFX spells them, or null for an
// unrecognized shape.
function pickCandidateLfids(resp) {
  if (!resp || !Array.isArray(resp.data)) return null;
  return resp.data.map((c) => (c && typeof c.lfid === 'string' ? c.lfid.trim() : '')).filter(Boolean);
}

// GET /me: the caller's mentorship profile, { id, email, lfid, ... } (observed on
// LFX dev). The LF username, lowercased, or null for an unrecognized shape.
function pickMeLfid(resp) {
  return resp && typeof resp.lfid === 'string' && resp.lfid.trim() ? resp.lfid.trim().toLowerCase() : null;
}

// Name availability: { available: boolean }. Observed on LFX dev.
function pickNameAvailable(resp) {
  return resp && typeof resp.available === 'boolean' ? resp.available : null;
}

// Create answers 201 with the program, including its id and status "pending".
function pickProgramId(resp) {
  return resp && PROGRAM_ID_RE.test(String(resp.id)) ? String(resp.id).toLowerCase() : null;
}

// A program read carries its status (see isApproved for the values).
function pickProgramStatus(resp) {
  return resp && typeof resp.status === 'string' ? resp.status.toLowerCase() : null;
}

// Program statuses: pending, published, rejected, archived, hidden. An approved
// program is "published"; there is no "approved". Mentors can only be added to
// a published program. Confirmed by the mentorship API source and its
// maintainer's review of PR 260.
function isApproved(status) {
  return status === 'published';
}

// The member-management roster: { data: [{ username, status, ... }], meta: { total } }.
// Returns { <lowercased LF username>: <lowercased status> } for every mentor
// with an LF account, or null when the shape is unrecognized or the page can't
// be shown to be the whole roster (meta.total missing, or not equal to the rows
// returned): a partial roster could make an invited mentor look new. Statuses: invited, requested, pending, approved, declined,
// withdrawn. Confirmed by the mentorship API source and its maintainer.
function pickRoster(resp) {
  if (!resp || !Array.isArray(resp.data)) return null;
  const total = resp.meta ? resp.meta.total : undefined;
  if (typeof total !== 'number' || total !== resp.data.length) return null;
  const roster = {};
  for (const row of resp.data) {
    // A row that names nobody could be any mentor: unreadable, not skipped.
    if (!row || (!row.username && !row.email)) return null;
    if (typeof row.status !== 'string') return null;
    const status = row.status.toLowerCase();
    if (row.username) roster[String(row.username).toLowerCase()] = status;
    // Email-only invitations (no LF account yet) have no username; every row
    // is also keyed by email so such a mentor is not invited again.
    if (row.email) roster[`email:${String(row.email).trim().toLowerCase()}`] = status;
  }
  return roster;
}

// ── Program URLs ────────────────────────────────────────────────────────────
function programUrl(env, id) {
  if (!env.siteBase) throw new Error(`The LFX ${env.name} site URL is not configured in lib/lfx-routes.js.`);
  return `${env.siteBase}${programId(id)}`;
}

// The program id is the UUID that ends a program URL. Ids are kept lowercase
// wherever they enter the uploader, so comparisons can't miss on case.
const URL_ID_RE = new RegExp(`/(${UUID_PATTERN})$`);

function programIdFromUrl(url) {
  const m = String(url || '').match(URL_ID_RE);
  return m ? m[1].toLowerCase() : null;
}

module.exports = {
  getEnvironment,
  programUrl,
  programIdFromUrl,
  paths,
  inviteBody,
  pickProjectUids,
  pickMeLfid,
  pickCandidateLfids,
  pickNameAvailable,
  pickProgramId,
  pickProgramStatus,
  isApproved,
  pickRoster,
};
