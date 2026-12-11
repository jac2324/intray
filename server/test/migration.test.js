'use strict';

// The most important test in the suite: a database created by the very
// first release (1.0.0), full of data, must open with today's code with
// every row intact and every newer column added.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { openDatabase } = require('../src/db');
const { makeTempDir, newKey, openRaw, counts } = require('./helpers');

const OLD_SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures', 'schema-1.0.0.sql'), 'utf8');

function buildOldDatabase(dataDir, key) {
  const db = openRaw(path.join(dataDir, 'intray.db'), key);
  db.pragma('journal_mode = WAL');
  db.exec(OLD_SCHEMA);
  const now = Date.now();
  db.prepare("INSERT INTO contexts (name, sort_order) VALUES ('Calls', 0), ('Garden', 1)").run();
  db.prepare('INSERT INTO projects (name, outcome, status, created_at) VALUES (?, ?, ?, ?)').run('Bathroom', 'Usable', 'active', now);
  db.prepare('INSERT INTO projects (name, outcome, status, created_at, completed_at) VALUES (?, ?, ?, ?, ?)').run('Taxes', '', 'completed', now, now);
  const addAction = db.prepare('INSERT INTO actions (text, context, project_id, status, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?)');
  addAction.run('Call plumber', 'Calls', 1, 'next', now, null);
  addAction.run('Buy grout', null, null, 'done', now, now);
  addAction.run('File return', 'Calls', 2, 'next', now, null);
  db.prepare('INSERT INTO inbox_items (text, created_at) VALUES (?, ?)').run('Renew registration', now);
  db.prepare('INSERT INTO waiting_items (text, who, created_at) VALUES (?, ?, ?)').run('Refund', 'Store', now);
  db.prepare('INSERT INTO someday_items (text, created_at) VALUES (?, ?)').run('Learn to weld', now);
  db.prepare("UPDATE review_state SET last_review = ?, checks = '{\"loose\":true}' WHERE id = 1").run(now);
  const before = counts(db);
  db.close();
  return before;
}

test('a 1.0.0 database upgrades with every row intact', () => {
  const dataDir = makeTempDir();
  const key = newKey();
  const before = buildOldDatabase(dataDir, key);

  const db = openDatabase({ dataDir, encryptionKey: key });
  assert.deepEqual(counts(db), before);

  const actionCols = db.prepare('PRAGMA table_info(actions)').all().map((c) => c.name);
  for (const col of ['parent_action_id', 'notes', 'due_date', 'quick_done']) {
    assert.ok(actionCols.includes(col), `actions.${col} was added`);
  }
  const projectCols = db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name);
  assert.ok(projectCols.includes('due_date'));
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'voice_notes'").get(), 'voice_notes table created');
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'capture_receipts'").get(), 'capture_receipts table created');

  // Existing rows get safe defaults, and nothing else about them changes.
  const call = db.prepare("SELECT * FROM actions WHERE text = 'Call plumber'").get();
  assert.equal(call.notes, '');
  assert.equal(call.quick_done, 0);
  assert.equal(call.parent_action_id, null);
  assert.equal(call.project_id, 1);

  // An existing database is never re-seeded with the default contexts.
  assert.deepEqual(db.prepare('SELECT name FROM contexts ORDER BY sort_order').all().map((r) => r.name), ['Calls', 'Garden']);
  // Review state survives.
  assert.equal(JSON.parse(db.prepare('SELECT checks FROM review_state').get().checks).loose, true);
  db.close();

  // Opening it again (every restart does) changes nothing.
  const again = openDatabase({ dataDir, encryptionKey: key });
  assert.deepEqual(counts(again), before);
  again.close();
});

test('a brand-new database gets the default contexts', () => {
  const dataDir = makeTempDir();
  const db = openDatabase({ dataDir, encryptionKey: newKey() });
  assert.deepEqual(counts(db), { projects: 0, actions: 0, inbox: 0, waiting: 0, someday: 0 });
  assert.ok(db.prepare('SELECT COUNT(*) AS c FROM contexts').get().c > 0);
  db.close();
});

test('the wrong key is refused with a clear message', () => {
  const dataDir = makeTempDir();
  const db = openDatabase({ dataDir, encryptionKey: newKey() });
  db.close();
  assert.throws(() => openDatabase({ dataDir, encryptionKey: newKey() }), /Could not open the database/);
});

test('the database file is encrypted on disk', () => {
  const dataDir = makeTempDir();
  const db = openDatabase({ dataDir, encryptionKey: newKey() });
  db.prepare('INSERT INTO inbox_items (text, created_at) VALUES (?, ?)').run('very-secret-text', Date.now());
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
  const bytes = fs.readFileSync(path.join(dataDir, 'intray.db'));
  assert.notEqual(bytes.subarray(0, 15).toString(), 'SQLite format 3');
  assert.ok(!bytes.includes('very-secret-text'));
});

test('sub-actions left on the wrong project are repaired at start-up', () => {
  const dataDir = makeTempDir();
  const key = newKey();
  const db = openDatabase({ dataDir, encryptionKey: key, backupOnOpen: false });
  const now = Date.now();
  db.prepare("INSERT INTO projects (name, status, created_at) VALUES ('One', 'active', ?), ('Two', 'active', ?)").run(now, now);
  const add = db.prepare('INSERT INTO actions (text, project_id, status, created_at, parent_action_id) VALUES (?, ?, ?, ?, ?)');
  const parent = add.run('Parent (moved to Two)', 2, 'next', now, null).lastInsertRowid;
  const child = add.run('Child (stuck on One)', 1, 'next', now, parent).lastInsertRowid;
  add.run('Grandchild (stuck on One)', 1, 'done', now, child);
  add.run('Unrelated', 1, 'next', now, null);
  const before = counts(db);
  db.close();

  const fixed = openDatabase({ dataDir, encryptionKey: key, backupOnOpen: false });
  const rows = Object.fromEntries(fixed.prepare('SELECT text, project_id FROM actions').all().map((r) => [r.text, r.project_id]));
  assert.deepEqual(rows, {
    'Parent (moved to Two)': 2,
    'Child (stuck on One)': 2,
    'Grandchild (stuck on One)': 2,
    Unrelated: 1,
  });
  assert.deepEqual(counts(fixed), before, 'nothing added or removed');
  fixed.close();
});
