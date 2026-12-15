'use strict';

// Login hardening and standard browser security headers.

const crypto = require('crypto');

// --- Security headers ---------------------------------------------------------
//
// Sent on every response. The Content-Security-Policy only allows the app's
// own files (no outside scripts, frames or connections), so even if some
// text you typed were ever rendered as HTML it couldn't load or run code.
// Inline style attributes are allowed (the React UI uses them); inline
// scripts are not, except the login page's one script, which carries a
// per-response nonce (res.locals.cspNonce).
function securityHeaders(req, res, next) {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.locals.cspNonce = nonce;
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "connect-src 'self'",
      "worker-src 'self'",
      "manifest-src 'self'",
      "font-src 'self' data:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ')
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // The mic is used for voice notes; nothing else is.
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=(), payment=(), usb=()');
  next();
}

// --- Limit on password guesses ------------------------------------------------
//
// After MAX_FAILURES wrong passwords from one address within WINDOW_MS, that
// address is refused (429) until the oldest of those failures is WINDOW_MS
// old. A correct password clears the address's record. A separate overall cap
// (GLOBAL_MAX_FAILURES across all addresses) stops guessing spread over many
// devices. Kept in memory: a restart clears it, which is fine.
//
// The address is the connection's own (req.socket.remoteAddress), never
// X-Forwarded-For, which anyone can fake. Behind a proxy such as Tailscale
// Serve every request shares one address, so the limit then applies to all
// login attempts together, which suits a single-user app.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const GLOBAL_MAX_FAILURES = 50;

function createLoginLimiter({ now = () => Date.now() } = {}) {
  const failures = new Map(); // address -> [timestamps]
  let all = []; // timestamps of every failure

  const prune = (list, t) => list.filter((x) => t - x < WINDOW_MS);

  function retryAfterMs(address) {
    const t = now();
    all = prune(all, t);
    const mine = prune(failures.get(address) || [], t);
    if (mine.length) failures.set(address, mine);
    else failures.delete(address);
    let wait = 0;
    if (mine.length >= MAX_FAILURES) wait = Math.max(wait, mine[0] + WINDOW_MS - t);
    if (all.length >= GLOBAL_MAX_FAILURES) wait = Math.max(wait, all[0] + WINDOW_MS - t);
    return wait;
  }

  return {
    // Middleware for the login route: refuses while the address is locked out.
    check(req, res, next) {
      const wait = retryAfterMs(req.socket.remoteAddress);
      if (wait > 0) {
        const minutes = Math.ceil(wait / 60000);
        res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
        return res.status(429).json({ error: 'too_many_attempts', retryAfterMinutes: minutes });
      }
      return next();
    },
    failed(req) {
      const t = now();
      const address = req.socket.remoteAddress;
      failures.set(address, [...(failures.get(address) || []), t]);
      all.push(t);
    },
    succeeded(req) {
      failures.delete(req.socket.remoteAddress);
    },
  };
}

module.exports = { securityHeaders, createLoginLimiter, WINDOW_MS, MAX_FAILURES, GLOBAL_MAX_FAILURES };
