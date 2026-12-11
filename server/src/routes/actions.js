'use strict';

const express = require('express');
const { getFullState, mapAction } = require('../state');
const v = require('../validate');

module.exports = function actionsRouter(db) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const rows = db.prepare('SELECT * FROM actions ORDER BY created_at ASC').all();
    res.json(rows.map(mapAction));
  });

  // Quick-add: create a Next Action directly, bypassing the inbox. Also
  // used to create a sub-action when parentActionId is given — in that
  // case the project is always inherited from the parent (not settable
  // independently), only context is the child's own.
  router.post('/', (req, res) => {
    const body = req.body || {};
    const text = v.requiredText(body.text, 'text');
    const context = v.context(body.context) ?? null;
    const notes = v.optionalText(body.notes, 'notes', v.LIMITS.notes) ?? '';
    const due = v.dueDate(body.dueDate) ?? null;
    const parentActionId = v.optionalId(body.parentActionId, 'parentActionId');

    // Under a parent the project is inherited, so a projectId sent
    // alongside is ignored rather than checked.
    let finalProjectId = parentActionId ? null : v.projectId(db, body.projectId) ?? null;
    let finalParentId = null;
    if (parentActionId) {
      const parent = db.prepare('SELECT * FROM actions WHERE id = ?').get(parentActionId);
      if (!parent) return res.status(404).json({ error: 'parent action not found' });
      finalParentId = parent.id;
      finalProjectId = parent.project_id; // always inherited, ignore any client-supplied projectId
    }

    const info = db
      .prepare(
        'INSERT INTO actions (text, context, project_id, status, created_at, parent_action_id, notes, due_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(text, context, finalProjectId, 'next', Date.now(), finalParentId, notes, due);

    res.status(201).json({ id: info.lastInsertRowid, state: getFullState(db) });
  });

  // Covers: complete (status -> done), undo (status -> next), and editing
  // text/context/project/notes. Project is intentionally not re-derived
  // from the parent here — the edit form never offers it for sub-actions,
  // and a top-level action's project is meant to be directly editable.
  router.patch('/:id', (req, res) => {
    const id = v.routeId(req);
    const existing = db.prepare('SELECT * FROM actions WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'action not found' });

    const body = req.body || {};
    const text = v.changedText(body.text, 'text');
    const context = v.context(body.context);
    const notes = v.optionalText(body.notes, 'notes', v.LIMITS.notes);
    const due = v.dueDate(body.dueDate);
    const status = v.actionStatus(body.status);

    // A sub-action's project always follows its top-level action, so a
    // projectId sent for one is ignored (and not checked).
    const isSubAction = existing.parent_action_id != null;
    const projectId = isSubAction ? undefined : v.projectId(db, body.projectId);
    const next = {
      text: text !== undefined ? text : existing.text,
      context: context !== undefined ? context : existing.context,
      project_id: projectId !== undefined ? projectId : existing.project_id,
      status: status !== undefined ? status : existing.status,
      completed_at: existing.completed_at,
      notes: notes !== undefined ? notes : existing.notes,
      due_date: due !== undefined ? due : existing.due_date,
    };
    if (status === 'done' && existing.status !== 'done') next.completed_at = Date.now();
    // Undoing a completion reopens it as an ordinary next action, so it no
    // longer counts as a "done in under 2 minutes" item.
    next.quick_done = existing.quick_done;
    if (status === 'next' && existing.status === 'done') {
      next.completed_at = null;
      next.quick_done = 0;
    }

    db.transaction(() => {
      db.prepare(
        'UPDATE actions SET text = ?, context = ?, project_id = ?, status = ?, completed_at = ?, notes = ?, due_date = ?, quick_done = ? WHERE id = ?'
      ).run(next.text, next.context, next.project_id, next.status, next.completed_at, next.notes, next.due_date, next.quick_done, id);
      // Moving a top-level action to another project takes its whole
      // subtree with it.
      if (next.project_id !== existing.project_id) {
        db.prepare(
          `WITH RECURSIVE sub(id) AS (
             SELECT id FROM actions WHERE parent_action_id = ?
             UNION ALL
             SELECT a.id FROM actions a JOIN sub ON a.parent_action_id = sub.id
           )
           UPDATE actions SET project_id = ? WHERE id IN (SELECT id FROM sub)`
        ).run(id, next.project_id);
      }
    })();

    res.json({ state: getFullState(db) });
  });

  // Cascades to the whole subtree at the database level (ON DELETE CASCADE,
  // foreign_keys pragma is on) — deleting a parent silently takes its
  // sub-actions with it. The frontend warns before calling this if the
  // action being deleted has any descendants.
  router.delete('/:id', (req, res) => {
    db.prepare('DELETE FROM actions WHERE id = ?').run(v.routeId(req));
    res.json({ state: getFullState(db) });
  });

  return router;
};
