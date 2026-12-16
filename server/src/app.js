'use strict';

const path = require('path');
const express = require('express');
const cookieSession = require('cookie-session');

const { getOrCreateSessionSecret, createAuthGate, createAuthRouter } = require('./auth');
const { securityHeaders, createLoginLimiter } = require('./security');

// Builds the Express app around an already-open database. Kept separate
// from index.js (which reads .env, opens the real database and listens on
// a port) so the automated tests can run the exact same app against a
// throwaway database.
function createApp({ db, dataDir, authPassword = '', instanceLabel = '', appInfo = () => ({}), loginLimiter = createLoginLimiter() }) {
  const app = express();
  app.disable('x-powered-by');
  // Behind HTTPS (Tailscale Serve) the app receives plain HTTP from the
  // proxy, which says "https" in X-Forwarded-Proto. Trusting that lets the
  // login cookie be marked Secure there. A faked header can only make the
  // sender's own cookie Secure; the guess limit deliberately ignores
  // forwarded addresses (see security.js), and nothing else uses req.ip.
  app.set('trust proxy', true);
  app.use(securityHeaders);
  app.use(express.json());
  app.use(
    cookieSession({
      name: 'intray.sid',
      // Persisted in /data, not regenerated per boot — see auth.js. Combined
      // with a long maxAge, this means logging in once is enough as long as
      // you open the app at least occasionally (cookie-session resends the
      // cookie, with a refreshed expiry, on every response).
      secret: getOrCreateSessionSecret(dataDir),
      maxAge: 180 * 24 * 60 * 60 * 1000, // 180 days
      sameSite: 'lax',
      httpOnly: true,
    })
  );
  // Over HTTPS, the login cookie is only ever sent over HTTPS.
  app.use((req, res, next) => {
    if (req.sessionOptions) req.sessionOptions.secure = req.secure;
    next();
  });

  // Live data is never stored by the browser (or the service worker).
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use(createAuthGate(authPassword, instanceLabel));
  app.use('/api/auth', createAuthRouter(authPassword, loginLimiter, instanceLabel));

  // When the last automatic backup was taken (and, once the deploy script
  // sets it, which version is running). Shown at the bottom of the Review tab.
  // Also says whether a password is required, so the Review tab can warn
  // when it isn't.
  app.get('/api/info', (req, res) => res.json({ ...appInfo(), passwordRequired: !!authPassword }));

  app.use('/api/state', require('./routes/stateRoute')(db));
  app.use('/api/inbox', require('./routes/inbox')(db));
  app.use('/api/voice-notes', require('./routes/voiceNotes')(db));
  app.use('/api/actions', require('./routes/actions')(db));
  app.use('/api/projects', require('./routes/projects')(db));
  app.use('/api/waiting', require('./routes/waiting')(db));
  app.use('/api/someday', require('./routes/someday')(db));
  app.use('/api/contexts', require('./routes/contexts')(db));
  app.use('/api/review', require('./routes/review')(db));

  // Serve the built frontend (client/dist, produced by `npm run build`).
  const clientDist = path.resolve(__dirname, '../../client/dist');
  app.use(
    express.static(clientDist, {
      setHeaders(res, filePath) {
        // Vite's hashed files never change: cache them for a year. The page
        // itself must always be checked, or an update wouldn't show.
        if (/[\\/]assets[\\/]/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    })
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(clientDist, 'index.html'), (err) => {
      // No built frontend (e.g. in the tests) — not an error worth a 500.
      if (err) res.status(404).end();
    });
  });

  // Basic JSON error handler for anything that throws in a route.
  app.use((err, req, res, next) => {
    // Client errors raised by middleware (e.g. body-parser's 413 for an
    // oversized voice note, or 400 for malformed JSON) keep their status. The
    // client retries queued voice notes on 5xx, so reporting these as 500
    // would make it retry a rejected upload forever.
    const status = err.status || err.statusCode;
    if (status >= 400 && status < 500) {
      return res.status(status).json({ error: err.publicMessage || err.type || 'bad_request' });
    }
    console.error(err);
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

module.exports = { createApp };
