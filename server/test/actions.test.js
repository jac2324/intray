'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { startApp } = require('./helpers');

test('complete, undo, edit and delete an action', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;

  let r = await api('POST', '/api/actions', { text: 'Buy grout', context: 'Errands' });
  assert.equal(r.status, 201);
  const id = r.body.id;

  r = await api('PATCH', `/api/actions/${id}`, { status: 'done' });
  let a = r.body.state.actions.find((x) => x.id === id);
  assert.equal(a.status, 'done');
  assert.ok(a.completedAt);

  r = await api('PATCH', `/api/actions/${id}`, { status: 'next' });
  a = r.body.state.actions.find((x) => x.id === id);
  assert.equal(a.status, 'next');
  assert.equal(a.completedAt, null);

  r = await api('PATCH', `/api/actions/${id}`, { text: 'Buy white grout', notes: 'Sanded', dueDate: '2026-12-24' });
  a = r.body.state.actions.find((x) => x.id === id);
  assert.equal(a.text, 'Buy white grout');
  assert.equal(a.notes, 'Sanded');
  assert.equal(a.dueDate, '2026-12-24');
  assert.equal(a.context, 'Errands', 'fields not sent are left alone');

  r = await api('PATCH', `/api/actions/${id}`, { dueDate: '24/12/2026' });
  assert.equal(r.status, 400);

  r = await api('DELETE', `/api/actions/${id}`);
  assert.equal(r.body.state.actions.length, 0);
});

test('undoing a 2-minute item turns it into an ordinary next action', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  let r = await api('POST', '/api/inbox', { text: 'Reply to Sam' });
  r = await api('POST', `/api/inbox/${r.body.state.inbox[0].id}/process`, { resolution: { type: 'done' } });
  const id = r.body.state.actions[0].id;
  r = await api('PATCH', `/api/actions/${id}`, { status: 'next' });
  assert.equal(r.body.state.actions[0].quickDone, false);
});

test('deleting an action deletes its whole subtree', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  let r = await api('POST', '/api/actions', { text: 'Parent' });
  const parent = r.body.id;
  r = await api('POST', '/api/actions', { text: 'Child', parentActionId: parent });
  await api('POST', '/api/actions', { text: 'Grandchild', parentActionId: r.body.id });
  await api('POST', '/api/actions', { text: 'Unrelated' });
  r = await api('DELETE', `/api/actions/${parent}`);
  assert.deepEqual(r.body.state.actions.map((a) => a.text), ['Unrelated']);
});

test('a sub-action always takes its parent\'s project when created', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  await api('POST', '/api/projects', { name: 'One' });
  await api('POST', '/api/projects', { name: 'Two' });
  let r = await api('POST', '/api/actions', { text: 'Parent', projectId: 1 });
  r = await api('POST', '/api/actions', { text: 'Child', parentActionId: r.body.id, projectId: 2 });
  assert.equal(r.body.state.actions.find((a) => a.text === 'Child').projectId, 1);
});

test('moving an action to another project takes its sub-actions along', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  await api('POST', '/api/projects', { name: 'One' });
  await api('POST', '/api/projects', { name: 'Two' });
  let r = await api('POST', '/api/actions', { text: 'Parent', projectId: 1 });
  const parent = r.body.id;
  r = await api('POST', '/api/actions', { text: 'Child', parentActionId: parent });
  await api('POST', '/api/actions', { text: 'Grandchild', parentActionId: r.body.id });
  await api('POST', '/api/actions', { text: 'Elsewhere', projectId: 1 });

  r = await api('PATCH', `/api/actions/${parent}`, { projectId: 2 });
  const byText = Object.fromEntries(r.body.state.actions.map((a) => [a.text, a.projectId]));
  assert.deepEqual(byText, { Parent: 2, Child: 2, Grandchild: 2, Elsewhere: 1 });

  r = await api('PATCH', `/api/actions/${parent}`, { projectId: null });
  assert.ok(r.body.state.actions.filter((a) => a.text !== 'Elsewhere').every((a) => a.projectId === null));
});

test('a projectId sent for a sub-action is ignored', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  await api('POST', '/api/projects', { name: 'One' });
  await api('POST', '/api/projects', { name: 'Two' });
  let r = await api('POST', '/api/actions', { text: 'Parent', projectId: 1 });
  r = await api('POST', '/api/actions', { text: 'Child', parentActionId: r.body.id });
  r = await api('PATCH', `/api/actions/${r.body.id}`, { projectId: 2, text: 'Child renamed' });
  const child = r.body.state.actions.find((a) => a.text === 'Child renamed');
  assert.equal(child.projectId, 1);
});
