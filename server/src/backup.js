'use strict';

// Automatic snapshots of the database, taken while the app runs.
//
// Each snapshot is made with SQLite's `VACUUM INTO`, which writes a
// consistent copy even while the app is in use. With this cipher library the
// copy is encrypted with the same key as the live database (checked before
// a snapshot is kept: a copy that isn't encrypted, won't open with the key,
// or fails SQLite's integrity check is deleted, never kept).
//
// Snapshots live in <DATA_DIR>/backups, so they are inside the same Docker
// volume and survive rebuilds. They protect against mistakes and bad
// upgrades, not a dead SD card — copy that folder off the machine for that.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3-multiple-ciphers');

const KEEP = { startup: 5, daily: 14 };
const DAILY_MS = 24 * 60 * 60 * 1000;
const CHECK_EVERY_MS = 60 * 60 * 1000; // look once an hour whether a daily one is due
const NAME_RE = /^intray-(\d{8}-\d{6}-\d{3})-(startup|daily)\.db$/;

function backupDir(dataDir) {
  return path.join(dataDir, 'backups');
}

function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-` +
    `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}-` +
    String(date.getMilliseconds()).padStart(3, '0')
  );
}

// Newest first.
function listBackups(dataDir) {
  let names;
  try {
    names = fs.readdirSync(backupDir(dataDir));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const m = NAME_RE.exec(name);
      if (!m) return null;
      const stat = fs.statSync(path.join(backupDir(dataDir), name));
      return { name, stamp: m[1], kind: m[2], takenAt: stat.mtimeMs, bytes: stat.size };
    })
    .filter(Boolean)
    // The time stamp in the name sorts correctly as text.
    .sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0));
}

// Throws unless `file` is an encrypted SQLite database that opens with
// `key` and passes an integrity check.
function verifySnapshot(file, key) {
  const fd = fs.openSync(file, 'r');
  const header = Buffer.alloc(16);
  fs.readSync(fd, header, 0, 16, 0);
  fs.closeSync(fd);
  if (header.subarray(0, 15).toString() === 'SQLite format 3') {
    throw new Error('snapshot is not encrypted');
  }
  const check = new Database(file, { readonly: true });
  try {
    check.pragma(`cipher='sqlcipher'`);
    check.pragma(`key="x'${key}'"`);
    const result = check.pragma('integrity_check', { simple: true });
    if (result !== 'ok') throw new Error(`integrity check failed: ${result}`);
  } finally {
    check.close();
  }
}

// Takes one snapshot. Returns its file name, or throws (leaving nothing
// half-written behind).
function takeSnapshot(db, { dataDir, encryptionKey, kind }) {
  const dir = backupDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const name = `intray-${stamp()}-${kind}.db`;
  const finalPath = path.join(dir, name);
  const partialPath = finalPath + '.partial';
  try {
    fs.rmSync(partialPath, { force: true });
    db.prepare('VACUUM INTO ?').run(partialPath);
    verifySnapshot(partialPath, encryptionKey);
    fs.renameSync(partialPath, finalPath);
  } catch (err) {
    fs.rmSync(partialPath, { force: true });
    throw err;
  }
  prune(dataDir, kind);
  return name;
}

function prune(dataDir, kind) {
  const ofKind = listBackups(dataDir).filter((b) => b.kind === kind);
  for (const old of ofKind.slice(KEEP[kind])) {
    fs.rmSync(path.join(backupDir(dataDir), old.name), { force: true });
  }
}

// Never let a failed backup stop the app — log it loudly instead.
function trySnapshot(db, opts) {
  try {
    const name = takeSnapshot(db, opts);
    console.log(`[intray] backup saved: ${name}`);
    return name;
  } catch (err) {
    console.error(`[intray] BACKUP FAILED (${opts.kind}): ${err.message}`);
    return null;
  }
}

function dailyIsDue(dataDir, now = Date.now()) {
  const lastDaily = listBackups(dataDir).find((b) => b.kind === 'daily');
  return !lastDaily || now - lastDaily.takenAt >= DAILY_MS;
}

// Takes a daily snapshot now if one is due, then checks hourly. Returns a
// function that stops the timer.
function startDailyBackups(db, opts) {
  const tick = () => {
    if (dailyIsDue(opts.dataDir)) trySnapshot(db, { ...opts, kind: 'daily' });
  };
  tick();
  const timer = setInterval(tick, CHECK_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = {
  KEEP,
  backupDir,
  listBackups,
  verifySnapshot,
  takeSnapshot,
  trySnapshot,
  dailyIsDue,
  startDailyBackups,
};
