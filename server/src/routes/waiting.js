'use strict';

const express = require('express');
const { getFullState, mapWaiting } = require('../state');
const v = require('../validate');

module.exports = function waitingRouter(db) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const rows = db.prepare('SELECT * FROM waiting_items ORDER BY created_at ASC').all();
    res.json(rows.map(mapWaiting));
  });

  router.post('/', (req, res) => {
    const body = req.body || {};
    const trimmedText = v.requiredText(body.text, 'text');
    const trimmedWho = v.requiredText(body.who, 'who', v.LIMITS.who);
    db.prepare('INSERT INTO waiting_items (text, who, created_at) VALUES (?, ?, ?)').run(
      trimmedText,
      trimmedWho,
      Date.now()
    );
    res.status(201).json({ state: getFullState(db) });
  });

  // "Heard back" — converts a waiting item into a Next Action.
  router.post('/:id/convert', (req, res) => {
    const id = v.routeId(req);
    const item = db.prepare('SELECT * FROM waiting_items WHERE id = ?').get(id);
    if (!item) return res.status(404).json({ error: 'waiting item not found' });

    const body = req.body || {};
    const trimmed = body.text === undefined || body.text === null || body.text === '' ? item.text : v.requiredText(body.text, 'text');
    const context = v.context(body.context) ?? null;
    const projectId = v.projectId(db, body.projectId) ?? null;

    const run = db.transaction(() => {
      db.prepare('DELETE FROM waiting_items WHERE id = ?').run(id);
      db.prepare(
        'INSERT INTO actions (text, context, project_id, status, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(trimmed, context, projectId, 'next', Date.now());
    });
    run();

    res.json({ state: getFullState(db) });
  });

  // Resolve/done — removes it outright (the thing being waited on is settled).
  router.delete('/:id', (req, res) => {
    db.prepare('DELETE FROM waiting_items WHERE id = ?').run(v.routeId(req));
    res.json({ state: getFullState(db) });
  });

  return router;
};
