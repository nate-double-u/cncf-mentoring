'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildProgram } = require('../lib/lfx-program');
const { record, TERM_CONFIG } = require('./fixtures/lfx-export');

function inputs(overrides = {}) {
  return {
    record: record(),
    termConfig: TERM_CONFIG,
    projectId: 'b5a1c3d2-0000-4000-8000-000000000001',
    websiteUrl: 'https://openworkflow.example.org',
    toggleCopy: {},
    lfc102Required: true,
    ...overrides,
  };
}

test('buildProgram: name, project, website and terms acceptance come straight across', async () => {
  const { payload, problems } = await buildProgram(inputs());
  assert.deepEqual(problems, []);
  assert.equal(payload.name, 'CNCF - OpenWorkflow: Test Program (2027 Term 1)');
  assert.equal(payload.projectId, 'b5a1c3d2-0000-4000-8000-000000000001');
  assert.equal(payload.websiteUrl, 'https://openworkflow.example.org');
  assert.equal(payload.termsAccepted, true);
});

test('buildProgram: the term block comes from the per-term config', async () => {
  const { payload } = await buildProgram(inputs());
  assert.deepEqual(payload.terms, [{
    name: '2027 Term 1 (Mar-May)',
    startDate: '2027-03-08',
    endDate: '2027-05-28',
    applicationStartDate: '2027-02-03',
    applicationEndDate: '2027-02-16',
  }]);
});

test('buildProgram: a record from another term is a problem, and a program with problems has no payload', async () => {
  const { payload, problems } = await buildProgram(inputs({ record: record({ term: '2026 Term 3 (Sep-Nov)' }) }));
  assert.equal(payload, null);
  assert.deepEqual(problems, ['Term "2026 Term 3 (Sep-Nov)" does not match the term config ("2027 Term 1 (Mar-May)").']);
});

test('buildProgram: each term date missing from the config is a problem', async () => {
  const termConfig = {
    term: { year: 2027, number: 1 },
    schedule: [
      { key: 'proposals_open', label: 'Project Proposals Open', start: '2027-01-06' },
      { key: 'applications_open', label: 'Mentee Applications Open', start: '2027-02-03' },
      { key: 'term_end', label: 'Last Day of Term' },
    ],
  };
  const { payload, problems } = await buildProgram(inputs({ termConfig }));
  assert.equal(payload, null);
  assert.deepEqual(problems, [
    'The term config has no start date for "term_start".',
    'The term config has no start date for "term_end".',
    'The term config has no end date for "applications_open".',
  ]);
});

test('buildProgram: skills merge technologies then skills, de-duplicated ignoring case', async () => {
  const r = record({ technologies: 'Go, Kubernetes,, OpenTelemetry / OTLP ', skills: ' go,testing, KUBERNETES' });
  const { payload } = await buildProgram(inputs({ record: r }));
  assert.deepEqual(payload.skills, ['Go', 'Kubernetes', 'OpenTelemetry / OTLP', 'testing']);
});

test('buildProgram: repositoryUrl is the root of the upstream issue repository', async () => {
  const cases = [
    ['https://github.com/example/openworkflow/issues/7', 'https://github.com/example/openworkflow'],
    ['https://github.com/kubernetes/kubernetes/issues?q=is%3Aissue%20label%3Aarea%2Fapi', 'https://github.com/kubernetes/kubernetes'],
    ['https://www.github.com/Example/Repo/pull/3#x', 'https://github.com/Example/Repo'],
  ];
  for (const [upstream, repo] of cases) {
    const { payload } = await buildProgram(inputs({ record: record({ upstream_issue_url: upstream }) }));
    assert.equal(payload.repositoryUrl, repo, upstream);
  }
});

test('buildProgram: an upstream link that is not a GitHub repository is a problem', async () => {
  for (const upstream of ['https://gitlab.com/group/repo/-/issues/1', 'https://github.com/example', '', null, 'not a url']) {
    const { payload, problems } = await buildProgram(inputs({ record: record({ upstream_issue_url: upstream }) }));
    assert.equal(payload, null, String(upstream));
    assert.deepEqual(problems, [`No repository URL: the upstream issue link "${upstream ?? ''}" is not on a GitHub repository.`]);
  }
});

test('buildProgram: the description is HTML ending with a link to the upstream issue', async () => {
  const { payload } = await buildProgram(inputs());
  assert.equal(payload.description,
    '<h2>Description</h2>\n<p>Build the thing.</p>\n'
    + '<p>Upstream issue: <a href="https://github.com/example/openworkflow/issues/7">https://github.com/example/openworkflow/issues/7</a></p>\n');
});

test('buildProgram: the upstream link survives an unclosed code fence in the description', async () => {
  const { payload } = await buildProgram(inputs({ record: record({ description: 'Intro\n\n```\nno closing fence' }) }));
  assert.ok(payload.description.endsWith('<p>Upstream issue: <a href="https://github.com/example/openworkflow/issues/7">https://github.com/example/openworkflow/issues/7</a></p>\n'), payload.description);
});

test('buildProgram: a missing name, or one over the LFX limit, is a problem', async () => {
  const exact = await buildProgram(inputs({ record: record({ program_name_full: 'x'.repeat(100) }) }));
  assert.deepEqual(exact.problems, []);
  const long = await buildProgram(inputs({ record: record({ program_name_full: 'x'.repeat(101) }) }));
  assert.deepEqual(long.problems, ['The program name is 101 characters; LFX allows 100.']);
  const blank = await buildProgram(inputs({ record: record({ program_name_full: '  ' }) }));
  assert.deepEqual(blank.problems, ['The program has no name.']);
});

test('buildProgram: a missing LFX project id or website is a problem', async () => {
  const { payload, problems } = await buildProgram(inputs({ projectId: null, websiteUrl: '' }));
  assert.equal(payload, null);
  assert.deepEqual(problems, [
    'No LFX project for slug "openworkflow".',
    'No website for OpenWorkflow in projects.yml.',
  ]);
});

const { INCLUSIVE_COMMUNITY } = require('../lib/prerequisites');

function withPrerequisites(prerequisites) {
  return record({ prerequisites: { ...record().prerequisites, ...prerequisites } });
}

test('buildProgram: no prerequisites chosen gives an empty list', async () => {
  const { payload } = await buildProgram(inputs());
  assert.deepEqual(payload.prerequisites, []);
});

test('buildProgram: a standard course maps across, required as decided for LFC102', async () => {
  for (const lfc102Required of [true, false]) {
    const r = withPrerequisites({ standard_courses: [{ ...INCLUSIVE_COMMUNITY }] });
    const { payload } = await buildProgram(inputs({ record: r, lfc102Required }));
    assert.deepEqual(payload.prerequisites, [{
      name: 'Inclusive Community',
      description: INCLUSIVE_COMMUNITY.description,
      required: lfc102Required,
      requireFile: true,
      dueDate: '2027-02-16',
    }]);
  }
});

test('buildProgram: an undecided LFC102 "required" flag is a problem only when the course is there', async () => {
  const r = withPrerequisites({ standard_courses: [{ ...INCLUSIVE_COMMUNITY }] });
  const { payload, problems } = await buildProgram(inputs({ record: r, lfc102Required: null }));
  assert.equal(payload, null);
  assert.deepEqual(problems, ['Whether "Inclusive Community" is required on LFX is not decided yet (lib/prerequisites.js).']);
  assert.deepEqual((await buildProgram(inputs({ lfc102Required: null }))).problems, []);
});

test('buildProgram: the custom prerequisite maps across as required', async () => {
  const r = withPrerequisites({ custom: { name: 'Project Proposal', description: 'Send a plan.', file_upload: false } });
  const { payload } = await buildProgram(inputs({ record: r }));
  assert.deepEqual(payload.prerequisites, [{ name: 'Project Proposal', description: 'Send a plan.', required: true, requireFile: false, dueDate: '2027-02-16' }]);
});

test('buildProgram: a custom prerequisite outside the LFX limits is a problem', async () => {
  const r = withPrerequisites({ custom: { name: 'x'.repeat(21), description: 'y'.repeat(501), file_upload: true } });
  assert.deepEqual((await buildProgram(inputs({ record: r }))).problems, [
    'The custom prerequisite name is 21 characters; LFX allows 20.',
    'The custom prerequisite description is 501 characters; LFX allows 500.',
  ]);
  const blank = withPrerequisites({ custom: { name: ' ', description: '', file_upload: true } });
  assert.deepEqual((await buildProgram(inputs({ record: blank }))).problems, [
    'The custom prerequisite has no name.',
    'The custom prerequisite has no description.',
  ]);
});

// Stand-in wording for the standard toggles (the real copy is read off LFX dev).
const TOGGLE_COPY = {
  resume: { name: 'Resume', description: 'Upload your resume.', requireFile: true },
  cover_letter: { name: 'Cover Letter', description: 'Upload a cover letter.', requireFile: true },
  school_enrollment: { name: 'School Enrollment', description: 'Show enrollment.', requireFile: true },
  participation_permission: { name: 'Permission', description: 'Show permission.', requireFile: true },
  coding_challenge: { name: 'Coding Challenge', description: 'Complete the challenge.', requireFile: false },
};

test('buildProgram: checked toggles come first, in form order, required, from their wording', async () => {
  const r = withPrerequisites({
    coding_challenge: true,
    coding_challenge_url: 'https://example.org/challenge',
    resume: true,
    custom: { name: 'Portfolio', description: 'Show work.', file_upload: true },
    standard_courses: [{ ...INCLUSIVE_COMMUNITY }],
  });
  const { payload, problems } = await buildProgram(inputs({ record: r, toggleCopy: TOGGLE_COPY }));
  assert.deepEqual(problems, []);
  assert.deepEqual(payload.prerequisites.map((p) => [p.name, p.required, p.requireFile]), [
    ['Resume', true, true],
    ['Coding Challenge', true, false],
    ['Portfolio', true, true],
    ['Inclusive Community', true, true],
  ]);
  assert.equal(payload.prerequisites[0].description, 'Upload your resume.');
  // The LFX website's own format (lfx-self-serve mentorship.utils.ts), which it
  // also parses back when the program is edited there.
  assert.equal(payload.prerequisites[1].description, 'Complete the challenge.\n\nChallenge: https://example.org/challenge');
});

test('buildProgram: a checked toggle without LFX wording yet is a problem', async () => {
  const r = withPrerequisites({ resume: true, cover_letter: true });
  const { payload, problems } = await buildProgram(inputs({ record: r, toggleCopy: { resume: null } }));
  assert.equal(payload, null);
  assert.deepEqual(problems, [
    'No LFX wording for the "resume" prerequisite yet (lib/prerequisites.js).',
    'No LFX wording for the "cover_letter" prerequisite yet (lib/prerequisites.js).',
  ]);
});

test('buildProgram: a coding challenge without a valid URL is a problem', async () => {
  for (const [url, problem] of [
    [null, 'The coding challenge has no URL.'],
    ['not a url', 'The coding challenge URL "not a url" is not a valid URL.'],
  ]) {
    const r = withPrerequisites({ coding_challenge: true, coding_challenge_url: url });
    const { problems } = await buildProgram(inputs({ record: r, toggleCopy: TOGGLE_COPY }));
    assert.deepEqual(problems, [problem], String(url));
  }
});

// Every prerequisite is due on the last day of the application phase: the term
// config's applications_open end date (Nate, 2026-12-05). LFX takes it per task
// as dueDate, YYYY-MM-DD.
test('buildProgram: every prerequisite is due on the last day of applications', async () => {
  const r = withPrerequisites({
    resume: true,
    coding_challenge: true,
    coding_challenge_url: 'https://example.org/challenge',
    custom: { name: 'Portfolio', description: 'Show work.', file_upload: true },
    standard_courses: [{ ...INCLUSIVE_COMMUNITY }],
  });
  const { payload, problems } = await buildProgram(inputs({ record: r, toggleCopy: TOGGLE_COPY }));
  assert.deepEqual(problems, []);
  assert.deepEqual(payload.prerequisites.map((p) => [p.name, p.dueDate]), [
    ['Resume', '2027-02-16'],
    ['Coding Challenge', '2027-02-16'],
    ['Portfolio', '2027-02-16'],
    ['Inclusive Community', '2027-02-16'],
  ]);
});

test('buildProgram: an application end date that is not a real date is a problem', async () => {
  const termConfig = { ...TERM_CONFIG, schedule: TERM_CONFIG.schedule.map((e) => (e.key === 'applications_open' ? { ...e, end: '2027-02-30' } : e)) };
  const { payload, problems } = await buildProgram(inputs({ termConfig }));
  assert.equal(payload, null);
  assert.deepEqual(problems, ['The term config\'s end date for "applications_open" (2027-02-30) is not a valid YYYY-MM-DD date.']);
});

// LFX refuses a create whose prerequisites repeat a name (ignoring case), or
// that has no skills. Caught here, that skips one program instead of stopping
// the run at LFX's 400.
test('buildProgram: two prerequisites with the same name (ignoring case) are a problem', async () => {
  const r = withPrerequisites({ resume: true, custom: { name: ' resume ', description: 'A second resume.', file_upload: true } });
  const { payload, problems } = await buildProgram(inputs({ record: r, toggleCopy: TOGGLE_COPY }));
  assert.equal(payload, null);
  assert.deepEqual(problems, ['Two prerequisites are named "Resume" (LFX needs each name to be unique, ignoring case).']);
});

test('buildProgram: a program with no skills is a problem', async () => {
  const { payload, problems } = await buildProgram(inputs({ record: record({ technologies: ' , ', skills: '' }) }));
  assert.equal(payload, null);
  assert.deepEqual(problems, ['The program lists no skills or technologies (LFX needs at least one).']);
});

// GitHub's own top-level routes are not repository owners: an upstream link to
// an org project board or a personal issue list has no repository to name.
test('buildProgram: an upstream link on a reserved GitHub route has no repository URL', async () => {
  for (const upstream of [
    'https://github.com/orgs/kubernetes/projects/5',
    'https://github.com/issues/assigned',
    'https://github.com/pulls/review-requested',
    'https://github.com/users/someone/projects/1',
    'https://github.com/settings/profile',
    'https://github.com/marketplace/actions',
  ]) {
    const { problems } = await buildProgram(inputs({ record: record({ upstream_issue_url: upstream }) }));
    assert.deepEqual(problems, [`No repository URL: the upstream issue link "${upstream}" is not on a GitHub repository.`], upstream);
  }
  const ok = await buildProgram(inputs({ record: record({ upstream_issue_url: 'https://github.com/kubernetes/kubernetes/issues?q=label%3Aarea%2Fapi' }) }));
  assert.equal(ok.payload.repositoryUrl, 'https://github.com/kubernetes/kubernetes');
});
