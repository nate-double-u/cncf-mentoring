'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { acquireRunLock } = require('../lib/run-lock');

function tempLockPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-lock-'));
  return { dir, file: path.join(dir, '.runs', 'lfx-upload-dev-2026-t3.lock') };
}

// Two --apply runs at once could each read a roster or an issue before the
// other wrote to it, then both write. Only one may hold the lock.
// LOCKED: regression for overlapping --apply runs (two runs could both invite from the same stale roster; PR 260 review, 2026-12-10).
test('acquireRunLock: a second run is refused while the first holds the lock; released, it can be taken again', () => {
  const { dir, file } = tempLockPath();
  try {
    const first = acquireRunLock({ path: file, pid: 111, now: () => '2026-12-10T12:00:00Z' });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { pid: 111, at: '2026-12-10T12:00:00Z' });
    assert.throws(() => acquireRunLock({ path: file, pid: 222 }), {
      message: `Another lfx-upload --apply run holds ${file} (pid 111, since 2026-12-10T12:00:00Z). If no run is going, delete that file and run again.`,
    });
    first.release();
    assert.equal(fs.existsSync(file), false);
    first.release(); // a second release is harmless
    acquireRunLock({ path: file, pid: 333 }).release();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('acquireRunLock: a lock file that cannot be read still refuses the run', () => {
  const { dir, file } = tempLockPath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'garbage');
    assert.throws(() => acquireRunLock({ path: file }), {
      message: `Another lfx-upload --apply run holds ${file}. If no run is going, delete that file and run again.`,
    });
    assert.equal(fs.readFileSync(file, 'utf8'), 'garbage');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
