# Database Backups

The inventory database (`backend/data/inventory.db`) is backed up automatically **5 times a week**. Each backup is saved to a local `backups/` folder and can also be uploaded to a **SharePoint** document library through [rclone](https://rclone.org/).

| Piece | File |
| --- | --- |
| Backup script | [`scripts/backup_db.py`](../scripts/backup_db.py) |
| Cron wrapper (sets PATH and writes the log) | [`scripts/run_backup.sh`](../scripts/run_backup.sh) |
| Cron installer / uninstaller | [`scripts/install_backup_cron.sh`](../scripts/install_backup_cron.sh) |
| Config template | [`scripts/backup.env.example`](../scripts/backup.env.example) → copy to `scripts/backup.env` (gitignored) |

> [!IMPORTANT]
> `backups/` and `scripts/backup.env` are gitignored. Backups contain the full inventory, so they are written with `0600` permissions inside a `0700` folder.

---

## What each run does

1. Takes a consistent snapshot using SQLite's **online backup API**. This is safe while uvicorn is serving requests, including in WAL mode. There's no need to stop the server.
2. Runs `PRAGMA integrity_check` on the snapshot and refuses to keep a corrupt copy.
3. Gzips the snapshot to `backups/inventory-YYYY-MM-DD_HHMMSS.db.gz`, writing it atomically (no half-written files).
4. Keeps the newest `BACKUP_KEEP_LOCAL` local backups (default **20**, about 4 weeks) and deletes older ones.
5. If `BACKUP_RCLONE_REMOTE` is set, uploads the file to SharePoint. If `BACKUP_REMOTE_KEEP_DAYS` is set, it also deletes remote backups older than that many days (default 180).

All output is appended to `backups/backup.log`.

| Exit code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Local backup failed (DB missing, integrity error, or another run already in progress) |
| `2` | Local backup OK, but the SharePoint upload failed (the local copy is kept) |

---

## Schedule

The installed cron entry runs at **07:00 UTC, Tuesday–Saturday**. That is shortly after each Monday–Friday workday ends in US time zones (02:00–03:00 Eastern, 23:00–00:00 Pacific).

```bash
scripts/install_backup_cron.sh                  # install/update with the default schedule
scripts/install_backup_cron.sh "30 23 * * 1-5"  # custom schedule (Mon–Fri 23:30, server time)
scripts/install_backup_cron.sh --remove         # uninstall
crontab -l                                      # inspect
```

> [!NOTE]
> cron does not catch up on missed runs. If the server is off at 07:00 UTC, that day's backup is skipped. You can always take a backup by hand with `scripts/run_backup.sh`.

---

## Manual backup

```bash
scripts/run_backup.sh               # local + SharePoint (if configured)
scripts/run_backup.sh --local-only  # skip the upload
tail -n 20 backups/backup.log
```

---

## SharePoint setup (one time)

SharePoint document libraries are reached with rclone's `onedrive` backend. rclone is installed user-locally at `~/.local/bin/rclone`.

### 1. Get an auth token on a computer with a browser

The server is headless, so do the browser login on your laptop. Install rclone there ([rclone.org/install](https://rclone.org/install/)), then run:

```bash
rclone authorize "onedrive"
```

Sign in with your university/Microsoft 365 account. rclone prints a JSON token block. Copy all of it.

### 2. Create the remote on the server

```bash
rclone config
```

- `n` (new remote) → name: **`sharepoint`**
- Storage: **`onedrive`**
- `client_id` / `client_secret`: leave blank (see the warning below if your tenant blocks this)
- Region: **`global`**
- Edit advanced config: **`n`**
- Use web browser to automatically authenticate: **`n`**, then paste the token from step 1
- Type of connection: **`url`** (Sharepoint site name or URL) → e.g. `https://<tenant>.sharepoint.com/sites/<LabSite>`
- Pick the **Documents** drive → confirm → `q`

### 3. Test the remote and create the folder

```bash
rclone lsd sharepoint:
rclone mkdir "sharepoint:Lab Inventory Backups"
```

### 4. Turn on uploads

Edit `scripts/backup.env`:

```bash
BACKUP_RCLONE_REMOTE=sharepoint:Lab Inventory Backups
BACKUP_REMOTE_KEEP_DAYS=180
```

Then run `scripts/run_backup.sh` and check that `Remote upload OK` appears in `backups/backup.log`.

> [!WARNING]
> **"Need admin approval" during login:** many university tenants block third-party apps such as rclone's built-in client. If that happens, ask IT to approve rclone, or register your own app in Entra ID (Azure AD) with the delegated permissions `Files.ReadWrite.All`, `Sites.Read.All`, and `offline_access`. Then enter that app's `client_id` / `client_secret` in step 2. See [rclone's guide](https://rclone.org/onedrive/#getting-your-own-client-id-and-key).

> [!NOTE]
> The OAuth token is stored in `~/.config/rclone/rclone.conf` (outside the repo) and is refreshed automatically on each run. Microsoft refresh tokens expire after about 90 days *without use*, so 5 runs a week keeps the token alive. If uploads start failing with auth errors, run `rclone config reconnect sharepoint:`.

---

## Restoring a backup

```bash
# 1. Stop the server (Ctrl+C on uvicorn, or kill its process)
# 2. Keep the current DB, just in case
mv backend/data/inventory.db backend/data/inventory.db.before-restore
rm -f backend/data/inventory.db-wal backend/data/inventory.db-shm
# 3. Restore (pick a file from backups/ or download one from SharePoint)
gunzip -c backups/inventory-2026-11-29_070000.db.gz > backend/data/inventory.db
# 4. Start the server again
.venv/bin/uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000
```

To pull a backup from SharePoint: `rclone copy "sharepoint:Lab Inventory Backups/inventory-<stamp>.db.gz" backups/`

> [!NOTE]
> Only the database is backed up. Photos uploaded through the Portal (`backend/data/uploads/`) are not included yet (see roadmap **F-16**). The cached thumbnails in `backend/data/thumbs/` can be regenerated and don't need backing up.
