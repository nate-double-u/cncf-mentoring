'use strict';

// Command-line parsing for bin/lfx-upload.js, kept here so it is tested.
//
//   lfx-upload <create|invite|sync> <lfx-export.json> --env dev|prod --as <LF username>
//              [--apply] [--only 12,13] [--allow-lfid a,b] [--no-github]
//
// Dry run unless --apply. --as names the LF account the token must belong to,
// on every run (reads use the token too). --apply is refused outright for an
// environment whose writes are off (prod, for now): that switch covers the
// GitHub side as well, so a prod run can't post /lfx-url or move prod cards.

const { getEnvironment } = require('./lfx-routes');

const COMMANDS = ['create', 'invite', 'sync'];

function list(value, flag) {
  if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value.`);
  return value.split(',').map((x) => x.trim()).filter(Boolean);
}

function parseUploadArgs(argv) {
  if (argv.includes('-h') || argv.includes('--help')) return { help: true };
  const opts = { command: null, exportPath: null, env: null, as: null, apply: false, only: null, allowLfid: null, github: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--no-github') opts.github = false;
    else if (a === '--env') opts.env = list(argv[++i], '--env')[0];
    else if (a === '--as') opts.as = list(argv[++i], '--as')[0];
    else if (a === '--allow-lfid') opts.allowLfid = list(argv[++i], '--allow-lfid');
    else if (a === '--only') {
      const values = list(argv[++i], '--only');
      if (!values.every((v) => /^\d+$/.test(v))) throw new Error('--only takes issue numbers, comma-separated (e.g. --only 12,13).');
      opts.only = values.map(Number);
    } else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else if (!opts.command) opts.command = a;
    else if (!opts.exportPath) opts.exportPath = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  if (!opts.command) throw new Error('Missing the command (create, invite or sync).');
  if (!COMMANDS.includes(opts.command)) throw new Error(`Unknown command "${opts.command}" (want create, invite or sync).`);
  if (!opts.exportPath) throw new Error('Missing the path to lfx-export.json.');
  if (!opts.env) throw new Error('--env is required (dev or prod).');
  const env = getEnvironment(opts.env);
  if (!opts.as) throw new Error('--as <LF username> is required: the LFX token must belong to that account.');
  if (opts.command === 'sync' && !opts.github) throw new Error('sync only updates GitHub; --no-github leaves it nothing to do.');
  if (opts.allowLfid && opts.command !== 'invite') throw new Error('--allow-lfid only applies to invite.');
  if (opts.apply && !env.writesEnabled) {
    throw new Error(`--env ${env.name} --apply is disabled: writes to ${env.name} are off in lib/lfx-routes.js (LFX and GitHub alike).`);
  }
  return opts;
}

module.exports = { parseUploadArgs };
