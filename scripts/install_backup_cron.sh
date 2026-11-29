#!/usr/bin/env bash
# Installs (or updates) the user crontab entry for the database backup.
# The install is idempotent: the entry is tagged with a marker, and re-running replaces it.
#
#   scripts/install_backup_cron.sh                # default: 07:00 UTC, Tue-Sat (after each Mon-Fri workday in US time zones)
#   scripts/install_backup_cron.sh "30 23 * * 1-5" # custom cron schedule
#   scripts/install_backup_cron.sh --remove        # uninstall
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MARKER="# lab-inventory-db-backup"
SCHEDULE="${1:-0 7 * * 2-6}"

current="$(crontab -l 2>/dev/null | grep -v -F "$MARKER" || true)"

if [ "$SCHEDULE" = "--remove" ]; then
  printf '%s\n' "$current" | sed '/^$/d' | crontab -
  echo "Removed lab inventory backup cron entry."
  exit 0
fi

chmod +x "$REPO_ROOT/scripts/run_backup.sh" "$REPO_ROOT/scripts/backup_db.py"
entry="$SCHEDULE $REPO_ROOT/scripts/run_backup.sh $MARKER"
{ printf '%s\n' "$current" | sed '/^$/d'; echo "$entry"; } | crontab -

echo "Installed cron entry:"
echo "  $entry"
echo "Times are in the server's time zone ($(date +%Z))."
