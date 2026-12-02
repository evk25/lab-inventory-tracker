import json
import os
import re
import sqlite3
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = BASE_DIR.parent
SYSTEM_DATA_DIR = Path("/var/lib/lab-inventory-tracker")


def _resolve_data_dir() -> Path:
    override = os.environ.get("LAB_INVENTORY_DATA_DIR", "").strip()
    if override:
        return Path(override).expanduser().resolve()
    if SYSTEM_DATA_DIR.is_dir() and os.access(SYSTEM_DATA_DIR, os.W_OK):
        return SYSTEM_DATA_DIR
    return BASE_DIR / "data"


def _resolve_backups_dir(data_dir: Path) -> Path:
    override = os.environ.get("LAB_INVENTORY_BACKUPS_DIR", "").strip()
    if override:
        return Path(override).expanduser().resolve()
    if data_dir == SYSTEM_DATA_DIR or os.environ.get("LAB_INVENTORY_DATA_DIR", "").strip():
        return data_dir / "backups"
    return ROOT_DIR / "backups"


DATA_DIR = _resolve_data_dir()
UPLOADS_DIR = DATA_DIR / "uploads"
THUMBS_DIR = DATA_DIR / "thumbs"
BACKUPS_DIR = _resolve_backups_dir(DATA_DIR)
DB_PATH = DATA_DIR / "inventory.db"
TAGS_SCHEMA_PATH = BASE_DIR / "tags_schema.json"

EAGLE_RE = re.compile(r"\beagle[\s\-_]*([1-9]|1[0-6])\b", re.IGNORECASE)


def load_tag_schema() -> dict:
    """Load configurable tag groups, defaults, and frequency seed keywords from JSON."""
    if TAGS_SCHEMA_PATH.exists():
        return json.loads(TAGS_SCHEMA_PATH.read_text(encoding="utf-8"))
    return {
        "version": 1,
        "groups": [
            {"id": "subsystem", "label": "Subsystem & Type", "tags": ["Miscellaneous"]},
            {"id": "platform", "label": "Platform", "tags": [f"Eagle {i}" for i in range(1, 17)]},
        ],
        "category_default_tags": {},
        "frequent_seed_keywords": [],
    }


def normalize_tags(tags: list[str] | None) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for raw in tags or []:
        cleaned = " ".join(str(raw).strip().split())
        if not cleaned:
            continue
        key = cleaned.lower()
        if key not in seen:
            seen.add(key)
            result.append(cleaned)
    return result


def infer_default_tags(
    category: str,
    name: str = "",
    specs: str = "",
    material: str = "",
    schema: dict | None = None,
) -> list[str]:
    """Infer initial tags for an item from its legacy category, specs, material, and name."""
    cfg = schema or load_tag_schema()
    defaults = cfg.get("category_default_tags", {})
    tags: list[str] = list(defaults.get(category, [category] if category else ["Miscellaneous"]))

    combined = f"{name} {specs} {material}".lower()
    if "filament" in combined:
        tags.append("Filament")
        tags.append("Consumables")
    if specs.strip().lower() == "prints" or "3d print" in combined:
        tags.append("3D Prints")
    if "tpu" in combined:
        tags.append("TPU")
    if "petg" in combined:
        tags.append("PETG")
    if "asa" in combined:
        tags.append("ASA")
    if re.search(r"\bpla\b", combined):
        tags.append("PLA")
    if "carbon" in combined or "t700" in combined or "cf" in re.findall(r"[a-z0-9]+", combined):
        tags.append("Carbon Fiber")
    if "hot glue" in combined or "solder" in combined or "tape" in combined:
        tags.append("Consumables")
    for m in EAGLE_RE.finditer(f"{name} {specs}"):
        tags.append(f"Eagle {m.group(1)}")

    return normalize_tags(tags)


def get_conn() -> sqlite3.Connection:
    """Return a SQLite connection with row_factory configured as dict-like rows."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    return conn


def seed_initial_frequency(conn: sqlite3.Connection) -> None:
    """Backfill item_frequency from journal and pin popular starter items if none exist yet."""
    existing_count = conn.execute("SELECT COUNT(*) AS c FROM item_frequency").fetchone()["c"]
    if existing_count > 0:
        return

    # 1. Aggregate existing checkout/consume history from journal
    journal_rows = conn.execute(
        """SELECT j.item_id, COUNT(*) AS cnt, SUM(j.quantity) AS units, MAX(j.created_at) AS last_used
           FROM journal j
           JOIN items i ON i.id = j.item_id
           WHERE j.action IN ('CHECK_OUT', 'CONSUMED')
           GROUP BY j.item_id"""
    ).fetchall()
    for r in journal_rows:
        conn.execute(
            """INSERT OR IGNORE INTO item_frequency (item_id, checkout_count, units_moved, is_pinned, last_used_at)
               VALUES (?, ?, ?, 0, ?)""",
            (r["item_id"], r["cnt"], r["units"], r["last_used"] or ""),
        )

    # 2. Pin representative starter popular items based on configurable keywords
    schema = load_tag_schema()
    keywords = [k.lower() for k in schema.get("frequent_seed_keywords", [])]
    if not keywords:
        return

    items = conn.execute("SELECT id, name, category FROM items ORDER BY quantity DESC, name ASC").fetchall()
    pinned_ids: set[str] = set()
    for kw in keywords:
        matches = 0
        for it in items:
            if it["id"] in pinned_ids:
                continue
            hay = f"{it['name']} {it['category']}".lower()
            if kw in hay:
                pinned_ids.add(it["id"])
                conn.execute(
                    """INSERT INTO item_frequency (item_id, checkout_count, units_moved, is_pinned, last_used_at)
                       VALUES (?, 0, 0, 1, '')
                       ON CONFLICT(item_id) DO UPDATE SET is_pinned = 1""",
                    (it["id"],),
                )
                matches += 1
                if matches >= 2 or len(pinned_ids) >= 10:
                    break
        if len(pinned_ids) >= 10:
            break


def init_db() -> None:
    """Initialize all database tables if they do not exist and run safe migrations."""
    conn = get_conn()
    with conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS storage_units (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                unit_type TEXT NOT NULL,
                map_x REAL NOT NULL DEFAULT 10,
                map_y REAL NOT NULL DEFAULT 10,
                width REAL NOT NULL DEFAULT 18,
                height REAL NOT NULL DEFAULT 14,
                photo_url TEXT
            );

            CREATE TABLE IF NOT EXISTS shelves (
                id TEXT PRIMARY KEY,
                storage_unit_id TEXT NOT NULL,
                label TEXT NOT NULL,
                photo_url TEXT,
                FOREIGN KEY (storage_unit_id) REFERENCES storage_units(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS bin_tags (
                id TEXT PRIMARY KEY,
                shelf_id TEXT NOT NULL,
                label TEXT NOT NULL,
                x_pct REAL NOT NULL DEFAULT 50,
                y_pct REAL NOT NULL DEFAULT 50,
                w_pct REAL NOT NULL DEFAULT 18,
                h_pct REAL NOT NULL DEFAULT 18,
                FOREIGN KEY (shelf_id) REFERENCES shelves(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS project_buckets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                owner TEXT DEFAULT '',
                members TEXT DEFAULT '',
                color TEXT NOT NULL DEFAULT '#2563eb',
                is_incomplete INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS items (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                tags TEXT NOT NULL DEFAULT '[]',
                description TEXT DEFAULT '',
                specs TEXT DEFAULT '',
                material TEXT DEFAULT '',
                quantity INTEGER NOT NULL DEFAULT 0,
                quantity_note TEXT DEFAULT '',
                min_quantity INTEGER NOT NULL DEFAULT 1,
                last_restock_total INTEGER NOT NULL DEFAULT 1,
                last_restock_amount INTEGER NOT NULL DEFAULT 0,
                home_bin_tag_id TEXT,
                home_location_label TEXT DEFAULT '',
                purchased_at TEXT DEFAULT '',
                last_stocked_at TEXT DEFAULT '',
                added_by TEXT DEFAULT '',
                purchase_url TEXT DEFAULT '',
                cad_url TEXT DEFAULT '',
                slicer_url TEXT DEFAULT '',
                FOREIGN KEY (home_bin_tag_id) REFERENCES bin_tags(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS project_allocations (
                item_id TEXT NOT NULL,
                project_id TEXT NOT NULL,
                quantity INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (item_id, project_id),
                FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
                FOREIGN KEY (project_id) REFERENCES project_buckets(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS item_frequency (
                item_id TEXT PRIMARY KEY,
                checkout_count INTEGER NOT NULL DEFAULT 0,
                units_moved INTEGER NOT NULL DEFAULT 0,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                last_used_at TEXT NOT NULL DEFAULT '',
                FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS journal (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                item_id TEXT NOT NULL,
                item_name TEXT NOT NULL,
                action TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'Kiosk',
                from_location TEXT NOT NULL,
                to_location TEXT NOT NULL,
                quantity INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            """
        )
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(items)").fetchall()}
        if "description" not in cols:
            conn.execute("ALTER TABLE items ADD COLUMN description TEXT DEFAULT ''")
        if "tags" not in cols:
            conn.execute("ALTER TABLE items ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'")

        proj_cols = {r["name"] for r in conn.execute("PRAGMA table_info(project_buckets)").fetchall()}
        if "is_incomplete" not in proj_cols:
            conn.execute("ALTER TABLE project_buckets ADD COLUMN is_incomplete INTEGER NOT NULL DEFAULT 0")

        # Backfill tags for any existing items that don't have tags populated yet
        schema = load_tag_schema()
        untagged = conn.execute(
            "SELECT id, name, category, specs, material, tags FROM items WHERE tags IS NULL OR tags = '' OR tags = '[]'"
        ).fetchall()
        for row in untagged:
            inferred = infer_default_tags(
                row["category"] or "",
                row["name"] or "",
                row["specs"] or "",
                row["material"] or "",
                schema=schema,
            )
            conn.execute("UPDATE items SET tags = ? WHERE id = ?", (json.dumps(inferred), row["id"]))

        # Backfill / seed frequency table if empty
        seed_initial_frequency(conn)
    conn.close()
