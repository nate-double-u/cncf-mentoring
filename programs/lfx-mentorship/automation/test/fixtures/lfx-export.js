'use strict';

// Shared test fixtures: an lfx-export.json program record and a term config.
// Loaded by test/lfx-program.test.js and test/lfx-upload.test.js; it holds no
// tests of its own.

// One lfx-export.json program record (made-up people and links).
function record(overrides = {}) {
  return {
    issue_number: 12,
    issue_url: 'https://github.com/nate-double-u/cncf-mentoring/issues/12',
    cncf_project: 'OpenWorkflow',
    cncf_project_slug: 'openworkflow',
    cncf_project_maturity: 'sandbox',
    term: '2027 Term 1 (Mar-May)',
    program_name_full: 'CNCF - OpenWorkflow: Test Program (2027 Term 1)',
    program_name_short: 'Test Program',
    description: '## Description\n\nBuild the thing.',
    technologies: 'Go, Kubernetes',
    skills: 'Go, testing',
    mentors: [{ name: 'Ada Example', github_handle: 'ada', email: 'ada@example.org', lfid: 'ada', role: 'Lead' }],
    upstream_issue_url: 'https://github.com/example/openworkflow/issues/7',
    lfx_url: null,
    prerequisites: {
      resume: false,
      cover_letter: false,
      school_enrollment: false,
      participation_permission: false,
      coding_challenge: false,
      coding_challenge_url: null,
      custom: null,
      standard_courses: [],
    },
    ...overrides,
  };
}

// A validated term config (lib/config.js), cut to the entries the mapping reads.
const TERM_CONFIG = {
  term: { year: 2027, number: 1 },
  schedule: [
    { key: 'proposals_open', label: 'Project Proposals Open', start: '2027-01-06', end: '2027-01-27' },
    { key: 'applications_open', label: 'Mentee Applications Open', start: '2027-02-03', end: '2027-02-16' },
    { key: 'term_start', label: 'Mentorship Program Begins', start: '2027-03-08' },
    { key: 'term_end', label: 'Last Day of Term', start: '2027-05-28' },
  ],
};

module.exports = { record, TERM_CONFIG };
