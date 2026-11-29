# Setup & Deployment Guide

This guide takes a fresh Linux server to a running Lab Inventory Tracker. It covers the Galaxy Tab 4 kiosk, the Portal, automatic backups, and day-to-day upkeep.

> [!TIP]
> **Short on time?** Do sections 1–6 to get the server running, then section 7 for the tablet and section 9 for backups. Everything else is reference.

---

## Contents

1. [How the system fits together](#1-how-the-system-fits-together)
2. [Server requirements](#2-server-requirements)
3. [Get the code](#3-get-the-code)
4. [Install the backend (Python)](#4-install-the-backend-python)
5. [Install Node.js and build the frontend](#5-install-nodejs-and-build-the-frontend)
6. [Load inventory data and start the server](#6-load-inventory-data-and-start-the-server)
7. [Set up the kiosk tablet (Galaxy Tab 4)](#7-set-up-the-kiosk-tablet-galaxy-tab-4)
8. [Portal, wiki embed, and phone interface](#8-portal-wiki-embed-and-phone-interface)
9. [Automatic backups (local + SharePoint)](#9-automatic-backups-local--sharepoint)
10. [Updating to a new version](#10-updating-to-a-new-version)
11. [Configuration reference](#11-configuration-reference)
12. [Troubleshooting](#12-troubleshooting)
13. [Security notes](#13-security-notes)

---

## 1. How the system fits together

A single server process (FastAPI on port **8000**) serves both the API and the built web app. All data lives in one SQLite file.

```mermaid
flowchart LR
  tablet["Galaxy Tab 4 kiosk - /kiosk/"] --> server
  desktop["Desktop / Outline wiki - /portal/"] --> server
  phone["Phones - /phone/ (phone branch)"] --> server
  server["FastAPI + uvicorn :8000"] --> db[("backend/data/inventory.db")]
  server --> photos["confidential/attachments/ (shelf photos)"]
  server --> dist["frontend/dist/ (built UI)"]
  cron["cron, 5x per week"] --> backup["scripts/run_backup.sh"]
  backup --> local["backups/"]
  backup --> sp["SharePoint (via rclone)"]
```

| Path | What it is | In git? |
| --- | --- | --- |
| `backend/` | FastAPI app (`main.py`), DB layer (`db.py`), importer (`seed.py`), tag config (`tags_schema.json`) | Yes |
| `frontend/` | Vite + TypeScript UI source. Built output goes to `frontend/dist/` | Source yes, `dist/` no |
| `backend/data/` | `inventory.db` (+ `-wal`/`-shm`), `uploads/` (Portal photo uploads), `thumbs/` (auto-generated thumbnails) | **No** |
| `confidential/` | `spare-parts-inventory.md` (initial import) and `attachments/` (shelf photos) | **No** |
| `backups/` | Compressed DB backups and `backup.log` | **No** |
| `scripts/` | Backup tooling | Yes (except `backup.env`) |

---

## 2. Server requirements

- **Linux** with systemd and cron. Tested on Ubuntu 24.04, x86_64.
- **Python 3.10+**
- **Node.js 18+** and npm. Only needed to *build* the frontend, not to run it.
- A **fixed LAN IP** for the server, so the tablet's launcher URL never changes. Set a DHCP reservation on the router, or a static IP. This guide uses `192.168.1.170` as the example.
- Disk: very little. The DB is about 130 KB, and each backup is about 16 KB compressed.

---

## 3. Get the code

```bash
git clone git@github.com:evk25/lab-inventory-tracker.git
cd lab-inventory-tracker
git checkout main
```

Branches:

| Branch | Contents |
| --- | --- |
| `main` | Production: Kiosk (`/kiosk/`), Portal (`/portal/`), backups |
| `phone` | `main` plus the mobile `/phone/` interface (WIP). See `docs/phone-interface.md` on that branch |
| `wiki` | Mock Outline wiki stack with Discord login, for testing the Portal embed (WIP). See `mock-wiki/README.md` on that branch |

---

## 4. Install the backend (Python)

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
```

> [!NOTE]
> **`ensurepip is not available` and no sudo?** Create the venv without pip, then bootstrap pip yourself:
> ```bash
> python3 -m venv --without-pip .venv
> curl -sSL https://bootstrap.pypa.io/get-pip.py | .venv/bin/python
> .venv/bin/pip install -r backend/requirements.txt
> ```
> If you do have sudo, `sudo apt install python3-venv` also fixes it.

---

## 5. Install Node.js and build the frontend

If `node -v` already shows v18 or newer, skip to **Build**.

**Install Node with sudo:**
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

**Install Node without sudo (user-local):**
```bash
NODE_FILE=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | awk '/linux-x64\.tar\.xz$/ {print $2}')
curl -fsSL "https://nodejs.org/dist/latest-v22.x/$NODE_FILE" -o /tmp/node.tar.xz
mkdir -p ~/.local/lib ~/.local/bin
rm -rf ~/.local/lib/node && tar -xJf /tmp/node.tar.xz -C ~/.local/lib && mv ~/.local/lib/"${NODE_FILE%.tar.xz}" ~/.local/lib/node
ln -sf ~/.local/lib/node/bin/node ~/.local/lib/node/bin/npm ~/.local/lib/node/bin/npx ~/.local/bin/
node -v   # if "command not found", log out and back in (Ubuntu adds ~/.local/bin to PATH on login)
```

**Build:**
```bash
npm --prefix frontend ci          # or `npm --prefix frontend install`
npm --prefix frontend run build   # tsc type-check + Vite production build -> frontend/dist/
```

The server reads `frontend/dist/` from disk on each request. After a frontend-only change, a rebuild is enough and the server doesn't need a restart.

---

## 6. Load inventory data and start the server

### 6.1 Put the confidential data in place

Copy the lab's private inventory onto the server. This data is never committed to git.

```text
confidential/
├── spare-parts-inventory.md     # legacy Markdown inventory tables (imported once)
└── attachments/                 # shelf photos referenced by the Markdown (served at /media/attachments/)
```

`attachments/` must stay on the server permanently, because the Kiosk and Portal show shelf photos straight from it. The Markdown file is only used for the first import. See [categories-and-schema.md](categories-and-schema.md) for the expected format.

### 6.2 First start (this imports the inventory automatically)

```bash
.venv/bin/uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000
```

On startup, the server creates `backend/data/inventory.db` if it doesn't exist. **If the DB has no items**, it imports `confidential/spare-parts-inventory.md` and creates the default storage units and starter project buckets. Later restarts never re-import.

> [!CAUTION]
> **`python backend/seed.py` is a full reset.** It deletes every item, project, checkout, and journal entry, then re-imports from the Markdown file. Never run it on a live system unless that's what you want. Take a backup first (`scripts/run_backup.sh`).

Check it works from another machine on the LAN:
- Kiosk: `http://192.168.1.170:8000/kiosk/`
- Portal: `http://192.168.1.170:8000/portal/`
- `curl -s http://192.168.1.170:8000/api/bootstrap?view=kiosk | head -c 200`

**Firewall:** if `ufw` is enabled, run `sudo ufw allow 8000/tcp`.

Press `Ctrl+C` to stop the test server, then make it permanent:

### 6.3 Run as a permanent service (starts on boot, restarts on crash)

**Option A: systemd system service (recommended, needs sudo once).**

Create `/etc/systemd/system/lab-inventory.service`. Replace `evan` and the paths with your user and checkout location:

```ini
[Unit]
Description=Lab Inventory Tracker (FastAPI/uvicorn)
After=network-online.target
Wants=network-online.target

[Service]
User=evan
WorkingDirectory=/home/evan/projects/lab-inventory-tracker
ExecStart=/home/evan/projects/lab-inventory-tracker/.venv/bin/uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now lab-inventory
systemctl status lab-inventory        # should say "active (running)"
journalctl -u lab-inventory -f        # live logs
sudo systemctl restart lab-inventory  # after backend (Python) changes
```

**Option B: no sudo (cron `@reboot`).** This starts the server at boot, but it won't restart if the process crashes.

```bash
mkdir -p ~/logs
( crontab -l 2>/dev/null; echo "@reboot cd $PWD && $PWD/.venv/bin/uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000 >> $HOME/logs/lab-inventory.log 2>&1" ) | crontab -
```

> [!WARNING]
> Run only **one** server at a time on port 8000. If you switch to the systemd service, stop any manually started `uvicorn` first (`pkill -f "uvicorn main:app"`).

---

## 7. Set up the kiosk tablet (Galaxy Tab 4)

The kiosk UI is tuned for this 2014 tablet (1.2 GHz Cortex-A7, 1.5 GB RAM, software rendering). It loads about 20 KB of JavaScript over the network, and after the first visit it boots straight from a cached copy of the inventory.

1. **Network:** join the same Wi-Fi/LAN as the server. Check that `http://192.168.1.170:8000/kiosk/` opens in the browser.
2. **Launcher:** point the custom kiosk launcher (or the browser's home page) at exactly
   `http://192.168.1.170:8000/kiosk/`
3. **Display:** set *Screen timeout* to the maximum (or "never" while charging), turn off auto-rotate (landscape), and set brightness to taste. Keep the tablet on its charger.
4. **Browser:** turn off "Data saver/Lite mode" proxies, because they break LAN URLs. Leave cookies and site storage enabled, since the instant-boot cache uses `localStorage`.
5. **First load:** open the kiosk once while the server is up. Later boots show the inventory immediately and refresh it in the background.

**Using the kiosk:**
- **Lab Inventory:** tap items to select them (use `−`/`+` for quantity). Then tap a project card, or press-and-hold an item and drag it onto a project, to check it out.
- **Modify Project Items:** pick a project, then return or remove items.
- **Details:** shows the floorplan location, shelf photo, and which projects currently have the item checked out.

**After an update** (section 10), the tablet picks up the new build on its next page load. The HTML is served with `no-cache`, and the hashed JS/CSS files are cached permanently. Reloading or relaunching the page is enough.

---

## 8. Portal, wiki embed, and phone interface

- **Portal (`/portal/`):** the full desktop control panel for editing items, tagging bins on shelf photos, adding storage units, managing projects, Running Low, and the Movement Journal.
- **Who made a change:** append `?discord_user=<name>` to the Portal URL. Changes made from that page are then recorded in the journal as `Wiki (<name>)`. The Outline wiki embed sets this automatically.
- **Outline wiki embed:** embed `http://192.168.1.170:8000/portal/` in a wiki page (iframe/embed block). The Portal has a **Fullscreen** button for use inside the embed. For a full test wiki with Discord login, see `mock-wiki/README.md` on the `wiki` branch.
- **Phone interface (`/phone/`):** currently only on the `phone` branch. See `docs/phone-interface.md` there.
- **Tags / Platforms:** the filter groups (Subsystem, Platform `Eagle 1`–`Eagle 16`, Attributes) are defined in [`backend/tags_schema.json`](../backend/tags_schema.json). Edit that file and restart the server to change them.

---

## 9. Automatic backups (local + SharePoint)

The database is backed up **5 times a week** to `backups/`, and optionally to SharePoint. Full details, including SharePoint login and restore steps, are in **[backups.md](backups.md)**.

```bash
cp scripts/backup.env.example scripts/backup.env   # config (gitignored)
scripts/install_backup_cron.sh                     # 07:00 UTC Tue–Sat
scripts/run_backup.sh                              # run one now to test
tail backups/backup.log
```

SharePoint, one time:
1. On a laptop, run `rclone authorize "onedrive"`.
2. On the server, run `rclone config`: create a remote named **`sharepoint`** of type **onedrive**, paste the token, and enter the SharePoint site URL.
3. Set `BACKUP_RCLONE_REMOTE=sharepoint:Lab Inventory Backups` in `scripts/backup.env`.

> [!IMPORTANT]
> Backups cover the **database only**. Keep a separate copy of `confidential/attachments/` (shelf photos) and `backend/data/uploads/` (photos uploaded through the Portal). Without them, a restored server shows no shelf photos.

---

## 10. Updating to a new version

```bash
cd ~/projects/lab-inventory-tracker
scripts/run_backup.sh --local-only           # 1. safety backup first
git pull                                     # 2. get the new code
.venv/bin/pip install -r backend/requirements.txt   # 3. only if requirements changed
npm --prefix frontend ci                     # 4. only if package-lock.json changed
npm --prefix frontend run build              # 5. rebuild the UI
sudo systemctl restart lab-inventory         # 6. only needed if backend/ changed
```

New DB columns and tables are created automatically on startup (`init_db()`). You never need to reseed.

---

## 11. Configuration reference

| Setting | Where | Default |
| --- | --- | --- |
| Port / bind address | `--host` / `--port` in the uvicorn command or service file | `0.0.0.0:8000` |
| Database path | `backend/db.py` → `DB_PATH` | `backend/data/inventory.db` (SQLite WAL mode) |
| Initial import file | `backend/seed.py` → `CONFIDENTIAL_MD` | `confidential/spare-parts-inventory.md` |
| Shelf photos | `backend/main.py` → `ATTACHMENTS_DIR` | `confidential/attachments/` |
| Tag groups & platforms | `backend/tags_schema.json` | Subsystem / Platform / Attributes |
| Backup retention, SharePoint target | `scripts/backup.env` | 20 local backups; remote off; 180 days remote |
| Backup schedule | `scripts/install_backup_cron.sh "<cron expr>"` | `0 7 * * 2-6` (server time, UTC) |
| Frontend browser target | `frontend/vite.config.ts` → `build.target` | `es2019`, `chrome75` (Tab 4 compatible) |

---

## 12. Troubleshooting

| Symptom | Fix |
| --- | --- |
| Tablet shows "Failed to load inventory" | The server is down or unreachable. Check `systemctl status lab-inventory` and that `curl http://<ip>:8000/api/bootstrap` works from another device. Check the firewall (`sudo ufw allow 8000/tcp`) and that the server IP hasn't changed. |
| `address already in use` on start | Another uvicorn is running: `pkill -f "uvicorn main:app"`, then start again. |
| UI didn't change after an update | Run `npm --prefix frontend run build`, then reload the page on the device. |
| Backend change has no effect | Restart the service (`sudo systemctl restart lab-inventory`). Python code is loaded only at startup. |
| Shelf photos missing | `confidential/attachments/` is missing or incomplete on the server. Restore it. |
| Inventory is empty after first start | `confidential/spare-parts-inventory.md` wasn't present at first start. Add it, stop the server, and run `.venv/bin/python backend/seed.py`. **Only do this on an empty system**: it wipes all data. |
| Backups not appearing | Run `crontab -l` (look for `# lab-inventory-db-backup`), then check `tail backups/backup.log` and run `scripts/run_backup.sh` by hand. |
| SharePoint upload failing (exit code 2) | `rclone lsd sharepoint:` to test. For auth errors, run `rclone config reconnect sharepoint:`. See [backups.md](backups.md). |

---

## 13. Security notes

- There is **no login** on the Kiosk or Portal. Anyone who can reach port 8000 can view and edit inventory. Keep the server on the trusted lab LAN only, and **don't port-forward it to the internet**.
- Never commit `confidential/`, `backend/data/`, `backups/`, `scripts/backup.env`, or `mock-wiki/.env`. They are all in `.gitignore`. Check `git status` before every commit.
- The SharePoint OAuth token is stored in `~/.config/rclone/rclone.conf`, outside the repo. Only the server's user account should have access to it.
