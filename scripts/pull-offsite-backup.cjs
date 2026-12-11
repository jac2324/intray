'use strict';

// Copies the Pi's newest automatic backup to a folder on this PC (a Proton
// Drive folder, so it also ends up off-site). Run daily by Task Scheduler:
//
//   node scripts/pull-offsite-backup.cjs --ssh jac2324@100.82.232.102 \
//        --key C:\Users\<you>\.ssh\intray_offsite --dest "<folder>"
//
// The key can only run scripts/offsite-send.sh on the Pi (see that file),
// which sends the newest snapshot as a one-file tar archive. This checks it
// (expected name, plausible size, encrypted rather than plain SQLite) and
// saves it under its own name, never overwriting anything. It also checks
// the snapshot is recent, which catches the Pi's backups having stopped.
//
// Exit codes: 0 ok (or already had it), 1 failed. On failure a Windows
// message box says what went wrong (skip it with --no-popup), and every run
// adds a line to intray-pull-log.txt in the destination folder.
//
// The snapshot is only usable with the DB_ENCRYPTION_KEY from the Pi's .env,
// which is deliberately not copied here: keep it in a password manager.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const NAME_RE = /^intray-\d{8}-\d{6}-\d{3}-(startup|daily)\.db$/;
const MIN_BYTES = 4096; // one SQLite page; real snapshots are tens of KB
const STALE_MS = 48 * 60 * 60 * 1000; // daily backups: two days old means they've stopped
const TITLE = 'Intray backup';
const LOG_NAME = 'intray-pull-log.txt';

// Reads the first file out of a tar archive.
function readSingleFileTar(buf) {
  if (buf.length < 512) throw new Error(`the Pi sent ${buf.length} bytes, not a backup`);
  const header = buf.subarray(0, 512);
  const field = (start, len) => header.subarray(start, start + len).toString('latin1').replace(/\0.*$/s, '').trim();
  const name = field(0, 100);
  const size = parseInt(field(124, 12), 8);
  const mtime = parseInt(field(136, 12), 8);
  if (!name || !Number.isFinite(size)) throw new Error('the Pi sent something that is not a backup archive');
  if (buf.length < 512 + size) throw new Error(`the download was cut short (${buf.length - 512} of ${size} bytes)`);
  return { name, size, mtimeMs: mtime * 1000, data: buf.subarray(512, 512 + size) };
}

// Checks a received snapshot and saves it into dest. Returns a short summary.
function saveSnapshot(file, dest, { now = Date.now() } = {}) {
  if (!NAME_RE.test(file.name)) throw new Error(`unexpected file name from the Pi: ${JSON.stringify(file.name)}`);
  if (file.size < MIN_BYTES) throw new Error(`${file.name} is only ${file.size} bytes`);
  if (file.data.subarray(0, 16).toString('latin1') === 'SQLite format 3\0') {
    throw new Error(`${file.name} is NOT encrypted; not saving it`);
  }

  fs.mkdirSync(dest, { recursive: true });
  const target = path.join(dest, file.name);
  let status;
  if (fs.existsSync(target)) {
    status = 'already had it';
  } else {
    const partial = `${target}.partial`;
    fs.writeFileSync(partial, file.data);
    if (Number.isFinite(file.mtimeMs) && file.mtimeMs > 0) fs.utimesSync(partial, new Date(file.mtimeMs), new Date(file.mtimeMs));
    fs.renameSync(partial, target);
    status = 'saved';
  }

  const ageMs = now - file.mtimeMs;
  if (Number.isFinite(ageMs) && ageMs > STALE_MS) {
    const days = Math.floor(ageMs / (24 * 60 * 60 * 1000));
    throw new Error(
      `The newest backup on the Pi (${file.name}) is ${days} days old (${status} here). ` +
        'The app on the Pi may have stopped making backups: check the Review tab.'
    );
  }
  return `${status} ${file.name} (${Math.round(file.size / 1024)} KB)`;
}

function popup(message) {
  spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:INTRAY_ALERT_MESSAGE, $env:INTRAY_ALERT_TITLE, 'OK', 'Warning', 'OK', 'DefaultDesktopOnly')",
    ],
    { env: { ...process.env, INTRAY_ALERT_TITLE: TITLE, INTRAY_ALERT_MESSAGE: message }, stdio: 'ignore' }
  );
}

function log(dest, line) {
  try {
    fs.mkdirSync(dest, { recursive: true });
    fs.appendFileSync(path.join(dest, LOG_NAME), `${new Date().toISOString()}  ${line}\n`);
  } catch {
    /* the destination itself may be the problem; the exit code still says so */
  }
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function main(argv) {
  const target = arg(argv, '--ssh');
  const dest = arg(argv, '--dest');
  const key = arg(argv, '--key');
  const noPopup = argv.includes('--no-popup');
  if (argv.includes('--test-popup')) {
    popup('This is a test of the Intray backup alert. Nothing is wrong.');
    return 0;
  }
  if (!target || !dest) {
    console.error('usage: node scripts/pull-offsite-backup.cjs --ssh user@host --dest <folder> [--key <file>] [--no-popup]');
    return 1;
  }

  try {
    const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15'];
    if (key) sshArgs.push('-i', key, '-o', 'IdentitiesOnly=yes');
    sshArgs.push(target, 'send'); // the Pi ignores the command: the key may only run offsite-send.sh
    const r = spawnSync('ssh', sshArgs, { maxBuffer: 256 * 1024 * 1024, timeout: 5 * 60 * 1000, windowsHide: true });
    if (r.error) throw new Error(`couldn't run ssh: ${r.error.message}`);
    if (r.status !== 0) {
      const why = r.stderr.toString('utf8').trim().split(/\r?\n/).pop() || `ssh exited with ${r.status}`;
      throw new Error(`Couldn't get the backup from the Pi: ${why}`);
    }
    const summary = saveSnapshot(readSingleFileTar(r.stdout), dest);
    console.log(summary);
    log(dest, `ok: ${summary}`);
    return 0;
  } catch (err) {
    console.error(err.message);
    log(dest, `FAILED: ${err.message}`);
    if (!noPopup) popup(`${err.message}\n\nYour off-Pi copy of Intray was not updated today.`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { readSingleFileTar, saveSnapshot };
