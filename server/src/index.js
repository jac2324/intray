'use strict';

require('dotenv').config();

const path = require('path');

const { openDatabase } = require('./db');
const { createApp } = require('./app');
const { startDailyBackups, listBackups } = require('./backup');
const { makeDataDirPrivate } = require('./permissions');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.resolve(process.cwd(), process.env.DATA_DIR || './data');
const AUTH_PASSWORD = process.env.AUTH_PASSWORD || '';
const DB_ENCRYPTION_KEY = process.env.DB_ENCRYPTION_KEY || '';

// Anything the server creates from here on (database working files,
// backups, the session secret) is readable by its owner only.
process.umask(0o077);
makeDataDirPrivate(DATA_DIR);

let db;
try {
  db = openDatabase({ dataDir: DATA_DIR, encryptionKey: DB_ENCRYPTION_KEY });
} catch (err) {
  console.error('\nFailed to open the database:\n  ' + err.message + '\n');
  process.exit(1);
}

if (!AUTH_PASSWORD) {
  console.warn(
    '\n[intray] AUTH_PASSWORD is not set — the app is running with NO authentication.\n' +
      '[intray] This is fine on a trusted local/LAN network, but do not expose it to the internet like this.\n'
  );
}

startDailyBackups(db, { dataDir: DATA_DIR, encryptionKey: DB_ENCRYPTION_KEY });

const app = createApp({
  db,
  dataDir: DATA_DIR,
  authPassword: AUTH_PASSWORD,
  instanceLabel: process.env.INSTANCE_LABEL || '',
  appInfo: () => {
    const backups = listBackups(DATA_DIR);
    return {
      version: process.env.INTRAY_VERSION || null,
      lastBackupAt: backups.length ? backups[0].takenAt : null,
      backupCount: backups.length,
    };
  },
});

app.listen(PORT, () => {
  console.log(`[intray] listening on http://localhost:${PORT}`);
  console.log(`[intray] data directory: ${DATA_DIR}`);
});

function shutdown() {
  try {
    db.close();
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
