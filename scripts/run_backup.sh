#!/usr/bin/env bash
# Cron entry point for the database backup. cron gives a bare environment, so
# this script sets PATH (for ~/.local/bin/rclone), picks a Python interpreter,
# and appends all output to backups/backup.log.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

PYTHON="$REPO_ROOT/.venv/bin/python"
[ -x "$PYTHON" ] || PYTHON="$(command -v python3)"

LOG_DIR="$REPO_ROOT/backups"
mkdir -p "$LOG_DIR"
chmod 700 "$LOG_DIR"
LOG_FILE="$LOG_DIR/backup.log"

# Keep the log from growing forever: trim to the last 2000 lines
if [ -f "$LOG_FILE" ] && [ "$(wc -l < "$LOG_FILE")" -gt 4000 ]; then
  tail -n 2000 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
fi

"$PYTHON" "$REPO_ROOT/scripts/backup_db.py" "$@" >> "$LOG_FILE" 2>&1
status=$?
if [ $status -ne 0 ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] backup exited with status $status" >> "$LOG_FILE"
fi
exit $status
