'use strict';

// Run a command-line tool for the local bins: an argv array (never a shell
// string, so titles and comment bodies can't be shell-interpreted), resolving
// its stdout. A failure carries the command and its stderr. Moved unchanged
// from the ghExec the bins each had; execFile is injectable for tests.

const childProcess = require('node:child_process');

function runCommand(file, args, { execFile = childProcess.execFile } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${file} ${args.join(' ')}\n${stderr || err.message}`));
      else resolve(stdout);
    });
  });
}

module.exports = { runCommand };
