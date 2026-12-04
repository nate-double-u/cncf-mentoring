'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  exportRepoProblems, uploadLedgerPath, knownProgramId, assessCreate, planCreate, renderCreatePlan,
} = require('../lib/lfx-upload');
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

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';
const BOT = { login: 'github-actions[bot]' };
const botRecord = (id) => ({ user: BOT, body: `LFX URL recorded from @nate-double-u: https://mentorship.linuxfoundation.org/programs/${id}` });

test('knownProgramId: the bot record wins, then the export, then the ledger', () => {
  const record = { issue_number: 7, lfx_url: `https://mentorship.linuxfoundation.org/programs/${ID_B}` };
  const ledger = [{ type: 'created', issue: 7, id: ID_C }];
  assert.deepEqual(knownProgramId({ record, comments: [botRecord(ID_A)], ledger }), { id: ID_A, source: 'issue' });
  assert.deepEqual(knownProgramId({ record, comments: [], ledger }), { id: ID_B, source: 'export' });
  assert.deepEqual(knownProgramId({ record: { ...record, lfx_url: null }, comments: [], ledger }), { id: ID_C, source: 'ledger' });
  assert.equal(knownProgramId({ record: { ...record, lfx_url: null }, comments: [], ledger: [] }), null);
});

test('knownProgramId: only bot records count, and only this issue\'s ledger lines', () => {
  const record = { issue_number: 7, lfx_url: null };
  const spoof = { user: { login: 'someone' }, body: botRecord(ID_A).body };
  const ledger = [{ type: 'created', issue: 8, id: ID_C }, { type: 'create-intent', issue: 7, name: 'x' }];
  assert.equal(knownProgramId({ record, comments: [spoof], ledger }), null);
});

test('knownProgramId: comments are optional (no GitHub access)', () => {
  const record = { issue_number: 7, lfx_url: null };
  assert.deepEqual(knownProgramId({ record, comments: null, ledger: [{ type: 'created', issue: 7, id: ID_C }] }), { id: ID_C, source: 'ledger' });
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

test('assessCreate: a taken name after an unfinished create of ours says so', async () => {
  const ledger = [{ type: 'create-intent', issue: 12, name: 'CNCF - OpenWorkflow: Test Program (2027 Term 1)' }];
  const a = await assessCreate(assessInputs({ lfx: fakeLfx({ available: false }), ledger }));
  assert.equal(a.action, 'name-taken');
  assert.match(a.problems[0], /^An earlier run sent the create for this program but recorded no id; LFX now has a program named "CNCF - OpenWorkflow: Test Program \(2027 Term 1\)"\. Find it on LFX and record it with \/lfx-url on #12, then re-run\.$/);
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

function planInputs(overrides = {}) {
  const { record: _r, comments: _c, ...shared } = assessInputs();
  return { ...shared, env: DEV, exportData: exportOf(record(), second()), only: null, gh: fakeGh(), ...overrides };
}

test('planCreate: assesses every program, reading each issue\'s comments', async () => {
  const gh = fakeGh({ 13: [botRecord(ID_A)] });
  const plan = await planCreate(planInputs({ gh }));
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.assessments.map((a) => [a.issue, a.action]), [[12, 'create'], [13, 'exists']]);
  assert.deepEqual(gh.calls, [['listComments', 12], ['listComments', 13]]);
});

test('planCreate: without GitHub, no comments are read', async () => {
  const plan = await planCreate(planInputs({ gh: null }));
  assert.deepEqual(plan.assessments.map((a) => a.action), ['create', 'create']);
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
  const plan = await planCreate(planInputs({ exportData: exportOf(foreign), lfx, gh }));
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
