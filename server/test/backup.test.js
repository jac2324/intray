'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3-multiple-ciphers');

const { openDatabase } = require('../src/db');
const backup = require('../src/backup');
const { makeTempDir, newKey, openRaw, counts } = require('./helpers');

function fill(db) {
  const now = Date.now();
  db.prepare('INSERT INTO projects (name, outcome, status, created_at) VALUES (?, ?, ?, ?)').run('Bathroom', '', 'active', now);
  for (let i = 0; i < 20; i++) {
    db.prepare('INSERT INTO actions (text, status, created_at) VALUES (?, ?, ?)').run(`secret-action-${i}`, 'next', now);
  }
  db.prepare('INSERT INTO inbox_items (text, created_at) VALUES (?, ?)').run('secret-inbox', now);
}

test('a snapshot is encrypted, complete and restorable', () => {
  const dataDir = makeTempDir();
  const key = newKey();
  const db = openDatabase({ dataDir, encryptionKey: key });
  fill(db);
  const name = backup.takeSnapshot(db, { dataDir, encryptionKey: key, kind: 'daily' });
  const before = counts(db);
  db.close();

  const file = path.join(backup.backupDir(dataDir), name);
  const bytes = fs.readFileSync(file);
  assert.notEqual(bytes.subarray(0, 15).toString(), 'SQLite format 3', 'not a plain SQLite file');
  assert.ok(!bytes.includes('secret-action-1'), 'no readable text inside');
  assert.throws(() => new Database(file).prepare('SELECT 1 FROM actions').get(), /not a database/);

  // Restore: put the snapshot in a fresh folder as intray.db and open it.
  const restoreDir = makeTempDir();
  fs.copyFileSync(file, path.join(restoreDir, 'intray.db'));
  const restored = openDatabase({ dataDir: restoreDir, encryptionKey: key });
  assert.deepEqual(counts(restored), before);
  assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
  restored.close();
});

test('opening an existing database snapshots it before migrating', () => {
  const dataDir = makeTempDir();
  const key = newKey();
  // A 1.0.0-era database, missing every later column.
  const old = openRaw(path.join(dataDir, 'intray.db'), key);
  old.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'schema-1.0.0.sql'), 'utf8'));
  old.prepare('INSERT INTO inbox_items (text, created_at) VALUES (?, ?)').run('keep me', Date.now());
  old.close();

  const db = openDatabase({ dataDir, encryptionKey: key });
  db.close();

  const snaps = backup.listBackups(dataDir);
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].kind, 'startup');
  // The snapshot is the database as it was *before* the upgrade.
  const snap = openRaw(path.join(backup.backupDir(dataDir), snaps[0].name), key);
  const cols = snap.prepare('PRAGMA table_info(actions)').all().map((c) => c.name);
  assert.ok(!cols.includes('quick_done'));
  assert.equal(snap.prepare('SELECT text FROM inbox_items').get().text, 'keep me');
  snap.close();
});

test('a brand-new database is not snapshotted', () => {
  const dataDir = makeTempDir();
  openDatabase({ dataDir, encryptionKey: newKey() }).close();
  assert.equal(backup.listBackups(dataDir).length, 0);
});

test('old snapshots are pruned, newest kept, per kind', () => {
  const dataDir = makeTempDir();
  const key = newKey();
  const db = openDatabase({ dataDir, encryptionKey: key });
  for (let i = 0; i < backup.KEEP.startup + 3; i++) backup.takeSnapshot(db, { dataDir, encryptionKey: key, kind: 'startup' });
  const lastDaily = backup.takeSnapshot(db, { dataDir, encryptionKey: key, kind: 'daily' });
  db.close();
  const all = backup.listBackups(dataDir);
  assert.equal(all.filter((b) => b.kind === 'startup').length, backup.KEEP.startup);
  assert.equal(all.filter((b) => b.kind === 'daily').length, 1);
  assert.equal(all[0].name, lastDaily, 'newest first');
  assert.ok(!fs.readdirSync(backup.backupDir(dataDir)).some((f) => f.endsWith('.partial')));
});

test('a daily snapshot is due when there is none, or the last is a day old', () => {
  const dataDir = makeTempDir();
  const key = newKey();
  const db = openDatabase({ dataDir, encryptionKey: key });
  assert.equal(backup.dailyIsDue(dataDir), true);
  backup.takeSnapshot(db, { dataDir, encryptionKey: key, kind: 'daily' });
  db.close();
  assert.equal(backup.dailyIsDue(dataDir), false);
  assert.equal(backup.dailyIsDue(dataDir, Date.now() + 25 * 60 * 60 * 1000), true);
});

test('a snapshot that fails verification is not kept', () => {
  const dataDir = makeTempDir();
  const key = newKey();
  const db = openDatabase({ dataDir, encryptionKey: key });
  // Verifying with the wrong key must fail, and leave nothing behind.
  assert.throws(() => backup.takeSnapshot(db, { dataDir, encryptionKey: newKey(), kind: 'daily' }));
  assert.equal(backup.trySnapshot(db, { dataDir, encryptionKey: newKey(), kind: 'daily' }), null);
  db.close();
  assert.deepEqual(fs.readdirSync(backup.backupDir(dataDir)), []);
});
