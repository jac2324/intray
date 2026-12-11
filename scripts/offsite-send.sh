#!/usr/bin/env bash
# Sends the newest automatic backup to the PC, for the off-Pi copy.
#
# This is NOT something you run by hand. It's the only command the PC's
# backup key is allowed to run on the Pi: its line in ~/.ssh/authorized_keys
# starts with  command="bash /home/<you>/intray/scripts/offsite-send.sh",restrict
# so whatever the key asks for, this runs instead, with no shell, no port
# forwarding and no terminal.
#
# It writes the newest snapshot from data/backups to stdout as a one-file
# tar archive (the tar header carries its name and time). The snapshot is
# encrypted with the database key, which never leaves the Pi. The files are
# owner-only and written by the container, so they're read through it; if
# the app isn't running this fails, and the PC reports that.

set -euo pipefail

CONTAINER="${INTRAY_CONTAINER:-intray}"

names="$(docker exec "$CONTAINER" ls -1 /data/backups)" || {
  echo "couldn't read the backups: is the Intray app running on the Pi?" >&2
  exit 3
}
newest="$(printf '%s\n' "$names" | grep -E '^intray-[0-9]{8}-[0-9]{6}-[0-9]{3}-(daily|startup)\.db$' | sort | tail -n 1 || true)"
if [ -z "$newest" ]; then
  echo "there are no automatic backups in data/backups yet" >&2
  exit 4
fi

exec docker exec "$CONTAINER" tar -C /data/backups -cf - "$newest"
