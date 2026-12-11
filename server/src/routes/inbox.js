'use strict';

const express = require('express');
const { getFullState, selectInbox, mapInbox } = require('../state');
const v = require('../validate');

// Placeholder inbox text for a voice note. It's only ever shown as a label —
// the clarify flow makes the user type what the note actually means, and the
// server refuses to turn this placeholder into an action/someday/waiting item.
const VOICE_NOTE_TEXT = 'Voice note';
const MAX_VOICE_BYTES = 10 * 1024 * 1024; // ~2 min of opus is ~1 MB; this is a generous ceiling
const MAX_VOICE_DURATION_MS = 10 * 60 * 1000;
const RESOLUTION_TYPES = ['trash', 'done', 'someday', 'waiting', 'action'];

// What a kept recording is labeled with in the Saved recordings list, so you
// can tell later what it turned into.
function keptLabelFor(resolution, text) {
  const t = (text || '').trim();
  switch (resolution.type) {
    case 'action':
      return `${resolution.parentActionId ? 'Sub-action' : 'Next action'}: ${t}`;
    case 'someday':
      return `Someday: ${t}`;
    case 'waiting':
      return `Waiting on ${(resolution.who || '').trim()}: ${t}`;
    case 'done':
      return t ? `Done: ${t}` : 'Done in under 2 minutes';
    case 'trash':
      return t ? `Trashed: ${t}` : 'Trashed voice note';
    default:
      return VOICE_NOTE_TEXT;
  }
}

module.exports = function inboxRouter(db) {
  const router = express.Router();

  router.get('/', (req, res) => {
    res.json(selectInbox(db));
  });

  // A typed capture. clientId (optional) is the phone's id for this capture:
  // a retry with an id already received returns the current state instead
  // of adding the item twice.
  router.post('/', (req, res) => {
    const body = req.body || {};
    // Generous limit: a refused capture is dropped from the phone's queue.
    const text = v.requiredText(body.text, 'text', v.LIMITS.notes);
    const clientId = typeof body.clientId === 'string' && body.clientId ? body.clientId.slice(0, 100) : null;

    if (clientId && db.prepare('SELECT 1 FROM capture_receipts WHERE client_id = ?').get(clientId)) {
      return res.status(200).json({ duplicate: true, state: getFullState(db) });
    }

    const now = Date.now();
    const id = db.transaction(() => {
      const info = db.prepare('INSERT INTO inbox_items (text, created_at) VALUES (?, ?)').run(text, now);
      if (clientId) db.prepare('INSERT INTO capture_receipts (client_id, created_at) VALUES (?, ?)').run(clientId, now);
      return info.lastInsertRowid;
    })();
    res.status(201).json({ item: mapInbox({ id, text, created_at: now }), state: getFullState(db) });
  });

  // Voice note capture: the request body is the raw audio (Content-Type
  // audio/*), with the length in X-Duration-Ms and a phone-generated
  // idempotency key in X-Client-Id. express.raw is scoped to just this
  // route, so the app-wide express.json() is untouched.
  router.post('/audio', express.raw({ type: 'audio/*', limit: MAX_VOICE_BYTES }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'audio body is required (Content-Type: audio/*)' });
    }
    const mime = (req.get('content-type') || '').slice(0, 100);
    const clientId = (req.get('x-client-id') || '').slice(0, 100) || null;
    const durationRaw = Number.parseInt(req.get('x-duration-ms') || '', 10);
    const durationMs = Number.isFinite(durationRaw) && durationRaw >= 0 ? Math.min(durationRaw, MAX_VOICE_DURATION_MS) : null;

    // A retry of an upload that already landed (response lost in transit):
    // return the existing item rather than creating a duplicate.
    if (clientId) {
      const existing = db.prepare('SELECT inbox_item_id FROM voice_notes WHERE client_id = ?').get(clientId);
      if (existing) {
        return res.status(200).json({ duplicate: true, state: getFullState(db) });
      }
    }

    const now = Date.now();
    const create = db.transaction(() => {
      const item = db.prepare('INSERT INTO inbox_items (text, created_at) VALUES (?, ?)').run(VOICE_NOTE_TEXT, now);
      db.prepare(
        'INSERT INTO voice_notes (inbox_item_id, client_id, mime, duration_ms, data, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(item.lastInsertRowid, clientId, mime, durationMs, req.body, now);
      return item.lastInsertRowid;
    });
    create();

    res.status(201).json({ state: getFullState(db) });
  });

  router.delete('/:id', (req, res) => {
    const id = v.routeId(req);
    // Trashing via the X button never keeps the audio. The voice note row
    // has to go first: the FK is SET NULL, so deleting the inbox item
    // first would leave an unarchived, unattached row behind.
    db.transaction(() => {
      db.prepare('DELETE FROM voice_notes WHERE inbox_item_id = ? AND archived = 0').run(id);
      db.prepare('DELETE FROM inbox_items WHERE id = ?').run(id);
    })();
    res.json({ state: getFullState(db) });
  });

  // The clarify flow: given an inbox item and a resolution describing where
  // it should land, atomically remove it from the inbox and create whatever
  // downstream record the resolution implies.
  router.post('/:id/process', (req, res) => {
    const id = v.routeId(req);
    const item = db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(id);
    if (!item) return res.status(404).json({ error: 'inbox item not found' });

    // Check everything up front, so a bad request changes nothing.
    const raw = (req.body && req.body.resolution) || {};
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new v.BadRequest('resolution must be an object');
    if (!RESOLUTION_TYPES.includes(raw.type)) {
      throw new v.BadRequest(`resolution.type must be one of: ${RESOLUTION_TYPES.join(', ')}`);
    }
    const resolution = {
      type: raw.type,
      text: v.optionalText(raw.text, 'text') ?? '',
      who: v.optionalText(raw.who, 'who', v.LIMITS.who) ?? '',
      context: v.context(raw.context) ?? null,
      parentActionId: v.optionalId(raw.parentActionId, 'parentActionId') ?? null,
      projectId: null,
      newProjectName: v.optionalText(raw.newProjectName, 'newProjectName', v.LIMITS.name) ?? '',
      keepRecording: raw.keepRecording === true,
    };
    // Under a parent action the project is inherited, so a projectId sent
    // alongside is ignored rather than checked.
    if (!resolution.parentActionId) resolution.projectId = v.projectId(db, raw.projectId) ?? null;
    const now = Date.now();

    const voiceNote = db.prepare('SELECT id FROM voice_notes WHERE inbox_item_id = ?').get(id);
    const typedText = resolution.text;

    // For a voice note, item.text is just the "Voice note" placeholder, so
    // anything that becomes a real record needs text the user actually typed.
    if (voiceNote && ['action', 'someday', 'waiting'].includes(resolution.type) && !typedText) {
      return res.status(400).json({ error: 'type what this voice note is about first' });
    }
    const recordText = (typedText || item.text || '').trim();
    if (resolution.type === 'waiting' && !resolution.who) throw new v.BadRequest('who is required for delegation');
    if (['action', 'someday', 'waiting'].includes(resolution.type) && !recordText) throw new v.BadRequest('text is required');
    let parent = null;
    if (resolution.type === 'action' && resolution.parentActionId) {
      parent = db.prepare('SELECT * FROM actions WHERE id = ?').get(resolution.parentActionId);
      if (!parent) return res.status(404).json({ error: 'parent action not found' });
    }

    const run = db.transaction(() => {
      // Keep or delete the recording. Done first, inside the transaction, so
      // a validation failure further down rolls this back too.
      if (voiceNote) {
        if (resolution.keepRecording) {
          db.prepare('UPDATE voice_notes SET archived = 1, inbox_item_id = NULL, kept_label = ? WHERE id = ?').run(
            keptLabelFor(resolution, typedText),
            voiceNote.id
          );
        } else {
          db.prepare('DELETE FROM voice_notes WHERE id = ?').run(voiceNote.id);
        }
      }

      db.prepare('DELETE FROM inbox_items WHERE id = ?').run(id);

      switch (resolution.type) {
        case 'trash':
          // No further record needed.
          break;

        case 'done':
          // Done in under two minutes. Kept as an already-completed action
          // (flagged quick_done) so it shows in "Recently completed" and the
          // weekly review. created_at stays the original capture time.
          db.prepare(
            'INSERT INTO actions (text, context, project_id, status, created_at, completed_at, quick_done) VALUES (?, NULL, NULL, ?, ?, ?, 1)'
          ).run(recordText || VOICE_NOTE_TEXT, 'done', item.created_at, now);
          break;

        case 'someday':
          db.prepare('INSERT INTO someday_items (text, created_at) VALUES (?, ?)').run(recordText, now);
          break;

        case 'waiting': {
          db.prepare('INSERT INTO waiting_items (text, who, created_at) VALUES (?, ?, ?)').run(recordText, resolution.who, now);
          break;
        }

        case 'action': {
          const text = recordText;

          // Attaching to an existing action as a sub-step takes priority
          // over the project fields — project is always inherited from
          // the parent in that case, same rule as POST /api/actions.
          if (parent) {
            db.prepare(
              'INSERT INTO actions (text, context, project_id, status, created_at, parent_action_id) VALUES (?, ?, ?, ?, ?, ?)'
            ).run(text, resolution.context, parent.project_id, 'next', now, parent.id);
            break;
          }

          let projectId = resolution.projectId;
          const newProjectName = resolution.newProjectName;
          if (newProjectName) {
            const info = db
              .prepare('INSERT INTO projects (name, outcome, status, created_at) VALUES (?, ?, ?, ?)')
              .run(newProjectName, '', 'active', now);
            projectId = info.lastInsertRowid;
          }
          db.prepare(
            'INSERT INTO actions (text, context, project_id, status, created_at) VALUES (?, ?, ?, ?, ?)'
          ).run(text, resolution.context, projectId, 'next', now);
          break;
        }
      }
    });
    run();

    res.json({ state: getFullState(db) });
  });

  return router;
};
