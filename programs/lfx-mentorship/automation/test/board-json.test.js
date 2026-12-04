'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getEnvironment } = require('../lib/lfx-routes');

// ── Guard: board.json is keyed by GITHUB_REPOSITORY and read inline by the
// workflows, which skip board sync with only a warning when their repo is
// missing. Tie it to the repositories the LFX environments are bound to, so a
// repo rename that leaves board.json behind fails here instead.
const board = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'board.json'), 'utf8'));

test('real board.json: every LFX environment\'s repository has a board with that role', () => {
  for (const name of ['dev', 'prod']) {
    const { repo } = getEnvironment(name);
    const entry = board.environments[repo];
    assert.ok(entry, `board.json has no entry for ${repo}`);
    assert.match(entry.projectId, /^PVT_/, repo);
    assert.equal(entry._role, name, repo);
  }
});
