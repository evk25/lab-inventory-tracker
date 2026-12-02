#!/usr/bin/env bash
# Safe, repeatable updater for a deployed Lab Inventory Tracker server.
# Run as your normal user (NOT with sudo — only the final systemctl restart uses sudo):
#   deploy/update-prod.sh
#
# What this does:
#   1. Takes a local safety backup of /var/lib/lab-inventory-tracker/inventory.db
#   2. Pulls latest commits on the checked-out branch (expected: `prod`) via --ff-only
#   3. Updates Python/Node dependencies only if requirements.txt or package-lock.json changed
#   4. Rebuilds frontend/dist/ if frontend/ changed (or --force-build is passed)
#   5. Restarts lab-inventory.service and verifies /api/health
#
# Live data in /var/lib/lab-inventory-tracker/ is NEVER touched or overwritten.
set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then
  echo "ERROR: Run as your normal user, not root (the script calls sudo only for systemctl)." >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

FORCE_BUILD=0
for arg in "$@"; do
  case "$arg" in
    --force-build) FORCE_BUILD=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "prod" ]; then
  echo "NOTE: Currently on branch '$BRANCH' (production deployments normally track 'prod')."
fi

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "ERROR: Local tracked files have uncommitted changes. Commit or stash them before updating." >&2
  git status -s >&2
  exit 1
fi

echo "==> 1. Taking pre-update local database backup"
"$REPO_ROOT/scripts/run_backup.sh" --local-only

OLD_HEAD="$(git rev-parse HEAD)"
echo "==> 2. Pulling latest '$BRANCH' from origin"
git fetch origin "$BRANCH"
git pull --ff-only origin "$BRANCH"
NEW_HEAD="$(git rev-parse HEAD)"

if [ "$OLD_HEAD" = "$NEW_HEAD" ] && [ "$FORCE_BUILD" -eq 0 ]; then
  echo "==> Already up to date at $(git rev-parse --short HEAD). Pass --force-build to rebuild anyway."
  exit 0
fi

CHANGED="$(git diff --name-only "$OLD_HEAD" "$NEW_HEAD")"
echo "==> Updated $(git rev-parse --short "$OLD_HEAD") -> $(git rev-parse --short "$NEW_HEAD")"

if echo "$CHANGED" | grep -q '^backend/requirements\.txt$'; then
  echo "==> 3. Installing updated Python dependencies"
  "$REPO_ROOT/.venv/bin/pip" install -r "$REPO_ROOT/backend/requirements.txt"
fi

if echo "$CHANGED" | grep -q '^frontend/package-lock\.json$'; then
  echo "==> 4. Installing updated frontend dependencies"
  npm --prefix "$REPO_ROOT/frontend" ci
fi

if [ "$FORCE_BUILD" -eq 1 ] || echo "$CHANGED" | grep -q '^frontend/'; then
  echo "==> 5. Rebuilding frontend bundle"
  npm --prefix "$REPO_ROOT/frontend" run build
fi

if echo "$CHANGED" | grep -q '^deploy/lab-inventory\.service$'; then
  echo "NOTE: deploy/lab-inventory.service changed. Run 'sudo deploy/install-prod.sh' to refresh the systemd unit."
fi

echo "==> 6. Restarting lab-inventory.service"
sudo systemctl restart lab-inventory.service
sleep 1
systemctl --no-pager --lines=5 status lab-inventory.service

echo ""
echo "==> 7. Verifying /api/health"
curl -fsS http://127.0.0.1:8000/api/health && echo ""
echo "==> Update complete! Reload the Kiosk tablet to pick up any UI changes."
