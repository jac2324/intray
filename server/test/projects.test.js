'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { startApp } = require('./helpers');

test('complete a project, then reopen it', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  let r = await api('POST', '/api/projects', { name: 'Bathroom', outcome: 'Usable' });
  const id = r.body.state.projects[0].id;
  await api('POST', '/api/actions', { text: 'Still open', projectId: id });

  r = await api('POST', `/api/projects/${id}/complete`);
  let p = r.body.state.projects[0];
  assert.equal(p.status, 'completed');
  assert.ok(p.completedAt);
  // Its open action is untouched and still points at the project.
  assert.equal(r.body.state.actions[0].projectId, id);
  assert.equal(r.body.state.actions[0].status, 'next');

  r = await api('POST', `/api/projects/${id}/reopen`);
  p = r.body.state.projects[0];
  assert.equal(p.status, 'active');
  assert.equal(p.completedAt, null);
  assert.equal(p.outcome, 'Usable');

  r = await api('POST', '/api/projects/999/reopen');
  assert.equal(r.status, 404);
});

test('edit a project name, outcome and due date', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  let r = await api('POST', '/api/projects', { name: 'Taxes' });
  const id = r.body.state.projects[0].id;
  r = await api('PATCH', `/api/projects/${id}`, { name: 'Taxes 2026', dueDate: '2027-04-15' });
  assert.equal(r.body.state.projects[0].name, 'Taxes 2026');
  assert.equal(r.body.state.projects[0].dueDate, '2027-04-15');
  r = await api('PATCH', `/api/projects/${id}`, { dueDate: 'April' });
  assert.equal(r.status, 400);
});
