'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { startApp, counts } = require('./helpers');

// Every refused request must answer 400 with a readable message and leave
// the data exactly as it was.
async function refused(api, db, method, path, body, pattern) {
  const before = JSON.stringify((await api('GET', '/api/state')).body);
  const r = await api(method, path, body);
  assert.equal(r.status, 400, `${method} ${path} ${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.body)}`);
  if (pattern) assert.match(r.body.error, pattern);
  assert.equal(JSON.stringify((await api('GET', '/api/state')).body), before, 'nothing changed');
}

test('actions: bad values are refused and change nothing', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api, db } = app;
  let r = await api('POST', '/api/actions', { text: 'Call the bank' });
  const id = r.body.id;

  await refused(api, db, 'PATCH', `/api/actions/${id}`, { status: 'banana' }, /status must be one of: next, done/);
  await refused(api, db, 'PATCH', `/api/actions/${id}`, { text: '   ' }, /text is required/);
  await refused(api, db, 'PATCH', `/api/actions/${id}`, { text: 42 }, /text is required/);
  await refused(api, db, 'PATCH', `/api/actions/${id}`, { projectId: 999 }, /project not found/);
  await refused(api, db, 'PATCH', `/api/actions/${id}`, { projectId: 'abc' }, /projectId must be an id/);
  await refused(api, db, 'PATCH', `/api/actions/${id}`, { dueDate: '2026-02-30' }, /dueDate/);
  await refused(api, db, 'PATCH', `/api/actions/${id}`, { context: ['Calls'] }, /context must be text/);
  await refused(api, db, 'PATCH', `/api/actions/${id}`, { notes: { x: 1 } }, /notes must be text/);
  await refused(api, db, 'PATCH', '/api/actions/abc', { status: 'done' }, /id must be an id/);
  await refused(api, db, 'POST', '/api/actions', { text: '' }, /text is required/);
  await refused(api, db, 'POST', '/api/actions', {}, /text is required/);
  await refused(api, db, 'POST', '/api/actions', { text: 'x'.repeat(5001) }, /too long/);
  await refused(api, db, 'POST', '/api/actions', { text: 'Pay', projectId: 7 }, /project not found/);
  assert.equal(counts(db).actions, 1);
});

test('actions: good values in the forms older clients sent still work', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  await api('POST', '/api/projects', { name: 'Taxes' });
  let r = await api('POST', '/api/actions', { text: '  Gather receipts  ', context: 'Home', projectId: '1', dueDate: '2027-04-15' });
  const a = r.body.state.actions[0];
  assert.equal(a.text, 'Gather receipts');
  assert.equal(a.projectId, 1);
  assert.equal(a.dueDate, '2027-04-15');

  // Clearing: empty context, project, notes and due date.
  r = await api('PATCH', `/api/actions/${a.id}`, { context: '', projectId: '', notes: null, dueDate: '' });
  assert.equal(r.status, 200);
  const b = r.body.state.actions[0];
  assert.equal(b.context, null);
  assert.equal(b.projectId, null);
  assert.equal(b.dueDate, null);

  r = await api('PATCH', `/api/actions/${a.id}`, { status: 'done' });
  assert.equal(r.body.state.actions[0].status, 'done');
  r = await api('PATCH', `/api/actions/${a.id}`, { status: 'next' });
  assert.equal(r.body.state.actions[0].status, 'next');
});

test('projects, waiting, someday, contexts and review refuse bad values', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api, db } = app;
  await api('POST', '/api/projects', { name: 'Shed' });
  await api('POST', '/api/waiting', { text: 'Refund', who: 'Store' });
  await api('POST', '/api/someday', { text: 'Banjo' });

  await refused(api, db, 'POST', '/api/projects', { name: '  ' }, /name is required/);
  await refused(api, db, 'PATCH', '/api/projects/1', { name: '' }, /name is required/);
  await refused(api, db, 'PATCH', '/api/projects/1', { outcome: 5 }, /outcome must be text/);
  await refused(api, db, 'POST', '/api/projects/x/complete', undefined, /id must be an id/);
  await refused(api, db, 'POST', '/api/waiting', { text: 'Parcel' }, /who is required/);
  await refused(api, db, 'POST', '/api/waiting/1/convert', { projectId: 99 }, /project not found/);
  await refused(api, db, 'POST', '/api/someday', { text: 7 }, /text is required/);
  await refused(api, db, 'POST', '/api/someday/1/activate', { outcome: [] }, /outcome must be text/);
  await refused(api, db, 'POST', '/api/contexts', { name: '' }, /name is required/);
  await refused(api, db, 'POST', '/api/review/toggle', { stepId: {} }, /stepId is required/);

  // And the good paths still work.
  let r = await api('POST', '/api/waiting/1/convert', { context: 'Calls', projectId: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.actions[0].projectId, 1);
  r = await api('POST', '/api/someday/1/activate', {});
  assert.equal(r.body.state.projects.length, 2);
});

test('processing an inbox item checks everything before changing anything', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api, db } = app;
  const r0 = await api('POST', '/api/inbox', { text: 'Ask Sam about the fence' });
  const id = r0.body.item.id;
  const path = `/api/inbox/${id}/process`;

  await refused(api, db, 'POST', path, { resolution: { type: 'banana' } }, /resolution.type must be one of/);
  await refused(api, db, 'POST', path, { resolution: 'action' }, /resolution must be an object/);
  await refused(api, db, 'POST', path, { resolution: { type: 'waiting' } }, /who is required/);
  await refused(api, db, 'POST', path, { resolution: { type: 'action', projectId: 42 } }, /project not found/);
  await refused(api, db, 'POST', path, { resolution: { type: 'action', context: 3 } }, /context must be text/);
  await refused(api, db, 'POST', path, { resolution: { type: 'action', parentActionId: 'x' } }, /parentActionId must be an id/);
  assert.equal(counts(db).inbox, 1);

  const r = await api('POST', path, { resolution: { type: 'waiting', who: '  Sam ' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.waiting[0].who, 'Sam');
  assert.equal(counts(db).inbox, 0);
});

test('a typed capture can be long, but not empty', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api, db } = app;
  let r = await api('POST', '/api/inbox', { text: 'x'.repeat(15000) });
  assert.equal(r.status, 201);
  await refused(api, db, 'POST', '/api/inbox', { text: ['a'] }, /text is required/);
});
