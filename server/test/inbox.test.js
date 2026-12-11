'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { startApp, counts } = require('./helpers');

async function capture(api, text) {
  const res = await api('POST', '/api/inbox', { text });
  assert.equal(res.status, 201);
  return res.body.state.inbox.find((i) => i.text === text);
}

test('the clarify flow sends each answer to the right place', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;

  const a = await capture(api, 'Pay water bill');
  const b = await capture(api, 'Junk mail');
  const c = await capture(api, 'Learn to weld');
  const d = await capture(api, 'Quote from plumber');
  const e = await capture(api, 'Book dentist');

  let r = await api('POST', `/api/inbox/${a.id}/process`, { resolution: { type: 'done' } });
  assert.equal(r.status, 200);
  const quick = r.body.state.actions.find((x) => x.text === 'Pay water bill');
  assert.equal(quick.status, 'done');
  assert.equal(quick.quickDone, true);
  assert.equal(quick.createdAt, a.createdAt, 'keeps the capture time');

  r = await api('POST', `/api/inbox/${b.id}/process`, { resolution: { type: 'trash' } });
  assert.ok(!r.body.state.actions.some((x) => x.text === 'Junk mail'), 'trash leaves no record');

  r = await api('POST', `/api/inbox/${c.id}/process`, { resolution: { type: 'someday' } });
  assert.ok(r.body.state.someday.some((x) => x.text === 'Learn to weld'));

  // Waiting needs a "who"; a refused request must leave the item in the inbox.
  r = await api('POST', `/api/inbox/${d.id}/process`, { resolution: { type: 'waiting' } });
  assert.equal(r.status, 400);
  r = await api('GET', '/api/state');
  assert.ok(r.body.inbox.some((x) => x.id === d.id), 'still in inbox after a refused process');
  r = await api('POST', `/api/inbox/${d.id}/process`, { resolution: { type: 'waiting', who: 'Sam' } });
  assert.equal(r.body.state.waiting[0].who, 'Sam');

  r = await api('POST', `/api/inbox/${e.id}/process`, {
    resolution: { type: 'action', text: 'Call the dentist', context: 'Calls', newProjectName: 'Health' },
  });
  const action = r.body.state.actions.find((x) => x.text === 'Call the dentist');
  const project = r.body.state.projects.find((p) => p.name === 'Health');
  assert.equal(action.projectId, project.id);
  assert.equal(action.quickDone, false);

  assert.equal(r.body.state.inbox.length, 0);
});

test('attaching an inbox item to an action inherits its project', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  await api('POST', '/api/projects', { name: 'Bathroom' });
  let r = await api('POST', '/api/actions', { text: 'Get quotes', projectId: 1 });
  const parentId = r.body.id;
  const item = await capture(api, 'Ask Sam');
  r = await api('POST', `/api/inbox/${item.id}/process`, {
    resolution: { type: 'action', text: 'Ask Sam', parentActionId: parentId, projectId: 999 },
  });
  const child = r.body.state.actions.find((x) => x.text === 'Ask Sam');
  assert.equal(child.parentActionId, parentId);
  assert.equal(child.projectId, 1);
});

test('voice notes: upload once even when retried, then keep or delete', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api, db } = app;
  const audio = Buffer.from('fake-audio-bytes');
  const headers = { 'Content-Type': 'audio/webm', 'X-Client-Id': 'vn-1', 'X-Duration-Ms': '4000' };

  let r = await api('POST', '/api/inbox/audio', audio, headers);
  assert.equal(r.status, 201);
  r = await api('POST', '/api/inbox/audio', audio, headers); // the phone retries
  assert.equal(r.body.duplicate, true);
  assert.equal(r.body.state.inbox.length, 1, 'no duplicate inbox item');

  const item = r.body.state.inbox[0];
  assert.ok(item.voiceNoteId);
  const audioRes = await fetch(app.url + `/api/voice-notes/${item.voiceNoteId}/audio`);
  assert.equal(Buffer.from(await audioRes.arrayBuffer()).toString(), 'fake-audio-bytes');

  // A voice note can't become an action without typed text.
  r = await api('POST', `/api/inbox/${item.id}/process`, { resolution: { type: 'someday' } });
  assert.equal(r.status, 400);

  r = await api('POST', `/api/inbox/${item.id}/process`, {
    resolution: { type: 'someday', text: 'Build a shed', keepRecording: true },
  });
  assert.equal(r.body.state.savedRecordings.length, 1);
  assert.equal(r.body.state.savedRecordings[0].keptLabel, 'Someday: Build a shed');

  // A second note processed without keeping it leaves no audio behind.
  r = await api('POST', '/api/inbox/audio', audio, { ...headers, 'X-Client-Id': 'vn-2' });
  const second = r.body.state.inbox[0];
  r = await api('POST', `/api/inbox/${second.id}/process`, { resolution: { type: 'trash' } });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM voice_notes').get().c, 1);

  r = await api('DELETE', `/api/voice-notes/${r.body.state.savedRecordings[0].id}`);
  assert.equal(r.body.state.savedRecordings.length, 0);
  assert.deepEqual(counts(db).inbox, 0);
});

test('an oversized voice note is refused with 413, not 500', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const big = Buffer.alloc(11 * 1024 * 1024);
  const r = await app.api('POST', '/api/inbox/audio', big, { 'Content-Type': 'audio/webm' });
  assert.equal(r.status, 413);
});

test('a typed capture retried by the phone is only added once', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const { api } = app;
  let r = await api('POST', '/api/inbox', { text: 'Call mum', clientId: 'cap-1' });
  assert.equal(r.status, 201);
  r = await api('POST', '/api/inbox', { text: 'Call mum', clientId: 'cap-1' }); // response was lost; phone retries
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicate, true);
  assert.equal(r.body.state.inbox.length, 1);

  // Even after the item is processed, a late retry doesn't bring it back.
  await api('POST', `/api/inbox/${r.body.state.inbox[0].id}/process`, { resolution: { type: 'trash' } });
  r = await api('POST', '/api/inbox', { text: 'Call mum', clientId: 'cap-1' });
  assert.equal(r.body.state.inbox.length, 0);

  // Captures without an id (older clients) still work.
  r = await api('POST', '/api/inbox', { text: 'No id' });
  assert.equal(r.status, 201);
  r = await api('POST', '/api/inbox', { text: '   ' });
  assert.equal(r.status, 400);
});
