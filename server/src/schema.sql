-- Intray database schema.
-- Applied once at startup (CREATE TABLE IF NOT EXISTS, so it's safe to run
-- on every boot). All timestamps are milliseconds since epoch (INTEGER).

CREATE TABLE IF NOT EXISTS contexts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  outcome      TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'active', -- active | completed
  created_at   INTEGER NOT NULL,
  completed_at INTEGER,
  -- Plain date, no time-of-day: 'YYYY-MM-DD'. Stored as text (not a
  -- timestamp) specifically to sidestep timezone-shift bugs — a due date
  -- is a calendar day, not an instant.
  due_date     TEXT
);

CREATE TABLE IF NOT EXISTS inbox_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS actions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  text             TEXT NOT NULL,
  context          TEXT,
  project_id       INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'next', -- next | done
  created_at       INTEGER NOT NULL,
  completed_at     INTEGER,
  -- Self-referencing: a sub-action is just an action whose parent is
  -- another action. Arbitrary nesting depth falls out of this for free —
  -- no separate table needed. Deleting a parent deletes its whole subtree.
  parent_action_id INTEGER REFERENCES actions(id) ON DELETE CASCADE,
  notes            TEXT NOT NULL DEFAULT '',
  due_date         TEXT, -- 'YYYY-MM-DD', same reasoning as projects.due_date above
  -- 1 for an inbox item answered "Yes — do it now" in the clarify flow: it
  -- is stored already done, so it shows in the completed history and the
  -- weekly review instead of vanishing. Cleared if the action is undone.
  quick_done       INTEGER NOT NULL DEFAULT 0
);

-- NOTE: the idx_actions_parent index is created in db.js's migration step,
-- not here. On an existing database, CREATE TABLE IF NOT EXISTS above is a
-- no-op (the table already exists without parent_action_id), so an index
-- statement referencing that column here would fail immediately, before
-- the migration ever gets a chance to ALTER it in.

CREATE TABLE IF NOT EXISTS waiting_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT NOT NULL,
  who        TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS someday_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Voice notes: short audio captures, stored as BLOBs inside this same
-- (encrypted) database file so they're encrypted at rest and covered by the
-- same single-file backup as everything else.
--
-- Invariant: every row is either attached to a live inbox item, or archived
-- (archived = 1, kept deliberately via the "Keep this recording" checkbox).
-- inbox_item_id is SET NULL (not CASCADE) when the inbox item is clarified
-- so a kept recording survives; the routes delete the row explicitly in
-- every other case, and boot-time cleanup in routes/voiceNotes.js removes
-- any row that somehow violates the invariant.
--
-- client_id is an idempotency key generated on the phone for each
-- recording: if an upload succeeds but the response is lost, the retry
-- finds the existing row instead of creating a duplicate inbox item.
CREATE TABLE IF NOT EXISTS voice_notes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  inbox_item_id INTEGER REFERENCES inbox_items(id) ON DELETE SET NULL,
  client_id     TEXT UNIQUE,
  mime          TEXT NOT NULL,
  duration_ms   INTEGER,
  data          BLOB NOT NULL,
  created_at    INTEGER NOT NULL,
  archived      INTEGER NOT NULL DEFAULT 0,
  kept_label    TEXT
);

CREATE INDEX IF NOT EXISTS idx_voice_notes_inbox ON voice_notes(inbox_item_id);

-- Typed captures are queued on the phone and retried until the server
-- confirms them. Each carries a phone-generated id; this table remembers
-- ids already received so a retry (response lost in transit) never creates
-- a duplicate inbox item — even if the original was already processed.
-- Rows older than 90 days are pruned at start-up.
CREATE TABLE IF NOT EXISTS capture_receipts (
  client_id  TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- Single-row table holding weekly review state.
CREATE TABLE IF NOT EXISTS review_state (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  last_review INTEGER,
  checks      TEXT NOT NULL DEFAULT '{}'
);

INSERT OR IGNORE INTO review_state (id, last_review, checks) VALUES (1, NULL, '{}');
