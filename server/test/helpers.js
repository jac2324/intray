'use strict';

// Shared helpers for the automated tests. Every test gets its own brand-new
// temporary folder and random encryption key, so the tests can never touch
// a real data folder (they don't read .env at all).

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3-multiple-ciphers');

const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');

const tempDirs = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intray-test-'));
  tempDirs.push(dir);
  return dir;
}
// Tidy up every throwaway folder when the test file finishes.
process.on('exit', () => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A leftover temp folder is harmless.
    }
  }
});

function newKey() {
  return crypto.randomBytes(32).toString('hex');
}

// Opens an encrypted SQLite file directly, the same way db.js does, without
// running the app's schema or migrations — used to build "old" databases.
function openRaw(file, key) {
  const db = new Database(file);
  db.pragma(`cipher='sqlcipher'`);
  db.pragma(`key="x'${key}'"`);
  return db;
}

// Starts the real app on a random free port against a throwaway database.
// Returns { url, db, dataDir, key, api, close }.
async function startApp({ authPassword = '', instanceLabel = '', dataDir = makeTempDir(), key = newKey() } = {}) {
  const db = openDatabase({ dataDir, encryptionKey: key });
  const app = createApp({ db, dataDir, authPassword, instanceLabel });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${server.address().port}`;

  // Small fetch wrapper: api('POST', '/api/inbox', { text }) -> { status, body }
  const api = async (method, urlPath, body, headers = {}) => {
    const opts = { method, headers: { ...headers } };
    if (body !== undefined) {
      if (Buffer.isBuffer(body)) {
        opts.body = body;
      } else {
        opts.body = JSON.stringify(body);
        opts.headers['Content-Type'] = 'application/json';
      }
    }
    const res = await fetch(url + urlPath, opts);
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed, headers: res.headers };
  };

  const close = async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  };

  return { url, db, dataDir, key, api, close };
}

// The same five numbers the deploy check prints.
function counts(db) {
  const n = (t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
  return {
    projects: n('projects'),
    actions: n('actions'),
    inbox: n('inbox_items'),
    waiting: n('waiting_items'),
    someday: n('someday_items'),
  };
}

module.exports = { makeTempDir, newKey, openRaw, startApp, counts };
