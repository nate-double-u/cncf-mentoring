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
const { parseRecordedLfxUrl } = require('./lfx-url');
const { programIdFromUrl } = require('./lfx-routes');
const { buildProgram } = require('./lfx-program');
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

// The id of a program that was already created, from the first source that
// has one: the bot's /lfx-url record on the issue (only github-actions[bot]
// comments count), the export's lfx_url, then this run's ledger. null when
// none does. comments is null when GitHub is not consulted.
function knownProgramId({ record, comments, ledger }) {
  const fromIssue = programIdFromUrl(parseRecordedLfxUrl(comments || []));
  if (fromIssue) return { id: fromIssue, source: 'issue' };
  const fromExport = programIdFromUrl(record.lfx_url);
  if (fromExport) return { id: fromExport, source: 'export' };
  const created = (ledger || []).filter((r) => r.type === 'created' && r.issue === record.issue_number);
  if (created.length) return { id: created[created.length - 1].id, source: 'ledger' };
  return null;
}

async function assessCreate({ record, termConfig, projectsYaml, toggleCopy, lfc102Required, artwork, comments, ledger, lfx }) {
  const issue = record.issue_number;
  const known = knownProgramId({ record, comments, ledger });
  if (known) return { issue, action: 'exists', id: known.id, source: known.source, problems: [] };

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
    const ours = (ledger || []).some((r) => r.type === 'create-intent' && r.issue === issue);
    const problem = ours
      ? `An earlier run sent the create for this program but recorded no id; LFX now has a program named "${name}". `
        + `Find it on LFX and record it with /lfx-url on #${issue}, then re-run.`
      : `A program named "${name}" already exists on LFX, id unknown here. `
        + `If it is this proposal's, record it with /lfx-url on #${issue} and re-run.`;
    return { issue, action: 'name-taken', payload: null, problems: [problem] };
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

// Assess every selected program for `create`. Reads only. A non-empty
// problems list means the run must not go ahead at all.
async function planCreate({ exportData, env, only, gh, ...deps }) {
  const foreign = exportRepoProblems(exportData, env);
  if (foreign.length) return { problems: foreign, assessments: [] };
  const { programs, problems } = selectPrograms(exportData, only);
  if (problems.length) return { problems, assessments: [] };
  const assessments = [];
  for (const record of programs) {
    const comments = gh ? await gh.listComments({ number: record.issue_number }) : null;
    assessments.push(await assessCreate({ ...deps, record, comments }));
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
  const count = { create: 0, exists: 0, blocked: 0, 'name-taken': 0, logo: 0 };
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
    } else if (a.action === 'exists') {
      lines.push(`${head} ${a.id} (from ${SOURCES[a.source]})`);
    } else {
      lines.push(head.trimEnd());
      for (const p of a.problems) lines.push(`${DETAIL}- ${p}`);
    }
  }
  lines.push(`${count.create} to create, ${count.exists} already created, ${count.blocked} blocked, `
    + `${count['name-taken']} name taken; ${count.logo} needs a logo.`);
  if (!apply) lines.push('Dry run: nothing was written. Re-run with --apply to create.');
  return lines.join('\n');
}

module.exports = {
  exportRepoProblems, uploadLedgerPath, knownProgramId, assessCreate, planCreate, renderCreatePlan,
};
