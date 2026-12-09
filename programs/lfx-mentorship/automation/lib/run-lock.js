'use strict';

// One lfx-upload --apply run at a time per environment and term. Two at once
// could each read a roster or an issue before the other wrote to it, then both
// write (a second invitation email, a second /lfx-url). The lock is a file
// created exclusively and removed when the run ends; a run killed outright
// leaves it behind, and the refusal says how to clear it.

const nodeFs = require('node:fs');
const path = require('node:path');

// → { release() }, or throws when another run holds the lock.
function acquireRunLock({ path: filePath, fs = nodeFs, pid = process.pid, now = () => new Date().toISOString() }) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    fs.writeFileSync(filePath, `${JSON.stringify({ pid, at: now() })}\n`, { flag: 'wx' });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let holder = '';
    try {
      const held = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      holder = ` (pid ${held.pid}, since ${held.at})`;
    } catch { /* unreadable: the file still holds the lock */ }
    throw new Error(`Another lfx-upload --apply run holds ${filePath}${holder}. If no run is going, delete that file and run again.`);
  }
  let held = true;
  return {
    release() {
      if (!held) return;
      held = false;
      fs.rmSync(filePath, { force: true });
    },
  };
}

module.exports = { acquireRunLock };
