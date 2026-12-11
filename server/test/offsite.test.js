'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { readSingleFileTar, saveSnapshot } = require('../../scripts/pull-offsite-backup.cjs');
const { makeTempDir } = require('./helpers');

// A minimal one-file ustar archive, like `tar -cf - <name>` produces.
function tarOf(name, data, mtimeSec) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 'latin1');
  h.write('0000600\0', 100);
  h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
  h.write(mtimeSec.toString(8).padStart(11, '0') + '\0', 136);
  h.write('0', 156);
  h.write('ustar\0', 257);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([h, data, pad, Buffer.alloc(1024)]);
}

const encrypted = () => Buffer.alloc(8192, 7); // not a plain-SQLite header
const NAME = 'intray-20261210-220500-123-daily.db';

test('a snapshot from the Pi is saved once, under its own name and time', () => {
  const dest = path.join(makeTempDir(), 'Intray backups');
  const now = Date.now();
  const mtime = Math.floor(now / 1000) - 3600;
  const file = readSingleFileTar(tarOf(NAME, encrypted(), mtime));
  assert.equal(file.name, NAME);
  assert.equal(file.size, 8192);

  assert.match(saveSnapshot(file, dest, { now }), /^saved /);
  const saved = path.join(dest, NAME);
  assert.equal(fs.statSync(saved).size, 8192);
  assert.equal(Math.floor(fs.statSync(saved).mtimeMs / 1000), mtime);
  assert.match(saveSnapshot(file, dest, { now }), /^already had it/);
  assert.deepEqual(fs.readdirSync(dest), [NAME]); // no leftovers
});

test('anything that is not an encrypted backup is refused', () => {
  const dest = makeTempDir();
  const now = Date.now();
  const t = Math.floor(now / 1000);
  const plain = Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(8176)]);
  assert.throws(() => saveSnapshot(readSingleFileTar(tarOf(NAME, plain, t)), dest, { now }), /NOT encrypted/);
  assert.throws(() => saveSnapshot(readSingleFileTar(tarOf('../evil.db', encrypted(), t)), dest, { now }), /unexpected file name/);
  assert.throws(() => saveSnapshot(readSingleFileTar(tarOf(NAME, Buffer.alloc(100, 7), t)), dest, { now }), /only 100 bytes/);
  assert.throws(() => readSingleFileTar(Buffer.from('no such file')), /not a backup/);
  assert.throws(() => readSingleFileTar(tarOf(NAME, encrypted(), t).subarray(0, 4000)), /cut short/);
  assert.deepEqual(fs.readdirSync(dest), []);
});

test('an old newest backup is saved but reported as a problem', () => {
  const dest = makeTempDir();
  const now = Date.now();
  const threeDaysAgo = Math.floor(now / 1000) - 3 * 24 * 3600;
  const file = readSingleFileTar(tarOf(NAME, encrypted(), threeDaysAgo));
  assert.throws(() => saveSnapshot(file, dest, { now }), /3 days old \(saved here\)/);
  assert.ok(fs.existsSync(path.join(dest, NAME)));
});
