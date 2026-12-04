'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseUploadArgs } = require('../lib/lfx-upload-args');

const BASE = ['create', 'x/lfx-export.json', '--env', 'dev', '--as', 'ndoubleudevaccount'];

test('parseUploadArgs: a dry run by default, with GitHub on', () => {
  assert.deepEqual(parseUploadArgs(BASE), {
    command: 'create', exportPath: 'x/lfx-export.json', env: 'dev', as: 'ndoubleudevaccount',
    apply: false, only: null, allowLfid: null, github: true,
  });
});

test('parseUploadArgs: --apply, --only, --allow-lfid and --no-github', () => {
  const opts = parseUploadArgs(['invite', 'x.json', '--env', 'dev', '--as', 'u', '--apply', '--only', '12, 13', '--allow-lfid', 'nate-double-u', '--no-github']);
  assert.deepEqual(opts, {
    command: 'invite', exportPath: 'x.json', env: 'dev', as: 'u',
    apply: true, only: [12, 13], allowLfid: ['nate-double-u'], github: false,
  });
});

test('parseUploadArgs: --help', () => {
  assert.deepEqual(parseUploadArgs(['--help']), { help: true });
});

test('parseUploadArgs: every malformed command line is refused with a reason', () => {
  const cases = [
    [[], /Missing the command \(create, invite or sync\)/],
    [['publish', 'x.json', '--env', 'dev', '--as', 'u'], /Unknown command "publish"/],
    [['create', '--env', 'dev', '--as', 'u'], /Missing the path to lfx-export\.json/],
    [['create', 'x.json', '--as', 'u'], /--env is required \(dev or prod\)/],
    [['create', 'x.json', '--env', 'staging', '--as', 'u'], /Unknown --env "staging"/],
    [['create', 'x.json', '--env', 'dev'], /--as <LF username> is required/],
    [[...BASE, '--only', '12,abc'], /--only takes issue numbers/],
    [[...BASE, '--only'], /--only needs a value/],
    [[...BASE, '--allow-lfid', 'a'], /--allow-lfid only applies to invite/],
    [[...BASE, '--force'], /Unknown option: --force/],
    [[...BASE, 'extra'], /Unexpected argument: extra/],
    [['sync', 'x.json', '--env', 'dev', '--as', 'u', '--no-github'], /sync only updates GitHub; --no-github leaves it nothing to do/],
  ];
  for (const [argv, message] of cases) assert.throws(() => parseUploadArgs(argv), message, argv.join(' '));
});

// LOCKED: regression for prod safety (--apply on prod would still write to cncf/mentoring and the prod board, 2026-12-04).
test('parseUploadArgs: --apply is refused for an environment whose writes are disabled (prod), GitHub included', () => {
  assert.throws(() => parseUploadArgs(['sync', 'x.json', '--env', 'prod', '--as', 'u', '--apply']),
    /--env prod --apply is disabled: writes to prod are off in lib\/lfx-routes\.js \(LFX and GitHub alike\)/);
  // Prod dry runs are still allowed.
  assert.equal(parseUploadArgs(['sync', 'x.json', '--env', 'prod', '--as', 'u']).apply, false);
});
