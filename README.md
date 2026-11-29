# Lab Inventory Tracker

A visual inventory management system designed for the **Quadrotor Control and Perception Lab** to make locating drone parts, fasteners, perception hardware, and shared tools fast and intuitive.

> [!NOTE]
> **MVP Ready for Testing**: The core Kiosk (`/kiosk/`) and Wiki Control Panel (`/portal/`) MVP is implemented. Full requirements, architecture, workflows, and roadmap details live in [`docs/`](docs/).

---

## Documentation

| Document | Contents |
| --- | --- |
| **[Setup & Deployment Guide](docs/setup.md)** | **Start here:** server install, permanent service, Galaxy Tab 4 kiosk, Portal/wiki, backups, updates, troubleshooting |
| [Project Requirements](docs/requirements.md) | Functional (`FR-1`–`FR-9`) and Non-Functional (`NFR-1`–`NFR-5`) requirements |
| [Design Overview](docs/design-overview.md) | High-level architecture, visual locating flow, Home Bin vs. Project Bucket workflow, and ER domain model |
| [System Workflows](docs/workflow.md) | Step-by-step interactions for the Shelf Kiosk (`/kiosk/`), Wiki Portal (`/portal/`), Running Low, and Movement Journal |
| [Features Management System](docs/features.md) | Status legend and prioritized roadmap (`Phase 1 MVP`, `Phase 2 v1.0`, `Phase 3 Future`) |
| [Categories & Import Schema](docs/categories-and-schema.md) | Public part categories, storage hierarchy, and legacy Markdown import mapping |
| [Database Backups](docs/backups.md) | 5×/week local backups to `backups/`, SharePoint upload via rclone, and restore steps |

---

## Quick Start (Testing Phase)

> For a permanent install (systemd service, kiosk tablet, backups), follow the **[Setup & Deployment Guide](docs/setup.md)**.

### Prerequisites
- **Python 3.10+**
- **Node.js 18+ & npm**

### 1. Install Backend Dependencies
```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
```

On its first start, the server automatically imports `confidential/spare-parts-inventory.md` (if present) into an empty database.

> [!CAUTION]
> `python backend/seed.py` **wipes all data** (items, projects, checkouts, journal) and re-imports. Only use it to reset a test database.

### 2. Install Frontend Dependencies & Build
```bash
npm --prefix frontend install
npm --prefix frontend run build
```

### 3. Run the Prototype Server
```bash
.venv/bin/uvicorn main:app --app-dir backend --host 127.0.0.1 --port 8000
```

Once running, open:
- **Shelf Kiosk Thin Client**: `http://localhost:8000/kiosk/`
- **Lab Wiki Control Panel**: `http://localhost:8000/portal/`

*(Optional)* For frontend hot-reload during UI development, run `npm --prefix frontend run dev` alongside `uvicorn` and access `http://localhost:5173/kiosk/` or `http://localhost:5173/portal/`.

---

## Repository Structure

```text
lab-inventory-tracker/
├── README.md                    # Documentation index & testing setup
├── backend/                     # FastAPI + SQLite prototype API & seeder
├── frontend/                    # Vite + React + TypeScript UI (/kiosk/ & /portal/)
├── docs/                        # Setup guide, requirements, design, workflows, roadmap, schema, backups
│   ├── setup.md
│   ├── requirements.md
│   ├── design-overview.md
│   ├── workflow.md
│   ├── features.md
│   ├── categories-and-schema.md
│   └── backups.md
├── scripts/                     # DB backup script, cron wrapper & installer
├── backups/                     # Gitignored local DB backups (created by scripts/run_backup.sh)
└── confidential/                # Gitignored lab inventory data & shelf photos (local only)
```

> [!IMPORTANT]
> `confidential/`, `.venv/`, `backend/data/`, `backups/`, `scripts/backup.env`, `frontend/node_modules/`, and `frontend/dist/` are listed in `.gitignore` and are not committed to version control.
