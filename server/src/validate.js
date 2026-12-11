'use strict';

// Shared checks for values coming in from the API. The app's own buttons
// only ever send sensible values, but the server is the last line of
// defence: a stray request (a bug, an old phone, a hand-made curl) must get
// a clear 400 and change nothing, rather than storing something that makes
// an item vanish from every list or crashes with a 500.
//
// Each helper either returns the cleaned value or throws a BadRequest. Express
// hands a thrown error to the app's error handler, which answers 400 with
// { error: <the message> } (see app.js), and nothing is written.

const LIMITS = { text: 5000, name: 500, notes: 20000, context: 60, who: 200 };
const ACTION_STATUSES = ['next', 'done'];

class BadRequest extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
    this.publicMessage = message; // safe to show: written for the user
  }
}

// A required piece of text: must be a string, is trimmed, can't be empty.
function requiredText(value, field, max = LIMITS.text) {
  if (typeof value !== 'string') throw new BadRequest(`${field} is required`);
  const t = value.trim();
  if (!t) throw new BadRequest(`${field} is required`);
  if (t.length > max) throw new BadRequest(`${field} is too long (over ${max} characters)`);
  return t;
}

// Optional text: undefined stays undefined (leave unchanged), null/'' become
// '' (cleared), anything else must be a string.
function optionalText(value, field, max = LIMITS.text) {
  if (value === undefined) return undefined;
  if (value === null) return '';
  if (typeof value !== 'string') throw new BadRequest(`${field} must be text`);
  const t = value.trim();
  if (t.length > max) throw new BadRequest(`${field} is too long (over ${max} characters)`);
  return t;
}

// For PATCH: undefined = leave unchanged, otherwise required text.
function changedText(value, field, max) {
  return value === undefined ? undefined : requiredText(value, field, max);
}

// Context: undefined = unchanged, null/'' = no context, else a short name.
function context(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new BadRequest('context must be text');
  const t = value.trim();
  if (t.length > LIMITS.context) throw new BadRequest(`context is too long (over ${LIMITS.context} characters)`);
  return t || null;
}

// An id: undefined = unchanged, null/''/0 = none, else a positive integer
// (numbers or digit strings, since older clients sent either).
function optionalId(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === '' || value === 0) return null;
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 1) throw new BadRequest(`${field} must be an id`);
  return n;
}

// A project id that must exist (or null for "no project").
function projectId(db, value) {
  const id = optionalId(value, 'projectId');
  if (id == null) return id;
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id)) throw new BadRequest('project not found');
  return id;
}

function actionStatus(value) {
  if (value === undefined) return undefined;
  if (!ACTION_STATUSES.includes(value)) throw new BadRequest(`status must be one of: ${ACTION_STATUSES.join(', ')}`);
  return value;
}

// undefined = unchanged, null/'' = cleared, else a real calendar date
// 'YYYY-MM-DD' (so 2026-02-30 is refused, not stored).
function dueDate(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const m = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]) return value;
  }
  throw new BadRequest('dueDate must be a date like 2027-04-15, or empty');
}

// A route's id parameter (/:id).
function routeId(req) {
  const id = optionalId(req.params.id, 'id');
  if (id == null) throw new BadRequest('id must be an id');
  return id;
}

module.exports = {
  BadRequest,
  LIMITS,
  requiredText,
  optionalText,
  changedText,
  context,
  optionalId,
  projectId,
  actionStatus,
  dueDate,
  routeId,
};
