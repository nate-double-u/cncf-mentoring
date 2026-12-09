#!/usr/bin/env node
'use strict';

// Upload a term's programs to LFX Mentorship from its lfx-export.json, keeping
// the proposal issues and the board in step. See ADMIN_GUIDE.md, "After the
// export".
//
//   node bin/lfx-upload.js <create|invite|sync> <lfx-export.json> --env dev|prod --as <LF username>
//                          [--apply] [--only 12,13] [--allow-lfid a,b] [--no-github]
//
// This file only wires things together; every decision is in lib/ and tested
// there (lfx-upload.js, lfx-upload-args.js, lfx-auth.js, lfx-client.js, ...).
// Files and arguments are all checked before the first token or network call.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runCommand } = require('../lib/exec');
const { parseUploadArgs } = require('../lib/lfx-upload-args');
const { getEnvironment } = require('../lib/lfx-routes');
const { createTokenSource } = require('../lib/lfx-auth');
const { createLfxClient } = require('../lib/lfx-client');
const { createGhClient } = require('../lib/gh-client');
const { parseBoardFields, textFieldId } = require('../lib/board-fields');
const { parseConfig, validateConfig } = require('../lib/config');
const { termPaths } = require('../lib/term-paths');
const { parseOverrides } = require('../lib/artwork');
const { TOGGLE_COPY, LFC102_REQUIRED } = require('../lib/prerequisites');
const { openRunManifest } = require('../lib/run-manifest');
const { acquireRunLock } = require('../lib/run-lock');
const { CNCF_APPROVED } = require('../lib/gates');
const upload = require('../lib/lfx-upload');

const AUTOMATION_DIR = path.join(__dirname, '..');
const USAGE = 'Usage: node bin/lfx-upload.js <create|invite|sync> <lfx-export.json> --env dev|prod --as <LF username>\n'
  + '                              [--apply] [--only 12,13] [--allow-lfid a,b] [--no-github]';
const LFX_URL_FIELD = 'LFX URL';
const FIELDS_QUERY =
  'query($id:ID!){node(id:$id){... on ProjectV2{fields(first:50){nodes{'
  + '... on ProjectV2FieldCommon{id name dataType} ... on ProjectV2SingleSelectField{id name dataType options{id name}}}}}}}';
const ARTWORK_REPO = 'cncf/artwork';

const ghExec = (args) => runCommand('gh', args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const read = (p) => fs.readFileSync(p, 'utf8');

// The term's config, found from the export's term label.
function loadTerm(exportData) {
  const { year, termNum } = termPaths(exportData._term);
  const identity = { year: Number(year), number: Number(termNum) };
  const configPath = path.join(AUTOMATION_DIR, 'terms', `${identity.year}-t${identity.number}.yml`);
  if (!fs.existsSync(configPath)) throw new Error(`No term config for "${exportData._term}": expected ${configPath}.`);
  return { identity, termConfig: validateConfig(parseConfig(read(configPath), '.yml')) };
}

// The proposal board for this repository, or null when board.json has none.
async function loadBoard(env) {
  const entry = (JSON.parse(read(path.join(AUTOMATION_DIR, 'board.json'))).environments || {})[env.repo];
  if (!entry || !/^PVT_/.test(entry.projectId || '')) return { projectId: null, fields: null, board: null };
  const node = JSON.parse(await ghExec(['api', 'graphql', '-f', `query=${FIELDS_QUERY}`, '-f', `id=${entry.projectId}`])).data.node;
  return { projectId: entry.projectId, fields: parseBoardFields(node), board: { lfxUrlFieldId: textFieldId(node, LFX_URL_FIELD) } };
}

// The cncf/artwork listing at one pinned commit, and how to read its files.
async function loadArtwork() {
  const sha = (await ghExec(['api', `repos/${ARTWORK_REPO}/commits/main`, '--jq', '.sha'])).trim();
  const tree = JSON.parse(await ghExec(['api', `repos/${ARTWORK_REPO}/git/trees/${sha}?recursive=1`]));
  if (tree.truncated) throw new Error(`The ${ARTWORK_REPO} file listing came back truncated; cannot resolve logos safely.`);
  return {
    sha,
    paths: tree.tree.filter((t) => t.type === 'blob').map((t) => t.path),
    overrides: parseOverrides(read(path.join(AUTOMATION_DIR, 'artwork-overrides.yml'))),
    async fetch(p) {
      const url = `https://raw.githubusercontent.com/${ARTWORK_REPO}/${sha}/${p.split('/').map(encodeURIComponent).join('/')}`;
      const res = await fetch(url, { redirect: 'error' });
      if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    },
    async svgToPng(svg) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lfx-logo-'));
      try {
        fs.writeFileSync(path.join(dir, 'in.svg'), svg);
        await runCommand('rsvg-convert', ['-f', 'png', '-w', '512', '-o', path.join(dir, 'out.png'), path.join(dir, 'in.svg')]);
        return fs.readFileSync(path.join(dir, 'out.png'));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

async function main(argv) {
  const opts = parseUploadArgs(argv);
  if (opts.help) { console.log(USAGE); return 0; }
  const env = getEnvironment(opts.env);
  const exportData = JSON.parse(read(path.resolve(opts.exportPath)));
  const { identity, termConfig } = loadTerm(exportData);
  const projectsYaml = read(path.join(AUTOMATION_DIR, 'projects.yml'));
  const ledger = openRunManifest({ path: upload.uploadLedgerPath(AUTOMATION_DIR, env, identity) });
  // One --apply run at a time per environment and term (lib/run-lock.js),
  // released however this process ends short of being killed outright.
  if (opts.apply) {
    const lock = acquireRunLock({ path: upload.uploadLockPath(AUTOMATION_DIR, env, identity) });
    process.once('exit', () => lock.release());
    process.once('SIGINT', () => { lock.release(); process.exit(130); });
  }

  // Each issue's live state is read before anything goes to LFX, with or
  // without --no-github (a read, not a write): a withdrawn proposal stays in
  // the export but must never reach LFX.
  const issueReader = createGhClient({ repo: env.repo, projectId: null, fields: null, exec: ghExec });
  const issueState = (number) => issueReader.issueState({ number });
  // So is its CNCF Approved label: a material edit removes it, the export doesn't.
  const issueApproved = async (number) => (await issueReader.issueLabels({ number })).includes(CNCF_APPROVED);

  // GitHub: the proposal repository, its board, and who gh runs as.
  let gh = null;
  let board = null;
  if (opts.github) {
    const loaded = await loadBoard(env);
    gh = createGhClient({ repo: env.repo, projectId: loaded.projectId, fields: loaded.fields, exec: ghExec });
    board = loaded.board;
    if (!board) console.warn(`No board configured for ${env.repo} in board.json; cards will not be updated.`);
    if (opts.apply) {
      const ghLogin = (await ghExec(['api', 'user', '--jq', '.login'])).trim();
      const problems = upload.githubWriteProblems({ ghLogin, approversYaml: read(path.join(AUTOMATION_DIR, 'approvers.yml')) });
      if (problems.length) { problems.forEach((p) => console.error(p)); return 1; }
    }
  }

  // LFX: a token proven to be this environment's and this account's, sent only
  // to this environment's API (lib/lfx-auth.js, lib/lfx-client.js).
  const getToken = createTokenSource({ env, expectedUser: opts.as, exec: (cmd) => runCommand(cmd[0], cmd.slice(1)) });
  const lfx = createLfxClient({ env, getToken, fetch });
  // Comments (the /lfx-url records) are read through the read-only client too,
  // with or without --no-github; only GitHub writes depend on gh.
  const common = { exportData, env, only: opts.only, gh, reader: issueReader, lfx, issueState, issueApproved };
  // LFX's own word that the token is --as's (GET /me), once the plan's checks
  // pass and before any plan is shown or anything is written.
  const accountConfirmed = async (plan) => {
    if (plan.problems.length) return true; // the plan's own problems are reported instead
    const problems = await upload.accountProblems({ lfx, as: opts.as, env });
    problems.forEach((p) => console.error(p));
    return problems.length === 0;
  };

  if (opts.command === 'create') {
    const artwork = await loadArtwork();
    const plan = await upload.planCreate({
      ...common, termConfig, projectsYaml, toggleCopy: TOGGLE_COPY, lfc102Required: LFC102_REQUIRED, artwork, ledger: ledger.read(),
    });
    if (!(await accountConfirmed(plan))) return 1;
    console.log(upload.renderCreatePlan(plan, { env, apply: opts.apply }));
    if (plan.problems.length) return 1;
    let failed = plan.assessments.some((a) => ['blocked', 'name-taken', 'unresolved'].includes(a.action));
    if (opts.apply) {
      const result = await upload.runCreate(plan, { lfx, ledger, artwork, now, issueState, issueApproved });
      console.log(upload.renderCreateResult(result));
      if (result.stopped) return 1;
      if (gh) console.log(upload.renderRecordResult(await upload.runRecord({ plan, result, env, gh, board, sleep })));
      failed = failed || result.outcomes.some((o) => o.logo !== 'uploaded');
    }
    return failed ? 1 : 0;
  }

  if (opts.command === 'invite') {
    const plan = await upload.planInvite({ ...common, ledger: ledger.read(), allowLfid: opts.allowLfid });
    if (!(await accountConfirmed(plan))) return 1;
    console.log(upload.renderInvitePlan(plan, { env, apply: opts.apply }));
    if (plan.problems.length) return 1;
    if (!opts.apply) return 0;
    const result = await upload.runInvite(plan, { lfx, ledger, gh, board, sleep, now, issueState, issueApproved });
    console.log(upload.renderInviteResult(result));
    return result.stopped || result.outcomes.some((o) => !o.complete) ? 1 : 0;
  }

  const plan = await upload.planSync({ ...common, ledger: ledger.read() });
  if (!(await accountConfirmed(plan))) return 1;
  console.log(upload.renderSyncPlan(plan, { env, apply: opts.apply }));
  if (plan.problems.length) return 1;
  if (opts.apply) console.log(upload.renderSyncResult(await upload.runSync(plan, { env, gh, board, sleep })));
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err) => { console.error(err.message); process.exitCode = 1; },
);
