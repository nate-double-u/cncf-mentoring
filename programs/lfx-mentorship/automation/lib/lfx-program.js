'use strict';

// Maps one lfx-export.json program record to the LFX create-program payload.
// Pure apart from the Markdown conversion: the caller looks up the LFX project
// id, the project website (projects.yml), the term config (terms/<year>-t<N>.yml)
// and the prerequisite wording, and passes them in.
//
// Anything that would make LFX hold a wrong or incomplete program is a
// "problem". A program with any problem gets no payload, so nothing half-built
// can be posted; every problem is listed so they can all be fixed in one pass.

const { termIdentity } = require('./term');
const { isValidISODate } = require('./dates');
const { markdownToHtml } = require('./markdown-html');
const { LFX_TITLE_MAX } = require('./title');
const { validateCustomPrerequisite, validateCodingChallenge } = require('./validate');
const { TOGGLE_KEYS } = require('./prerequisites');

function scheduleEntry(termConfig, key) {
  return termConfig.schedule.find((e) => e.key === key) || {};
}

// Each LFX term date and the schedule entry (and its field) it is read from.
const TERM_DATES = [
  ['startDate', 'term_start', 'start'],
  ['endDate', 'term_end', 'start'],
  ['applicationStartDate', 'applications_open', 'start'],
  ['applicationEndDate', 'applications_open', 'end'],
];

function termBlock(termConfig, problems) {
  const term = { name: termIdentity(termConfig.term).dropdownLabel };
  for (const [field, key, which] of TERM_DATES) {
    const date = scheduleEntry(termConfig, key)[which];
    if (!date) problems.push(`The term config has no ${which} date for "${key}".`);
    else if (!isValidISODate(date)) problems.push(`The term config's ${which} date for "${key}" (${date}) is not a valid YYYY-MM-DD date.`);
    term[field] = date;
  }
  return term;
}

function mergeSkills(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const raw of String(list || '').split(',')) {
      const skill = raw.trim();
      const key = skill.toLowerCase();
      if (!skill || seen.has(key)) continue;
      seen.add(key);
      out.push(skill);
    }
  }
  return out;
}

// GitHub's own top-level routes, which are never a repository owner (an org's
// project board, a personal issue list, settings, ...).
const RESERVED_GITHUB_ROUTES = new Set([
  'about', 'apps', 'codespaces', 'collections', 'enterprise', 'explore', 'features', 'issues',
  'login', 'marketplace', 'new', 'notifications', 'organizations', 'orgs', 'pricing', 'pulls',
  'search', 'settings', 'sponsors', 'topics', 'users',
]);

// https://github.com/<owner>/<repo> from any link inside that repository, or null.
function githubRepoRoot(link) {
  let url;
  try {
    url = new URL(String(link || ''));
  } catch {
    return null;
  }
  if (!/^(www\.)?github\.com$/i.test(url.hostname)) return null;
  const [owner, repo] = url.pathname.split('/').filter(Boolean);
  if (!owner || !repo || RESERVED_GITHUB_ROUTES.has(owner.toLowerCase())) return null;
  return `https://github.com/${owner}/${repo}`;
}

const CUSTOM_PREREQ_PROBLEMS = {
  'name-missing': () => 'The custom prerequisite has no name.',
  'name-too-long': (e) => `The custom prerequisite name is ${e.length} characters; LFX allows ${e.max}.`,
  'description-missing': () => 'The custom prerequisite has no description.',
  'description-too-long': (e) => `The custom prerequisite description is ${e.length} characters; LFX allows ${e.max}.`,
};

function customPrerequisite(custom, problems) {
  const name = String(custom.name || '').trim();
  const description = String(custom.description || '').trim();
  for (const e of validateCustomPrerequisite({ checked: true, name, description }).errors) {
    problems.push(CUSTOM_PREREQ_PROBLEMS[e.code](e));
  }
  return { name, description, required: true, requireFile: custom.file_upload };
}

const CODING_CHALLENGE_PROBLEMS = {
  'url-missing': () => 'The coding challenge has no URL.',
  'url-invalid': (e) => `The coding challenge URL "${e.value}" is not a valid URL.`,
};

function togglePrerequisite(key, chosen, toggleCopy, problems) {
  const copy = (toggleCopy || {})[key];
  if (!copy) {
    problems.push(`No LFX wording for the "${key}" prerequisite yet (lib/prerequisites.js).`);
    return null;
  }
  let { description } = copy;
  if (key === 'coding_challenge') {
    const url = String(chosen.coding_challenge_url || '').trim();
    for (const e of validateCodingChallenge({ checked: true, url }).errors) {
      problems.push(CODING_CHALLENGE_PROBLEMS[e.code](e));
    }
    // The LFX website joins them this way, and parses that line back on edit.
    description = `${description}\n\nChallenge: ${url}`;
  }
  // The proposal form tells mentors every checked toggle is required.
  return { name: copy.name, description, required: true, requireFile: copy.requireFile };
}

// A standing course every program carries (today only LFC102, lib/prerequisites.js).
function coursePrerequisite(course, lfc102Required, problems) {
  if (typeof lfc102Required !== 'boolean') {
    problems.push(`Whether "${course.name}" is required on LFX is not decided yet (lib/prerequisites.js).`);
  }
  return { name: course.name, description: course.description, required: lfc102Required, requireFile: course.file_upload };
}

// Toggles first (form order), then the custom prerequisite, then standing courses.
function prerequisites(chosen, { lfc102Required, toggleCopy }, problems) {
  const toggles = TOGGLE_KEYS.filter((key) => chosen[key] === true)
    .map((key) => togglePrerequisite(key, chosen, toggleCopy, problems));
  const custom = chosen.custom ? [customPrerequisite(chosen.custom, problems)] : [];
  const courses = (chosen.standard_courses || []).map((course) => coursePrerequisite(course, lfc102Required, problems));
  return [...toggles, ...custom, ...courses];
}

// LFX matches a prerequisite to its applicants' tasks by name, so names must be
// unique ignoring case (and surrounding spaces); a repeat makes the create fail.
function duplicateNameProblems(tasks) {
  const firstSeen = new Map();
  const repeated = new Set();
  for (const t of tasks) {
    const key = String(t.name).trim().toLowerCase();
    if (firstSeen.has(key)) repeated.add(key);
    else firstSeen.set(key, String(t.name).trim());
  }
  return [...repeated].map((key) => `Two prerequisites are named "${firstSeen.get(key)}" (LFX needs each name to be unique, ignoring case).`);
}

// → { payload, problems }; payload is null whenever problems is not empty.
//   toggleCopy: { <toggle key>: { name, description, requireFile } }; a missing
//     entry is a problem for any program that checks that toggle.
//   lfc102Required: boolean, or null while undecided (a problem when the
//     program carries the course).
async function buildProgram({ record, termConfig, projectId, websiteUrl, toggleCopy, lfc102Required }) {
  const problems = [];
  const term = termBlock(termConfig, problems);
  if (record.term !== term.name) {
    problems.push(`Term "${record.term}" does not match the term config ("${term.name}").`);
  }
  if (!projectId) problems.push(`No LFX project for slug "${record.cncf_project_slug}".`);
  if (!websiteUrl) problems.push(`No website for ${record.cncf_project} in projects.yml.`);
  const name = String(record.program_name_full || '').trim();
  if (!name) {
    problems.push('The program has no name.');
  } else if (name.length > LFX_TITLE_MAX) {
    problems.push(`The program name is ${name.length} characters; LFX allows ${LFX_TITLE_MAX}.`);
  }
  const repositoryUrl = githubRepoRoot(record.upstream_issue_url);
  if (!repositoryUrl) {
    problems.push(`No repository URL: the upstream issue link "${record.upstream_issue_url ?? ''}" is not on a GitHub repository.`);
  }
  const skills = mergeSkills(record.technologies, record.skills);
  if (!skills.length) problems.push('The program lists no skills or technologies (LFX needs at least one).');
  // Every prerequisite is due on the last day of the application phase.
  const tasks = prerequisites(record.prerequisites || {}, { lfc102Required, toggleCopy }, problems)
    .filter(Boolean)
    .map((p) => ({ ...p, dueDate: term.applicationEndDate }));
  problems.push(...duplicateNameProblems(tasks));
  // Converted on its own so an unclosed fence in the proposal can't swallow it.
  const upstreamLink = await markdownToHtml(`Upstream issue: <${record.upstream_issue_url}>`);
  const payload = {
    projectId,
    name,
    description: (await markdownToHtml(record.description)) + upstreamLink,
    repositoryUrl,
    websiteUrl,
    skills,
    terms: [term],
    prerequisites: tasks,
    termsAccepted: true,
  };
  return { payload: problems.length ? null : payload, problems };
}

module.exports = { buildProgram };
