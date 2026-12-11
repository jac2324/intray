'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3-multiple-ciphers');
const { trySnapshot } = require('./backup');

const DEFAULT_CONTEXTS = ['Calls', 'Errands', 'Computer', 'Home', 'Office', 'Anywhere'];

const HEX_KEY_RE = /^[0-9a-fA-F]{64}$/;

function openDatabase({ dataDir, encryptionKey, backupOnOpen = true }) {
  if (!encryptionKey) {
    throw new Error(
      'DB_ENCRYPTION_KEY is not set. Generate one with `openssl rand -hex 32`, ' +
        'put it in your .env file, and restart. See README.md for details.'
    );
  }
  if (!HEX_KEY_RE.test(encryptionKey)) {
    throw new Error(
      'DB_ENCRYPTION_KEY must be a 64-character hex string (32 bytes). ' +
        'Generate one with `openssl rand -hex 32`.'
    );
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'intray.db');
  const isNewFile = !fs.existsSync(dbPath);

  const db = new Database(dbPath);

  // This MUST run before any other query touches the file — it's what makes
  // the on-disk bytes unreadable without the key. Raw hex key format (the
  // `x'...'` syntax) is used so the 64-hex-char output of `openssl rand -hex
  // 32` is consumed directly as the actual 256-bit key, with no additional
  // key-derivation step.
  db.pragma(`cipher='sqlcipher'`);
  db.pragma(`key="x'${encryptionKey}'"`);

  try {
    // Any statement forces SQLite to actually read the file header. If the
    // key is wrong (and this is an existing encrypted file), this throws.
    db.pragma('user_version');
  } catch (err) {
    db.close();
    throw new Error(
      'Could not open the database with the provided DB_ENCRYPTION_KEY. ' +
        'Either the key is wrong, or this file was encrypted with a different key. ' +
        `(underlying error: ${err.message})`
    );
  }

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // Snapshot an existing database before the schema and migrations below
  // get a chance to change it. A failed snapshot is logged, not fatal.
  if (!isNewFile && backupOnOpen) {
    trySnapshot(db, { dataDir, encryptionKey, kind: 'startup' });
  }

  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);
  migrateActionsTable(db);
  migrateProjectsTable(db);
  repairSubActionProjects(db);
  db.prepare('DELETE FROM capture_receipts WHERE created_at < ?').run(Date.now() - 90 * 24 * 60 * 60 * 1000);

  if (isNewFile) {
    seedDefaultContexts(db);
  }

  return db;
}

// CREATE TABLE IF NOT EXISTS (in schema.sql) only helps brand-new databases
// — it does nothing for a table that already exists but predates a column
// added later. addColumnIfMissing runs on every boot, checks what columns a
// table actually has, and ALTERs in whatever's missing. Safe to run
// repeatedly: each ALTER is skipped once the column exists. Existing rows
// just get NULL / the column's default for anything newly added.
function addColumnIfMissing(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrateActionsTable(db) {
  addColumnIfMissing(db, 'actions', 'parent_action_id', 'INTEGER REFERENCES actions(id) ON DELETE CASCADE');
  addColumnIfMissing(db, 'actions', 'notes', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, 'actions', 'due_date', 'TEXT');
  addColumnIfMissing(db, 'actions', 'quick_done', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_actions_parent ON actions(parent_action_id)');
}

function migrateProjectsTable(db) {
  addColumnIfMissing(db, 'projects', 'due_date', 'TEXT');
}

// Before 2026-12, moving an action to another project left its sub-actions
// on the old one. This puts every sub-action back on its top-level
// action's project. It only ever changes project_id on rows that disagree
// with their top-level action, so after the first run it does nothing.
function repairSubActionProjects(db) {
  const info = db
    .prepare(
      `WITH RECURSIVE tree(id, root_project) AS (
         SELECT id, project_id FROM actions WHERE parent_action_id IS NULL
         UNION ALL
         SELECT a.id, tree.root_project FROM actions a JOIN tree ON a.parent_action_id = tree.id
       )
       UPDATE actions
          SET project_id = (SELECT root_project FROM tree WHERE tree.id = actions.id)
        WHERE parent_action_id IS NOT NULL
          AND id IN (SELECT id FROM tree)
          AND project_id IS NOT (SELECT root_project FROM tree WHERE tree.id = actions.id)`
    )
    .run();
  if (info.changes > 0) {
    console.log(`[intray] moved ${info.changes} sub-action(s) onto their top-level action's project`);
  }
  return info.changes;
}

function seedDefaultContexts(db) {
  const insert = db.prepare('INSERT OR IGNORE INTO contexts (name, sort_order) VALUES (?, ?)');
  const seedAll = db.transaction((names) => {
    names.forEach((name, i) => insert.run(name, i));
  });
  seedAll(DEFAULT_CONTEXTS);
}

module.exports = { openDatabase, DEFAULT_CONTEXTS };
