#!/usr/bin/env bash
# Production installer & data migrator for Lab Inventory Tracker.
# Run with sudo from anywhere inside the repository:
#   sudo deploy/install-prod.sh
#
# What this does (idempotent — safe to re-run, never overwrites an existing prod DB):
#   1. Creates /var/lib/lab-inventory-tracker/{uploads,thumbs,backups,attachments}
#   2. Safely snapshots backend/data/inventory.db into /var/lib/lab-inventory-tracker/inventory.db
#      using SQLite's online backup API (only if the target DB does not already exist)
#   3. Copies existing uploads, shelf photo attachments, and local backups into /var/lib/lab-inventory-tracker/
#   4. Installs and starts /etc/systemd/system/lab-inventory.service
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "ERROR: Please run with sudo: sudo deploy/install-prod.sh" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER="${SUDO_USER:-$(stat -c '%U' "$REPO_ROOT")}"
APP_GROUP="$(id -gn "$APP_USER")"
DATA_DIR="/var/lib/lab-inventory-tracker"
SERVICE_DEST="/etc/systemd/system/lab-inventory.service"
PYTHON="$REPO_ROOT/.venv/bin/python"
[ -x "$PYTHON" ] || PYTHON="$(command -v python3)"

echo "==> Installing Lab Inventory Tracker for user=$APP_USER group=$APP_GROUP"
echo "    repo:     $REPO_ROOT"
echo "    data_dir: $DATA_DIR"

# 1. Create persistent directories outside the git checkout
install -d -o "$APP_USER" -g "$APP_GROUP" -m 0750 \
  "$DATA_DIR" \
  "$DATA_DIR/uploads" \
  "$DATA_DIR/thumbs" \
  "$DATA_DIR/attachments"
install -d -o "$APP_USER" -g "$APP_GROUP" -m 0700 "$DATA_DIR/backups"

# 2. Safely migrate SQLite database via online backup API (handles WAL cleanly)
SRC_DB="$REPO_ROOT/backend/data/inventory.db"
DST_DB="$DATA_DIR/inventory.db"
if [ -f "$DST_DB" ]; then
  echo "==> Existing production DB found at $DST_DB (leaving untouched)"
elif [ -f "$SRC_DB" ]; then
  echo "==> Migrating $SRC_DB -> $DST_DB (online SQLite snapshot)"
  "$PYTHON" - "$SRC_DB" "$DST_DB" <<'PY'
import sqlite3, sys
src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True, timeout=30)
dst = sqlite3.connect(dst_path)
try:
    src.backup(dst)
    dst.execute("PRAGMA journal_mode = WAL;")
    res = dst.execute("PRAGMA integrity_check;").fetchone()[0]
    if res != "ok":
        raise RuntimeError(f"integrity_check failed: {res}")
finally:
    dst.close()
    src.close()
print("    integrity_check: ok")
PY
  chown "$APP_USER:$APP_GROUP" "$DST_DB"*
  chmod 0640 "$DST_DB"*
else
  echo "==> No source DB found at $SRC_DB; service will initialize a fresh DB on startup"
fi

# 3. Copy uploads, shelf photo attachments, and existing local backups (no clobber)
if [ -d "$REPO_ROOT/backend/data/uploads" ] && [ -n "$(ls -A "$REPO_ROOT/backend/data/uploads" 2>/dev/null)" ]; then
  echo "==> Copying uploaded photos -> $DATA_DIR/uploads/"
  cp -rn "$REPO_ROOT/backend/data/uploads/." "$DATA_DIR/uploads/"
  chown -R "$APP_USER:$APP_GROUP" "$DATA_DIR/uploads"
fi

if [ -d "$REPO_ROOT/confidential/attachments" ] && [ -n "$(ls -A "$REPO_ROOT/confidential/attachments" 2>/dev/null)" ]; then
  echo "==> Copying shelf photo attachments -> $DATA_DIR/attachments/"
  cp -rn "$REPO_ROOT/confidential/attachments/." "$DATA_DIR/attachments/"
  chown -R "$APP_USER:$APP_GROUP" "$DATA_DIR/attachments"
fi

if [ -d "$REPO_ROOT/backups" ] && ls "$REPO_ROOT/backups"/inventory-*.db.gz >/dev/null 2>&1; then
  echo "==> Copying existing backups -> $DATA_DIR/backups/"
  cp -pn "$REPO_ROOT/backups"/inventory-*.db.gz "$DATA_DIR/backups/"
  chown -R "$APP_USER:$APP_GROUP" "$DATA_DIR/backups"
  chmod 0600 "$DATA_DIR/backups"/inventory-*.db.gz
fi

# 4. Stop any ad-hoc uvicorn process before starting systemd service
if pgrep -f "uvicorn main:app" >/dev/null 2>&1; then
  echo "==> Stopping existing manual uvicorn process"
  pkill -f "uvicorn main:app" || true
  sleep 1
fi

# 5. Install and start systemd unit
echo "==> Installing $SERVICE_DEST"
sed \
  -e "s|__APP_USER__|$APP_USER|g" \
  -e "s|__APP_GROUP__|$APP_GROUP|g" \
  -e "s|__REPO_ROOT__|$REPO_ROOT|g" \
  "$REPO_ROOT/deploy/lab-inventory.service" > "$SERVICE_DEST"
chmod 0644 "$SERVICE_DEST"

systemctl daemon-reload
systemctl enable --now lab-inventory.service
sleep 1
systemctl --no-pager --lines=8 status lab-inventory.service

echo ""
echo "==> Health check:"
curl -fsS http://127.0.0.1:8000/api/health && echo ""
echo "==> Done! Production data now lives in $DATA_DIR"
