'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { startApp } = require('./helpers');
const { createLoginLimiter, MAX_FAILURES, WINDOW_MS } = require('../src/security');

test('wrong passwords are limited, and a lockout wears off', async () => {
  let t = 1_000_000;
  const limiter = createLoginLimiter({ now: () => t });
  const req = (addr) => ({ socket: { remoteAddress: addr } });
  const run = (addr) => {
    let status = 200;
    let body;
    const res = { setHeader() {}, status(s) { status = s; return this; }, json(b) { body = b; return this; } };
    limiter.check(req(addr), res, () => {});
    return { status, body };
  };

  for (let i = 0; i < MAX_FAILURES; i++) {
    assert.equal(run('10.0.0.5').status, 200);
    limiter.failed(req('10.0.0.5'));
  }
  const locked = run('10.0.0.5');
  assert.equal(locked.status, 429);
  assert.equal(locked.body.retryAfterMinutes, 15);
  assert.equal(run('10.0.0.6').status, 200, 'another device is not locked out');

  t += WINDOW_MS - 60_000;
  assert.equal(run('10.0.0.5').status, 429);
  t += 60_000;
  assert.equal(run('10.0.0.5').status, 200, 'unlocked once the window has passed');
});

test('a correct password clears earlier wrong guesses', () => {
  const limiter = createLoginLimiter();
  const req = { socket: { remoteAddress: '10.0.0.7' } };
  for (let i = 0; i < MAX_FAILURES - 1; i++) limiter.failed(req);
  limiter.succeeded(req);
  limiter.failed(req);
  let status = 200;
  limiter.check(req, { setHeader() {}, status(s) { status = s; return this; }, json() { return this; } }, () => {});
  assert.equal(status, 200);
});

test('the login route locks out after too many wrong passwords', async (t) => {
  const app = await startApp({ authPassword: 'correct horse' });
  t.after(app.close);
  const { api } = app;
  for (let i = 0; i < MAX_FAILURES; i++) {
    const r = await api('POST', '/api/auth/login', { password: `guess ${i}` });
    assert.equal(r.status, 401);
  }
  let r = await api('POST', '/api/auth/login', { password: 'correct horse' });
  assert.equal(r.status, 429, 'even the right password waits out the lockout');
  assert.ok(Number(r.headers.get ? r.headers.get('retry-after') : r.headers['retry-after']) > 0);
});

test('security headers are sent, and the login page script carries the nonce', async (t) => {
  const app = await startApp({ authPassword: 'pw' });
  t.after(app.close);
  const res = await fetch(`${app.url}/`);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  const nonce = /'nonce-([^']+)'/.exec(csp)[1];
  const html = await res.text();
  assert.ok(html.includes(`<script nonce="${nonce}">`), 'login script has this response\'s nonce');
});

test('the login cookie is Secure behind HTTPS and not over plain HTTP', async (t) => {
  const app = await startApp({ authPassword: 'pw' });
  t.after(app.close);
  const login = (headers) =>
    fetch(`${app.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ password: 'pw' }),
    });
  const plain = (await login({})).headers.get('set-cookie');
  assert.ok(plain && !/;\s*secure/i.test(plain), plain);
  const https = (await login({ 'X-Forwarded-Proto': 'https' })).headers.get('set-cookie');
  assert.match(https, /;\s*secure/i);
});

test('/api/info says whether a password is required', async (t) => {
  const open = await startApp();
  t.after(open.close);
  assert.equal((await open.api('GET', '/api/info')).body.passwordRequired, false);
  const locked = await startApp({ authPassword: 'pw' });
  t.after(locked.close);
  // Behind the password, info needs a login first.
  assert.equal((await locked.api('GET', '/api/info')).status, 401);
});

test('cache rules: the login page and data are never stored, the app page is always rechecked', async (t) => {
  const locked = await startApp({ authPassword: 'pw' });
  t.after(locked.close);
  const login = await fetch(`${locked.url}/`);
  assert.equal(login.headers.get('cache-control'), 'no-store', 'login page');
  const denied = await fetch(`${locked.url}/api/state`);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('cache-control'), 'no-store', 'refused API call');

  const open = await startApp();
  t.after(open.close);
  const data = await fetch(`${open.url}/api/state`);
  assert.equal(data.status, 200);
  assert.equal(data.headers.get('cache-control'), 'no-store', 'API data');
  // The app page (or, with no built app in the tests, its 404) must be
  // revalidated every time, so an update shows on the next open.
  const page = await fetch(`${open.url}/projects`);
  assert.equal(page.headers.get('cache-control'), 'no-cache', 'app page');
});

test('/api/auth/status says whether the connection counts as HTTPS', async (t) => {
  const app = await startApp({ authPassword: 'pw' });
  t.after(app.close);
  const plain = await (await fetch(`${app.url}/api/auth/status`)).json();
  assert.equal(plain.https, false);
  const proxied = await (await fetch(`${app.url}/api/auth/status`, { headers: { 'X-Forwarded-Proto': 'https' } })).json();
  assert.equal(proxied.https, true);
});

test('INSTANCE_LABEL shows on the login page and in /api/auth/status, escaped', async (t) => {
  const app = await startApp({ authPassword: 'pw', instanceLabel: '  TEST <b>COPY</b>  ' });
  t.after(app.close);
  const html = await (await fetch(`${app.url}/`)).text();
  assert.ok(html.includes('<div class="banner">TEST &lt;b&gt;COPY&lt;/b&gt;</div>'));
  assert.ok(!html.includes('<b>COPY</b>'));
  const status = await (await fetch(`${app.url}/api/auth/status`)).json();
  assert.equal(status.instanceLabel, 'TEST <b>COPY</b>');

  const plain = await startApp({ authPassword: 'pw' });
  t.after(plain.close);
  assert.ok(!(await (await fetch(`${plain.url}/`)).text()).includes('class="banner"'));
});
