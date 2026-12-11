'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { makeDataDirPrivate } = require('../src/permissions');
const { makeTempDir } = require('./helpers');

const quiet = { log() {}, warn() {} };
const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);

test('the data folder and its files are made owner-only', { skip: process.platform === 'win32' && 'chmod has no effect on Windows' }, () => {
  const dir = makeTempDir();
  fs.chmodSync(dir, 0o707); // what the Pi had: drwx---rwx
  for (const f of ['intray.db', 'intray.db-wal', '.session-secret', '.gitkeep', 'notes.txt']) {
    fs.writeFileSync(path.join(dir, f), 'x');
    fs.chmodSync(path.join(dir, f), 0o664); // set explicitly: the umask trims the create mode
  }
  fs.mkdirSync(path.join(dir, 'backups'));
  fs.chmodSync(path.join(dir, 'backups'), 0o755);
  fs.writeFileSync(path.join(dir, 'backups', 'intray-1-daily.db'), 'x');
  fs.chmodSync(path.join(dir, 'backups', 'intray-1-daily.db'), 0o644);

  const changed = makeDataDirPrivate(dir, { log: quiet });
  assert.ok(changed.length > 0);
  assert.equal(mode(dir), '700');
  assert.equal(mode(path.join(dir, 'intray.db')), '600');
  assert.equal(mode(path.join(dir, 'intray.db-wal')), '600');
  assert.equal(mode(path.join(dir, '.session-secret')), '600');
  assert.equal(mode(path.join(dir, 'backups')), '700');
  assert.equal(mode(path.join(dir, 'backups', 'intray-1-daily.db')), '600');
  // Files that aren't the app's are left alone.
  assert.equal(mode(path.join(dir, '.gitkeep')), '664');
  assert.equal(mode(path.join(dir, 'notes.txt')), '664');

  // A second run has nothing to do.
  assert.deepEqual(makeDataDirPrivate(dir, { log: quiet }), []);
});

test('a missing data folder is not an error', () => {
  assert.deepEqual(makeDataDirPrivate(path.join(makeTempDir(), 'nope'), { log: quiet }), []);
});
