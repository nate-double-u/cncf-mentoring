'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { lookupProject, findProject } = require('../lib/projects');

// Fixture modeled on real programs/lfx-mentorship/automation/projects.yml
// entries: a .project adopter, a non-adopter, a paren-in-name project directly
// followed by a name it must not bleed into, and a mixed-case org.
const YAML = `# Auto-generated from cncf/landscape — DO NOT EDIT MANUALLY.
- name: Aeraki Mesh
  slug: aerakimesh
  maturity: sandbox
  repo_url: https://github.com/aeraki-mesh/aeraki
  has_dot_project: true
- name: Agones
  slug: agones
  maturity: sandbox
  repo_url: https://github.com/agones-dev/agones
- name: Open Policy Agent (OPA)
  slug: openpolicyagent
  maturity: graduated
  repo_url: https://github.com/open-policy-agent/opa
- name: Open Policy Containers
  slug: openpolicycontainers
  maturity: sandbox
  repo_url: https://github.com/open-policy-containers/opcr
- name: WasmEdge Runtime
  slug: wasmedge-runtime
  maturity: sandbox
  repo_url: https://github.com/WasmEdge/WasmEdge
`;

test('lookupProject: returns slug, org, maturity, hasDotProject for a .project adopter', () => {
  assert.deepEqual(lookupProject(YAML, 'Aeraki Mesh'), {
    slug: 'aerakimesh', org: 'aeraki-mesh', maturity: 'sandbox', hasDotProject: true,
  });
});

test('lookupProject: extracts maturity (raw) for the named project', () => {
  assert.equal(lookupProject(YAML, 'Open Policy Agent (OPA)').maturity, 'graduated');
  assert.equal(lookupProject(YAML, 'Agones').maturity, 'sandbox');
});

test('lookupProject: hasDotProject is false when the field is absent', () => {
  const info = lookupProject(YAML, 'Agones');
  assert.equal(info.hasDotProject, false);
  assert.equal(info.org, 'agones-dev');
  assert.equal(info.slug, 'agones');
});

test('lookupProject: preserves a mixed-case org verbatim (no lowercasing)', () => {
  // approvals uses org raw for the .project URL; it must not be lowercased here.
  assert.equal(lookupProject(YAML, 'WasmEdge Runtime').org, 'WasmEdge');
});

test('lookupProject: escapes regex-special characters in the name', () => {
  const info = lookupProject(YAML, 'Open Policy Agent (OPA)');
  assert.equal(info.slug, 'openpolicyagent');
  assert.equal(info.org, 'open-policy-agent');
});

test('lookupProject: a name does not bleed into the following entry', () => {
  // "Open Policy Agent (OPA)" is immediately followed by "Open Policy
  // Containers"; the block must stop at the next entry.
  assert.equal(lookupProject(YAML, 'Open Policy Agent (OPA)').slug, 'openpolicyagent');
});

test('lookupProject: a name that is only a prefix of an entry does not match', () => {
  assert.equal(lookupProject(YAML, 'Open Policy'), null);
});

test('lookupProject: an org-only repo_url (no repo path) yields an empty org', () => {
  // Preserves the prior approvals behavior; real example: CoHDI.
  const orgOnly = `- name: CoHDI
  slug: cohdi
  repo_url: https://github.com/CoHDI
`;
  const info = lookupProject(orgOnly, 'CoHDI');
  assert.equal(info.slug, 'cohdi');
  assert.equal(info.org, '');
});

test('lookupProject: returns null for an unknown project', () => {
  assert.equal(lookupProject(YAML, 'Nonexistent Project'), null);
});

test('lookupProject: returns null for an empty or missing name', () => {
  assert.equal(lookupProject(YAML, ''), null);
  assert.equal(lookupProject(YAML, undefined), null);
});

// The uploader's view: the whole entry, homepage and logo included.
const FULL_YAML = `# Auto-generated from cncf/landscape — DO NOT EDIT MANUALLY.
- name: Open Policy Agent (OPA)
  slug: openpolicyagent
  maturity: graduated
  homepage: https://www.openpolicyagent.org/
  logo: https://raw.githubusercontent.com/cncf/landscape/master/hosted_logos/opa.svg
  repo_url: https://github.com/open-policy-agent/opa
  has_dot_project: true
- name: Open Policy Containers
  slug: openpolicycontainers
  maturity: sandbox
  homepage: https://openpolicycontainers.com
  repo_url: https://github.com/open-policy-containers/opcr
`;

test('findProject: returns the whole projects.yml entry for the exact name', () => {
  assert.deepEqual(findProject(FULL_YAML, 'Open Policy Agent (OPA)'), {
    name: 'Open Policy Agent (OPA)',
    slug: 'openpolicyagent',
    maturity: 'graduated',
    homepage: 'https://www.openpolicyagent.org/',
    logo: 'https://raw.githubusercontent.com/cncf/landscape/master/hosted_logos/opa.svg',
    repo_url: 'https://github.com/open-policy-agent/opa',
    has_dot_project: true,
  });
});

// LOCKED: regression for lfx-export.yml loading lib/projects.js without installing js-yaml (2026-12-04).
test('lookupProject: works where js-yaml is not installed (the export workflow)', () => {
  const { execFileSync } = require('node:child_process');
  const script = `
    const Module = require('node:module');
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function (request, ...rest) {
      if (request === 'js-yaml') throw Object.assign(new Error("Cannot find module 'js-yaml'"), { code: 'MODULE_NOT_FOUND' });
      return resolve.call(this, request, ...rest);
    };
    const { lookupProject } = require(${JSON.stringify(require.resolve('../lib/projects'))});
    process.stdout.write(lookupProject('- name: A\\n  slug: a\\n', 'A').slug);
  `;
  assert.equal(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }), 'a');
});

test('findProject: null for a prefix, an unknown name, or an empty name', () => {
  assert.equal(findProject(FULL_YAML, 'Open Policy'), null);
  assert.equal(findProject(FULL_YAML, 'Nonexistent Project'), null);
  assert.equal(findProject(FULL_YAML, ''), null);
  assert.equal(findProject(FULL_YAML, undefined), null);
});

test('findProject: a projects.yml that is not a list is an error', () => {
  assert.throws(() => findProject('name: A\n', 'A'), /projects\.yml is not a list of projects/);
});
