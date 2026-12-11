'use strict';

// Keeps the data folder private to the account that owns it.
//
// Everything in it is either encrypted (the database, its backups) or a
// secret (.session-secret, which signs login cookies), but there's no reason
// for other accounts on the server to be able to list, read or replace any
// of it. At start-up this makes the folder owner-only (700) and the files
// the app keeps there owner-only (600), and the process umask makes
// anything created later private too.
//
// Only the app's own files are touched (never .gitkeep or anything else
// someone put there). The server runs as root in Docker, so this never
// locks the app out of its own data. On Windows (plain-Node dev) chmod has
// no real effect, so it's skipped.

const fs = require('fs');
const path = require('path');

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const FILES = ['intray.db', 'intray.db-wal', 'intray.db-shm', '.session-secret'];

function tighten(target, mode, changed) {
  let st;
  try {
    st = fs.statSync(target);
  } catch {
    return; // doesn't exist (yet)
  }
  if ((st.mode & 0o777) === mode) return;
  fs.chmodSync(target, mode);
  changed.push(`${path.basename(target)} ${(st.mode & 0o777).toString(8)} -> ${mode.toString(8)}`);
}

// Returns the list of changes made (empty if everything was already private).
// Never throws: a failure is logged as a warning and start-up carries on.
function makeDataDirPrivate(dataDir, { log = console } = {}) {
  if (process.platform === 'win32') return [];
  const changed = [];
  try {
    tighten(dataDir, DIR_MODE, changed);
    for (const f of FILES) tighten(path.join(dataDir, f), FILE_MODE, changed);
    const backups = path.join(dataDir, 'backups');
    tighten(backups, DIR_MODE, changed);
    let names = [];
    try {
      names = fs.readdirSync(backups);
    } catch {
      /* no backups folder yet */
    }
    for (const n of names) if (n.endsWith('.db')) tighten(path.join(backups, n), FILE_MODE, changed);
  } catch (err) {
    log.warn(`[intray] couldn't make the data folder private (${err.message}); carrying on.`);
  }
  if (changed.length) log.log(`[intray] made the data folder private: ${changed.join(', ')}`);
  return changed;
}

module.exports = { makeDataDirPrivate, DIR_MODE, FILE_MODE };
