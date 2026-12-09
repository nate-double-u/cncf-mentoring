'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  exportRepoProblems, uploadLedgerPath, uploadLockPath, knownProgramId, assessCreate, planCreate, renderCreatePlan,
  runCreate, renderCreateResult, recordProgram, githubWriteProblems, runRecord, renderRecordResult,
  assessInvite, planInvite, renderInvitePlan, runInvite, renderInviteResult,
  assessSync, planSync, runSync, renderSyncPlan, renderSyncResult, accountProblems,
} = require('../lib/lfx-upload');
const { LfxHttpError } = require('../lib/lfx-client');
const { record, TERM_CONFIG } = require('./fixtures/lfx-export');
const { runManifestPath } = require('../lib/run-manifest');

const DEV = { name: 'dev', repo: 'nate-double-u/cncf-mentoring' };

function exportWith(urls) {
  return {
    _term: '2027 Term 1 (Mar-May)',
    programs: urls.map((issue_url, i) => ({ issue_number: i + 1, issue_url })),
  };
}

test('exportRepoProblems: none when every issue is on the repository bound to the environment', () => {
  const data = exportWith([
    'https://github.com/nate-double-u/cncf-mentoring/issues/1',
    'https://github.com/nate-double-u/cncf-mentoring/issues/2',
  ]);
  assert.deepEqual(exportRepoProblems(data, DEV), []);
});

test('exportRepoProblems: issues from another repository are refused, by number', () => {
  const data = exportWith([
    'https://github.com/cncf/mentoring/issues/2029',
    'https://github.com/nate-double-u/cncf-mentoring/issues/2',
    'https://github.com/cncf/mentoring/issues/2030',
  ]);
  assert.deepEqual(exportRepoProblems(data, DEV), [
    'This export holds issues from another repository (#1, #3); --env dev only takes issues from nate-double-u/cncf-mentoring.',
  ]);
});

test('uploadLedgerPath: one ledger per environment and term, apart from populate\'s manifest', () => {
  const identity = { year: 2027, number: 1 };
  const p = uploadLedgerPath('/base', DEV, identity);
  assert.equal(p, '/base/.runs/lfx-upload-dev-2027-t1.jsonl');
  assert.notEqual(p, runManifestPath('/base', identity, DEV.repo));
  assert.equal(uploadLedgerPath('/base', { name: 'prod' }, identity), '/base/.runs/lfx-upload-prod-2027-t1.jsonl');
});

test('uploadLockPath: one lock per environment and term, next to its ledger', () => {
  const identity = { year: 2027, number: 1 };
  assert.equal(uploadLockPath('/base', DEV, identity), '/base/.runs/lfx-upload-dev-2027-t1.lock');
  assert.equal(uploadLockPath('/base', { name: 'prod' }, identity), '/base/.runs/lfx-upload-prod-2027-t1.lock');
});

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';
const BOT = { login: 'github-actions[bot]' };
const botRecord = (id) => ({ user: BOT, body: `LFX URL recorded from @nate-double-u: https://mentorship.linuxfoundation.org/programs/${id}` });
// The single-program fixtures use production URLs, so they run as production.
const PROD_ENV = { name: 'prod', repo: 'cncf/mentoring', siteBase: 'https://mentorship.linuxfoundation.org/programs/' };

test('knownProgramId: the bot record wins, then the export, then the ledger', () => {
  const record = { issue_number: 7, lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_B}` };
  const ledger = [{ type: 'created', issue: 7, id: ID_C }];
  assert.deepEqual(knownProgramId({ record, comments: [botRecord(ID_A)], ledger , env: PROD_ENV }), { id: ID_A, source: 'issue' });
  assert.deepEqual(knownProgramId({ record, comments: [], ledger , env: PROD_ENV }), { id: ID_B, source: 'export' });
  assert.deepEqual(knownProgramId({ record: { ...record, lfx_url: null }, comments: [], ledger , env: PROD_ENV }), { id: ID_C, source: 'ledger' });
  assert.equal(knownProgramId({ record: { ...record, lfx_url: null }, comments: [], ledger: [] , env: PROD_ENV }), null);
});

test('knownProgramId: only bot records count, and only this issue\'s ledger lines', () => {
  const record = { issue_number: 7, lfx_url: null };
  const spoof = { user: { login: 'someone' }, body: botRecord(ID_A).body };
  const ledger = [{ type: 'created', issue: 8, id: ID_C }, { type: 'create-intent', issue: 7, name: 'x' }];
  assert.equal(knownProgramId({ record, comments: [spoof], ledger , env: PROD_ENV }), null);
});

test('knownProgramId: comments are optional (no GitHub access)', () => {
  const record = { issue_number: 7, lfx_url: null };
  assert.deepEqual(knownProgramId({ record, comments: null, ledger: [{ type: 'created', issue: 7, id: ID_C }] , env: PROD_ENV }), { id: ID_C, source: 'ledger' });
});

// ── assessCreate: what `create` would do for one program (reads only) ──
const PROJECTS_YAML = `- name: OpenWorkflow
  slug: openworkflow
  maturity: sandbox
  homepage: https://openworkflow.example.org
  logo: https://raw.githubusercontent.com/cncf/landscape/master/hosted_logos/openworkflow.svg
  repo_url: https://github.com/example/openworkflow
`;
const ARTWORK = {
  paths: ['projects/openworkflow/icon/color/openworkflow-icon-color.png'],
  overrides: { dirs: {}, files: {} },
};
const PROJECT_UID = 'b5a1c3d2-0000-4000-8000-000000000001';

// A fake LFX client for the reads assessCreate makes; records every call.
function fakeLfx({ uids = [PROJECT_UID], available = true } = {}) {
  const calls = [];
  return {
    calls,
    async projectUids(slug) { calls.push(['projectUids', slug]); return uids; },
    async nameAvailable(name) { calls.push(['nameAvailable', name]); return available; },
  };
}

function assessInputs(overrides = {}) {
  return {
    record: record(),
    termConfig: TERM_CONFIG,
    projectsYaml: PROJECTS_YAML,
    toggleCopy: {},
    lfc102Required: true,
    artwork: ARTWORK,
    comments: [],
    ledger: [],
    env: PROD_ENV,
    lfx: fakeLfx(),
    ...overrides,
  };
}

test('assessCreate: a new program with everything resolvable is planned for creation', async () => {
  const lfx = fakeLfx();
  const a = await assessCreate(assessInputs({ lfx }));
  assert.equal(a.action, 'create');
  assert.deepEqual(a.problems, []);
  assert.equal(a.issue, 12);
  assert.equal(a.payload.name, 'CNCF - OpenWorkflow: Test Program (2027 Term 1)');
  assert.equal(a.payload.projectId, PROJECT_UID);
  assert.equal(a.payload.websiteUrl, 'https://openworkflow.example.org');
  assert.deepEqual(a.logo, { path: 'projects/openworkflow/icon/color/openworkflow-icon-color.png', format: 'png' });
  assert.deepEqual(lfx.calls, [['projectUids', 'openworkflow'], ['nameAvailable', a.payload.name]]);
});

test('assessCreate: a program already created is never planned again, and LFX is not asked', async () => {
  const lfx = fakeLfx();
  const a = await assessCreate(assessInputs({ lfx, comments: [botRecord(ID_A)] }));
  assert.deepEqual({ action: a.action, id: a.id, source: a.source, problems: a.problems }, { action: 'exists', id: ID_A, source: 'issue', problems: [] });
  assert.deepEqual(lfx.calls, []);
});

test('assessCreate: no LFX project for the slug blocks the program before any name check', async () => {
  const lfx = fakeLfx({ uids: [] });
  const a = await assessCreate(assessInputs({ lfx }));
  assert.equal(a.action, 'blocked');
  assert.equal(a.payload, null);
  assert.deepEqual(a.problems, ['No LFX project for slug "openworkflow".']);
  assert.deepEqual(lfx.calls, [['projectUids', 'openworkflow']]);
});

test('assessCreate: several LFX projects for one slug block the program, never a guess', async () => {
  const a = await assessCreate(assessInputs({ lfx: fakeLfx({ uids: ['u-1', 'u-2'] }) }));
  assert.equal(a.action, 'blocked');
  assert.deepEqual(a.problems, ['2 LFX projects have slug "openworkflow"; expected exactly one.']);
});

test('assessCreate: a project missing from projects.yml is a problem, not a crash', async () => {
  const a = await assessCreate(assessInputs({ projectsYaml: '- name: Other\n  slug: other\n' }));
  assert.equal(a.action, 'blocked');
  assert.deepEqual(a.problems, ['OpenWorkflow is not in projects.yml.', 'No website for OpenWorkflow in projects.yml.']);
});

test('assessCreate: a name already taken on LFX is never created; recovery is /lfx-url', async () => {
  const a = await assessCreate(assessInputs({ lfx: fakeLfx({ available: false }) }));
  assert.equal(a.action, 'name-taken');
  assert.equal(a.payload, null);
  assert.deepEqual(a.problems, [
    'A program named "CNCF - OpenWorkflow: Test Program (2027 Term 1)" already exists on LFX, id unknown here. '
    + 'If it is this proposal\'s, record it with /lfx-url on #12 and re-run.',
  ]);
});

// A create whose outcome is unknown (an intent line, no "created" or
// "create-refused" line) may have made the program. Whatever the name check
// says now (the export may have renamed it), never create another one.
// LOCKED: regression for duplicate LFX programs (an unsettled create plus a free name created a second program; PR 260 review, 2026-12-05).
test('assessCreate: an earlier create with an unknown outcome blocks a new one, even with the name free', async () => {
  for (const available of [true, false]) {
    const lfx = fakeLfx({ available });
    const ledger = [{ type: 'create-intent', issue: 12, name: 'An older name' }];
    const a = await assessCreate(assessInputs({ lfx, ledger }));
    assert.equal(a.action, 'unresolved', String(available));
    assert.equal(a.payload, null);
    assert.deepEqual(a.problems, ['An earlier run sent the create for #12 ("An older name") but recorded no outcome, so LFX may '
      + 'have it. If LFX has it, record it with /lfx-url on #12; if not, delete that create-intent line from the run ledger. Then re-run.']);
    assert.deepEqual(lfx.calls, []);
  }
});

test('assessCreate: a create LFX refused is settled, so the program can be created again', async () => {
  const ledger = [
    { type: 'create-intent', issue: 12, name: 'x' }, { type: 'create-refused', issue: 12 },
  ];
  const a = await assessCreate(assessInputs({ ledger }));
  assert.equal(a.action, 'create');
});

test('assessCreate: an unrecognized name-availability answer blocks the program', async () => {
  const a = await assessCreate(assessInputs({ lfx: fakeLfx({ available: null }) }));
  assert.equal(a.action, 'blocked');
  assert.deepEqual(a.problems, ['LFX gave an unrecognized answer about whether the name is free (see lib/lfx-routes.js).']);
});

test('assessCreate: a program without a usable logo is still created, its logo problem carried along', async () => {
  const a = await assessCreate(assessInputs({ artwork: { paths: [], overrides: { dirs: {}, files: {} } } }));
  assert.equal(a.action, 'create');
  assert.deepEqual(a.problems, []);
  assert.deepEqual(a.logo, { problem: 'No artwork for OpenWorkflow in cncf/artwork.' });
});

// ── planCreate: assess every program in the export ──
function fakeGh(commentsByIssue = {}) {
  const calls = [];
  return {
    calls,
    async listComments({ number }) { calls.push(['listComments', number]); return commentsByIssue[number] || []; },
  };
}

function exportOf(...records) {
  return { _term: '2027 Term 1 (Mar-May)', programs: records };
}

const second = () => record({
  issue_number: 13,
  issue_url: 'https://github.com/nate-double-u/cncf-mentoring/issues/13',
  program_name_full: 'CNCF - OpenWorkflow: Second Program (2027 Term 1)',
});

// Live issue state, read before anything is written to LFX.
const allOpen = async () => 'open';
const closedIssues = (...closed) => async (number) => (closed.includes(number) ? 'closed' : 'open');
const allApproved = async () => true;
const unapproved = (...nums) => async (number) => !nums.includes(number);

function planInputs(overrides = {}) {
  const { record: _r, comments: _c, env: _e, ...shared } = assessInputs();
  return { ...shared, env: DEV, exportData: exportOf(record(), second()), only: null, reader: fakeGh(), issueState: allOpen, issueApproved: allApproved, ...overrides };
}

test('planCreate: assesses every program, reading each issue\'s comments', async () => {
  const gh = fakeGh({ 13: [devRecord(ID_A)] });
  const plan = await planCreate(planInputs({ reader: gh }));
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.assessments.map((a) => [a.issue, a.action]), [[12, 'create'], [13, 'exists']]);
  assert.deepEqual(gh.calls, [['listComments', 12], ['listComments', 13]]);
});

// The bot's /lfx-url record is the program's identity; it must be read even
// with --no-github (which only stops GitHub writes), or a renamed or corrected
// program could be created twice or invited under an old id.
test('planCreate, planInvite and planSync: a comment reader is required', async () => {
  await assert.rejects(planCreate(planInputs({ reader: null })), /comment reader/);
  await assert.rejects(planInvite(invitePlanInputs({ reader: null })), /comment reader/);
  await assert.rejects(planSync(invitePlanInputs({ reader: null })), /comment reader/);
});

test('planCreate: --only limits the run; an issue not in the export aborts it', async () => {
  const only = await planCreate(planInputs({ only: [13] }));
  assert.deepEqual(only.assessments.map((a) => a.issue), [13]);
  const lfx = fakeLfx();
  const bad = await planCreate(planInputs({ only: [13, 99], lfx }));
  assert.deepEqual(bad, { problems: ['--only names issues that are not in this export: #99.'], assessments: [] });
  assert.deepEqual(lfx.calls, []);
});

test('planCreate: an export from another repository aborts before any call', async () => {
  const lfx = fakeLfx();
  const gh = fakeGh();
  const foreign = record({ issue_url: 'https://github.com/cncf/mentoring/issues/12' });
  const plan = await planCreate(planInputs({ exportData: exportOf(foreign), lfx, reader: gh }));
  assert.equal(plan.assessments.length, 0);
  assert.match(plan.problems[0], /another repository \(#12\)/);
  assert.deepEqual([lfx.calls, gh.calls], [[], []]);
});

// ── renderCreatePlan: the dry-run report ──
test('renderCreatePlan: one line per program, problems indented, then a summary', () => {
  const plan = { problems: [], assessments: [
    { issue: 12, action: 'create', problems: [], payload: { name: 'Prog A' }, logo: { path: 'projects/a/icon/color/a.png', format: 'png' } },
    { issue: 13, action: 'create', problems: [], payload: { name: 'Prog B' }, logo: { problem: 'No artwork for B in cncf/artwork.' } },
    { issue: 14, action: 'exists', problems: [], id: ID_A, source: 'issue' },
    { issue: 15, action: 'blocked', problems: ['No LFX project for slug "x".', 'The program has no name.'], payload: null },
    { issue: 16, action: 'name-taken', problems: ['A program named "Prog E" already exists on LFX, id unknown here.'], payload: null },
  ] };
  assert.equal(renderCreatePlan(plan, { env: DEV, apply: false }), [
    'LFX create (dev), 5 programs:',
    '  #12 create      Prog A',
    '               logo projects/a/icon/color/a.png',
    '  #13 create      Prog B',
    '               needs logo: No artwork for B in cncf/artwork.',
    `  #14 exists      ${ID_A} (from the issue's /lfx-url record)`,
    '  #15 blocked',
    '               - No LFX project for slug "x".',
    '               - The program has no name.',
    '  #16 name-taken',
    '               - A program named "Prog E" already exists on LFX, id unknown here.',
    '2 to create, 1 already created, 1 blocked, 1 name taken; 1 needs a logo.',
    'Dry run: nothing was written. Re-run with --apply to create.',
  ].join('\n'));
});

test('renderCreatePlan: an aborted plan prints only its problems', () => {
  assert.equal(renderCreatePlan({ problems: ['Bad export.'], assessments: [] }, { env: DEV, apply: false }),
    'LFX create (dev) stopped before doing anything:\n  - Bad export.');
});

// ── runCreate: create --apply on the LFX side ──
const NOW = () => '2027-01-28T00:00:00.000Z';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

// An in-memory ledger with the lib/run-manifest.js interface.
function memLedger(records = []) {
  const lines = [...records];
  return { lines, read: () => [...lines], append: (r) => lines.push(r) };
}

// A fake LFX client for writes; `events` interleaves its calls with the
// ledger's so the order can be asserted.
function writeLfx(events, { id = ID_B, createError = null, logoError = null } = {}) {
  return {
    async createProgram(payload) {
      events.push(['createProgram', payload.name]);
      if (createError) throw createError;
      return id;
    },
    async uploadLogo(programId, bytes, contentType) {
      events.push(['uploadLogo', programId, bytes.length, contentType]);
      if (logoError) throw logoError;
    },
  };
}

function writeArtwork(events, { bytes = PNG } = {}) {
  return {
    sha: 'abc123',
    async fetch(path) { events.push(['fetch', path]); return bytes; },
    async svgToPng(svg) { events.push(['svgToPng', svg.length]); return PNG; },
  };
}

function loggingLedger(events, records = []) {
  const ledger = memLedger(records);
  return { ...ledger, append: (r) => { events.push(['ledger', r.type]); ledger.append(r); }, lines: ledger.lines };
}

// The live issue reads every LFX run rechecks right before a program's writes.
const stillOpen = { issueState: async () => 'open', issueApproved: async () => true };

const toCreate = (overrides = {}) => ({
  issue: 12, action: 'create', problems: [],
  payload: { name: 'Prog A' },
  logo: { path: 'projects/a/icon/color/a.png', format: 'png' },
  ...overrides,
});

test('runCreate: intent line, create, id line at once, then the logo', async () => {
  const events = [];
  const ledger = loggingLedger(events);
  const result = await runCreate({ problems: [], assessments: [toCreate()] },
    { lfx: writeLfx(events), ledger, artwork: writeArtwork(events), now: NOW, ...stillOpen });
  assert.deepEqual(events, [
    ['ledger', 'create-intent'],
    ['createProgram', 'Prog A'],
    ['ledger', 'created'],
    ['fetch', 'projects/a/icon/color/a.png'],
    ['uploadLogo', ID_B, 4, 'image/png'],
    ['ledger', 'logo'],
  ]);
  assert.deepEqual(ledger.lines, [
    { type: 'create-intent', issue: 12, name: 'Prog A', at: NOW() },
    { type: 'created', issue: 12, id: ID_B, at: NOW() },
    { type: 'logo', issue: 12, id: ID_B, path: 'projects/a/icon/color/a.png', sha: 'abc123', at: NOW() },
  ]);
  assert.deepEqual(result, { stopped: null, outcomes: [{ issue: 12, id: ID_B, created: true, logo: 'uploaded' }] });
});

test('runCreate: a failed create stops the run, leaving its intent line for the next run to explain', async () => {
  const events = [];
  const ledger = loggingLedger(events);
  const plan = { problems: [], assessments: [toCreate(), toCreate({ issue: 13, payload: { name: 'Prog B' } })] };
  const result = await runCreate(plan, {
    lfx: writeLfx(events, { createError: new Error('POST /mentorship/v1/programs -> HTTP 503') }),
    ledger, artwork: writeArtwork(events), now: NOW, ...stillOpen,
  });
  assert.deepEqual(result, {
    stopped: { issue: 12, error: 'POST /mentorship/v1/programs -> HTTP 503' },
    outcomes: [],
  });
  assert.deepEqual(ledger.lines.map((r) => [r.type, r.issue]), [['create-intent', 12]]);
  assert.deepEqual(events.filter((e) => e[0] === 'createProgram'), [['createProgram', 'Prog A']]);
});

test('runCreate: a failed logo upload is reported and the run goes on', async () => {
  const events = [];
  const ledger = loggingLedger(events);
  const plan = { problems: [], assessments: [toCreate(), toCreate({ issue: 13, payload: { name: 'Prog B' } })] };
  const result = await runCreate(plan, {
    lfx: writeLfx(events, { logoError: new Error('POST /logo-upload -> HTTP 413') }),
    ledger, artwork: writeArtwork(events), now: NOW, ...stillOpen,
  });
  assert.equal(result.stopped, null);
  assert.deepEqual(result.outcomes.map((o) => [o.issue, o.logo]), [
    [12, 'failed: POST /logo-upload -> HTTP 413'],
    [13, 'failed: POST /logo-upload -> HTTP 413'],
  ]);
  assert.equal(ledger.lines.filter((r) => r.type === 'logo').length, 0);
});

test('runCreate: no artwork, an oversized file, or an SVG', async () => {
  const run = async (logo, artworkOpts) => {
    const events = [];
    const result = await runCreate({ problems: [], assessments: [toCreate({ logo })] },
      { lfx: writeLfx(events), ledger: memLedger(), artwork: writeArtwork(events, artworkOpts), now: NOW, ...stillOpen });
    return { logo: result.outcomes[0].logo, events: events.filter((e) => e[0] !== 'createProgram') };
  };
  assert.deepEqual(await run({ problem: 'No artwork for A in cncf/artwork.' }),
    { logo: 'needs logo: No artwork for A in cncf/artwork.', events: [] });
  const big = Buffer.alloc(2 * 1024 * 1024 + 1);
  assert.deepEqual(await run({ path: 'p/a.png', format: 'png' }, { bytes: big }),
    { logo: 'needs logo: p/a.png is 2048.0 KB; LFX allows at most 2048 KB.', events: [['fetch', 'p/a.png']] });
  assert.deepEqual(await run({ path: 'p/a.svg', format: 'svg' }), {
    logo: 'uploaded',
    events: [['fetch', 'p/a.svg'], ['svgToPng', 4], ['uploadLogo', ID_B, 4, 'image/png']],
  });
});

test('assessCreate: an existing program this tool created without a logo is due a logo retry', async () => {
  const created = { type: 'created', issue: 12, id: ID_A };
  const a = await assessCreate(assessInputs({ comments: [botRecord(ID_A)], ledger: [created] }));
  assert.equal(a.action, 'exists');
  assert.equal(a.retryLogo, true);
  assert.deepEqual(a.logo, { path: 'projects/openworkflow/icon/color/openworkflow-icon-color.png', format: 'png' });
  // Logo already uploaded, or a program made by hand: left alone.
  const done = await assessCreate(assessInputs({ comments: [botRecord(ID_A)], ledger: [created, { type: 'logo', issue: 12, id: ID_A }] }));
  assert.equal(done.retryLogo, undefined);
  const byHand = await assessCreate(assessInputs({ comments: [botRecord(ID_A)], ledger: [] }));
  assert.equal(byHand.retryLogo, undefined);
});

test('runCreate: retries a due logo on an existing program, creating nothing', async () => {
  const events = [];
  const ledger = loggingLedger(events);
  const exists = { issue: 12, action: 'exists', id: ID_A, source: 'issue', problems: [], retryLogo: true,
    logo: { path: 'projects/a/icon/color/a.png', format: 'png' } };
  const result = await runCreate({ problems: [], assessments: [exists, { ...exists, issue: 13, retryLogo: undefined }] },
    { lfx: writeLfx(events), ledger, artwork: writeArtwork(events), now: NOW, ...stillOpen });
  assert.deepEqual(result.outcomes, [{ issue: 12, id: ID_A, created: false, logo: 'uploaded' }]);
  assert.deepEqual(events.map((e) => e[0]), ['fetch', 'uploadLogo', 'ledger']);
});

test('assessCreate: a due logo retry for a project gone from projects.yml is a logo problem, not a crash', async () => {
  const a = await assessCreate(assessInputs({
    comments: [botRecord(ID_A)], ledger: [{ type: 'created', issue: 12, id: ID_A }], projectsYaml: '- name: Other\n  slug: other\n',
  }));
  assert.deepEqual(a.logo, { problem: 'OpenWorkflow is not in projects.yml.' });
});

test('renderCreatePlan: a due logo retry shows under its program', () => {
  const plan = { problems: [], assessments: [
    { issue: 14, action: 'exists', problems: [], id: ID_A, source: 'ledger', retryLogo: true, logo: { path: 'p/a.png', format: 'png' } },
  ] };
  const lines = renderCreatePlan(plan, { env: DEV, apply: false }).split('\n');
  assert.deepEqual(lines.slice(1, 3), [`  #14 exists      ${ID_A} (from this run ledger)`, '               logo retry p/a.png']);
});

test('renderCreateResult: what was written, and where a run stopped', () => {
  const done = { stopped: null, outcomes: [
    { issue: 12, id: ID_B, created: true, logo: 'uploaded' },
    { issue: 13, id: ID_C, created: true, logo: 'failed: HTTP 413' },
    { issue: 14, id: ID_A, created: false, logo: 'uploaded' },
  ] };
  assert.equal(renderCreateResult(done), [
    `  #12 created ${ID_B}; logo uploaded`,
    `  #13 created ${ID_C}; logo failed: HTTP 413`,
    `  #14 logo retry on ${ID_A}: uploaded`,
  ].join('\n'));
  const stopped = { stopped: { issue: 15, error: 'HTTP 503' }, outcomes: [done.outcomes[0]] };
  assert.equal(renderCreateResult(stopped), [
    `  #12 created ${ID_B}; logo uploaded`,
    'Stopped at #15: HTTP 503',
    'LFX may or may not have created #15; the next run checks the name before creating anything. Nothing after #15 was attempted.',
  ].join('\n'));
});

test('renderCreateResult: a program created without a usable logo reads plainly', () => {
  assert.equal(renderCreateResult({ stopped: null, outcomes: [{ issue: 12, id: ID_B, created: true, logo: 'needs logo: No artwork for A in cncf/artwork.' }] }),
    `  #12 created ${ID_B}; needs logo: No artwork for A in cncf/artwork.`);
});

// ── recordProgram: the GitHub side of create ──
const PROD_SITE = { name: 'prod', repo: 'cncf/mentoring', siteBase: 'https://mentorship.linuxfoundation.org/programs/' };
const DEV_NO_SITE = { name: 'dev', repo: 'nate-double-u/cncf-mentoring', siteBase: null };
const URL_A = `https://mentorship.linuxfoundation.org/programs/${ID_A}`;

// A fake GitHub client for the record step. `comments` is what each
// listComments call returns, in order (the last one repeats).
// `active` is what each activeWorkflowRuns call returns, in order (the last
// repeats); idle by default.
const POSTED_AT = '2026-12-10T12:00:00Z';
const run = (conclusion, n = 1) => ({ id: n, status: 'completed', conclusion, url: `https://github.com/o/r/actions/runs/${n}` });

function recordGh({ comments = [[]], status = 'Exported', statusError = null, active = [0], runs = [], closed = [] } = {}) {
  const calls = [];
  let reads = 0;
  let checks = 0;
  return {
    calls,
    async activeWorkflowRuns({ workflow }) {
      calls.push(['activeWorkflowRuns', workflow]);
      return active[Math.min(checks++, active.length - 1)];
    },
    async listComments({ number }) {
      calls.push(['listComments', number]);
      return comments[Math.min(reads++, comments.length - 1)];
    },
    async postComment({ number, body }) { calls.push(['postComment', number, body]); return { id: 1, createdAt: POSTED_AT }; },
    async workflowRunsSince({ workflow, since }) { calls.push(['workflowRunsSince', workflow, since]); return runs; },
    async issueState({ number }) { calls.push(['issueState', number]); return closed.includes(number) ? 'closed' : 'open'; },
    async getIssue({ number }) { calls.push(['getIssue', number]); return { number, id: 100 + number, nodeId: `I_${number}` }; },
    async addToBoard({ contentId }) { calls.push(['addToBoard', contentId]); return { itemId: `PVTI_${contentId}` }; },
    async readStatus({ itemId }) {
      calls.push(['readStatus', itemId]);
      if (statusError) throw statusError;
      return { node: { fieldValueByName: status ? { name: status } : null } };
    },
    async setFields({ itemId, status: s }) { calls.push(['setFields', itemId, s]); },
    async setTextField({ itemId, fieldId, text }) { calls.push(['setTextField', itemId, fieldId, text]); },
  };
}

const BOARD = { lfxUrlFieldId: 'PVTF_lfx' };
const noSleep = async () => {};

function recordInputs(overrides = {}) {
  return { issue: 12, id: ID_A, env: PROD_SITE, gh: recordGh(), board: BOARD, sleep: noSleep, ...overrides };
}

test('recordProgram: without a site URL for the environment, nothing is posted', async () => {
  const gh = recordGh();
  const r = await recordProgram(recordInputs({ env: DEV_NO_SITE, gh }));
  assert.deepEqual(r, { issue: 12, id: ID_A, recorded: 'no', reason: 'no-site', note: 'The LFX dev site URL is not configured in lib/lfx-routes.js, so this program can\'t be recorded yet.' });
  assert.deepEqual(gh.calls, []);
});

test('recordProgram: a URL the repository would refuse is never posted', async () => {
  const gh = recordGh();
  const env = { name: 'dev', repo: 'nate-double-u/cncf-mentoring', siteBase: 'https://mentorship.dev.example.org/programs/' };
  const r = await recordProgram(recordInputs({ env, gh }));
  assert.equal(r.recorded, 'no');
  assert.equal(r.note, `nate-double-u/cncf-mentoring does not accept https://mentorship.dev.example.org/programs/${ID_A} (PROGRAM_URL_PREFIXES in lib/lfx-url.js).`);
  assert.deepEqual(gh.calls, []);
});

test('recordProgram: posts /lfx-url, waits for the bot record, then the card and the LFX URL field', async () => {
  const gh = recordGh({ comments: [[], [], [], [botRecord(ID_A)]] });
  const sleeps = [];
  const r = await recordProgram(recordInputs({ gh, sleep: async (ms) => sleeps.push(ms) }));
  assert.deepEqual(r, { issue: 12, id: ID_A, url: URL_A, recorded: 'posted', card: 'moved to Posted to LFX', field: 'set' });
  assert.deepEqual(gh.calls, [
    ['listComments', 12],
    ['activeWorkflowRuns', 'lfx-proposal-approvals.yml'],
    ['listComments', 12],
    ['postComment', 12, `/lfx-url ${URL_A}`],
    ['listComments', 12],
    ['listComments', 12],
    ['activeWorkflowRuns', 'lfx-proposal-approvals.yml'],
    ['workflowRunsSince', 'lfx-proposal-approvals.yml', POSTED_AT],
    ['getIssue', 12],
    ['addToBoard', 'I_12'],
    ['readStatus', 'PVTI_I_12'],
    ['setFields', 'PVTI_I_12', 'Posted to LFX'],
    ['setTextField', 'PVTI_I_12', 'PVTF_lfx', URL_A],
  ]);
  assert.equal(sleeps.length, 2);
});

test('recordProgram: no bot record within the wait leaves the card alone and says to check the issue', async () => {
  const gh = recordGh({ comments: [[]] });
  const r = await recordProgram(recordInputs({ gh, waitTries: 3 }));
  assert.deepEqual(r, { issue: 12, id: ID_A, url: URL_A, recorded: 'posted, no bot record yet', reason: 'unconfirmed',
    note: 'Check #12: the /lfx-url workflow may have rejected the command or still be running.' });
  assert.deepEqual(gh.calls.map((c) => c[0]), ['listComments', 'activeWorkflowRuns', 'listComments', 'postComment', 'listComments', 'listComments', 'listComments']);
});

test('recordProgram: an issue that already records this URL gets no new command', async () => {
  const gh = recordGh({ comments: [[botRecord(ID_A)]] });
  const r = await recordProgram(recordInputs({ gh }));
  assert.equal(r.recorded, 'already');
  assert.deepEqual(gh.calls.map((c) => c[0]), ['listComments', 'activeWorkflowRuns', 'getIssue', 'addToBoard', 'readStatus', 'setFields', 'setTextField']);
});

test('recordProgram: an issue recording a different URL is reported and left alone', async () => {
  const gh = recordGh({ comments: [[botRecord(ID_B)]] });
  const r = await recordProgram(recordInputs({ gh }));
  assert.deepEqual(r, { issue: 12, id: ID_A, url: URL_A, recorded: 'no', reason: 'conflict',
    note: `#12 already records a different LFX URL (https://mentorship.linuxfoundation.org/programs/${ID_B}); not changing it.` });
  assert.deepEqual(gh.calls.map((c) => c[0]), ['listComments']);
});

test('recordProgram: card and field edge cases', async () => {
  const recorded = [[botRecord(ID_A)]];
  const run = async (ghOpts, overrides = {}) => {
    const gh = recordGh({ comments: recorded, ...ghOpts });
    const r = await recordProgram(recordInputs({ gh, ...overrides }));
    return { card: r.card, field: r.field, calls: gh.calls.map((c) => c[0]).filter((c) => c === 'setFields' || c === 'setTextField') };
  };
  assert.deepEqual(await run({ status: 'Mentors listed' }), { card: 'left in Mentors listed', field: 'set', calls: ['setTextField'] });
  assert.deepEqual(await run({ statusError: new Error('boom') }), { card: 'left (status unreadable)', field: 'set', calls: ['setTextField'] });
  assert.deepEqual(await run({}, { board: null }), { card: 'no board configured', field: 'no board configured', calls: [] });
  assert.deepEqual(await run({}, { board: { lfxUrlFieldId: null } }),
    { card: 'moved to Posted to LFX', field: 'no LFX URL field on the board', calls: ['setFields'] });
});

// ── githubWriteProblems and runRecord ──
const APPROVERS_YAML = 'global_approvers:\n  - nate-double-u\n  - "@Other"\nprojects: {}\n';

test('githubWriteProblems: the gh login must be a global approver, or /lfx-url would be refused', () => {
  assert.deepEqual(githubWriteProblems({ ghLogin: 'Nate-Double-U', approversYaml: APPROVERS_YAML }), []);
  assert.deepEqual(githubWriteProblems({ ghLogin: 'someone', approversYaml: APPROVERS_YAML }), [
    'gh is logged in as someone, who is not a global approver in approvers.yml; the /lfx-url workflow would refuse the commands.',
  ]);
});

test('runRecord: records every program with an id, one at a time, created ones included', async () => {
  const plan = { problems: [], assessments: [
    { issue: 12, action: 'create' },
    { issue: 14, action: 'exists', id: ID_C, source: 'ledger' },
    { issue: 15, action: 'blocked' },
  ] };
  const result = { stopped: null, outcomes: [{ issue: 12, id: ID_B, created: true, logo: 'uploaded' }] };
  const seen = [];
  const gh = recordGh({ comments: [[]] });
  const records = await runRecord({ plan, result, env: DEV_NO_SITE, gh, board: BOARD, sleep: noSleep,
    recordOne: async (args) => { seen.push([args.issue, args.id]); return { issue: args.issue, id: args.id, recorded: 'no' }; } });
  assert.deepEqual(seen, [[12, ID_B], [14, ID_C]]);
  assert.equal(records.length, 2);
});

test('renderRecordResult: one line per program', () => {
  const records = [
    { issue: 12, id: ID_A, url: URL_A, recorded: 'posted', card: 'moved to Posted to LFX', field: 'set' },
    { issue: 13, id: ID_A, url: URL_A, recorded: 'already', card: 'left in LFX Approved', field: 'no LFX URL field on the board' },
    { issue: 14, id: ID_B, recorded: 'no', note: 'The LFX dev site URL is not configured in lib/lfx-routes.js, so this program can\'t be recorded yet.' },
    { issue: 15, id: ID_C, url: URL_A, recorded: 'posted, no bot record yet', note: 'Check #15: the /lfx-url workflow may have rejected the command or still be running.' },
  ];
  assert.equal(renderRecordResult(records), [
    `  #12 recorded ${URL_A}; card moved to Posted to LFX; LFX URL field set`,
    `  #13 already recorded ${URL_A}; card left in LFX Approved; no LFX URL field on the board`,
    `  #14 not recorded (${ID_B}): The LFX dev site URL is not configured in lib/lfx-routes.js, so this program can't be recorded yet.`,
    `  #15 posted /lfx-url ${URL_A}, no bot record yet: Check #15: the /lfx-url workflow may have rejected the command or still be running.`,
  ].join('\n'));
});

test('recordProgram: a card with no status is left alone and says so', async () => {
  const gh = recordGh({ comments: [[botRecord(ID_A)]], status: null });
  const r = await recordProgram(recordInputs({ gh }));
  assert.equal(r.card, 'left with no status');
});

// The plan's reads can be minutes old by the time a program's turn comes, so the
// issue is read again right before anything is written for it.
test('runCreate: an issue closed or no longer CNCF Approved since the plan gets nothing on LFX', async () => {
  const events = [];
  const ledger = loggingLedger(events);
  const exists = { issue: 14, action: 'exists', id: ID_A, source: 'issue', problems: [], retryLogo: true,
    logo: { path: 'projects/a/icon/color/a.png', format: 'png' } };
  const plan = { problems: [], assessments: [toCreate(), toCreate({ issue: 13, payload: { name: 'Prog B' } }), exists,
    toCreate({ issue: 15, payload: { name: 'Prog C' } })] };
  const result = await runCreate(plan, { lfx: writeLfx(events), ledger, artwork: writeArtwork(events), now: NOW,
    issueState: closedIssues(12, 14), issueApproved: unapproved(13) });
  assert.deepEqual(result.outcomes.map((o) => [o.issue, o.skipped ?? o.logo]), [
    [12, 'the issue was closed after the plan was made'],
    [13, 'the issue lost CNCF Approved after the plan was made'],
    [14, 'the issue was closed after the plan was made'],
    [15, 'uploaded'],
  ]);
  assert.deepEqual(events.filter((e) => e[0] === 'createProgram'), [['createProgram', 'Prog C']]);
  assert.deepEqual(ledger.lines.map((r) => r.issue), [15, 15, 15]);
  assert.equal(renderCreateResult(result).split('\n')[0], '  #12 skipped: the issue was closed after the plan was made');
  await assert.rejects(runCreate(plan, { lfx: writeLfx([]), ledger, artwork: writeArtwork([]), now: NOW, issueApproved: allApproved }), /issue state/);
  await assert.rejects(runCreate(plan, { lfx: writeLfx([]), ledger, artwork: writeArtwork([]), now: NOW, issueState: allOpen }), /approval reader/);
});

// ── assessInvite: what `invite` would do for one program (reads only) ──
const mentor = (lfid, name = lfid) => ({ name, github_handle: lfid, email: `${lfid}@example.org`, lfid, role: 'Co-mentor' });

// By default the candidate search finds the username exactly as searched, as
// LFX does when the spelling matches what it stores.
function inviteLfx({ program = { status: 'published', raw: {} }, roster = {}, candidates = (q) => [q] } = {}) {
  const calls = [];
  return {
    calls,
    async getProgram(id) { calls.push(['getProgram', id]); return program; },
    async roster(id) { calls.push(['roster', id]); return roster; },
    async mentorCandidates(id, query) { calls.push(['mentorCandidates', id, query]); return candidates(query); },
  };
}

function inviteInputs(overrides = {}) {
  return {
    record: record({ lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_A}`, mentors: [mentor('ada')] }),
    comments: [], ledger: [], allowLfid: null, lfx: inviteLfx(), env: PROD_ENV, ...overrides,
  };
}

test('assessInvite: a program with no known id is not created yet, and LFX is not asked', async () => {
  const lfx = inviteLfx();
  const a = await assessInvite(inviteInputs({ record: record(), lfx }));
  assert.deepEqual(a, { issue: 12, action: 'not-created' });
  assert.deepEqual(lfx.calls, []);
});

test('assessInvite: an id LFX does not know, or a program not approved yet', async () => {
  const unknown = await assessInvite(inviteInputs({ lfx: inviteLfx({ program: null }) }));
  assert.deepEqual(unknown, { issue: 12, action: 'unknown-on-lfx', id: ID_A });
  const lfx = inviteLfx({ program: { status: 'pending', raw: {} } });
  const pending = await assessInvite(inviteInputs({ lfx }));
  assert.deepEqual(pending, { issue: 12, action: 'not-approved', id: ID_A, status: 'pending' });
  assert.deepEqual(lfx.calls, [['getProgram', ID_A]]);
});

test('assessInvite: each mentor of an approved program gets a state', async () => {
  const mentors = [mentor(' Ada '), mentor('bob'), mentor('carol'), mentor('dan'), mentor('not valid'), mentor('')];
  const ledger = [
    { type: 'created', issue: 12, id: ID_A },
    { type: 'invite-intent', issue: 12, id: ID_A, lfid: 'carol' }, { type: 'invited', issue: 12, id: ID_A, lfid: 'carol' },
    { type: 'invite-intent', issue: 12, id: ID_A, lfid: 'dan' },
  ];
  const lfx = inviteLfx({ roster: { bob: 'approved' } });
  const a = await assessInvite(inviteInputs({ record: record({ lfx_url: null, mentors }), ledger, lfx }));
  assert.equal(a.action, 'invite');
  assert.deepEqual(a.mentors.map((m) => [m.lfid, m.state]), [
    ['ada', 'invite'],
    ['bob', 'member'],
    ['carol', 'invited, not on roster'],
    ['dan', 'unclear'],
    ['not valid', 'invalid lfid'],
    ['', 'invalid lfid'],
  ]);
  assert.deepEqual(a.mentors[0], { name: ' Ada ', email: ' Ada @example.org', lfid: 'ada', state: 'invite', inviteLfid: 'Ada' });
  assert.deepEqual(lfx.calls, [['getProgram', ID_A], ['roster', ID_A], ['mentorCandidates', ID_A, 'Ada']]);
});

// The roster's status decides each mentor: re-inviting someone whose invite
// is open, declined or withdrawn re-sends the email, so only mentors absent
// from the roster are invited.
// LOCKED: regression for re-sending invitation emails (the public roster hid invited mentors; PR 260 review, 2026-12-05).
test('assessInvite: each roster status maps to a mentor state; only mentors absent from it are invited', async () => {
  const mentors = ['ann', 'ben', 'cat', 'dee', 'eve', 'fay', 'gus', 'hal'].map((l) => mentor(l));
  const roster = { ann: 'approved', ben: 'invited', cat: 'declined', dee: 'withdrawn', eve: 'requested', fay: 'pending', gus: 'mystery' };
  const a = await assessInvite(inviteInputs({ record: { ...record({ mentors }), lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_A}` },
    lfx: inviteLfx({ roster }) }));
  assert.deepEqual(a.mentors.map((x) => [x.lfid, x.state]), [
    ['ann', 'member'],
    ['ben', 'invited'],
    ['cat', 'declined'],
    ['dee', 'withdrawn'],
    ['eve', 'asked to join'],
    ['fay', 'asked to join'],
    ['gus', 'unknown roster status: mystery'],
    ['hal', 'invite'],
  ]);
});

test('assessInvite: --allow-lfid limits who is invited; an unreadable roster means no invites', async () => {
  const r = record({ mentors: [mentor('Nate-Double-U'), mentor('ada'), mentor('bad lfid')] });
  const a = await assessInvite(inviteInputs({ record: { ...r, lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_A}` },
    allowLfid: ['nate-double-u'], lfx: inviteLfx({ roster: null }) }));
  assert.deepEqual(a.mentors.map((m) => [m.lfid, m.state]), [
    ['nate-double-u', 'roster unreadable'],
    ['ada', 'roster unreadable'],
    ['bad lfid', 'invalid lfid'],
  ]);
  assert.equal(a.rosterUnreadable, true);
});

// ── planInvite ──
function invitePlanInputs(overrides = {}) {
  const recorded = (r) => ({ ...r, lfx_url: DEV_URL(ID_A) });
  return {
    exportData: exportOf(recorded(record({ mentors: [mentor('nate-double-u')] })), second()),
    env: DEV, only: null, reader: fakeGh(), ledger: [], allowLfid: ['Nate-Double-U'], lfx: inviteLfx(), issueState: allOpen, issueApproved: allApproved, ...overrides,
  };
}

test('planInvite: assesses every program, the allow-list lowercased', async () => {
  const plan = await planInvite(invitePlanInputs());
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.assessments.map((a) => [a.issue, a.action]), [[12, 'invite'], [13, 'not-created']]);
  assert.equal(plan.assessments[0].mentors[0].state, 'invite');
});

test('planInvite: outside production an --allow-lfid list is required', async () => {
  const lfx = inviteLfx();
  const plan = await planInvite(invitePlanInputs({ allowLfid: null, lfx }));
  assert.deepEqual(plan, { problems: ['--env dev invites only listed LF usernames: pass --allow-lfid.'], assessments: [] });
  assert.deepEqual(lfx.calls, []);
});

test('planInvite: when LFX knows none of the recorded programs, the run aborts as a wrong-environment sign', async () => {
  const plan = await planInvite(invitePlanInputs({ lfx: inviteLfx({ program: null }) }));
  assert.deepEqual(plan.problems, [
    'LFX dev knows none of the recorded programs (#12). This export\'s ids are probably from another environment; nothing was done.',
  ]);
});

test('planInvite: a foreign export or a bad --only aborts before any call', async () => {
  const lfx = inviteLfx();
  const foreign = await planInvite(invitePlanInputs({ exportData: exportOf(record({ issue_url: 'https://github.com/cncf/mentoring/issues/12' })), lfx }));
  assert.match(foreign.problems[0], /another repository/);
  const bad = await planInvite(invitePlanInputs({ only: [99], lfx }));
  assert.match(bad.problems[0], /--only names issues that are not in this export: #99/);
  assert.deepEqual(lfx.calls, []);
});

test('renderInvitePlan: every mentor shown with name, email and LF username, then a summary', () => {
  const plan = { problems: [], assessments: [
    { issue: 12, action: 'invite', id: ID_A, rosterUnreadable: true, mentors: [
      { name: 'Ada Example', email: 'ada@example.org', lfid: 'ada', state: 'invite' },
      { name: 'Bob', email: 'bob@example.org', lfid: 'bob', state: 'member' },
      { name: 'Dan', email: 'dan@example.org', lfid: 'dan', state: 'unclear' },
    ] },
    { issue: 13, action: 'not-created' },
    { issue: 14, action: 'not-approved', id: ID_B, status: 'pending' },
    { issue: 15, action: 'unknown-on-lfx', id: ID_C },
  ] };
  assert.equal(renderInvitePlan(plan, { env: DEV, apply: false }), [
    'LFX invite (dev), 4 programs:',
    `  #12 approved    ${ID_A}`,
    '               invite    ada  Ada Example <ada@example.org>',
    '               member    bob  Bob <bob@example.org>',
    '               unclear   dan  Dan <dan@example.org>  (an earlier run may have invited dan; check LFX, never retried here)',
    '               roster unreadable: LFX membership could not be checked',
    '  #13 not created yet',
    `  #14 not approved ${ID_B} (LFX status: pending)`,
    `  #15 unknown on LFX ${ID_C}`,
    '1 to invite in 1 approved program; 1 not approved yet, 1 not created, 1 unknown on LFX.',
    'Dry run: nothing was written. Re-run with --apply to invite.',
  ].join('\n'));
});

test('renderInvitePlan: an aborted plan prints only its problems', () => {
  assert.equal(renderInvitePlan({ problems: ['No.'], assessments: [] }, { env: DEV, apply: false }),
    'LFX invite (dev) stopped before doing anything:\n  - No.');
});

// ── runInvite: invite --apply ──
// By default the live roster is readable and lists nobody.
function invitingLfx(events, errors = {}, roster = () => ({})) {
  return {
    async roster(id) { events.push(['roster', id]); return roster(id); },
    async invite(id, lfid) {
      events.push(['invite', id, lfid]);
      if (errors[lfid]) throw errors[lfid];
    },
  };
}

const approved = (mentors, overrides = {}) => ({ issue: 12, action: 'invite', id: ID_A, mentors, ...overrides });
const m = (lfid, state = 'invite') => ({ name: lfid, email: `${lfid}@example.org`, lfid, state, ...(state === 'invite' ? { inviteLfid: lfid } : {}) });

function inviteRunDeps(events, { errors = {}, status = 'Posted to LFX', roster, ...overrides } = {}) {
  const gh = recordGh({ status });
  const ledger = loggingLedger(events);
  const deps = { lfx: invitingLfx(events, errors, roster), ledger, gh, board: BOARD, sleep: noSleep, now: NOW, ...stillOpen, ...overrides };
  return { deps, gh, ledger };
}

test('runInvite: card to LFX Approved, an intent line and the invite per mentor, then Mentors added', async () => {
  const events = [];
  const { deps, gh, ledger } = inviteRunDeps(events);
  const plan = { problems: [], assessments: [approved([m('ada'), m('bob', 'member')])] };
  const result = await runInvite(plan, deps);
  assert.deepEqual(result, { stopped: null, outcomes: [{
    issue: 12, id: ID_A, invites: [{ lfid: 'ada', result: 'invited' }],
    complete: true, card: 'moved to Mentors added',
  }] });
  assert.deepEqual(events, [['roster', ID_A], ['ledger', 'invite-intent'], ['invite', ID_A, 'ada'], ['ledger', 'invited']]);
  assert.deepEqual(ledger.lines.map((r) => [r.type, r.issue, r.id, r.lfid]), [
    ['invite-intent', 12, ID_A, 'ada'], ['invited', 12, ID_A, 'ada'],
  ]);
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'setFields').map((c) => c[2]), ['LFX Approved', 'Mentors added']);
  assert.equal(gh.calls.filter((c) => c[0] === 'setTextField').length, 0);
});

const httpError = (status) => new LfxHttpError({ method: 'POST', path: '/members', status, body: 'nope' });

// The plan's roster can be minutes old: another run, or someone on the LFX site,
// may have invited the mentor since, and inviting again re-sends the email. So
// the roster is read again right before each invite.
// LOCKED: regression for re-sending invitation emails (a mentor invited after the plan read the roster was invited again; PR 260 review, 2026-12-10).
test('runInvite: reads the roster again right before each invite; a mentor now on it is not invited', async () => {
  const events = [];
  const { deps, ledger } = inviteRunDeps(events, { roster: () => ({ 'email:bob@example.org': 'invited' }) });
  const result = await runInvite({ problems: [], assessments: [approved([m('ada'), m('bob')])] }, deps);
  assert.deepEqual(events.filter((e) => e[0] !== 'ledger'), [['roster', ID_A], ['invite', ID_A, 'ada'], ['roster', ID_A]]);
  assert.deepEqual(result.outcomes[0].invites, [
    { lfid: 'ada', result: 'invited' },
    { lfid: 'bob', result: 'not invited: already on the LFX roster (invited)' },
  ]);
  assert.deepEqual(ledger.lines.map((r) => [r.type, r.lfid]), [['invite-intent', 'ada'], ['invited', 'ada']]);
  assert.equal(result.outcomes[0].complete, false);
  // A roster that can no longer be read proves nothing: no invite.
  const unread = [];
  const { deps: d2, ledger: l2 } = inviteRunDeps(unread, { roster: () => null });
  const r2 = await runInvite({ problems: [], assessments: [approved([m('ada')])] }, d2);
  assert.deepEqual(r2.outcomes[0].invites, [{ lfid: 'ada', result: 'not invited: the LFX roster could not be read' }]);
  assert.deepEqual(unread.filter((e) => e[0] === 'invite'), []);
  assert.deepEqual(l2.lines, []);
});

test('runInvite: a username LFX rejects is reported and the run goes on; the card waits at LFX Approved', async () => {
  const events = [];
  const { deps, gh, ledger } = inviteRunDeps(events, { errors: { bad: httpError(422) } });
  const plan = { problems: [], assessments: [approved([m('bad'), m('ada')])] };
  const result = await runInvite(plan, deps);
  assert.equal(result.stopped, null);
  assert.deepEqual(result.outcomes[0].invites, [
    { lfid: 'bad', result: 'rejected: POST /members -> HTTP 422: nope' },
    { lfid: 'ada', result: 'invited' },
  ]);
  assert.equal(result.outcomes[0].complete, false);
  assert.equal(result.outcomes[0].card, 'left at LFX Approved: not every mentor is invited');
  assert.deepEqual(ledger.lines.map((r) => [r.type, r.lfid]), [
    ['invite-intent', 'bad'], ['invite-rejected', 'bad'], ['invite-intent', 'ada'], ['invited', 'ada'],
  ]);
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'setFields').map((c) => c[2]), ['LFX Approved']);
});

// LOCKED: regression for re-sending invitation emails (a timeout or rate limit counted as a refusal; PR 260 review, 2026-12-05).
test('runInvite: auth, server and network errors stop the run, leaving the intent line', async () => {
  for (const error of [httpError(401), httpError(403), httpError(408), httpError(429), httpError(503), new Error('POST /members failed: socket hang up')]) {
    const events = [];
    const { deps, ledger } = inviteRunDeps(events, { errors: { ada: error } });
    const plan = { problems: [], assessments: [approved([m('ada'), m('bob')]), approved([m('cy')], { issue: 13, id: ID_B })] };
    const result = await runInvite(plan, deps);
    assert.deepEqual(result.stopped, { issue: 12, lfid: 'ada', error: error.message }, error.message);
    assert.deepEqual(ledger.lines.map((r) => [r.type, r.lfid]), [['invite-intent', 'ada']]);
    assert.deepEqual(events.filter((e) => e[0] === 'invite').map((e) => e[2]), ['ada']);
  }
});

test('runInvite: a mentor who is not on the program or invited holds the card at LFX Approved', async () => {
  for (const state of ['invalid lfid', 'unclear', 'roster unreadable', 'declined', 'withdrawn', 'asked to join', 'unknown roster status: x',
    'not found on LFX', 'ambiguous LF username', 'LF username lookup failed']) {
    const events = [];
    const { deps } = inviteRunDeps(events);
    const result = await runInvite({ problems: [], assessments: [approved([m('ada'), m('dan', state)])] }, deps);
    assert.equal(result.outcomes[0].complete, false, state);
    assert.equal(result.outcomes[0].card, 'left at LFX Approved: not every mentor is invited', state);
  }
});

test('assessInvite: a mentor LFX rejected last time is due an invite again; a later dangling intent is not', async () => {
  const lines = (...types) => types.map((type) => ({ type, issue: 12, id: ID_A, lfid: 'ada' }));
  const state = async (ledger) => (await assessInvite(inviteInputs({ ledger }))).mentors[0].state;
  assert.equal(await state(lines('invite-intent', 'invite-rejected')), 'invite');
  assert.equal(await state(lines('invite-intent', 'invite-rejected', 'invite-intent')), 'unclear');
});

test('runInvite: with --no-github the board is never touched', async () => {
  const events = [];
  const { deps } = inviteRunDeps(events, { gh: null, board: null });
  const result = await runInvite({ problems: [], assessments: [approved([m('ada')])] }, deps);
  assert.equal(result.outcomes[0].card, 'not updated (--no-github)');
  assert.deepEqual(result.outcomes[0].invites, [{ lfid: 'ada', result: 'invited' }]);
});

test('renderInviteResult: per program, each invite and the card; where a run stopped', () => {
  const outcomes = [
    { issue: 12, id: ID_A, complete: false, card: 'left at LFX Approved: not every mentor is invited', invites: [
      { lfid: 'bad', result: 'rejected: HTTP 422' }, { lfid: 'ada', result: 'invited' },
    ] },
    { issue: 13, id: ID_B, complete: true, card: 'moved to Mentors added', invites: [] },
  ];
  assert.equal(renderInviteResult({ stopped: null, outcomes }), [
    `  #12 ${ID_A}`,
    '               rejected: HTTP 422 (bad)',
    '               invited ada',
    '               card left at LFX Approved: not every mentor is invited',
    `  #13 ${ID_B}`,
    '               nobody left to invite',
    '               card moved to Mentors added',
  ].join('\n'));
  assert.equal(renderInviteResult({ stopped: { issue: 14, lfid: 'cy', error: 'HTTP 503' }, outcomes: [] }), [
    'Stopped at #14 while inviting cy: HTTP 503',
    'An invitation to cy may or may not have gone out. The next run lists cy as unclear and never retries it; check LFX. Nothing after it was attempted.',
  ].join('\n'));
});

test('runInvite: an issue closed or no longer CNCF Approved since the plan gets no invites and no card moves', async () => {
  for (const [deps, why] of [
    [{ issueState: closedIssues(12) }, 'the issue was closed after the plan was made'],
    [{ issueApproved: unapproved(12) }, 'the issue lost CNCF Approved after the plan was made'],
  ]) {
    const events = [];
    const { deps: d, gh, ledger } = inviteRunDeps(events, deps);
    const result = await runInvite({ problems: [], assessments: [approved([m('ada')])] }, d);
    assert.deepEqual(result.outcomes, [{ issue: 12, id: ID_A, invites: [], complete: false, card: 'left alone', skipped: why }]);
    assert.deepEqual(events.filter((e) => e[0] === 'invite'), []);
    assert.deepEqual(ledger.lines, []);
    assert.equal(gh.calls.filter((c) => c[0] === 'setFields').length, 0);
    assert.deepEqual(renderInviteResult(result).split('\n'), [`  #12 ${ID_A}`, `${' '.repeat(15)}skipped: ${why}`]);
  }
  const events = [];
  const { deps } = inviteRunDeps(events, { issueApproved: undefined });
  await assert.rejects(runInvite({ problems: [], assessments: [approved([m('ada')])] }, deps), /approval reader/);
});

// ── assessSync: where each card should be, from live LFX state ──
test('assessSync: the target column follows LFX status and the mentors', async () => {
  const sync = async ({ program, roster, mentors, comments = [] }) => assessSync(inviteInputs({
    record: record({ lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_A}`, mentors }),
    comments, lfx: inviteLfx({ program, roster }),
  }));
  const pending = await sync({ program: { status: 'pending', raw: {} }, mentors: [mentor('ada')] });
  assert.deepEqual(pending, { issue: 12, action: 'not-approved', id: ID_A, status: 'pending', recordedUrl: '', target: 'Posted to LFX' });
  const partly = await sync({ program: { status: 'published', raw: {} }, roster: { ada: 'approved' }, mentors: [mentor('ada'), mentor('bob')] });
  assert.equal(partly.target, 'LFX Approved');
  const all = await sync({ program: { status: 'published', raw: {} }, roster: { ada: 'approved', bob: 'invited' }, mentors: [mentor('ada'), mentor('bob')], comments: [botRecord(ID_A)] });
  assert.equal(all.target, 'Mentors added');
  assert.equal(all.recordedUrl, URL_A);
  const none = await sync({ program: null, mentors: [] });
  assert.deepEqual(none, { issue: 12, action: 'unknown-on-lfx', id: ID_A, recordedUrl: '', target: null });
});

// sync only places cards, so it never asks LFX how a mentor's username is spelled.
test('assessSync: makes no LF username lookups', async () => {
  const lfx = inviteLfx({ roster: { ada: 'approved' } });
  const a = await assessSync(inviteInputs({
    record: record({ lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_A}`, mentors: [mentor('ada'), mentor('Bob')] }),
    lfx,
  }));
  assert.equal(a.target, 'LFX Approved');
  assert.deepEqual(a.mentors.map((x) => x.state), ['member', 'invite']);
  assert.deepEqual(lfx.calls, [['getProgram', ID_A], ['roster', ID_A]]);
});

test('planSync: assesses every program, reading comments; no allow-list needed', async () => {
  const gh = fakeGh({ 12: [devRecord(ID_A)] });
  const plan = await planSync({ ...invitePlanInputs({ reader: gh }), allowLfid: undefined });
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.assessments.map((a) => [a.issue, a.action, a.target ?? null]), [[12, 'invite', 'LFX Approved'], [13, 'not-created', null]]);
  assert.deepEqual(gh.calls, [['listComments', 12], ['listComments', 13]]);
});

test('planSync: the same run checks as the other commands', async () => {
  const unknown = await planSync(invitePlanInputs({ lfx: inviteLfx({ program: null }) }));
  assert.match(unknown.problems[0], /knows none of the recorded programs \(#12\)/);
  const foreign = await planSync(invitePlanInputs({ exportData: exportOf(record({ issue_url: 'https://github.com/cncf/mentoring/issues/12' })) }));
  assert.match(foreign.problems[0], /another repository/);
});

// ── runSync ──
const syncItem = (overrides = {}) => ({ issue: 12, action: 'invite', id: ID_A, recordedUrl: '', target: 'LFX Approved', mentors: [], ...overrides });
const statuses = (gh) => gh.calls.filter((c) => c[0] === 'setFields').map((c) => c[2]);

test('runSync: records a missing URL, then moves the card on to its target', async () => {
  const gh = recordGh({ comments: [[], [], [botRecord(ID_A)]], status: 'Exported' });
  const result = await runSync({ problems: [], assessments: [syncItem()] }, { env: PROD_SITE, gh, board: BOARD, sleep: noSleep });
  assert.equal(result[0].record.recorded, 'posted');
  assert.equal(result[0].card, 'moved to LFX Approved');
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'postComment'), [['postComment', 12, `/lfx-url ${URL_A}`]]);
  assert.deepEqual(statuses(gh), ['Posted to LFX', 'LFX Approved']);
});

test('runSync: where nothing can be recorded yet (dev), the card still follows LFX', async () => {
  const gh = recordGh({ status: 'Exported' });
  const result = await runSync({ problems: [], assessments: [syncItem({ target: 'Posted to LFX', action: 'not-approved' })] },
    { env: DEV_NO_SITE, gh, board: BOARD, sleep: noSleep });
  assert.equal(result[0].record.recorded, 'no');
  assert.equal(result[0].card, 'moved to Posted to LFX');
  assert.equal(gh.calls.filter((c) => c[0] === 'postComment').length, 0);
});

test('runSync: a conflicting record or a missing bot record leaves the card alone', async () => {
  const conflicting = recordGh({ comments: [[botRecord(ID_B)]] });
  const r1 = await runSync({ problems: [], assessments: [syncItem({ recordedUrl: `https://mentorship.linuxfoundation.org/programs/${ID_B}` })] },
    { env: PROD_SITE, gh: conflicting, board: BOARD, sleep: noSleep });
  assert.equal(r1[0].card, 'left alone: the issue\'s LFX URL is not confirmed');
  assert.deepEqual(statuses(conflicting), []);
  const silent = recordGh({ comments: [[]] });
  const r2 = await runSync({ problems: [], assessments: [syncItem()] }, { env: PROD_SITE, gh: silent, board: BOARD, sleep: noSleep, waitTries: 2 });
  assert.equal(r2[0].record.recorded, 'posted, no bot record yet');
  assert.deepEqual(statuses(silent), []);
});

test('runSync: an issue closed since the plan gets no /lfx-url and no card move', async () => {
  const gh = recordGh({ comments: [[]], status: 'Exported', closed: [12] });
  const result = await runSync({ problems: [], assessments: [syncItem(), syncItem({ issue: 13, id: ID_B, target: 'Posted to LFX', action: 'not-approved' })] },
    { env: DEV_NO_SITE, gh, board: BOARD, sleep: noSleep });
  assert.deepEqual(result.map((r) => [r.issue, r.skipped ?? r.card]), [[12, 'the issue was closed after the plan was made'], [13, 'moved to Posted to LFX']]);
  assert.deepEqual(gh.calls.filter((c) => c[1] === 12), [['issueState', 12]]);
  assert.equal(renderSyncResult(result).split('\n')[0], '  #12 skipped: the issue was closed after the plan was made');
});

test('runSync: programs without an id, or unknown on LFX, are skipped', async () => {
  const gh = recordGh();
  const result = await runSync({ problems: [], assessments: [
    { issue: 12, action: 'not-created' }, { issue: 13, action: 'unknown-on-lfx', id: ID_A, recordedUrl: '', target: null },
  ] }, { env: PROD_SITE, gh, board: BOARD, sleep: noSleep });
  assert.deepEqual(result, []);
  assert.deepEqual(gh.calls, []);
});

test('renderSyncPlan: a status line per program', () => {
  const plan = { problems: [], assessments: [
    syncItem({ recordedUrl: URL_A, mentors: [m('ada', 'member'), m('bob', 'invite')] }),
    syncItem({ issue: 13, id: ID_B, action: 'not-approved', status: 'pending', target: 'Posted to LFX' }),
    { issue: 14, action: 'not-created' },
    { issue: 15, action: 'unknown-on-lfx', id: ID_C, recordedUrl: '', target: null },
  ] };
  assert.equal(renderSyncPlan(plan, { env: DEV, apply: false }), [
    'LFX sync (dev), 4 programs:',
    `  #12 ${ID_A}  LFX approved, mentors 1/2 on the program; URL recorded; card -> LFX Approved`,
    `  #13 ${ID_B}  LFX pending; URL not recorded; card -> Posted to LFX`,
    '  #14 not created yet',
    `  #15 unknown on LFX ${ID_C}`,
    'Dry run: nothing was written. Re-run with --apply to update GitHub.',
  ].join('\n'));
  assert.equal(renderSyncPlan({ problems: ['No.'], assessments: [] }, { env: DEV, apply: false }),
    'LFX sync (dev) stopped before doing anything:\n  - No.');
});

test('renderSyncResult: each record line, then the card', () => {
  const results = [{ issue: 12, id: ID_A, card: 'moved to LFX Approved',
    record: { issue: 12, id: ID_A, url: URL_A, recorded: 'already', card: 'left in Posted to LFX', field: 'set' } }];
  assert.equal(renderSyncResult(results), [
    `  #12 already recorded ${URL_A}; card left in Posted to LFX; LFX URL field set`,
    '               card moved to LFX Approved',
  ].join('\n'));
});

// Ledger lines and recorded URLs must match whatever the id's case.
test('an uppercase program id still matches its ledger lines (logo retry, invites)', async () => {
  const HEX = 'abcdef12-3456-4abc-8def-abcdef123456';
  const upperUrl = `https://mentorship.linuxfoundation.org/programs/${HEX.toUpperCase()}`;
  const upperRecord = { user: BOT, body: `LFX URL recorded from @nate-double-u: ${upperUrl}` };
  const created = { type: 'created', issue: 12, id: HEX.toUpperCase() };
  const a = await assessCreate(assessInputs({ comments: [upperRecord], ledger: [created] }));
  assert.equal(a.id, HEX);
  assert.equal(a.retryLogo, true);
  const ledger = [{ type: 'invite-intent', issue: 12, id: HEX.toUpperCase(), lfid: 'ada' }, { type: 'invited', issue: 12, id: HEX.toUpperCase(), lfid: 'ada' }];
  const inv = await assessInvite(inviteInputs({ ledger, record: { ...record({ mentors: [mentor('ada')] }), lfx_url: `https://mentorship.linuxfoundation.org/programs/${HEX}` } }));
  assert.equal(inv.mentors[0].state, 'invited, not on roster');
});

// Every URL recorded before October 2026 is on the legacy site. Same program id,
// different address: that is the same program, not a conflict.
test('recordProgram: a record under the legacy URL for the same program counts as recorded', async () => {
  const legacy = `https://mentorship.lfx.linuxfoundation.org/project/${ID_A}`;
  const gh = recordGh({ comments: [[{ user: BOT, body: `LFX URL recorded from @nate-double-u: ${legacy}` }]] });
  const r = await recordProgram(recordInputs({ gh }));
  assert.equal(r.recorded, 'already');
  assert.equal(r.card, 'moved to Posted to LFX');
  assert.equal(gh.calls.filter((c) => c[0] === 'postComment').length, 0);
});

// Only the mentorship API's own refusals, all returned before it sends the
// invitation email, settle an invite: 400 invalid input, 404 no such user,
// 409 already a mentor, 422 a database constraint (its respond.go mapError).
test('runInvite: the API refusals 400, 404, 409 and 422 are recorded as rejected and the run goes on', async () => {
  for (const status of [400, 404, 409, 422]) {
    const events = [];
    const { deps, ledger } = inviteRunDeps(events, { errors: { bad: httpError(status) } });
    const result = await runInvite({ problems: [], assessments: [approved([m('bad'), m('ada')])] }, deps);
    assert.equal(result.stopped, null, String(status));
    assert.deepEqual(ledger.lines.map((r) => [r.type, r.lfid]), [
      ['invite-intent', 'bad'], ['invite-rejected', 'bad'], ['invite-intent', 'ada'], ['invited', 'ada'],
    ], String(status));
  }
});

// The plan saw no record; by the time sync runs, a record for another program
// has appeared. recordProgram finds the conflict, so the card must stay put.
test('runSync: a conflicting record that appears after planning leaves the card alone', async () => {
  const gh = recordGh({ comments: [[botRecord(ID_B)]], status: 'Exported' });
  const result = await runSync({ problems: [], assessments: [syncItem({ recordedUrl: '' })] },
    { env: PROD_SITE, gh, board: BOARD, sleep: noSleep });
  assert.equal(result[0].record.recorded, 'no');
  assert.equal(result[0].card, 'left alone: the issue\'s LFX URL is not confirmed');
  assert.deepEqual(statuses(gh), []);
});

// --allow-lfid only chooses whom to invite now. A mentor it leaves out is still
// a mentor nobody has invited, so the program is not complete; moving the card
// to Mentors added would be wrong, and forward-only moves could not undo it.
test('runInvite: a mentor left out by --allow-lfid keeps the card at LFX Approved', async () => {
  const events = [];
  const { deps, gh } = inviteRunDeps(events);
  const result = await runInvite({ problems: [], assessments: [approved([m('ada'), m('bob', 'not on --allow-lfid')])] }, deps);
  assert.deepEqual(result.outcomes[0].invites, [{ lfid: 'ada', result: 'invited' }]);
  assert.equal(result.outcomes[0].complete, false);
  assert.deepEqual(gh.calls.filter((c) => c[0] === 'setFields').map((c) => c[2]), ['LFX Approved']);
});

test('runCreate: a create LFX refuses is recorded as refused (the run still stops); an unknown failure is not', async () => {
  for (const [error, lines] of [
    [httpError(400), [['create-intent', 12], ['create-refused', 12]]],
    [httpError(503), [['create-intent', 12]]],
  ]) {
    const events = [];
    const ledger = loggingLedger(events);
    const result = await runCreate({ problems: [], assessments: [toCreate()] },
      { lfx: writeLfx(events, { createError: error }), ledger, artwork: writeArtwork(events), now: NOW, ...stillOpen });
    assert.equal(result.stopped.issue, 12);
    assert.deepEqual(ledger.lines.map((r) => [r.type, r.issue]), lines, error.message);
  }
});

test('assessCreate: after a refused create, a taken name is reported as someone else\'s', async () => {
  const ledger = [{ type: 'create-intent', issue: 12, name: 'x' }, { type: 'create-refused', issue: 12 }];
  const a = await assessCreate(assessInputs({ lfx: fakeLfx({ available: false }), ledger }));
  assert.equal(a.action, 'name-taken');
  assert.match(a.problems[0], /^A program named ".*" already exists on LFX, id unknown here\./);
});

test('renderCreatePlan: an unresolved create is listed with its problem and counted', () => {
  const plan = { problems: [], assessments: [
    { issue: 12, action: 'unresolved', payload: null, problems: ['An earlier run sent the create for #12.'] },
  ] };
  const lines = renderCreatePlan(plan, { env: DEV, apply: false }).split('\n');
  assert.deepEqual(lines.slice(1, 3), ['  #12 unresolved', '               - An earlier run sent the create for #12.']);
  assert.equal(lines[3], '0 to create, 0 already created, 0 blocked, 0 name taken, 1 unresolved; 0 needs a logo.');
});

// The export keeps a program after its proposal is withdrawn (applyStickyExport
// carries it forward), so the live issue decides: a closed issue is never
// created on LFX nor has its mentors invited. Read even under --no-github.
// LOCKED: regression for withdrawn proposals reaching LFX (the export carries closed issues forward; PR 260 review, 2026-12-05).
test('planCreate and planInvite: a closed issue is skipped before any LFX call or comment read', async () => {
  const lfx = fakeLfx();
  const gh = fakeGh();
  const create = await planCreate(planInputs({ issueState: closedIssues(12), lfx, reader: gh }));
  assert.deepEqual(create.assessments.map((a) => [a.issue, a.action]), [[12, 'closed'], [13, 'create']]);
  assert.deepEqual(gh.calls, [['listComments', 13]]);
  assert.equal(lfx.calls.filter((c) => c[0] === 'projectUids').length, 1);
  const ilfx = inviteLfx();
  const invite = await planInvite(invitePlanInputs({ issueState: closedIssues(12), lfx: ilfx }));
  assert.deepEqual(invite.assessments.map((a) => [a.issue, a.action]), [[12, 'closed'], [13, 'not-created']]);
  assert.deepEqual(ilfx.calls, []);
});

// A material edit removes CNCF Approved (lib/gates.js), but the export keeps
// the program (applyStickyExport), so the live label is read before LFX is touched.
// LOCKED: regression for lapsed approvals reaching LFX (a material edit removed CNCF Approved but the export kept the program; PR 260 review, 2026-12-10).
test('planCreate and planInvite: an issue without CNCF Approved is skipped before any LFX call or comment read', async () => {
  const lfx = fakeLfx();
  const gh = fakeGh();
  const create = await planCreate(planInputs({ issueApproved: unapproved(12), lfx, reader: gh }));
  assert.deepEqual(create.assessments.map((a) => [a.issue, a.action]), [[12, 'unapproved'], [13, 'create']]);
  assert.deepEqual(gh.calls, [['listComments', 13]]);
  const ilfx = inviteLfx();
  const invite = await planInvite(invitePlanInputs({ issueApproved: unapproved(12), lfx: ilfx }));
  assert.deepEqual(invite.assessments.map((a) => [a.issue, a.action]), [[12, 'unapproved'], [13, 'not-created']]);
  assert.deepEqual(ilfx.calls, []);
});

test('planCreate and planInvite: the approval reader is required', async () => {
  await assert.rejects(planCreate(planInputs({ issueApproved: undefined })), /approval reader/);
  await assert.rejects(planInvite(invitePlanInputs({ issueApproved: undefined })), /approval reader/);
});

test('renderCreatePlan and renderInvitePlan: an issue without CNCF Approved is listed as skipped and counted', () => {
  const create = renderCreatePlan({ problems: [], assessments: [{ issue: 12, action: 'unapproved', problems: [] }] }, { env: DEV, apply: false }).split('\n');
  assert.deepEqual(create.slice(1, 3), [
    '  #12 unapproved  the issue is not CNCF Approved on GitHub; not sent to LFX',
    '0 to create, 0 already created, 0 blocked, 0 name taken, 1 not approved on GitHub; 0 needs a logo.',
  ]);
  const invite = renderInvitePlan({ problems: [], assessments: [{ issue: 12, action: 'unapproved' }] }, { env: DEV, apply: false }).split('\n');
  assert.deepEqual(invite.slice(1, 3), [
    '  #12 not approved on GitHub: the issue is not CNCF Approved; nobody is invited',
    '0 to invite in 0 approved programs; 0 not approved yet, 0 not created, 0 unknown on LFX, 1 not approved on GitHub.',
  ]);
});

test('planCreate and planInvite: the issue-state reader is required', async () => {
  await assert.rejects(planCreate(planInputs({ issueState: undefined })), /issue state/);
  await assert.rejects(planInvite(invitePlanInputs({ issueState: undefined })), /issue state/);
});

test('renderCreatePlan and renderInvitePlan: a closed issue is listed as skipped and counted', () => {
  const create = renderCreatePlan({ problems: [], assessments: [{ issue: 12, action: 'closed', problems: [] }] }, { env: DEV, apply: false }).split('\n');
  assert.deepEqual(create.slice(1, 3), [
    '  #12 closed      the issue is closed; not sent to LFX',
    '0 to create, 0 already created, 0 blocked, 0 name taken, 1 closed; 0 needs a logo.',
  ]);
  const invite = renderInvitePlan({ problems: [], assessments: [{ issue: 12, action: 'closed' }] }, { env: DEV, apply: false }).split('\n');
  assert.deepEqual(invite.slice(1, 3), [
    '  #12 closed: the issue is closed; nobody is invited',
    '0 to invite in 0 approved programs; 0 not approved yet, 0 not created, 0 unknown on LFX, 1 closed.',
  ]);
});

// ── accountProblems: LFX's own word on whose token this is ──
// lib/lfx-auth.js already checks the token's claims locally; GET /me is the
// server-side confirmation that LFX agrees the token belongs to --as.
function meLfx(answer) {
  return { async me() { if (answer instanceof Error) throw answer; return answer; } };
}

test('accountProblems: none when LFX says the token belongs to --as (ignoring case)', async () => {
  assert.deepEqual(await accountProblems({ lfx: meLfx({ lfid: 'NDoubleUDevAccount' }), as: 'ndoubleudevaccount', env: DEV }), []);
});

test('accountProblems: another account, an unrecognized answer, or a failed /me is a problem', async () => {
  assert.deepEqual(await accountProblems({ lfx: meLfx({ lfid: 'someone-else' }), as: 'ndoubleudevaccount', env: DEV }),
    ['LFX dev says this token belongs to "someone-else", not "ndoubleudevaccount" (--as). Nothing was done.']);
  assert.deepEqual(await accountProblems({ lfx: meLfx({ name: 'x' }), as: 'ndoubleudevaccount', env: DEV }),
    ['LFX dev gave an unrecognized answer to GET /me (see lib/lfx-routes.js); the account could not be confirmed. Nothing was done.']);
  assert.deepEqual(await accountProblems({ lfx: meLfx(httpError(401)), as: 'ndoubleudevaccount', env: DEV }),
    ['LFX dev could not confirm the account (POST /members -> HTTP 401: nope). Nothing was done.']);
});

// The members endpoint matches an LF username case-sensitively (lfx-mentorship#499),
// so the invite carries the spelling LFX stores, found with the mentor-candidates
// search. Comparisons (roster, ledger, allow-list) keep the lowercased key.
test('assessInvite: a mentor is invited with the LF username spelled as LFX stores it', async () => {
  const lfx = inviteLfx({ candidates: () => ['JaneDoe', 'janedoe2'] });
  const a = await assessInvite(inviteInputs({ record: { ...record({ mentors: [mentor('JANEDOE')] }), lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_A}` }, lfx }));
  assert.deepEqual(a.mentors.map((x) => [x.lfid, x.state, x.inviteLfid]), [['janedoe', 'invite', 'JaneDoe']]);
  assert.deepEqual(lfx.calls.at(-1), ['mentorCandidates', ID_A, 'JANEDOE']);
});

test('assessInvite: no match, two spellings, or an unreadable search is never sent', async () => {
  const state = async (candidates) => (await assessInvite(inviteInputs({ lfx: inviteLfx({ candidates }) }))).mentors[0];
  assert.deepEqual(await state(() => ['someone']), { name: 'ada', email: 'ada@example.org', lfid: 'ada', state: 'not found on LFX' });
  assert.equal((await state(() => ['Ada', 'ADA'])).state, 'ambiguous LF username');
  assert.equal((await state(() => null)).state, 'LF username lookup failed');
});

// A username search misses an account LFX has not stored locally when the case
// differs (the auth lookup behind it is exact), so the export's email is searched
// next. Its result counts only if it is the same username, ignoring case.
test('assessInvite: a username the search misses is looked up by email; only the same username counts', async () => {
  const byEmail = (found) => (q) => (q === 'ada@example.org' ? found : []);
  const run = async (candidates, mentors = [mentor('ada')]) => {
    const lfx = inviteLfx({ candidates });
    const a = await assessInvite(inviteInputs({ record: record({ lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_A}`, mentors }), lfx }));
    return { m: a.mentors[0], searches: lfx.calls.filter((c) => c[0] === 'mentorCandidates').map((c) => c[2]) };
  };
  const found = await run(byEmail(['Ada']));
  assert.deepEqual([found.m.state, found.m.inviteLfid], ['invite', 'Ada']);
  assert.deepEqual(found.searches, ['ada', 'ada@example.org']);
  assert.equal((await run(byEmail(['someone-else']))).m.state, 'not found on LFX');
  assert.equal((await run(byEmail(['Ada', 'ADA']))).m.state, 'ambiguous LF username');
  assert.equal((await run((q) => (q === 'ada' ? [] : null))).m.state, 'LF username lookup failed');
  const noEmail = await run(() => [], [{ ...mentor('ada'), email: '' }]);
  assert.deepEqual([noEmail.m.state, noEmail.searches], ['not found on LFX', ['ada']]);
});

// LOCKED: regression for inviting the wrong LF user (a lowercased username sent to a case-sensitive API; lfx-mentorship#499, PR 260 review, 2026-12-08).
test('runInvite: sends the LFX spelling; the ledger keeps the lowercased key', async () => {
  const events = [];
  const { deps, ledger } = inviteRunDeps(events);
  await runInvite({ problems: [], assessments: [approved([{ ...m('janedoe'), inviteLfid: 'JaneDoe' }])] }, deps);
  assert.deepEqual(events.filter((e) => e[0] === 'invite'), [['invite', ID_A, 'JaneDoe']]);
  assert.deepEqual(ledger.lines.map((r) => [r.type, r.lfid]), [['invite-intent', 'janedoe'], ['invited', 'janedoe']]);
});

test('renderInvitePlan: shows the LFX spelling an invite will use when it differs', () => {
  const plan = { problems: [], assessments: [{ issue: 12, action: 'invite', id: ID_A, mentors: [
    { name: 'Jane', email: 'jane@example.org', lfid: 'janedoe', state: 'invite', inviteLfid: 'JaneDoe' },
    { name: 'Sam', email: 'sam@example.org', lfid: 'sam', state: 'invite', inviteLfid: 'sam' },
  ] }] };
  const lines = renderInvitePlan(plan, { env: DEV, apply: false }).split('\n');
  assert.equal(lines[2], '               invite    janedoe  Jane <jane@example.org>  (sent as JaneDoe)');
  assert.equal(lines[3], '               invite    sam      Sam <sam@example.org>');
});

// --allow-lfid chooses whom to invite now; it must not hide a mentor who is
// already on the program or already invited, or the card could never reach
// Mentors added once the allowed mentor is invited.
test('assessInvite: the allow-list applies only to mentors who still need an invite', async () => {
  const mentors = [mentor('ada'), mentor('bob'), mentor('carol'), mentor('dan')];
  const ledger = [{ type: 'invite-intent', issue: 12, id: ID_A, lfid: 'carol' }, { type: 'invited', issue: 12, id: ID_A, lfid: 'carol' }];
  const a = await assessInvite(inviteInputs({ record: { ...record({ mentors }), lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_A}` },
    ledger, allowLfid: ['ada'], lfx: inviteLfx({ roster: { bob: 'approved' } }) }));
  assert.deepEqual(a.mentors.map((x) => [x.lfid, x.state]), [
    ['ada', 'invite'], ['bob', 'member'], ['carol', 'invited, not on roster'], ['dan', 'not on --allow-lfid'],
  ]);
});

// The roster is complete, so an invite the ledger records should be on it. If it
// is not, LFX has lost it or it reached another account: the mentor is held for a
// person to check, never invited again, and never counted as on the program.
test('assessInvite: a ledger invite missing from the complete roster is held, never re-invited', async () => {
  const ledger = [{ type: 'invite-intent', issue: 12, id: ID_A, lfid: 'ada' }, { type: 'invited', issue: 12, id: ID_A, lfid: 'ada' }];
  const lfx = inviteLfx({ roster: { bob: 'approved' } });
  const a = await assessInvite(inviteInputs({ ledger, lfx }));
  assert.equal(a.mentors[0].state, 'invited, not on roster');
  assert.deepEqual(lfx.calls, [['getProgram', ID_A], ['roster', ID_A]]);
  const sync = await assessSync(inviteInputs({ ledger, lfx: inviteLfx({ roster: { bob: 'approved' } }) }));
  assert.equal(sync.target, 'LFX Approved');
  const lines = renderInvitePlan({ problems: [], assessments: [a] }, { env: DEV, apply: false }).split('\n');
  assert.match(lines[2], /invited, not on roster ada .*\(the ledger says ada was invited, but LFX does not list them; check LFX, never retried here\)$/);
});

test('assessInvite: a mentor already on the roster by email (an email-only invite) is not invited again', async () => {
  const roster = { 'email:ada@example.org': 'invited' };
  const a = await assessInvite(inviteInputs({ lfx: inviteLfx({ roster }) }));
  assert.equal(a.mentors[0].state, 'invited');
});

// A withdrawn proposal stays in the export; sync must not post /lfx-url for it
// (the workflow refuses closed issues) or move its card.
test('planSync: a closed issue is skipped before any read, and the reader is required', async () => {
  const lfx = inviteLfx();
  const gh = fakeGh();
  const plan = await planSync(invitePlanInputs({ issueState: closedIssues(12), lfx, reader: gh }));
  assert.deepEqual(plan.assessments.map((a) => [a.issue, a.action, a.target ?? null]), [[12, 'closed', null], [13, 'not-created', null]]);
  assert.deepEqual(gh.calls, [['listComments', 13]]);
  assert.deepEqual(lfx.calls, []);
  await assert.rejects(planSync(invitePlanInputs({ issueState: undefined })), /issue state/);
});

test('renderSyncPlan: a closed issue is listed as skipped', () => {
  const lines = renderSyncPlan({ problems: [], assessments: [{ issue: 12, action: 'closed' }] }, { env: DEV, apply: false }).split('\n');
  assert.equal(lines[1], '  #12 closed: the issue is closed; skipped');
});

// ── recorded URLs must belong to this environment ──
// A production URL in a dev export (or the reverse) names a program LFX dev
// doesn't have; trusting it would skip the create, or record a dev URL with a
// production id. It is reported, never used.
const DEV_URL = (id) => `https://mentorship.dev.lfx.dev/programs/${id}`;
const DEV_ENV = { name: 'dev', repo: 'nate-double-u/cncf-mentoring', siteBase: 'https://mentorship.dev.lfx.dev/programs/' };
const devRecord = (id) => ({ user: BOT, body: `LFX URL recorded from @nate-double-u: ${DEV_URL(id)}` });

test('knownProgramId: a recorded URL from another environment is reported, not trusted', () => {
  const record = { issue_number: 7, lfx_url: null };
  assert.deepEqual(knownProgramId({ record, comments: [devRecord(ID_A)], ledger: [], env: DEV_ENV }), { id: ID_A, source: 'issue' });
  assert.deepEqual(knownProgramId({ record, comments: [botRecord(ID_A)], ledger: [], env: DEV_ENV }),
    { foreign: `https://mentorship.linuxfoundation.org/programs/${ID_A}`, source: 'issue' });
  assert.deepEqual(knownProgramId({ record: { ...record, lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_B}` }, comments: [], ledger: [], env: DEV_ENV }),
    { foreign: `https://mentorship.linuxfoundation.org/programs/${ID_B}`, source: 'export' });
});

test('assessCreate and assessInvite: a foreign recorded URL blocks the program', async () => {
  const c = await assessCreate(assessInputs({ env: DEV_ENV, comments: [botRecord(ID_A)] }));
  assert.equal(c.action, 'blocked');
  assert.deepEqual(c.problems, [`#12's /lfx-url record (https://mentorship.linuxfoundation.org/programs/${ID_A}) is not an LFX dev program URL; not using it. Correct the record on the issue.`]);
  const i = await assessInvite(inviteInputs({ env: DEV_ENV }));
  assert.deepEqual(i, { issue: 12, action: 'foreign-url', url: `https://mentorship.linuxfoundation.org/programs/${ID_A}`, source: 'export' });
});

test('renderInvitePlan and renderSyncPlan: a foreign recorded URL is shown and counted', () => {
  const a = { issue: 12, action: 'foreign-url', url: 'https://mentorship.linuxfoundation.org/programs/x', source: 'issue' };
  const invite = renderInvitePlan({ problems: [], assessments: [a] }, { env: DEV, apply: false }).split('\n');
  assert.deepEqual(invite.slice(1, 3), [
    '  #12 foreign URL https://mentorship.linuxfoundation.org/programs/x: not an LFX dev program URL; skipped',
    '0 to invite in 0 approved programs; 0 not approved yet, 0 not created, 0 unknown on LFX, 1 foreign URL.',
  ]);
  const sync = renderSyncPlan({ problems: [], assessments: [a] }, { env: DEV, apply: false }).split('\n');
  assert.equal(sync[1], '  #12 foreign URL https://mentorship.linuxfoundation.org/programs/x: not an LFX dev program URL; skipped');
});

// Each /lfx-url run rebuilds the term's URLs pull request from a snapshot; an
// older run finishing last would overwrite URLs a newer one added. So no
// command is posted while an approvals run is queued or in progress.
// LOCKED: regression for overwritten LFX URLs (overlapping /lfx-url runs rebuilt the URLs PR from stale snapshots; PR 260 review, 2026-12-08).
test('recordProgram: waits until no /lfx-url workflow run is active before posting', async () => {
  const gh = recordGh({ comments: [[], [], [botRecord(ID_A)]], active: [2, 1, 0] });
  const sleeps = [];
  const r = await recordProgram(recordInputs({ gh, sleep: async (ms) => sleeps.push(ms), idleTries: 5, idleMs: 7000 }));
  assert.equal(r.recorded, 'posted');
  const names = gh.calls.map((c) => c[0]);
  assert.deepEqual(names.slice(0, 6), ['listComments', 'activeWorkflowRuns', 'activeWorkflowRuns', 'activeWorkflowRuns', 'listComments', 'postComment']);
  assert.deepEqual(sleeps.slice(0, 2), [7000, 7000]);
});

test('recordProgram: a workflow still busy at the limit means nothing is posted', async () => {
  const gh = recordGh({ active: [1] });
  const r = await recordProgram(recordInputs({ gh, idleTries: 3 }));
  assert.deepEqual(r, { issue: 12, id: ID_A, url: URL_A, recorded: 'no', reason: 'busy',
    note: 'The /lfx-url workflow was still running after waiting; nothing was posted for #12. Run sync again later.' });
  assert.equal(gh.calls.filter((c) => c[0] === 'postComment').length, 0);
});

// Another run may record the issue while this one waits for the workflow, so the
// record is read again right before posting.
test('recordProgram: a record that appears during the idle wait is never posted over', async () => {
  const same = recordGh({ comments: [[], [botRecord(ID_A)]], active: [1, 0] });
  const r1 = await recordProgram(recordInputs({ gh: same, idleTries: 3 }));
  assert.equal(r1.recorded, 'already');
  assert.equal(same.calls.filter((c) => c[0] === 'postComment').length, 0);
  const other = recordGh({ comments: [[], [botRecord(ID_B)]], active: [1, 0] });
  const r2 = await recordProgram(recordInputs({ gh: other, idleTries: 3 }));
  assert.deepEqual([r2.recorded, r2.reason], ['no', 'conflict']);
  assert.deepEqual(other.calls.map((c) => c[0]), ['listComments', 'activeWorkflowRuns', 'activeWorkflowRuns', 'listComments']);
});

// The approvals workflow reads the card's status and then writes it, so the card
// is moved only once the run this post started (and any other) has finished.
test('recordProgram: the card moves only once the workflow is idle again after the record', async () => {
  const gh = recordGh({ comments: [[], [], [botRecord(ID_A)]], active: [0, 1, 0] });
  const r = await recordProgram(recordInputs({ gh, idleTries: 3 }));
  assert.deepEqual([r.recorded, r.reason, r.card], ['posted', undefined, 'moved to Posted to LFX']);
  const names = gh.calls.map((c) => c[0]);
  assert.deepEqual(names.slice(names.indexOf('postComment')), ['postComment', 'listComments', 'activeWorkflowRuns', 'activeWorkflowRuns',
    'workflowRunsSince', 'getIssue', 'addToBoard', 'readStatus', 'setFields', 'setTextField']);
  const busy = recordGh({ comments: [[], [], [botRecord(ID_A)]], active: [0, 1] });
  const b = await recordProgram(recordInputs({ gh: busy, idleTries: 2 }));
  assert.deepEqual(b, { issue: 12, id: ID_A, url: URL_A, recorded: 'posted', reason: 'busy',
    card: 'left alone: the /lfx-url workflow is still running', field: 'not set',
    note: 'The /lfx-url workflow was still running after the record for #12 appeared; the card was not moved. Run sync again later.' });
  assert.equal(busy.calls.filter((c) => c[0] === 'getIssue').length, 0);
});

// The bot's record lands before the workflow rebuilds the term's URLs PR, so a
// record alone doesn't show the URL reached that PR. Once the workflow is idle,
// every run since this post must have succeeded (or skipped, for comments on
// other issues); otherwise the card stays and the batch stops.
test('recordProgram: an approvals run since the post that did not succeed leaves the card and stops the batch', async () => {
  const failed = recordGh({ comments: [[], [], [botRecord(ID_A)]], runs: [run('success', 1), run('skipped', 2), run('failure', 3)] });
  const r = await recordProgram(recordInputs({ gh: failed }));
  assert.deepEqual(r, { issue: 12, id: ID_A, url: URL_A, recorded: 'posted', reason: 'workflow-failed',
    card: 'left alone: an /lfx-url workflow run did not succeed', field: 'not set',
    note: `An approvals run since the /lfx-url post on #12 did not succeed (https://github.com/o/r/actions/runs/3); check it, then post /lfx-url ${URL_A} on #12 again.` });
  assert.deepEqual(failed.calls.find((c) => c[0] === 'workflowRunsSince'), ['workflowRunsSince', 'lfx-proposal-approvals.yml', POSTED_AT]);
  assert.equal(failed.calls.filter((c) => c[0] === 'getIssue').length, 0);
  const fine = recordGh({ comments: [[], [], [botRecord(ID_A)]], runs: [run('success', 1), run('skipped', 2)] });
  assert.equal((await recordProgram(recordInputs({ gh: fine }))).card, 'moved to Posted to LFX');
  // A record this run did not post has no runs of its own to check (a documented limit).
  const already = recordGh({ comments: [[botRecord(ID_A)]], runs: [run('failure')] });
  assert.equal((await recordProgram(recordInputs({ gh: already }))).card, 'moved to Posted to LFX');
  assert.equal(already.calls.filter((c) => c[0] === 'workflowRunsSince').length, 0);
  const sync = recordGh({ comments: [[], [], [botRecord(ID_A)]], runs: [run('cancelled')] });
  const result = await runSync({ problems: [], assessments: [syncItem(), syncItem({ issue: 13, id: ID_B })] },
    { env: PROD_SITE, gh: sync, board: BOARD, sleep: noSleep });
  assert.deepEqual(result.map((x) => [x.issue, x.record.reason, x.card]), [[12, 'workflow-failed', 'left alone: an /lfx-url workflow run did not succeed']]);
  assert.deepEqual(statuses(sync), []);
});

// LOCKED: regression for runaway /lfx-url posts (a command the workflow never confirmed did not stop the batch; PR 260 review, 2026-12-10).
test('runRecord and runSync: a post the bot never confirms stops the batch', async () => {
  const plan = { problems: [], assessments: [
    { issue: 12, action: 'exists', id: ID_A, source: 'ledger' },
    { issue: 13, action: 'exists', id: ID_B, source: 'ledger' },
  ] };
  const gh = recordGh({ comments: [[]] });
  const records = await runRecord({ plan, result: { stopped: null, outcomes: [] }, env: PROD_SITE, gh, board: BOARD, sleep: noSleep, waitTries: 2 });
  assert.deepEqual(records.map((r) => [r.issue, r.reason]), [[12, 'unconfirmed']]);
  assert.equal(gh.calls.filter((c) => c[1] === 13).length, 0);
  const sgh = recordGh({ comments: [[]], status: 'Exported' });
  const result = await runSync({ problems: [], assessments: [syncItem(), syncItem({ issue: 13, id: ID_B })] },
    { env: PROD_SITE, gh: sgh, board: BOARD, sleep: noSleep, waitTries: 2 });
  assert.deepEqual(result.map((r) => [r.issue, r.record.reason]), [[12, 'unconfirmed']]);
  assert.equal(sgh.calls.filter((c) => c[1] === 13).length, 0);
  assert.deepEqual(statuses(sgh), []);
});

test('runSync: a workflow busy after the record leaves the card and stops the batch', async () => {
  const gh = recordGh({ comments: [[], [], [botRecord(ID_A)]], active: [0, 1], status: 'Exported' });
  const result = await runSync({ problems: [], assessments: [syncItem(), syncItem({ issue: 13, id: ID_B })] },
    { env: PROD_SITE, gh, board: BOARD, sleep: noSleep, idleTries: 2 });
  assert.deepEqual(result.map((r) => [r.issue, r.record.reason, r.card]), [[12, 'busy', 'left alone: the /lfx-url workflow is still running']]);
  assert.deepEqual(statuses(gh), []);
});

test('runRecord: stops after a program the busy workflow kept from being recorded', async () => {
  const plan = { problems: [], assessments: [
    { issue: 12, action: 'exists', id: ID_A, source: 'ledger' },
    { issue: 13, action: 'exists', id: ID_B, source: 'ledger' },
  ] };
  const gh = recordGh({ active: [1] });
  const records = await runRecord({ plan, result: { stopped: null, outcomes: [] }, env: PROD_SITE, gh, board: BOARD, sleep: noSleep, idleTries: 2 });
  assert.deepEqual(records.map((r) => [r.issue, r.reason]), [[12, 'busy']]);
  assert.equal(gh.calls.filter((c) => c[0] === 'listComments' && c[1] === 13).length, 0);
});

test('runSync: stops when the busy workflow kept a program from being recorded; its card stays', async () => {
  const gh = recordGh({ active: [1], status: 'Exported' });
  const result = await runSync({ problems: [], assessments: [syncItem(), syncItem({ issue: 13, id: ID_B })] },
    { env: PROD_SITE, gh, board: BOARD, sleep: noSleep, idleTries: 2 });
  assert.deepEqual(result.map((r) => [r.issue, r.record.reason, r.card]), [[12, 'busy', 'left alone: the issue\'s LFX URL is not confirmed']]);
  assert.deepEqual(statuses(gh), []);
});
