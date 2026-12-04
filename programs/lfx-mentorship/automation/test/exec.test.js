'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runCommand } = require('../lib/exec');

// Characterization of the ghExec the bins used (moved here unchanged): a fake
// execFile records the call and answers with (err, stdout, stderr).
function fakeExecFile(answer) {
  const calls = [];
  const execFile = (file, args, options, cb) => {
    calls.push({ file, args, options });
    cb(...answer);
  };
  return { execFile, calls };
}

test('runCommand: spawns the program with an argv array (no shell) and resolves its stdout', async () => {
  const { execFile, calls } = fakeExecFile([null, 'out\n', '']);
  assert.equal(await runCommand('gh', ['api', 'user'], { execFile }), 'out\n');
  assert.deepEqual(calls, [{ file: 'gh', args: ['api', 'user'], options: { maxBuffer: 16 * 1024 * 1024 } }]);
});

test('runCommand: a failure carries the command and its stderr, else the error message', async () => {
  const withStderr = fakeExecFile([new Error('exit 1'), '', 'HTTP 404: Not Found']);
  await assert.rejects(runCommand('gh', ['api', 'x'], withStderr), { message: 'gh api x\nHTTP 404: Not Found' });
  const without = fakeExecFile([new Error('spawn gh ENOENT'), '', '']);
  await assert.rejects(runCommand('gh', ['api', 'x'], without), { message: 'gh api x\nspawn gh ENOENT' });
});
