'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { startApp } = require('./helpers');

test('with AUTH_PASSWORD set, nothing is reachable until you sign in', async (t) => {
  const app = await startApp({ authPassword: 'correct horse' });
  t.after(app.close);
  const { api, url } = app;

  let r = await api('GET', '/api/state');
  assert.equal(r.status, 401);

  const page = await fetch(url + '/');
  assert.match(await page.text(), /Enter your password/);

  r = await api('POST', '/api/auth/login', { password: 'wrong' });
  assert.equal(r.status, 401);

  r = await api('POST', '/api/auth/login', { password: 'correct horse' });
  assert.equal(r.status, 200);
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

  r = await api('GET', '/api/state', undefined, { Cookie: cookie });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.inbox));
});

test('with no AUTH_PASSWORD the API is open', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const r = await app.api('GET', '/api/auth/status');
  assert.deepEqual(r.body, { authRequired: false, authed: true, https: false, instanceLabel: '' });
});
