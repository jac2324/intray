'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { createLoginLimiter } = require('./security');

// The session-signing secret is persisted next to the database (in the same
// volume-mounted /data directory), generated once on first boot and reused
// on every restart after that. Log in once and the session survives
// container restarts, redeploys, and host reboots — it only ever expires
// via the cookie's own maxAge (see index.js), not because the server
// happened to restart. If this file is ever deleted, existing sessions are
// invalidated and everyone just logs in again with AUTH_PASSWORD — nothing
// else depends on it, so that's harmless.
function getOrCreateSessionSecret(dataDir) {
  const secretPath = path.join(dataDir, '.session-secret');
  try {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing) return existing;
  } catch {
    // File doesn't exist yet — fall through and create it.
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, secret, { mode: 0o600 });
  return secret;
}

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    // Still do a comparison of equal-length buffers so this doesn't
    // short-circuit on length alone in a way that's meaningfully timing-safe.
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// The login page. Its one inline script carries the response's CSP nonce
// (see security.js); nothing else inline may run.
const escapeHtml = (v) =>
  String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// INSTANCE_LABEL (e.g. "TEST COPY") from .env: shown as a banner on every
// screen so a copy can never be mistaken for the real one. Trimmed and
// limited to 40 characters.
function cleanLabel(label) {
  return String(label || '').trim().slice(0, 40);
}

const loginPageHtml = (nonce, label = '') => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${label ? `${escapeHtml(label)} · ` : ''}Intray — Sign in</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    background-color: #F6F5F0;
    background-image: radial-gradient(rgba(32,36,44,0.07) 1px, transparent 1px);
    background-size: 22px 22px;
    color: #20242C;
    padding: 20px;
  }
  .card {
    background: #FCFBF8; border: 1px solid #E3DFD3; border-radius: 10px;
    padding: 28px 24px; width: 320px; max-width: 100%;
    box-shadow: 0 1px 2px rgba(32,36,44,0.05);
  }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p { font-size: 13px; color: #676F7D; margin: 0 0 18px; }
  input {
    width: 100%; font-size: 15px; padding: 9px 11px; border: 1px solid #E3DFD3;
    border-radius: 7px; margin-bottom: 10px; font-family: inherit; background: #F6F5F0; color: #20242C;
  }
  input:focus-visible { outline: 2px solid #3D5A99; outline-offset: 1px; }
  button {
    width: 100%; font-size: 14px; font-weight: 600; padding: 10px; border: none;
    border-radius: 7px; background: #3D5A99; color: #fff; cursor: pointer;
  }
  button:hover { background: #33497f; }
  button:focus-visible { outline: 2px solid #20242C; outline-offset: 2px; }
  .error { font-size: 12px; color: #B5573C; margin: -4px 0 10px; min-height: 14px; }
  .banner {
    position: fixed; top: 0; left: 0; right: 0; background: #B5573C; color: #fff; text-align: center;
    font: 700 13px ui-monospace, Menlo, Consolas, monospace; letter-spacing: 0.08em; padding: 6px 12px;
  }
</style>
</head>
<body>
${label ? `  <div class="banner">${escapeHtml(label)}</div>
` : ''}  <form class="card" id="f">
    <h1>Intray</h1>
    <p>Enter your password to continue.</p>
    <input type="password" id="pw" name="password" placeholder="Password" autofocus autocomplete="current-password" />
    <div class="error" id="err"></div>
    <button type="submit">Sign in</button>
  </form>
  <script nonce="${nonce}">
    document.getElementById('f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const password = document.getElementById('pw').value;
      const errEl = document.getElementById('err');
      errEl.textContent = '';
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });
        if (res.ok) {
          window.location.href = '/';
        } else if (res.status === 429) {
          const body = await res.json().catch(() => ({}));
          const m = body.retryAfterMinutes || 15;
          errEl.textContent = 'Too many wrong passwords. Try again in ' + m + ' minute' + (m === 1 ? '' : 's') + '.';
        } else {
          errEl.textContent = 'Incorrect password.';
        }
      } catch (err) {
        errEl.textContent = 'Could not reach the server.';
      }
    });
  </script>
</body>
</html>`;

function createAuthGate(authPassword, instanceLabel = '') {
  const label = cleanLabel(instanceLabel);
  return function authGate(req, res, next) {
    if (!authPassword) return next();
    if (req.path === '/api/auth/login') return next();
    if (req.path === '/api/auth/status') return next();
    if (req.session && req.session.authed) return next();
    if (req.path.startsWith('/api/')) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    // no-store: the service worker (and browser) must never keep this page,
    // or it could be shown in place of the app after you log in.
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).type('html').send(loginPageHtml(res.locals.cspNonce || '', label));
  };
}

function createAuthRouter(authPassword, limiter = createLoginLimiter(), instanceLabel = '') {
  const label = cleanLabel(instanceLabel);
  const express = require('express');
  const router = express.Router();

  router.get('/status', (req, res) => {
    res.json({
      authRequired: !!authPassword,
      authed: !authPassword || !!(req.session && req.session.authed),
      // Whether this request arrived over HTTPS (directly or via a proxy
      // such as Tailscale Serve that says so). When true, the login cookie
      // is marked Secure.
      https: req.secure,
      instanceLabel: label,
    });
  });

  router.post('/login', limiter.check, (req, res) => {
    const { password } = req.body || {};
    if (!authPassword) {
      return res.json({ ok: true });
    }
    if (typeof password === 'string' && timingSafeEqual(password, authPassword)) {
      limiter.succeeded(req);
      req.session.authed = true;
      return res.json({ ok: true });
    }
    limiter.failed(req);
    return res.status(401).json({ error: 'invalid_password' });
  });

  router.post('/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
  });

  return router;
}

module.exports = { getOrCreateSessionSecret, createAuthGate, createAuthRouter };
