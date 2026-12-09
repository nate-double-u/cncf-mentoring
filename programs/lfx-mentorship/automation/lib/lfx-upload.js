'use strict';

// The LFX uploader's commands (bin/lfx-upload.js is the thin shell around
// them): create, then invite once LFX approves, and sync for the GitHub side.
// Everything outside is injected: the LFX client (lib/lfx-client.js), the
// GitHub client (lib/gh-client.js, or null for --no-github), the ledger
// (lib/run-manifest.js), the artwork listing, and the export and config data.
//
// A run first checks the whole export (right repository, --only names real
// issues) and stops before any call if that fails. Each program is then judged
// on its own: problems skip that program and are listed, never guessed around.
// Nothing is written without --apply.

const path = require('node:path');
const { RUNS_DIR } = require('./run-manifest');
const { parseRecordedLfxUrl, isProgramUrl, programUrlPrefixes } = require('./lfx-url');
const { programIdFromUrl, programUrl, isApproved, pickMeLfid } = require('./lfx-routes');
const { buildProgram } = require('./lfx-program');
const { readStatusWithRetry, shouldUploaderAdvance } = require('./board');
const { getGlobalApprovers } = require('./approvers');
const { lfidRe } = require('./validate');
const { LfxHttpError } = require('./lfx-client');
const { findProject } = require('./projects');
const { resolveLogo } = require('./artwork');

function onRepo(issueUrl, repo) {
  const prefix = `https://github.com/${repo}/issues/`.toLowerCase();
  return String(issueUrl || '').toLowerCase().startsWith(prefix);
}

function exportRepoProblems(exportData, env) {
  const foreign = (exportData.programs || []).filter((p) => !onRepo(p.issue_url, env.repo));
  if (foreign.length === 0) return [];
  const numbers = foreign.map((p) => `#${p.issue_number}`).join(', ');
  return [`This export holds issues from another repository (${numbers}); --env ${env.name} only takes issues from ${env.repo}.`];
}

// The uploader's ledger (lib/run-manifest.js format): one per environment and
// term, named apart from populate-term's manifest so teardown never reads it.
function uploadLedgerPath(baseDir, env, identity) {
  return path.join(baseDir, RUNS_DIR, `lfx-upload-${env.name}-${identity.year}-t${identity.number}.jsonl`);
}

// The lock that keeps a second --apply run off the same environment and term
// (lib/run-lock.js), next to the ledger.
function uploadLockPath(baseDir, env, identity) {
  return uploadLedgerPath(baseDir, env, identity).replace(/\.jsonl$/, '.lock');
}

// Program ids compared ignoring case (a UUID may be written in either case;
// ledger lines written before ids were lowercased may be uppercase).
function sameId(a, b) {
  return String(a).toLowerCase() === String(b).toLowerCase();
}

// The id of a program that was already created, from the first source that
// has one: the bot's /lfx-url record on the issue (only github-actions[bot]
// comments count), the export's lfx_url, then this run's ledger. null when
// none does. comments is null when GitHub is not consulted.
function knownProgramId({ record, comments, ledger, env }) {
  // Only this environment's program URLs name a program here: a URL from
  // another environment (a production URL in a dev export) is reported as
  // { foreign } rather than trusted.
  const prefixes = programUrlPrefixes(env.repo);
  const checked = (url, source) => (isProgramUrl(prefixes, url)
    ? { id: programIdFromUrl(url), source }
    : { foreign: url, source });
  const recorded = parseRecordedLfxUrl(comments || []);
  if (recorded) return checked(recorded, 'issue');
  if (record.lfx_url) return checked(String(record.lfx_url).trim(), 'export');
  const created = (ledger || []).filter((r) => r.type === 'created' && r.issue === record.issue_number);
  if (created.length) return { id: String(created[created.length - 1].id).toLowerCase(), source: 'ledger' };
  return null;
}

function foreignUrlLine(a, env) {
  return `  #${a.issue} foreign URL ${a.url}: not an LFX ${env.name} program URL; skipped`;
}

function foreignUrlProblem(issue, known, env) {
  const where = known.source === 'issue' ? '/lfx-url record' : 'export lfx_url';
  return `#${issue}'s ${where} (${known.foreign}) is not an LFX ${env.name} program URL; not using it. Correct the record on the issue.`;
}

// The issue's last create-intent line when no "created" or "create-refused"
// line settles it (each intent is settled by one of those), else null.
function unresolvedCreate(ledger, issue) {
  const lines = (ledger || []).filter((r) => r.issue === issue);
  const intents = lines.filter((r) => r.type === 'create-intent');
  const settled = lines.filter((r) => r.type === 'created' || r.type === 'create-refused').length;
  return intents.length > settled ? intents[intents.length - 1] : null;
}

async function assessCreate({ record, termConfig, projectsYaml, toggleCopy, lfc102Required, artwork, comments, ledger, lfx, env }) {
  const issue = record.issue_number;
  const known = knownProgramId({ record, comments, ledger, env });
  if (known && known.foreign) {
    return { issue, action: 'blocked', payload: null, problems: [foreignUrlProblem(issue, known, env)] };
  }
  if (known) {
    const exists = { issue, action: 'exists', id: known.id, source: known.source, problems: [] };
    // A logo is retried only on a program this tool created and has no logo
    // line for; a program made by hand is left alone.
    const ours = (ledger || []).some((r) => r.type === 'created' && r.issue === issue && sameId(r.id, known.id));
    const logoDone = (ledger || []).some((r) => r.type === 'logo' && sameId(r.id, known.id));
    if (ours && !logoDone) {
      const project = findProject(projectsYaml, record.cncf_project);
      exists.retryLogo = true;
      exists.logo = project
        ? resolveLogo({ project, paths: artwork.paths, overrides: artwork.overrides })
        : { problem: `${record.cncf_project} is not in projects.yml.` };
    }
    return exists;
  }
  // A create whose outcome is unknown may have made the program: whatever the
  // name check says now (the export may have renamed it), never send another.
  const unresolved = unresolvedCreate(ledger, issue);
  if (unresolved) {
    return { issue, action: 'unresolved', payload: null, problems: [
      `An earlier run sent the create for #${issue} ("${unresolved.name}") but recorded no outcome, so LFX may have it. `
      + `If LFX has it, record it with /lfx-url on #${issue}; if not, delete that create-intent line from the run ledger. Then re-run.`,
    ] };
  }

  const problems = [];
  const project = findProject(projectsYaml, record.cncf_project);
  if (!project) problems.push(`${record.cncf_project} is not in projects.yml.`);
  const uids = await lfx.projectUids(record.cncf_project_slug);
  if (uids.length > 1) {
    problems.push(`${uids.length} LFX projects have slug "${record.cncf_project_slug}"; expected exactly one.`);
  }
  const built = await buildProgram({
    record,
    termConfig,
    projectId: uids.length === 1 ? uids[0] : null,
    websiteUrl: project ? project.homepage : null,
    toggleCopy,
    lfc102Required,
  });
  // With several matches, buildProgram's generic "No LFX project" adds nothing.
  problems.push(...built.problems.filter((p) => !(uids.length > 1 && p.startsWith('No LFX project for slug'))));
  if (problems.length) return { issue, action: 'blocked', problems, payload: null };

  const { name } = built.payload;
  const available = await lfx.nameAvailable(name);
  if (available === null) {
    return { issue, action: 'blocked', payload: null,
      problems: ['LFX gave an unrecognized answer about whether the name is free (see lib/lfx-routes.js).'] };
  }
  if (!available) {
    return { issue, action: 'name-taken', payload: null, problems: [
      `A program named "${name}" already exists on LFX, id unknown here. `
      + `If it is this proposal's, record it with /lfx-url on #${issue} and re-run.`,
    ] };
  }
  const logo = resolveLogo({ project, paths: artwork.paths, overrides: artwork.overrides });
  return { issue, action: 'create', problems, payload: built.payload, logo };
}

// The programs a run covers: all of them, or those named by --only. Issue
// numbers --only names that the export doesn't hold are a problem.
function selectPrograms(exportData, only) {
  const programs = exportData.programs || [];
  if (!only) return { programs, problems: [] };
  const missing = only.filter((n) => !programs.some((p) => p.issue_number === n));
  if (missing.length) {
    return { programs: [], problems: [`--only names issues that are not in this export: ${missing.map((n) => `#${n}`).join(', ')}.`] };
  }
  return { programs: programs.filter((p) => only.includes(p.issue_number)), problems: [] };
}

// The programs a run covers, after the checks every command makes first: the
// export is from the environment's repository, and --only names real issues.
function selectRun(exportData, env, only) {
  const foreign = exportRepoProblems(exportData, env);
  if (foreign.length) return { programs: [], problems: foreign };
  return selectPrograms(exportData, only);
}

// The export keeps a program after its proposal is withdrawn (applyStickyExport
// carries it forward), so each issue's live state is read before anything is
// written to LFX: a closed issue is skipped. issueState(number) -> 'open' |
// 'closed' is required, under --no-github too (it is a read, not a write).
function requireIssueState(issueState) {
  if (typeof issueState !== 'function') throw new Error('An issue state reader is required: closed issues must never reach LFX.');
}

// A material edit removes CNCF Approved (lib/gates.js) but the export keeps the
// program, so create and invite read the live label too: issueApproved(number)
// -> boolean is required, under --no-github too.
function requireIssueApproved(issueApproved) {
  if (typeof issueApproved !== 'function') throw new Error('An issue approval reader is required: unapproved proposals must never reach LFX.');
}

// The bot's /lfx-url record on each issue is the program's identity, so issue
// comments are always read: --no-github stops GitHub writes, never these reads.
function requireReader(reader) {
  if (!reader || typeof reader.listComments !== 'function') {
    throw new Error('An issue comment reader is required: the /lfx-url records must be read before LFX is touched.');
  }
}

// Assess every selected program for `create`. Reads only. A non-empty
// problems list means the run must not go ahead at all.
async function planCreate({ exportData, env, only, reader, issueState, issueApproved, ...deps }) {
  requireIssueState(issueState);
  requireIssueApproved(issueApproved);
  requireReader(reader);
  const { programs, problems } = selectRun(exportData, env, only);
  if (problems.length) return { problems, assessments: [] };
  const assessments = [];
  for (const record of programs) {
    if (await issueState(record.issue_number) === 'closed') {
      assessments.push({ issue: record.issue_number, action: 'closed', problems: [] });
      continue;
    }
    if (!(await issueApproved(record.issue_number))) {
      assessments.push({ issue: record.issue_number, action: 'unapproved', problems: [] });
      continue;
    }
    const comments = await reader.listComments({ number: record.issue_number });
    assessments.push(await assessCreate({ ...deps, record, comments, env }));
  }
  return { problems: [], assessments };
}

const SOURCES = {
  issue: "the issue's /lfx-url record",
  export: "the export's lfx_url",
  ledger: 'this run ledger',
};
const DETAIL = ' '.repeat(15);

// The plan as text, for the terminal. With apply false it ends by saying
// nothing was written.
function renderCreatePlan(plan, { env, apply }) {
  if (plan.problems.length) {
    return [`LFX create (${env.name}) stopped before doing anything:`, ...plan.problems.map((p) => `  - ${p}`)].join('\n');
  }
  const lines = [`LFX create (${env.name}), ${plan.assessments.length} programs:`];
  const count = { create: 0, exists: 0, blocked: 0, 'name-taken': 0, unresolved: 0, closed: 0, unapproved: 0, logo: 0 };
  for (const a of plan.assessments) {
    count[a.action] += 1;
    const head = `  #${a.issue} ${a.action.padEnd(11)}`;
    if (a.action === 'create') {
      lines.push(`${head} ${a.payload.name}`);
      if (a.logo.problem) {
        count.logo += 1;
        lines.push(`${DETAIL}needs logo: ${a.logo.problem}`);
      } else {
        lines.push(`${DETAIL}logo ${a.logo.path}`);
      }
    } else if (a.action === 'closed') {
      lines.push(`${head} the issue is closed; not sent to LFX`);
    } else if (a.action === 'unapproved') {
      lines.push(`${head} the issue is not CNCF Approved on GitHub; not sent to LFX`);
    } else if (a.action === 'exists') {
      lines.push(`${head} ${a.id} (from ${SOURCES[a.source]})`);
      if (a.retryLogo) lines.push(a.logo.problem ? `${DETAIL}needs logo: ${a.logo.problem}` : `${DETAIL}logo retry ${a.logo.path}`);
    } else {
      lines.push(head.trimEnd());
      for (const p of a.problems) lines.push(`${DETAIL}- ${p}`);
    }
  }
  lines.push(`${count.create} to create, ${count.exists} already created, ${count.blocked} blocked, `
    + `${count['name-taken']} name taken${count.unresolved ? `, ${count.unresolved} unresolved` : ''}`
    + `${count.closed ? `, ${count.closed} closed` : ''}${count.unapproved ? `, ${count.unapproved} not approved on GitHub` : ''}; ${count.logo} needs a logo.`);
  if (!apply) lines.push('Dry run: nothing was written. Re-run with --apply to create.');
  return lines.join('\n');
}

const CONTENT_TYPES = { png: 'image/png', jpeg: 'image/jpeg' };
const LOGO_MAX_BYTES = 2 * 1024 * 1024; // LFX: PNG or JPEG, at most 2 MB

// Upload one program's logo. Returns 'uploaded', 'needs logo: <why>' (nothing
// usable to send) or 'failed: <error>'; never throws, so a logo can't stop a
// run. Only an upload that succeeded is written to the ledger, so the next run
// retries the rest.
async function uploadLogo({ issue, id, logo, lfx, ledger, artwork, now }) {
  if (logo.problem) return `needs logo: ${logo.problem}`;
  try {
    let bytes = await artwork.fetch(logo.path);
    let format = logo.format;
    if (format === 'svg') {
      bytes = await artwork.svgToPng(bytes);
      format = 'png';
    }
    if (bytes.length > LOGO_MAX_BYTES) {
      return `needs logo: ${logo.path} is ${(bytes.length / 1024).toFixed(1)} KB; LFX allows at most ${LOGO_MAX_BYTES / 1024} KB.`;
    }
    await lfx.uploadLogo(id, bytes, CONTENT_TYPES[format]);
  } catch (e) {
    return `failed: ${e.message}`;
  }
  ledger.append({ type: 'logo', issue, id, path: logo.path, sha: artwork.sha, at: now() });
  return 'uploaded';
}

// The plan's reads can be minutes old when a program's turn comes, so the issue
// is read again right before anything is written for it. Returns why the program
// is now skipped, or null to go ahead. issueApproved is null for sync, which
// writes only to GitHub and never checked the label.
async function lapsedSincePlan({ issue, issueState, issueApproved }) {
  if (await issueState(issue) === 'closed') return 'the issue was closed after the plan was made';
  if (issueApproved && !(await issueApproved(issue))) return 'the issue lost CNCF Approved after the plan was made';
  return null;
}

// create --apply, LFX side. For each program planned for creation: an intent
// line, the create, the id line the moment LFX returns it, then the logo.
async function runCreate(plan, { lfx, ledger, artwork, now, issueState, issueApproved }) {
  requireIssueState(issueState);
  requireIssueApproved(issueApproved);
  const outcomes = [];
  for (const a of plan.assessments) {
    const { issue } = a;
    if (a.action !== 'create' && !(a.action === 'exists' && a.retryLogo)) continue;
    const skipped = await lapsedSincePlan({ issue, issueState, issueApproved });
    if (skipped) {
      outcomes.push({ issue, skipped });
      continue;
    }
    if (a.action === 'exists') {
      const logo = await uploadLogo({ issue, id: a.id, logo: a.logo, lfx, ledger, artwork, now });
      outcomes.push({ issue, id: a.id, created: false, logo });
      continue;
    }
    ledger.append({ type: 'create-intent', issue, name: a.payload.name, at: now() });
    let id;
    try {
      id = await lfx.createProgram(a.payload);
    } catch (e) {
      // A refusal settles the intent, so a later run may try again once the
      // cause is fixed. Anything else leaves it unresolved: LFX may have made
      // the program, and the next run will not create another. Either way, stop.
      if (isApiRefusal(e)) ledger.append({ type: 'create-refused', issue, error: e.message, at: now() });
      return { stopped: { issue, error: e.message }, outcomes };
    }
    ledger.append({ type: 'created', issue, id, at: now() });
    const logo = await uploadLogo({ issue, id, logo: a.logo, lfx, ledger, artwork, now });
    outcomes.push({ issue, id, created: true, logo });
  }
  return { stopped: null, outcomes };
}

// What a create --apply run wrote, as text.
function renderCreateResult({ stopped, outcomes }) {
  const logoText = (logo) => (logo.startsWith('needs logo') ? logo : `logo ${logo}`);
  const lines = outcomes.map((o) => {
    if (o.skipped) return `  #${o.issue} skipped: ${o.skipped}`;
    return o.created ? `  #${o.issue} created ${o.id}; ${logoText(o.logo)}` : `  #${o.issue} logo retry on ${o.id}: ${o.logo}`;
  });
  if (stopped) {
    lines.push(`Stopped at #${stopped.issue}: ${stopped.error}`);
    lines.push(`LFX may or may not have created #${stopped.issue}; the next run checks the name before creating anything. `
      + `Nothing after #${stopped.issue} was attempted.`);
  }
  return lines.join('\n');
}

const POSTED = 'Posted to LFX';

// Move the issue's card forward to `target` when the board allows it
// (lib/board.js shouldUploaderAdvance), and fill the LFX URL field if the board
// has one. board is null when this repository has no board configured; gh
// is null under --no-github.
async function updateCard({ issue, url, target, gh, board, sleep }) {
  if (!gh) return { card: 'not updated (--no-github)', field: 'not updated (--no-github)' };
  if (!board) return { card: 'no board configured', field: 'no board configured' };
  const { nodeId } = await gh.getIssue({ number: issue });
  const { itemId } = await gh.addToBoard({ contentId: nodeId });
  const { currentStatus, readFailed } = await readStatusWithRetry(() => gh.readStatus({ itemId }), { sleep });
  let card = readFailed ? 'left (status unreadable)' : (currentStatus ? `left in ${currentStatus}` : 'left with no status');
  if (shouldUploaderAdvance(currentStatus, target, readFailed)) {
    await gh.setFields({ itemId, status: target });
    card = `moved to ${target}`;
  }
  if (url == null) return { card, field: 'unchanged' };
  if (!board.lfxUrlFieldId) return { card, field: 'no LFX URL field on the board' };
  await gh.setTextField({ itemId, fieldId: board.lfxUrlFieldId, text: url });
  return { card, field: 'set' };
}

// Whether a recorded URL names this program: one of the URL shapes this
// repository accepts (lib/lfx-url.js), carrying the same program id. The
// legacy /project/<id> and the new /programs/<id> name the same program.
function namesProgram(recordedUrl, id, env) {
  return isProgramUrl(programUrlPrefixes(env.repo), recordedUrl) && sameId(programIdFromUrl(recordedUrl), id);
}

// Each /lfx-url run of the approvals workflow rebuilds the term's URLs pull
// request from a snapshot, and its bot record lands before that rebuild ends;
// an older run finishing last would overwrite URLs a newer one added. So the
// next command is posted only once no run is queued or in progress: true when
// the workflow is idle, false if it is still busy after the last try.
const APPROVALS_WORKFLOW = 'lfx-proposal-approvals.yml';

// Record outcomes after which the rest of a batch is not attempted. busy: the
// workflow stayed busy, so the rest would only wait the same way.
// unconfirmed: a posted command never produced its bot record, so something is
// wrong with the workflow or the command; posting more would repeat it.
// workflow-failed: a run since this post did not succeed, so the term's URLs PR
// may lack the URL; a person should look before more are posted.
const STOPS_BATCH = new Set(['busy', 'unconfirmed', 'workflow-failed']);

// How an approvals run may end without anything going wrong: a comment on an
// issue that isn't a proposal skips the job.
const RUN_OK = new Set(['success', 'skipped']);

async function waitForIdleWorkflow({ gh, sleep, idleTries, idleMs }) {
  for (let i = 0; i < idleTries; i++) {
    if (await gh.activeWorkflowRuns({ workflow: APPROVALS_WORKFLOW }) === 0) return true;
    if (i < idleTries - 1) await sleep(idleMs);
  }
  return false;
}

// Poll the issue until the bot's record names this program; false if it never does.
async function waitForRecord({ issue, id, env, gh, sleep, waitTries, waitMs }) {
  for (let i = 0; i < waitTries; i++) {
    await sleep(waitMs);
    const recorded = parseRecordedLfxUrl(await gh.listComments({ number: issue }));
    if (recorded && namesProgram(recorded, id, env)) return true;
  }
  return false;
}

// The issue's current /lfx-url record: none, this program ('same'), or another
// program ('conflict'), with the recorded URL.
async function readRecord({ issue, id, env, gh }) {
  const url = parseRecordedLfxUrl(await gh.listComments({ number: issue }));
  if (!url) return { state: 'none' };
  return { state: namesProgram(url, id, env) ? 'same' : 'conflict', url };
}

function conflictResult({ issue, id, url, recordedUrl }) {
  return { issue, id, url, recorded: 'no', reason: 'conflict', note: `#${issue} already records a different LFX URL (${recordedUrl}); not changing it.` };
}

// Record one program on its proposal issue through the existing /lfx-url
// command, then update its card. The bot's comment is the record: this posts
// the command and waits for the bot, never writes the record itself.
async function recordProgram({ issue, id, env, gh, board, sleep, waitTries = 10, waitMs = 3000, idleTries = 40, idleMs = 15000 }) {
  if (!env.siteBase) {
    return { issue, id, recorded: 'no', reason: 'no-site', note: `The LFX ${env.name} site URL is not configured in lib/lfx-routes.js, so this program can't be recorded yet.` };
  }
  const url = programUrl(env, id);
  if (!isProgramUrl(programUrlPrefixes(env.repo), url)) {
    return { issue, id, recorded: 'no', reason: 'not-accepted', note: `${env.repo} does not accept ${url} (PROGRAM_URL_PREFIXES in lib/lfx-url.js).` };
  }
  const onIssue = await readRecord({ issue, id, env, gh });
  if (onIssue.state === 'conflict') return conflictResult({ issue, id, url, recordedUrl: onIssue.url });
  let recorded = 'already';
  let posted = null;
  if (onIssue.state === 'none') {
    if (!(await waitForIdleWorkflow({ gh, sleep, idleTries, idleMs }))) {
      return { issue, id, url, recorded: 'no', reason: 'busy',
        note: `The /lfx-url workflow was still running after waiting; nothing was posted for #${issue}. Run sync again later.` };
    }
    // Another run may have recorded the issue while this one waited.
    const now = await readRecord({ issue, id, env, gh });
    if (now.state === 'conflict') return conflictResult({ issue, id, url, recordedUrl: now.url });
    if (now.state === 'none') {
      posted = await gh.postComment({ number: issue, body: `/lfx-url ${url}` });
      if (!(await waitForRecord({ issue, id, env, gh, sleep, waitTries, waitMs }))) {
        return { issue, id, url, recorded: 'posted, no bot record yet', reason: 'unconfirmed',
          note: `Check #${issue}: the /lfx-url workflow may have rejected the command or still be running.` };
      }
      recorded = 'posted';
    }
  }
  // The workflow reads the card's status and then writes it, so the card is
  // moved only once no run is active.
  if (!(await waitForIdleWorkflow({ gh, sleep, idleTries, idleMs }))) {
    return { issue, id, url, recorded, reason: 'busy', card: 'left alone: the /lfx-url workflow is still running', field: 'not set',
      note: `The /lfx-url workflow was still running after the record for #${issue} appeared; the card was not moved. Run sync again later.` };
  }
  // The record lands before the workflow rebuilds the URLs PR: every run since
  // this post must have ended well. A record made before this run is not checked.
  if (posted) {
    const failed = (await gh.workflowRunsSince({ workflow: APPROVALS_WORKFLOW, since: posted.createdAt }))
      .filter((r) => !RUN_OK.has(r.conclusion));
    if (failed.length) {
      return { issue, id, url, recorded, reason: 'workflow-failed', card: 'left alone: an /lfx-url workflow run did not succeed', field: 'not set',
        note: `An approvals run since the /lfx-url post on #${issue} did not succeed (${failed.map((r) => r.url).join(', ')}); check it, then post /lfx-url ${url} on #${issue} again.` };
    }
  }
  const card = await updateCard({ issue, url, target: POSTED, gh, board, sleep });
  return { issue, id, url, recorded, ...card };
}

// Before any /lfx-url is posted: the workflow only accepts it from a global
// approver, so a run as anyone else would only collect refusals.
function githubWriteProblems({ ghLogin, approversYaml }) {
  if (getGlobalApprovers(approversYaml).includes(String(ghLogin || '').toLowerCase())) return [];
  return [`gh is logged in as ${ghLogin}, who is not a global approver in approvers.yml; the /lfx-url workflow would refuse the commands.`];
}

// The GitHub side of create, for every program that has an id: those that
// already existed and those this run created. One at a time, each waiting for
// its bot record, so the /lfx-url runs don't pile up.
async function runRecord({ plan, result, recordOne = recordProgram, ...deps }) {
  const createdIds = new Map(result.outcomes.filter((o) => o.created).map((o) => [o.issue, o.id]));
  const records = [];
  for (const a of plan.assessments) {
    const id = a.action === 'exists' ? a.id : createdIds.get(a.issue);
    if (!id) continue;
    const rec = await recordOne({ ...deps, issue: a.issue, id });
    records.push(rec);
    if (STOPS_BATCH.has(rec.reason)) break;
  }
  return records;
}

// The GitHub side of a create run, as text.
function renderRecordResult(records) {
  return records.map((r) => {
    const fieldText = r.field === 'set' ? 'LFX URL field set' : r.field;
    if (r.recorded === 'posted') return `  #${r.issue} recorded ${r.url}; card ${r.card}; ${fieldText}`;
    if (r.recorded === 'already') return `  #${r.issue} already recorded ${r.url}; card ${r.card}; ${fieldText}`;
    if (r.recorded === 'no') return `  #${r.issue} not recorded (${r.id}): ${r.note}`;
    return `  #${r.issue} posted /lfx-url ${r.url}, no bot record yet: ${r.note}`;
  }).join('\n');
}

// What `invite` would do for one program. Reads only. Mentors are invited only
// once LFX itself reports the program approved; the board is never consulted.
// resolveSpelling false skips the LF username lookup (sync only places cards).
async function assessInvite({ record, comments, ledger, allowLfid, lfx, env, resolveSpelling = true }) {
  const issue = record.issue_number;
  const known = knownProgramId({ record, comments, ledger, env });
  if (!known) return { issue, action: 'not-created' };
  if (known.foreign) return { issue, action: 'foreign-url', url: known.foreign, source: known.source };
  const { id } = known;
  const program = await lfx.getProgram(id);
  if (!program) return { issue, action: 'unknown-on-lfx', id };
  if (!isApproved(program.status)) return { issue, action: 'not-approved', id, status: program.status };
  const roster = await lfx.roster(id);
  const mentors = [];
  for (const m of record.mentors || []) {
    const typed = String(m.lfid || '').trim();
    const lfid = typed.toLowerCase();
    const email = String(m.email || '').trim().toLowerCase();
    const mentor = { name: m.name, email: m.email, lfid, state: mentorState({ lfid, email, id, roster, ledger, allowLfid }) };
    if (resolveSpelling && mentor.state === 'invite') Object.assign(mentor, await inviteSpelling({ lfx, id, typed, lfid, email }));
    mentors.push(mentor);
  }
  const assessment = { issue, action: 'invite', id, mentors };
  if (roster === null) assessment.rosterUnreadable = true;
  return assessment;
}

// One mentor's invite state. An invite whose intent line has no matching
// "invited" line is never retried: the invitation may have gone out, and a
// retry would email the mentor twice.
// allowLfid (lowercased) limits invites to those usernames; null allows all.
// The LF username to send in the invite, spelled as LFX stores it. The members
// endpoint matches it case-sensitively (lfx-mentorship#499: a wrong case is
// refused, or can create a second user and invite that), so until that is fixed
// the mentor is looked up first, as LFX Self Serve does, with the
// mentor-candidates search (which matches regardless of case). That search
// misses an account LFX has not stored locally when the case differs, so the
// export's email is searched next; either result counts only if it is the same
// username ignoring case. Returns { inviteLfid } or a { state } that keeps the
// mentor from being invited.
async function inviteSpelling({ lfx, id, typed, lfid, email }) {
  let spellings = await candidateSpellings({ lfx, id, query: typed, lfid });
  if (spellings && spellings.length === 0 && email) spellings = await candidateSpellings({ lfx, id, query: email, lfid });
  if (spellings === null) return { state: 'LF username lookup failed' };
  if (spellings.length === 0) return { state: 'not found on LFX' };
  if (spellings.length > 1) return { state: 'ambiguous LF username' };
  return { inviteLfid: spellings[0] };
}

// The distinct spellings of lfid that a mentor-candidates search finds, or null
// when the search could not be read.
async function candidateSpellings({ lfx, id, query, lfid }) {
  const found = await lfx.mentorCandidates(id, query);
  return found === null ? null : [...new Set(found.filter((c) => c.toLowerCase() === lfid))];
}

// A mentor's status on the LFX roster, as a mentor state. Only a mentor absent
// from the roster can be invited: inviting one whose invite is open, declined
// or withdrawn makes LFX send the invitation email again.
const ROSTER_STATES = {
  approved: 'member',
  invited: 'invited',
  declined: 'declined',
  withdrawn: 'withdrawn',
  requested: 'asked to join',
  pending: 'asked to join',
};

// A mentor's status on a readable roster, by LF username or by email (an
// email-only invitation); undefined when absent.
function rosterStatus(roster, lfid, email) {
  const key = [lfid, email && `email:${email}`].find((k) => k && Object.hasOwn(roster, k));
  return key ? roster[key] : undefined;
}

function mentorState({ lfid, email, id, roster, ledger, allowLfid }) {
  if (!lfid || !lfidRe.test(lfid)) return 'invalid lfid';
  // Without the roster, nobody can be shown not to be on the program already.
  if (roster === null) return 'roster unreadable';
  const status = rosterStatus(roster, lfid, email);
  if (status !== undefined) {
    return Object.hasOwn(ROSTER_STATES, status) ? ROSTER_STATES[status] : `unknown roster status: ${status}`;
  }
  const lines = (ledger || []).filter((r) => sameId(r.id, id) && r.lfid === lfid);
  // The roster is complete, so a recorded invite missing from it was lost on
  // LFX or reached another account: held for a person, never sent again.
  if (lines.some((r) => r.type === 'invited')) return 'invited, not on roster';
  // Each intent is settled by a rejection (no email went out); one left over
  // means an invite may have been sent.
  const intents = lines.filter((r) => r.type === 'invite-intent').length;
  const rejected = lines.filter((r) => r.type === 'invite-rejected').length;
  if (intents > rejected) return 'unclear';
  // Only now, for a mentor who still needs an invite, does the allow-list apply.
  if (allowLfid && !allowLfid.includes(lfid)) return 'not on --allow-lfid';
  return 'invite';
}

// Assess every selected program for `invite`. Reads only. A non-empty
// problems list means the run must not go ahead at all.
async function planInvite({ exportData, env, only, reader, ledger, allowLfid, lfx, issueState, issueApproved }) {
  requireIssueState(issueState);
  requireIssueApproved(issueApproved);
  requireReader(reader);
  const { programs, problems } = selectRun(exportData, env, only);
  if (problems.length) return { problems, assessments: [] };
  if (env.name !== 'prod' && !allowLfid) {
    return { problems: [`--env ${env.name} invites only listed LF usernames: pass --allow-lfid.`], assessments: [] };
  }
  const allow = allowLfid ? allowLfid.map((l) => String(l).trim().toLowerCase()) : null;
  const assessments = [];
  for (const record of programs) {
    if (await issueState(record.issue_number) === 'closed') {
      assessments.push({ issue: record.issue_number, action: 'closed' });
      continue;
    }
    if (!(await issueApproved(record.issue_number))) {
      assessments.push({ issue: record.issue_number, action: 'unapproved' });
      continue;
    }
    const comments = await reader.listComments({ number: record.issue_number });
    assessments.push(await assessInvite({ record, comments, ledger, allowLfid: allow, lfx, env }));
  }
  return { problems: wrongEnvironmentProblems(assessments, env), assessments };
}

// When LFX knows none of the programs this export records, the ids almost
// certainly belong to another environment: stop rather than act on any.
function wrongEnvironmentProblems(assessments, env) {
  const unknown = assessments.filter((a) => a.action === 'unknown-on-lfx');
  const found = assessments.filter((a) => a.action === 'invite' || a.action === 'not-approved');
  if (!unknown.length || found.length) return [];
  return [`LFX ${env.name} knows none of the recorded programs (${unknown.map((a) => `#${a.issue}`).join(', ')}). `
    + "This export's ids are probably from another environment; nothing was done."];
}

// The invite plan as text. Every mentor is listed with name, email and LF
// username so a wrong but well-formed username can be caught by eye.
function renderInvitePlan(plan, { env, apply }) {
  if (plan.problems.length) {
    return [`LFX invite (${env.name}) stopped before doing anything:`, ...plan.problems.map((p) => `  - ${p}`)].join('\n');
  }
  const lines = [`LFX invite (${env.name}), ${plan.assessments.length} programs:`];
  const count = { invites: 0, approved: 0, 'not-approved': 0, 'not-created': 0, 'unknown-on-lfx': 0, closed: 0, unapproved: 0, 'foreign-url': 0 };
  for (const a of plan.assessments) {
    if (a.action === 'invite') {
      count.approved += 1;
      lines.push(`  #${a.issue} approved    ${a.id}`);
      const width = Math.max(...a.mentors.map((m) => m.lfid.length));
      for (const m of a.mentors) {
        if (m.state === 'invite') count.invites += 1;
        let note = '';
        if (m.state === 'unclear') note = `  (an earlier run may have invited ${m.lfid}; check LFX, never retried here)`;
        if (m.state === 'invited, not on roster') note = `  (the ledger says ${m.lfid} was invited, but LFX does not list them; check LFX, never retried here)`;
        if (m.inviteLfid && m.inviteLfid !== m.lfid) note = `  (sent as ${m.inviteLfid})`;
        lines.push(`${DETAIL}${m.state.padEnd(9)} ${m.lfid.padEnd(width)}  ${m.name} <${m.email}>${note}`);
      }
      if (a.rosterUnreadable) lines.push(`${DETAIL}roster unreadable: LFX membership could not be checked`);
    } else {
      count[a.action] += 1;
      if (a.action === 'not-created') lines.push(`  #${a.issue} not created yet`);
      if (a.action === 'not-approved') lines.push(`  #${a.issue} not approved ${a.id} (LFX status: ${a.status})`);
      if (a.action === 'unknown-on-lfx') lines.push(`  #${a.issue} unknown on LFX ${a.id}`);
      if (a.action === 'closed') lines.push(`  #${a.issue} closed: the issue is closed; nobody is invited`);
      if (a.action === 'unapproved') lines.push(`  #${a.issue} not approved on GitHub: the issue is not CNCF Approved; nobody is invited`);
      if (a.action === 'foreign-url') lines.push(foreignUrlLine(a, env));
    }
  }
  lines.push(`${count.invites} to invite in ${count.approved} approved program${count.approved === 1 ? '' : 's'}; `
    + `${count['not-approved']} not approved yet, ${count['not-created']} not created, ${count['unknown-on-lfx']} unknown on LFX`
    + `${count.closed ? `, ${count.closed} closed` : ''}${count.unapproved ? `, ${count.unapproved} not approved on GitHub` : ''}`
    + `${count['foreign-url'] ? `, ${count['foreign-url']} foreign URL` : ''}.`);
  if (!apply) lines.push('Dry run: nothing was written. Re-run with --apply to invite.');
  return lines.join('\n');
}

const APPROVED = 'LFX Approved';
const MENTORS_ADDED = 'Mentors added';

// The mentorship API's own refusals (its respond.go mapError), all returned
// before it changes anything: 400 invalid input, 404 not found (for an invite,
// no such user), 409 a conflict (for an invite, already a mentor), 422 a
// database constraint. Any other failure (408, 429, 5xx, the network) leaves
// the outcome unknown.
const API_REFUSALS = new Set([400, 404, 409, 422]);

function isApiRefusal(e) {
  return e instanceof LfxHttpError && API_REFUSALS.has(e.status);
}

// Mentor states that let a program count as complete (the card moves on to
// Mentors added): on the program, or invited. Every other state holds the card
// at LFX Approved, including any added later and a mentor --allow-lfid left
// out: the allow-list only chooses whom to invite now.
const SETTLED = new Set(['member', 'invited']);

// invite --apply. For each approved program: the card to LFX Approved, then
// each mentor due an invite gets an intent line, the invite, and an "invited"
// line. A username LFX refuses is recorded as rejected and the run goes on;
// any other error stops the run with the intent line left, so the next run
// treats that mentor as unclear instead of emailing them twice. The card moves
// on to Mentors added once nothing is outstanding.
async function runInvite(plan, { lfx, ledger, gh, board, sleep, now, issueState, issueApproved }) {
  requireIssueState(issueState);
  requireIssueApproved(issueApproved);
  const outcomes = [];
  for (const a of plan.assessments) {
    if (a.action !== 'invite') continue;
    const { issue, id } = a;
    const skipped = await lapsedSincePlan({ issue, issueState, issueApproved });
    if (skipped) {
      outcomes.push({ issue, id, invites: [], complete: false, card: 'left alone', skipped });
      continue;
    }
    await updateCard({ issue, url: null, target: APPROVED, gh, board, sleep });
    const invites = [];
    for (const mentor of a.mentors.filter((x) => x.state === 'invite')) {
      const { lfid } = mentor;
      // The plan's roster can be minutes old, and inviting a mentor already on
      // it re-sends the email: read it again right before each invite.
      const live = await lfx.roster(id);
      if (live === null) {
        invites.push({ lfid, result: 'not invited: the LFX roster could not be read' });
        continue;
      }
      const onRoster = rosterStatus(live, lfid, String(mentor.email || '').trim().toLowerCase());
      if (onRoster !== undefined) {
        invites.push({ lfid, result: `not invited: already on the LFX roster (${onRoster})` });
        continue;
      }
      ledger.append({ type: 'invite-intent', issue, id, lfid, at: now() });
      try {
        await lfx.invite(id, mentor.inviteLfid);
      } catch (e) {
        if (!isApiRefusal(e)) return { stopped: { issue, lfid, error: e.message }, outcomes };
        ledger.append({ type: 'invite-rejected', issue, id, lfid, at: now() });
        invites.push({ lfid, result: `rejected: ${e.message}` });
        continue;
      }
      ledger.append({ type: 'invited', issue, id, lfid, at: now() });
      invites.push({ lfid, result: 'invited' });
    }
    const complete = invites.every((i) => i.result === 'invited') && a.mentors.every((x) => x.state === 'invite' || SETTLED.has(x.state));
    const card = complete
      ? (await updateCard({ issue, url: null, target: MENTORS_ADDED, gh, board, sleep })).card
      : `left at ${APPROVED}: not every mentor is invited`;
    outcomes.push({ issue, id, invites, complete, card });
  }
  return { stopped: null, outcomes };
}

// What an invite --apply run did, as text.
function renderInviteResult({ stopped, outcomes }) {
  const lines = [];
  for (const o of outcomes) {
    lines.push(`  #${o.issue} ${o.id}`);
    if (o.skipped) {
      lines.push(`${DETAIL}skipped: ${o.skipped}`);
      continue;
    }
    if (!o.invites.length) lines.push(`${DETAIL}nobody left to invite`);
    for (const i of o.invites) {
      lines.push(i.result === 'invited' ? `${DETAIL}invited ${i.lfid}` : `${DETAIL}${i.result} (${i.lfid})`);
    }
    lines.push(`${DETAIL}card ${o.card}`);
  }
  if (stopped) {
    lines.push(`Stopped at #${stopped.issue} while inviting ${stopped.lfid}: ${stopped.error}`);
    lines.push(`An invitation to ${stopped.lfid} may or may not have gone out. The next run lists ${stopped.lfid} as unclear `
      + 'and never retries it; check LFX. Nothing after it was attempted.');
  }
  return lines.join('\n');
}

// Mentor states that count as on the program for the Mentors added column.
const ON_PROGRAM = new Set(['member', 'invited']);

// Where `sync` would put one program's card, from live LFX state. Reads only.
// Builds on assessInvite with no allow-list, so every mentor counts, and no
// username lookups, since sync invites nobody.
async function assessSync({ record, comments, ledger, lfx, env }) {
  const a = await assessInvite({ record, comments, ledger, allowLfid: null, lfx, env, resolveSpelling: false });
  const recordedUrl = parseRecordedLfxUrl(comments || []);
  if (a.action === 'not-created' || a.action === 'foreign-url') return a;
  let target = null;
  if (a.action === 'not-approved') target = POSTED;
  if (a.action === 'invite') target = a.mentors.every((x) => ON_PROGRAM.has(x.state)) ? MENTORS_ADDED : APPROVED;
  return { ...a, recordedUrl, target };
}

// Assess every selected program for `sync`. Reads only.
async function planSync({ exportData, env, only, reader, ledger, lfx, issueState }) {
  requireIssueState(issueState);
  requireReader(reader);
  const { programs, problems } = selectRun(exportData, env, only);
  if (problems.length) return { problems, assessments: [] };
  const assessments = [];
  for (const record of programs) {
    // A withdrawn proposal: no /lfx-url (the workflow refuses it), no card move.
    if (await issueState(record.issue_number) === 'closed') {
      assessments.push({ issue: record.issue_number, action: 'closed' });
      continue;
    }
    const comments = await reader.listComments({ number: record.issue_number });
    assessments.push(await assessSync({ record, comments, ledger, lfx, env }));
  }
  return { problems: wrongEnvironmentProblems(assessments, env), assessments };
}

// sync --apply: the GitHub side only, nothing on LFX. For each program LFX
// knows: record its URL if the issue lacks it (recordProgram, which also
// brings the card to Posted to LFX), then move the card on to its target. The
// card is left alone when the issue records a different URL or the bot has not
// confirmed the record; where nothing can be recorded yet (no site URL), it
// still follows LFX.
async function runSync(plan, { env, gh, board, sleep, waitTries, waitMs, idleTries, idleMs }) {
  const results = [];
  for (const a of plan.assessments) {
    if (!a.target) continue;
    const { issue, id } = a;
    const skipped = await lapsedSincePlan({ issue, issueState: (number) => gh.issueState({ number }), issueApproved: null });
    if (skipped) {
      results.push({ issue, id, skipped });
      continue;
    }
    const rec = await recordProgram({ issue, id, env, gh, board, sleep, waitTries, waitMs, idleTries, idleMs });
    // Only an environment that can't record yet (no site URL) lets the card
    // follow LFX without a record; a conflict, even one found only now, never does.
    const confirmed = rec.reason === 'no-site' || (!rec.reason && (rec.recorded === 'posted' || rec.recorded === 'already'));
    const card = confirmed
      ? (await updateCard({ issue, url: null, target: a.target, gh, board, sleep })).card
      : rec.card || "left alone: the issue's LFX URL is not confirmed";
    results.push({ issue, id, record: rec, card });
    if (STOPS_BATCH.has(rec.reason)) break;
  }
  return results;
}

// The sync plan as a status table.
function renderSyncPlan(plan, { env, apply }) {
  if (plan.problems.length) {
    return [`LFX sync (${env.name}) stopped before doing anything:`, ...plan.problems.map((p) => `  - ${p}`)].join('\n');
  }
  const lines = [`LFX sync (${env.name}), ${plan.assessments.length} programs:`];
  for (const a of plan.assessments) {
    if (a.action === 'not-created') { lines.push(`  #${a.issue} not created yet`); continue; }
    if (a.action === 'closed') { lines.push(`  #${a.issue} closed: the issue is closed; skipped`); continue; }
    if (a.action === 'foreign-url') { lines.push(foreignUrlLine(a, env)); continue; }
    if (a.action === 'unknown-on-lfx') { lines.push(`  #${a.issue} unknown on LFX ${a.id}`); continue; }
    const lfx = a.action === 'invite'
      ? `LFX approved, mentors ${a.mentors.filter((x) => ON_PROGRAM.has(x.state)).length}/${a.mentors.length} on the program`
      : `LFX ${a.status}`;
    lines.push(`  #${a.issue} ${a.id}  ${lfx}; URL ${a.recordedUrl ? 'recorded' : 'not recorded'}; card -> ${a.target}`);
  }
  if (!apply) lines.push('Dry run: nothing was written. Re-run with --apply to update GitHub.');
  return lines.join('\n');
}

// What a sync --apply run did, as text.
function renderSyncResult(results) {
  return results.map((r) => (r.skipped
    ? `  #${r.issue} skipped: ${r.skipped}`
    : `${renderRecordResult([r.record])}\n${DETAIL}card ${r.card}`)).join('\n');
}

// LFX's own confirmation of whose token this is (GET /me), on top of the local
// claims check in lib/lfx-auth.js. Any doubt is a problem: nothing should be
// read or written as the wrong account.
async function accountProblems({ lfx, as, env }) {
  let me;
  try {
    me = await lfx.me();
  } catch (e) {
    return [`LFX ${env.name} could not confirm the account (${e.message}). Nothing was done.`];
  }
  const lfid = pickMeLfid(me);
  if (!lfid) {
    return [`LFX ${env.name} gave an unrecognized answer to GET /me (see lib/lfx-routes.js); the account could not be confirmed. Nothing was done.`];
  }
  if (lfid !== String(as || '').trim().toLowerCase()) {
    return [`LFX ${env.name} says this token belongs to "${lfid}", not "${as}" (--as). Nothing was done.`];
  }
  return [];
}

module.exports = {
  exportRepoProblems, uploadLedgerPath, uploadLockPath, knownProgramId, assessCreate, planCreate, renderCreatePlan,
  runCreate, renderCreateResult, recordProgram, githubWriteProblems, runRecord, renderRecordResult,
  assessInvite, planInvite, renderInvitePlan, runInvite, renderInviteResult,
  assessSync, planSync, runSync, renderSyncPlan, renderSyncResult, accountProblems,
};
