'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const routes = require('../lib/lfx-routes');

test('getEnvironment: dev is bound to the dev fork, the dev IdP and the dev API', () => {
  const dev = routes.getEnvironment('dev');
  assert.equal(dev.repo, 'nate-double-u/cncf-mentoring');
  assert.equal(dev.lfxEnvironment, 'development');
  assert.deepEqual(dev.storeArgs, ['--insecure-storage']);
  assert.equal(dev.issuer, 'https://linuxfoundation-dev.auth0.com/');
  assert.equal(dev.audience, 'https://lfx-api.dev.v2.cluster.linuxfound.info/');
  assert.equal(dev.apiBase, 'https://lfx-api.dev.v2.cluster.linuxfound.info');
});

test('getEnvironment: prod is bound to cncf/mentoring, the prod IdP and the prod API', () => {
  const prod = routes.getEnvironment('prod');
  assert.equal(prod.repo, 'cncf/mentoring');
  assert.equal(prod.lfxEnvironment, 'production');
  assert.deepEqual(prod.storeArgs, []);
  assert.equal(prod.issuer, 'https://sso.linuxfoundation.org/');
  assert.equal(prod.audience, 'https://lfx-api.v2.cluster.lfx.dev/');
  assert.equal(prod.apiBase, 'https://lfx-api.v2.cluster.lfx.dev');
});

test('getEnvironment: an unknown name is rejected with the accepted names', () => {
  assert.throws(() => routes.getEnvironment('production'), /Unknown --env "production" \(want one of: dev, prod\)/);
  assert.throws(() => routes.getEnvironment(undefined), /Unknown --env/);
});

// LOCKED: regression for prod safety (production writes stay off until deliberately enabled, 2026-12-04).
test('ENVIRONMENTS: production writes are disabled; dev writes are enabled', () => {
  assert.equal(routes.getEnvironment('prod').writesEnabled, false);
  assert.equal(routes.getEnvironment('dev').writesEnabled, true);
});

const ID = '005db8db-7efe-4433-9605-91d14174c72c';

test('paths: project lookup by slug uses the query service with an encoded filter', () => {
  assert.equal(routes.paths.projectBySlug('k8s'), '/query/resources?v=1&type=project&filters_all=slug%3Ak8s&page_size=10');
});

test('paths: name availability encodes the program name', () => {
  assert.equal(
    routes.paths.nameAvailability('CNCF - Foo: A & B (2027 Term 1)'),
    '/mentorship/v1/programs/name-availability?name=CNCF%20-%20Foo%3A%20A%20%26%20B%20(2027%20Term%201)',
  );
});

test('paths: mentorship program routes', () => {
  assert.equal(routes.paths.me(), '/mentorship/v1/me');
  assert.equal(routes.paths.createProgram(), '/mentorship/v1/programs');
  assert.equal(routes.paths.program(ID), `/mentorship/v1/programs/${ID}`);
  assert.equal(routes.paths.logoUpload(ID), `/mentorship/v1/programs/${ID}/logo-upload`);
  assert.equal(routes.paths.members(ID), `/mentorship/v1/programs/${ID}/members`);
  assert.equal(routes.paths.memberManagement(ID), `/mentorship/v1/programs/${ID}/member-management?limit=50`);
});

test('paths: a program route refuses anything that is not a program id', () => {
  for (const bad of ['', 'abc', `${ID}/../x`, `../${ID}`, undefined]) {
    assert.throws(() => routes.paths.program(bad), /Not an LFX program id/, String(bad));
  }
});

test('inviteBody: invites an LF username as a mentor', () => {
  assert.deepEqual(routes.inviteBody('jdoe'), { lfid: 'jdoe', member_type: 'mentor' });
});

// Query service shape observed on LFX dev (2026-12-04): resources[].id is
// "project:<uid>"; the LFX platform dev's example reads resources[].data.uid.
test('pickProjectUids: prefers data.uid', () => {
  assert.deepEqual(routes.pickProjectUids({ resources: [{ id: 'project:other', data: { uid: 'u-1', slug: 'x' } }] }), ['u-1']);
});

test('pickProjectUids: falls back to the uid inside "project:<uid>"', () => {
  assert.deepEqual(routes.pickProjectUids({ resources: [{ id: 'project:d9431bb9-b0a8-47ff-a3bc-30a2a989572c', data: { slug: 'cncf' } }] }),
    ['d9431bb9-b0a8-47ff-a3bc-30a2a989572c']);
});

test('pickProjectUids: returns every match, and [] for none or an unexpected shape', () => {
  assert.deepEqual(routes.pickProjectUids({ resources: [{ data: { uid: 'a' } }, { data: { uid: 'b' } }] }), ['a', 'b']);
  assert.deepEqual(routes.pickProjectUids({ resources: [] }), []);
  assert.deepEqual(routes.pickProjectUids(null), []);
  assert.deepEqual(routes.pickProjectUids({ resources: [{ id: 'committee:x' }] }), []);
});

// Response shapes confirmed by the mentorship API source and its maintainer.
test('pickNameAvailable: reads a boolean "available", else null', () => {
  assert.equal(routes.pickNameAvailable({ available: true }), true);
  assert.equal(routes.pickNameAvailable({ available: false }), false);
  assert.equal(routes.pickNameAvailable({ available: 'yes' }), null);
  assert.equal(routes.pickNameAvailable({}), null);
  assert.equal(routes.pickNameAvailable(null), null);
});

test('pickProgramId: reads "id" only when it is a program id', () => {
  assert.equal(routes.pickProgramId({ id: ID, status: 'pending' }), ID);
  assert.equal(routes.pickProgramId({ id: 'not-an-id' }), null);
  assert.equal(routes.pickProgramId({}), null);
});

// LFX program statuses are pending, published, rejected, archived and hidden;
// an approved program is "published" (there is no "approved"). Confirmed in the
// mentorship API source and by its maintainer's review of PR 260.
// LOCKED: regression for invite never running (it waited for an "approved" status LFX does not have; PR 260 review, 2026-12-05).
test('pickProgramStatus / isApproved: status is lowercased; only "published" counts as approved', () => {
  assert.equal(routes.pickProgramStatus({ status: 'Pending' }), 'pending');
  assert.equal(routes.pickProgramStatus({}), null);
  assert.equal(routes.isApproved('published'), true);
  for (const status of ['approved', 'pending', 'rejected', 'archived', 'hidden', null]) {
    assert.equal(routes.isApproved(status), false, String(status));
  }
});

// The program-writer roster (GET .../member-management): { data, meta }, a row
// per mentor in every status, with the LF username as `username`. The public
// /members list has approved mentors only and no LF username, so it is not used.
test('pickRoster: LF username (lowercased) to status, for every mentor', () => {
  const resp = { data: [
    { username: 'JDoe', status: 'invited' },
    { username: 'sam', status: 'Approved' },
  ], meta: { total: 2 } };
  assert.deepEqual(routes.pickRoster(resp), { jdoe: 'invited', sam: 'approved' });
});

test('pickRoster: null for an unrecognized shape or a partial roster (more rows than one page)', () => {
  assert.equal(routes.pickRoster({}), null);
  assert.equal(routes.pickRoster(null), null);
  assert.equal(routes.pickRoster({ data: [{ username: 'a', status: 'approved' }], meta: { total: 51 } }), null);
  assert.equal(routes.pickRoster({ data: [{ username: 'a' }], meta: { total: 1 } }), null);
});

const { isProgramUrl, programUrlPrefixes } = require('../lib/lfx-url');

test('programUrl: a prod program URL is one /lfx-url accepts', () => {
  const url = routes.programUrl(routes.getEnvironment('prod'), ID);
  assert.equal(url, `https://mentorship.linuxfoundation.org/programs/${ID}`);
  assert.ok(isProgramUrl(programUrlPrefixes('cncf/mentoring'), url));
});

test('programUrl: every environment with a site URL builds URLs its own repository accepts', () => {
  for (const name of ['dev', 'prod']) {
    const env = routes.getEnvironment(name);
    if (!env.siteBase) continue;
    assert.ok(isProgramUrl(programUrlPrefixes(env.repo), routes.programUrl(env, ID)), name);
  }
});

test('programUrl: a dev program URL is on the LFX dev site', () => {
  const url = routes.programUrl(routes.getEnvironment('dev'), ID);
  assert.equal(url, `https://mentorship.dev.lfx.dev/programs/${ID}`);
  assert.equal(routes.programIdFromUrl(url), ID);
});

test('programUrl: refuses while the environment has no site URL configured', () => {
  assert.throws(() => routes.programUrl({ name: 'dev', siteBase: null }, ID), /LFX dev site URL is not configured/);
});

test('programUrl: refuses a non-id', () => {
  assert.throws(() => routes.programUrl(routes.getEnvironment('prod'), 'x'), /Not an LFX program id/);
});

test('programIdFromUrl: the id is the UUID at the end of a program URL', () => {
  assert.equal(routes.programIdFromUrl(`https://mentorship.linuxfoundation.org/programs/${ID}`), ID);
  assert.equal(routes.programIdFromUrl(`https://mentorship.lfx.linuxfoundation.org/project/${ID}`), ID);
  assert.equal(routes.programIdFromUrl(''), null);
  assert.equal(routes.programIdFromUrl(`https://x/${ID}/extra`), null);
  assert.equal(routes.programIdFromUrl(`https://x/a${ID}`), null);
});

// A program id is a UUID in any hex case; the uploader keeps them lowercase so
// ledger and record comparisons can't miss on case.
test('program ids are lowercased wherever they enter: a recorded URL or a create response', () => {
  const upper = ID.toUpperCase();
  assert.equal(routes.programIdFromUrl(`https://mentorship.linuxfoundation.org/programs/${upper}`), ID);
  assert.equal(routes.pickProgramId({ id: upper, status: 'pending' }), ID);
});

// GET /mentorship/v1/me, observed on LFX dev: { id, email, lfid, given_name, ... }.
test('pickMeLfid: the caller\'s LF username, lowercased; null for an unrecognized shape', () => {
  assert.equal(routes.pickMeLfid({ id: 'u-1', lfid: 'NDoubleUDevAccount', email: 'x@example.org' }), 'ndoubleudevaccount');
  assert.equal(routes.pickMeLfid({ lfid: '' }), null);
  assert.equal(routes.pickMeLfid({ username: 'x' }), null);
  assert.equal(routes.pickMeLfid(null), null);
});

// GET .../mentor-candidates?search=<q> (program writer, published program):
// { data: [{ lfid, name, avatar_url }] }, up to 10, the LF username spelled as
// LFX stores it. Used to send an invite with the exact spelling (the members
// endpoint matches LF usernames case-sensitively: lfx-mentorship#499).
test('mentor candidates: the search path and the LF usernames it returns', () => {
  assert.equal(routes.paths.mentorCandidates(ID, 'Jane Doe'), `/mentorship/v1/programs/${ID}/mentor-candidates?search=Jane%20Doe`);
  assert.deepEqual(routes.pickCandidateLfids({ data: [{ lfid: 'JaneDoe', name: 'Jane' }, { lfid: '' }, { name: 'x' }, { lfid: 'jdoe2' }] }), ['JaneDoe', 'jdoe2']);
  assert.equal(routes.pickCandidateLfids({}), null);
  assert.equal(routes.pickCandidateLfids(null), null);
});

// A roster can only be trusted as complete when LFX says how many rows there
// are and that is how many came back: otherwise a mentor on an unseen page
// looks absent and could be emailed again.
test('pickRoster: null unless meta.total is present and equals the rows returned', () => {
  const rows = [{ username: 'a', status: 'approved' }];
  assert.equal(routes.pickRoster({ data: rows }), null);
  assert.equal(routes.pickRoster({ data: rows, meta: {} }), null);
  assert.equal(routes.pickRoster({ data: rows, meta: { total: '1' } }), null);
  assert.equal(routes.pickRoster({ data: rows, meta: { total: 0 } }), null);
  assert.deepEqual(routes.pickRoster({ data: rows, meta: { total: 1 } }), { a: 'approved' });
  assert.deepEqual(routes.pickRoster({ data: [], meta: { total: 0 } }), {});
});

// Email-only invitations (no LF account yet) have no username on the roster.
// Every row's email is kept too, as an "email:" key, so such a mentor is found
// by the email in the export and not invited again under a username.
test('pickRoster: rows are also keyed by email, including email-only invitations', () => {
  const resp = { data: [
    { username: 'JDoe', email: 'Jane@Example.org', status: 'approved' },
    { username: null, email: 'pending@example.org', status: 'invited', pending_account: true },
  ], meta: { total: 2 } };
  assert.deepEqual(routes.pickRoster(resp), {
    jdoe: 'approved', 'email:jane@example.org': 'approved', 'email:pending@example.org': 'invited',
  });
});

// A row that names nobody could be any mentor: the roster can't then show that
// a mentor is absent, so it is unreadable (and that program gets no invites).
test('pickRoster: a row with neither username nor email makes the roster unreadable', () => {
  assert.equal(routes.pickRoster({ data: [{ status: 'invited' }], meta: { total: 1 } }), null);
  assert.equal(routes.pickRoster({ data: [{ username: 'a', status: 'approved' }, null], meta: { total: 2 } }), null);
});
