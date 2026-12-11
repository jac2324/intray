#!/usr/bin/env bash
# Update Intray on the server (the Pi) in one go:
#
#   1. count your projects / actions / inbox / waiting / someday
#   2. stop the app and copy the whole data folder to ~/intray-backup-<time>
#   3. download the new code and rebuild
#   4. count again and say clearly whether anything changed
#
# Run it on the Pi with:   bash ~/intray/scripts/deploy.sh
#
# It stops before touching anything if the folder has local edits, or if the
# app isn't running. If anything goes wrong after the app is stopped and
# before the new version starts, it starts the old version again.

set -euo pipefail

cd "$(dirname "$0")/.."

CONTAINER="${INTRAY_CONTAINER:-intray}"
BACKUP_ROOT="${INTRAY_BACKUP_ROOT:-$HOME}"

# The data folder can contain files the container (root) created, so the
# backup copy uses sudo when it's available.
SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

step() { printf '\n==> %s\n' "$*"; }
stop_here() {
  printf '\n*** STOPPED: %s\n' "$*" >&2
  exit 1
}

# Prints the five counts as one line of JSON. Read-only: it opens the
# database inside the running container with the container's own key.
counts() {
  docker exec -i -w /app/server "$CONTAINER" node - <<'JS'
const Database = require('better-sqlite3-multiple-ciphers');
const db = new Database('/data/intray.db', { readonly: true });
db.pragma("cipher='sqlcipher'");
db.pragma(`key="x'${process.env.DB_ENCRYPTION_KEY}'"`);
const n = (t) => db.prepare('SELECT COUNT(*) AS c FROM ' + t).get().c;
console.log(JSON.stringify({ projects: n('projects'), actions: n('actions'), inbox: n('inbox_items'), waiting: n('waiting_items'), someday: n('someday_items') }));
JS
}

# --- 1. Safety checks ---------------------------------------------------------

step "Checking the Intray folder"
if [ -n "$(git status --porcelain)" ]; then
  git status --short
  stop_here "this folder has local changes (listed above). Nothing was changed. Send the list to Claude."
fi

if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)" != "true" ]; then
  stop_here "the app isn't running, so the before/after check can't be done. Start it with: docker compose up -d"
fi

git fetch --quiet
OLD_COMMIT="$(git rev-parse --short HEAD)"
NEW_COMMIT="$(git rev-parse --short '@{u}')"
RUNNING_VERSION="$(docker exec "$CONTAINER" printenv INTRAY_VERSION 2>/dev/null || true)"

echo "Code in this folder:  $(git log -1 --format='%h %s' HEAD)"
echo "Newest on GitHub:     $(git log -1 --format='%h %s' '@{u}')"
echo "App currently built:  ${RUNNING_VERSION:-unknown}"

# .env holds the database key, and backup folders hold a full copy of your
# (encrypted) data and the login-cookie secret: keep them owner-only. The
# app itself does the same for data/ each time it starts.
step "Making the key file and backup folders private"
if [ -f .env ]; then
  if [ -O .env ]; then
    chmod 600 .env
  else
    echo "Note: .env isn't owned by $(id -un), so its permissions were left alone."
  fi
fi
for d in "$BACKUP_ROOT"/intray-backup-*; do
  if [ -d "$d" ] && [ -O "$d" ]; then chmod 700 "$d"; fi
done
ls -ld .env "$BACKUP_ROOT"/intray-backup-* 2>/dev/null || true

if [ "$OLD_COMMIT" = "$NEW_COMMIT" ] && [ "${RUNNING_VERSION%% *}" = "$OLD_COMMIT" ]; then
  step "Already up to date — nothing to do."
  exit 0
fi

# --- 2. Count, stop, back up ------------------------------------------------------

step "Counting your data (before)"
BEFORE="$(counts)"
echo "$BEFORE"

step "Stopping the app"
docker compose stop

# From here until the new version is up, any failure restarts the old one.
restart_old() {
  printf '\n*** Something went wrong — starting the old version again.\n' >&2
  docker compose start || true
}
trap restart_old ERR

BACKUP_DIR="$BACKUP_ROOT/intray-backup-$(date +%Y%m%d-%H%M%S)"
step "Backing up the data folder to $BACKUP_DIR"
if [ -n "$SUDO" ]; then echo "(It may ask for your Pi password. Nothing shows while you type it — that's normal.)"; fi
$SUDO cp -a data "$BACKUP_DIR"
$SUDO chmod 700 "$BACKUP_DIR"
if ! $SUDO test -s "$BACKUP_DIR/intray.db"; then
  false # triggers restart_old
fi
$SUDO ls -la "$BACKUP_DIR"

# --- 3. Update and rebuild --------------------------------------------------------

if [ "$OLD_COMMIT" != "$NEW_COMMIT" ]; then
  step "Downloading the new code"
  git pull --ff-only
fi

INTRAY_VERSION="$(git log -1 --format='%h (%cs)')"
export INTRAY_VERSION
step "Rebuilding and starting version $INTRAY_VERSION (this can take a few minutes)"
docker compose up -d --build
trap - ERR

# --- 4. Check -------------------------------------------------------------------

step "Waiting for the app to start"
AFTER=""
for _ in $(seq 1 30); do
  if AFTER="$(counts 2>/dev/null)"; then break; fi
  AFTER=""
  sleep 2
done
if [ -z "$AFTER" ]; then
  docker compose logs --tail 30 || true
  stop_here "the new version didn't start within a minute (log above). Your backup is in $BACKUP_DIR. Send this output to Claude."
fi

step "Counting your data (after)"
echo "before: $BEFORE"
echo "after:  $AFTER"

if [ "$BEFORE" = "$AFTER" ]; then
  step "All good: version $INTRAY_VERSION is running and every count matches."
  echo "Backup of the old data: $BACKUP_DIR"
  exit 0
fi

cat >&2 <<EOF

*** THE COUNTS CHANGED. Don't use the app until this is checked.
    (If only "inbox" went up because you captured something on your phone
    during the update, that's fine.)

    Your data from before the update is safe in:
      $BACKUP_DIR

    Send this whole output to Claude. To go back to the old version and
    data yourself, run these one at a time in ~/intray:
      docker compose stop
      sudo mv data data-after-update
      sudo cp -a $BACKUP_DIR data
      git checkout $OLD_COMMIT
      docker compose up -d --build
    (Before updating again later, run: git checkout main)
EOF
exit 1
