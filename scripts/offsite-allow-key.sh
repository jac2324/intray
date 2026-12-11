#!/usr/bin/env bash
# Lets one SSH key (the PC's backup key) fetch backups, and nothing else.
#
# Run on the Pi with the PUBLIC key on stdin, e.g. from the PC (PowerShell):
#   Get-Content $env:USERPROFILE\.ssh\intray_offsite.pub | ssh <you>@<pi> "bash ~/intray/scripts/offsite-allow-key.sh"
#
# It adds the key to ~/.ssh/authorized_keys behind
#   command="bash <this repo>/scripts/offsite-send.sh",restrict
# so that key can only ever run offsite-send.sh: no shell, no other command,
# no port forwarding, no terminal. Running it again with the same key
# changes nothing. To revoke, delete the line ending in that key's comment
# from ~/.ssh/authorized_keys.

set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
SEND="$REPO/scripts/offsite-send.sh"
[ -f "$SEND" ] || { echo "can't find $SEND" >&2; exit 1; }

key="$(tr -d '\r' | grep -v '^[[:space:]]*$' || true)"
if [ "$(printf '%s\n' "$key" | wc -l)" -ne 1 ] || ! printf '%s' "$key" | grep -Eq '^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)) [A-Za-z0-9+/=]+( [^"]*)?$'; then
  echo "expected exactly one public key line (ssh-ed25519 AAAA... comment) on stdin; nothing changed" >&2
  exit 1
fi
blob="$(printf '%s' "$key" | awk '{print $2}')"

mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
AUTH="$HOME/.ssh/authorized_keys"
touch "$AUTH"
chmod 600 "$AUTH"

if grep -qF "$blob" "$AUTH"; then
  echo "That key is already in $AUTH; nothing changed."
  grep -F "$blob" "$AUTH" | sed 's/AAAA[A-Za-z0-9+\/=]*/AAAA.../'
  exit 0
fi

printf 'command="bash %s",restrict %s\n' "$SEND" "$key" >> "$AUTH"
echo "Done: the backup key can now fetch Intray backups (and do nothing else)."
grep -F "$blob" "$AUTH" | sed 's/AAAA[A-Za-z0-9+\/=]*/AAAA.../'
