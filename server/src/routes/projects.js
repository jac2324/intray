'use strict';

const express = require('express');
const { getFullState, mapProject } = require('../state');
const v = require('../validate');

module.exports = function projectsRouter(db) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const rows = db.prepare('SELECT * FROM projects ORDER BY created_at ASC').all();
    res.json(rows.map(mapProject));
  });

  router.post('/', (req, res) => {
    const body = req.body || {};
    const name = v.requiredText(body.name, 'name', v.LIMITS.name);
    const outcome = v.optionalText(body.outcome, 'outcome') ?? '';
    const due = v.dueDate(body.dueDate) ?? null;
    db.prepare(
      'INSERT INTO projects (name, outcome, status, created_at, due_date) VALUES (?, ?, ?, ?, ?)'
    ).run(name, outcome, 'active', Date.now(), due);
    res.status(201).json({ state: getFullState(db) });
  });

  router.patch('/:id', (req, res) => {
    const id = v.routeId(req);
    const existing = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'project not found' });
    const body = req.body || {};
    const name = v.changedText(body.name, 'name', v.LIMITS.name);
    const outcome = v.optionalText(body.outcome, 'outcome');
    const due = v.dueDate(body.dueDate);
    db.prepare('UPDATE projects SET name = ?, outcome = ?, due_date = ? WHERE id = ?').run(
      name !== undefined ? name : existing.name,
      outcome !== undefined ? outcome : existing.outcome,
      due !== undefined ? due : existing.due_date,
      id
    );
    res.json({ state: getFullState(db) });
  });

  router.post('/:id/complete', (req, res) => {
    const id = v.routeId(req);
    const existing = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'project not found' });
    db.prepare("UPDATE projects SET status = 'completed', completed_at = ? WHERE id = ?").run(Date.now(), id);
    res.json({ state: getFullState(db) });
  });

  // Undo for "Mark project complete".
  router.post('/:id/reopen', (req, res) => {
    const id = v.routeId(req);
    const existing = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'project not found' });
    db.prepare("UPDATE projects SET status = 'active', completed_at = NULL WHERE id = ?").run(id);
    res.json({ state: getFullState(db) });
  });

  router.delete('/:id', (req, res) => {
    db.prepare('DELETE FROM projects WHERE id = ?').run(v.routeId(req));
    res.json({ state: getFullState(db) });
  });

  return router;
};
