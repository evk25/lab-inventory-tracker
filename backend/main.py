import base64
import json
import os
import random
import uuid
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps
from pydantic import BaseModel

from db import (
    BACKUPS_DIR,
    DATA_DIR,
    DB_PATH,
    THUMBS_DIR,
    UPLOADS_DIR,
    get_conn,
    infer_default_tags,
    init_db,
    load_tag_schema,
    normalize_tags,
)
from seed import seed_database

ROOT_DIR = Path(__file__).resolve().parent.parent


def _resolve_attachments_dir() -> Path:
    override = os.environ.get("LAB_INVENTORY_ATTACHMENTS_DIR", "").strip()
    if override:
        return Path(override).expanduser().resolve()
    ext = DATA_DIR / "attachments"
    if ext.is_dir():
        return ext
    return ROOT_DIR / "confidential" / "attachments"


ATTACHMENTS_DIR = _resolve_attachments_dir()
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"

_raw_cors = os.environ.get("LAB_INVENTORY_CORS_ORIGINS", "*").strip()
CORS_ORIGINS = [o.strip() for o in _raw_cors.split(",") if o.strip()] if _raw_cors != "*" else ["*"]


def get_last_backup_at() -> Optional[str]:
    if not BACKUPS_DIR.is_dir():
        return None
    backups = list(BACKUPS_DIR.glob("inventory-*.db.gz"))
    if not backups:
        return None
    newest = max(backups, key=lambda p: p.stat().st_mtime)
    return datetime.fromtimestamp(newest.stat().st_mtime, tz=timezone.utc).isoformat()


app = FastAPI(title="Lab Inventory Tracker API", version="0.2.0")

app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
    init_db()
    seed_database(force=False)


class AllocatePayload(BaseModel):
    project_id: str
    delta: int = 1
    source: str = "Kiosk"


class CreateItemPayload(BaseModel):
    name: str
    category: str = "Miscellaneous"
    tags: Optional[list[str]] = None
    description: str = ""
    specs: str = ""
    material: str = ""
    quantity: int = 1
    min_quantity: int = 1
    home_bin_tag_id: Optional[str] = None
    home_location_label: str = ""
    purchased_at: str = ""
    added_by: str = ""
    purchase_url: str = ""
    cad_url: str = ""
    slicer_url: str = ""
    source: str = "Wiki (not connected)"


class UpdateItemPayload(BaseModel):
    name: Optional[str] = None
    category: Optional[str] = None
    tags: Optional[list[str]] = None
    description: Optional[str] = None
    specs: Optional[str] = None
    material: Optional[str] = None
    quantity: Optional[int] = None
    min_quantity: Optional[int] = None
    home_bin_tag_id: Optional[str] = None
    home_location_label: Optional[str] = None
    purchased_at: Optional[str] = None
    added_by: Optional[str] = None
    purchase_url: Optional[str] = None
    cad_url: Optional[str] = None
    slicer_url: Optional[str] = None
    is_restock: bool = False
    source: str = "Wiki (not connected)"


class UpdateFrequencyPayload(BaseModel):
    is_pinned: bool


BUCKET_HUE_PALETTE = (
    "#00a3d2",  # hue-1
    "#00a9b9",  # hue-2
    "#fa5f8b",  # hue-3
    "#d3ab58",  # hue-4
    "#f06c6f",  # hue-5
    "#d08447",  # hue-6
    "#e17954",  # hue-7
    "#00ab9a",  # hue-8
)


def pick_bucket_hue(conn) -> str:
    rows = conn.execute("SELECT color FROM project_buckets").fetchall()
    counts = {c: 0 for c in BUCKET_HUE_PALETTE}
    for r in rows:
        c = (r["color"] or "").lower()
        if c in counts:
            counts[c] += 1
    min_count = min(counts.values())
    candidates = [c for c, n in counts.items() if n == min_count]
    return random.choice(candidates)


class CreateProjectPayload(BaseModel):
    name: str
    description: str = ""
    owner: str = ""
    members: str = ""
    color: Optional[str] = None
    is_incomplete: bool = False


class UpdateProjectPayload(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    owner: Optional[str] = None
    members: Optional[str] = None
    is_incomplete: Optional[bool] = None


class ConsumePayload(BaseModel):
    project_id: str
    quantity: int = 1
    source: str = "Kiosk"


class CreateBinTagPayload(BaseModel):
    label: str
    x_pct: float
    y_pct: float
    w_pct: float = 16
    h_pct: float = 14


class CreateStorageUnitPayload(BaseModel):
    name: str
    unit_type: str = "Shelf"
    map_x: float = 38
    map_y: float = 20
    width: float = 22
    height: float = 16
    image_data_url: Optional[str] = None


class UpdateStorageUnitPayload(BaseModel):
    map_x: float
    map_y: float


def serialize_project(row) -> dict:
    d = dict(row)
    d["is_incomplete"] = bool(d.get("is_incomplete", 0))
    return d


def serialize_item(row) -> dict:
    d = dict(row)
    raw_tags = d.get("tags")
    if isinstance(raw_tags, list):
        d["tags"] = normalize_tags(raw_tags)
    elif isinstance(raw_tags, str) and raw_tags.strip():
        try:
            parsed = json.loads(raw_tags)
            d["tags"] = normalize_tags(parsed if isinstance(parsed, list) else [])
        except json.JSONDecodeError:
            d["tags"] = []
    else:
        d["tags"] = []
    return d


def serialize_frequency(row) -> dict:
    d = dict(row)
    d["is_pinned"] = bool(d.get("is_pinned", 0))
    return d


def record_item_usage(conn, item_id: str, units: int) -> None:
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    conn.execute(
        """INSERT INTO item_frequency (item_id, checkout_count, units_moved, is_pinned, last_used_at)
           VALUES (?, 1, ?, 0, ?)
           ON CONFLICT(item_id) DO UPDATE SET
             checkout_count = checkout_count + 1,
             units_moved = units_moved + excluded.units_moved,
             last_used_at = excluded.last_used_at""",
        (item_id, max(units, 1), now_str),
    )


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "data_dir": str(DATA_DIR),
        "db_path": str(DB_PATH),
        "backups_dir": str(BACKUPS_DIR),
        "attachments_dir": str(ATTACHMENTS_DIR),
        "last_backup_at": get_last_backup_at(),
    }


@app.get("/api/tags/schema")
def get_tag_schema():
    return load_tag_schema()


@app.patch("/api/frequency/{item_id}")
def update_frequency(item_id: str, payload: UpdateFrequencyPayload):
    conn = get_conn()
    item = conn.execute("SELECT id FROM items WHERE id = ?", (item_id,)).fetchone()
    if not item:
        conn.close()
        raise HTTPException(status_code=404, detail="Item not found")
    with conn:
        conn.execute(
            """INSERT INTO item_frequency (item_id, checkout_count, units_moved, is_pinned, last_used_at)
               VALUES (?, 0, 0, ?, '')
               ON CONFLICT(item_id) DO UPDATE SET is_pinned = excluded.is_pinned""",
            (item_id, 1 if payload.is_pinned else 0),
        )
    freq = serialize_frequency(
        conn.execute("SELECT * FROM item_frequency WHERE item_id = ?", (item_id,)).fetchone()
    )
    conn.close()
    return {"frequency": freq}


@app.get("/api/bootstrap")
def bootstrap(view: str = Query(default="full")):
    conn = get_conn()
    items = [serialize_item(r) for r in conn.execute("SELECT * FROM items ORDER BY name").fetchall()]
    allocations = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM project_allocations WHERE quantity > 0"
        ).fetchall()
    ]
    projects = [serialize_project(r) for r in conn.execute("SELECT * FROM project_buckets ORDER BY name").fetchall()]
    storage_units = [dict(r) for r in conn.execute("SELECT * FROM storage_units ORDER BY name").fetchall()]
    shelves = [dict(r) for r in conn.execute("SELECT * FROM shelves ORDER BY label").fetchall()]
    bin_tags = [dict(r) for r in conn.execute("SELECT * FROM bin_tags ORDER BY label").fetchall()]
    # Kiosk does not display the Movement Journal; omitting it cuts payload nearly in half.
    journal = (
        []
        if view == "kiosk"
        else [dict(r) for r in conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT 300").fetchall()]
    )
    frequency = [
        serialize_frequency(r)
        for r in conn.execute(
            """SELECT * FROM item_frequency
               WHERE is_pinned = 1 OR checkout_count > 0
               ORDER BY is_pinned DESC, units_moved DESC, checkout_count DESC"""
        ).fetchall()
    ]
    conn.close()
    return {
        "items": items,
        "allocations": allocations,
        "projects": projects,
        "storage_units": storage_units,
        "shelves": shelves,
        "bin_tags": bin_tags,
        "journal": journal,
        "frequency": frequency,
        "tag_schema": load_tag_schema(),
        "last_backup_at": get_last_backup_at(),
    }


@app.post("/api/items/{item_id}/allocate")
def allocate_item(item_id: str, payload: AllocatePayload):
    if payload.delta == 0:
        raise HTTPException(status_code=400, detail="delta cannot be 0")

    conn = get_conn()
    item = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    if not item:
        conn.close()
        raise HTTPException(status_code=404, detail="Item not found")

    proj = conn.execute("SELECT * FROM project_buckets WHERE id = ?", (payload.project_id,)).fetchone()
    if not proj:
        conn.close()
        raise HTTPException(status_code=404, detail="Project bucket not found")

    alloc = conn.execute(
        "SELECT quantity FROM project_allocations WHERE item_id = ? AND project_id = ?",
        (item_id, payload.project_id),
    ).fetchone()
    current_alloc = alloc["quantity"] if alloc else 0
    current_stock = item["quantity"]

    if payload.delta > 0:
        move_qty = min(payload.delta, current_stock)
        if move_qty <= 0:
            conn.close()
            raise HTTPException(status_code=400, detail="No spare inventory left in Home Bin")
        new_stock = current_stock - move_qty
        new_alloc = current_alloc + move_qty
        action = "CHECK_OUT"
        from_loc = f"Home Bin ({item['home_location_label'] or 'Unassigned'})"
        to_loc = f"Project: {proj['name']}"
    else:
        return_qty = min(abs(payload.delta), current_alloc)
        if return_qty <= 0:
            conn.close()
            raise HTTPException(status_code=400, detail="No checked-out quantity to return")
        move_qty = return_qty
        new_stock = current_stock + return_qty
        new_alloc = current_alloc - return_qty
        action = "CHECK_IN"
        from_loc = f"Project: {proj['name']}"
        to_loc = f"Home Bin ({item['home_location_label'] or 'Unassigned'})"

    with conn:
        conn.execute("UPDATE items SET quantity = ? WHERE id = ?", (new_stock, item_id))
        if new_alloc > 0:
            conn.execute(
                """INSERT INTO project_allocations (item_id, project_id, quantity)
                   VALUES (?, ?, ?)
                   ON CONFLICT(item_id, project_id) DO UPDATE SET quantity = excluded.quantity""",
                (item_id, payload.project_id, new_alloc),
            )
        else:
            conn.execute(
                "DELETE FROM project_allocations WHERE item_id = ? AND project_id = ?",
                (item_id, payload.project_id),
            )
        conn.execute(
            """INSERT INTO journal (item_id, item_name, action, source, from_location, to_location, quantity)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (item_id, item["name"], action, payload.source, from_loc, to_loc, move_qty),
        )
        if action == "CHECK_OUT":
            record_item_usage(conn, item_id, move_qty)

    updated_item = serialize_item(conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone())
    latest_journal = dict(conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT 1").fetchone())
    freq_row = conn.execute("SELECT * FROM item_frequency WHERE item_id = ?", (item_id,)).fetchone()
    conn.close()
    return {
        "item": updated_item,
        "allocation": {"item_id": item_id, "project_id": payload.project_id, "quantity": new_alloc},
        "journal_entry": latest_journal,
        "frequency": serialize_frequency(freq_row) if freq_row else None,
    }


@app.post("/api/items")
def create_item(payload: CreateItemPayload):
    conn = get_conn()
    item_id = f"item-{uuid.uuid4().hex[:10]}"
    restock_total = max(payload.quantity, 1)
    tags = (
        normalize_tags(payload.tags)
        if payload.tags is not None
        else infer_default_tags(payload.category, payload.name, payload.specs, payload.material)
    )
    primary_category = payload.category.strip() if payload.category and payload.category.strip() else (tags[0] if tags else "Miscellaneous")
    with conn:
        conn.execute(
            """INSERT INTO items (
                id, name, category, tags, description, specs, material, quantity, min_quantity,
                last_restock_total, last_restock_amount,
                home_bin_tag_id, home_location_label,
                purchased_at, last_stocked_at, added_by, purchase_url, cad_url, slicer_url
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                item_id,
                payload.name,
                primary_category,
                json.dumps(tags),
                payload.description,
                payload.specs,
                payload.material,
                payload.quantity,
                payload.min_quantity,
                restock_total,
                payload.quantity,
                payload.home_bin_tag_id,
                payload.home_location_label,
                payload.purchased_at,
                payload.purchased_at,
                payload.added_by,
                payload.purchase_url,
                payload.cad_url,
                payload.slicer_url,
            ),
        )
        conn.execute(
            """INSERT INTO journal (item_id, item_name, action, source, from_location, to_location, quantity)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                item_id,
                payload.name,
                "ADDED",
                payload.source,
                payload.added_by or "Catalog",
                f"Home Bin ({payload.home_location_label or 'Unassigned'})",
                payload.quantity,
            ),
        )
    created = serialize_item(conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone())
    latest_journal = dict(conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT 1").fetchone())
    conn.close()
    return {"item": created, "journal_entry": latest_journal}


@app.patch("/api/items/{item_id}")
def update_item(item_id: str, payload: UpdateItemPayload):
    conn = get_conn()
    item = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    if not item:
        conn.close()
        raise HTTPException(status_code=404, detail="Item not found")

    updates: dict = {}
    editable_fields = (
        "name",
        "category",
        "description",
        "specs",
        "material",
        "quantity",
        "min_quantity",
        "home_bin_tag_id",
        "home_location_label",
        "purchased_at",
        "added_by",
        "purchase_url",
        "cad_url",
        "slicer_url",
    )
    for field in editable_fields:
        val = getattr(payload, field)
        if val is not None:
            updates[field] = val
    if payload.tags is not None:
        cleaned_tags = normalize_tags(payload.tags)
        updates["tags"] = json.dumps(cleaned_tags)
        if "category" not in updates and cleaned_tags:
            updates["category"] = cleaned_tags[0]

    journal_entry = None
    if payload.quantity is not None and payload.quantity != item["quantity"]:
        old_qty = item["quantity"]
        new_qty = payload.quantity
        diff = new_qty - old_qty
        if payload.is_restock and diff > 0:
            updates["last_restock_amount"] = diff
            updates["last_restock_total"] = new_qty
            updates["last_stocked_at"] = date.today().isoformat()
            action = "RESTOCK"
        else:
            action = "MODIFY_QTY"

        with conn:
            set_clause = ", ".join(f"{k} = ?" for k in updates)
            conn.execute(f"UPDATE items SET {set_clause} WHERE id = ?", (*updates.values(), item_id))
            conn.execute(
                """INSERT INTO journal (item_id, item_name, action, source, from_location, to_location, quantity)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    item_id,
                    updates.get("name", item["name"]),
                    action,
                    payload.source,
                    f"Qty: {old_qty}",
                    f"Qty: {new_qty}",
                    abs(diff),
                ),
            )
        journal_entry = dict(conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT 1").fetchone())
    elif updates:
        set_clause = ", ".join(f"{k} = ?" for k in updates)
        with conn:
            conn.execute(f"UPDATE items SET {set_clause} WHERE id = ?", (*updates.values(), item_id))
            conn.execute(
                """INSERT INTO journal (item_id, item_name, action, source, from_location, to_location, quantity)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    item_id,
                    updates.get("name", item["name"]),
                    "MODIFY",
                    payload.source,
                    "Metadata",
                    ", ".join(updates.keys()),
                    updates.get("quantity", item["quantity"]),
                ),
            )
        journal_entry = dict(conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT 1").fetchone())

    updated = serialize_item(conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone())
    conn.close()
    return {"item": updated, "journal_entry": journal_entry}


@app.post("/api/projects")
def create_project(payload: CreateProjectPayload):
    conn = get_conn()
    proj_id = f"proj-{uuid.uuid4().hex[:8]}"
    color = payload.color.strip() if payload.color and payload.color.strip() else pick_bucket_hue(conn)
    with conn:
        conn.execute(
            "INSERT INTO project_buckets (id, name, description, owner, members, color, is_incomplete) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                proj_id,
                payload.name,
                payload.description,
                payload.owner,
                payload.members,
                color,
                1 if payload.is_incomplete else 0,
            ),
        )
    proj = serialize_project(conn.execute("SELECT * FROM project_buckets WHERE id = ?", (proj_id,)).fetchone())
    conn.close()
    return {"project": proj}


@app.patch("/api/projects/{project_id}")
def update_project(project_id: str, payload: UpdateProjectPayload):
    conn = get_conn()
    proj = conn.execute("SELECT * FROM project_buckets WHERE id = ?", (project_id,)).fetchone()
    if not proj:
        conn.close()
        raise HTTPException(status_code=404, detail="Project bucket not found")
    updates = {}
    for field in ("name", "description", "owner", "members"):
        val = getattr(payload, field)
        if val is not None:
            updates[field] = val
    if payload.is_incomplete is not None:
        updates["is_incomplete"] = 1 if payload.is_incomplete else 0
    if updates:
        set_clause = ", ".join(f"{k} = ?" for k in updates)
        with conn:
            conn.execute(f"UPDATE project_buckets SET {set_clause} WHERE id = ?", (*updates.values(), project_id))
    updated = serialize_project(conn.execute("SELECT * FROM project_buckets WHERE id = ?", (project_id,)).fetchone())
    conn.close()
    return {"project": updated}


@app.post("/api/items/{item_id}/consume")
def consume_item(item_id: str, payload: ConsumePayload):
    if payload.quantity <= 0:
        raise HTTPException(status_code=400, detail="quantity must be > 0")
    conn = get_conn()
    item = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    proj = conn.execute("SELECT * FROM project_buckets WHERE id = ?", (payload.project_id,)).fetchone()
    alloc = conn.execute(
        "SELECT quantity FROM project_allocations WHERE item_id = ? AND project_id = ?",
        (item_id, payload.project_id),
    ).fetchone()
    if not item or not proj or not alloc or alloc["quantity"] <= 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Allocation not found")

    consume_qty = min(payload.quantity, alloc["quantity"])
    new_alloc = alloc["quantity"] - consume_qty
    with conn:
        if new_alloc > 0:
            conn.execute(
                "UPDATE project_allocations SET quantity = ? WHERE item_id = ? AND project_id = ?",
                (new_alloc, item_id, payload.project_id),
            )
        else:
            conn.execute(
                "DELETE FROM project_allocations WHERE item_id = ? AND project_id = ?",
                (item_id, payload.project_id),
            )
        conn.execute(
            """INSERT INTO journal (item_id, item_name, action, source, from_location, to_location, quantity)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (item_id, item["name"], "CONSUMED", payload.source, f"Project: {proj['name']}", "Consumed / Destroyed", consume_qty),
        )
        record_item_usage(conn, item_id, consume_qty)
    latest_journal = dict(conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT 1").fetchone())
    freq_row = conn.execute("SELECT * FROM item_frequency WHERE item_id = ?", (item_id,)).fetchone()
    conn.close()
    return {
        "item_id": item_id,
        "project_id": payload.project_id,
        "remaining_alloc": new_alloc,
        "journal_entry": latest_journal,
        "frequency": serialize_frequency(freq_row) if freq_row else None,
    }


@app.post("/api/items/{item_id}/unconsume")
def unconsume_item(item_id: str, payload: ConsumePayload):
    if payload.quantity <= 0:
        raise HTTPException(status_code=400, detail="quantity must be > 0")
    conn = get_conn()
    item = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    proj = conn.execute("SELECT * FROM project_buckets WHERE id = ?", (payload.project_id,)).fetchone()
    if not item or not proj:
        conn.close()
        raise HTTPException(status_code=404, detail="Item or project not found")

    alloc = conn.execute(
        "SELECT quantity FROM project_allocations WHERE item_id = ? AND project_id = ?",
        (item_id, payload.project_id),
    ).fetchone()
    new_alloc = (alloc["quantity"] if alloc else 0) + payload.quantity
    with conn:
        if alloc:
            conn.execute(
                "UPDATE project_allocations SET quantity = ? WHERE item_id = ? AND project_id = ?",
                (new_alloc, item_id, payload.project_id),
            )
        else:
            conn.execute(
                "INSERT INTO project_allocations (item_id, project_id, quantity) VALUES (?, ?, ?)",
                (item_id, payload.project_id, new_alloc),
            )
        conn.execute(
            """INSERT INTO journal (item_id, item_name, action, source, from_location, to_location, quantity)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (item_id, item["name"], "RESTORED", payload.source, "Consumed / Destroyed", f"Project: {proj['name']}", payload.quantity),
        )
    latest_journal = dict(conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT 1").fetchone())
    conn.close()
    return {
        "item_id": item_id,
        "project_id": payload.project_id,
        "remaining_alloc": new_alloc,
        "journal_entry": latest_journal,
    }


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str, mode: str = "return", source: str = "Wiki (not connected)"):
    if mode not in ("return", "consume"):
        raise HTTPException(status_code=400, detail="mode must be 'return' or 'consume'")

    conn = get_conn()
    proj = conn.execute("SELECT * FROM project_buckets WHERE id = ?", (project_id,)).fetchone()
    if not proj:
        conn.close()
        raise HTTPException(status_code=404, detail="Project bucket not found")

    allocs = conn.execute(
        """SELECT pa.item_id, pa.quantity, i.name AS item_name, i.home_location_label
           FROM project_allocations pa
           JOIN items i ON i.id = pa.item_id
           WHERE pa.project_id = ? AND pa.quantity > 0""",
        (project_id,),
    ).fetchall()

    new_journal_entries = []
    updated_items = []
    with conn:
        for a in allocs:
            if mode == "return":
                conn.execute(
                    "UPDATE items SET quantity = quantity + ? WHERE id = ?",
                    (a["quantity"], a["item_id"]),
                )
                action = "CHECK_IN"
                to_loc = f"Home Bin ({a['home_location_label'] or 'Unassigned'})"
            else:
                action = "CONSUMED"
                to_loc = "Consumed / Integrated"

            conn.execute(
                """INSERT INTO journal (item_id, item_name, action, source, from_location, to_location, quantity)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    a["item_id"],
                    a["item_name"],
                    action,
                    source,
                    f"Project: {proj['name']}",
                    to_loc,
                    a["quantity"],
                ),
            )
            new_journal_entries.append(
                dict(conn.execute("SELECT * FROM journal ORDER BY id DESC LIMIT 1").fetchone())
            )
            updated_items.append(
                serialize_item(conn.execute("SELECT * FROM items WHERE id = ?", (a["item_id"],)).fetchone())
            )

        conn.execute("DELETE FROM project_allocations WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM project_buckets WHERE id = ?", (project_id,))

    conn.close()
    return {
        "deleted_project_id": project_id,
        "updated_items": updated_items,
        "journal_entries": list(reversed(new_journal_entries)),
    }


@app.post("/api/storage-units")
def create_storage_unit(payload: CreateStorageUnitPayload):
    conn = get_conn()
    unit_id = f"unit-{uuid.uuid4().hex[:8]}"
    shelf_id = f"shelf-{unit_id}"
    photo_url: Optional[str] = None

    if payload.image_data_url and "," in payload.image_data_url:
        header, b64 = payload.image_data_url.split(",", 1)
        ext = "png" if "png" in header.lower() else "jpg"
        filename = f"{unit_id}.{ext}"
        UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        (UPLOADS_DIR / filename).write_bytes(base64.b64decode(b64))
        photo_url = f"/media/uploads/{filename}"

    with conn:
        conn.execute(
            """INSERT INTO storage_units (id, name, unit_type, map_x, map_y, width, height, photo_url)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (unit_id, payload.name, payload.unit_type, payload.map_x, payload.map_y, payload.width, payload.height, photo_url),
        )
        conn.execute(
            "INSERT INTO shelves (id, storage_unit_id, label, photo_url) VALUES (?, ?, ?, ?)",
            (shelf_id, unit_id, "Overview", photo_url),
        )

    unit = dict(conn.execute("SELECT * FROM storage_units WHERE id = ?", (unit_id,)).fetchone())
    shelf = dict(conn.execute("SELECT * FROM shelves WHERE id = ?", (shelf_id,)).fetchone())
    conn.close()
    return {"storage_unit": unit, "shelf": shelf}


@app.post("/api/shelves/{shelf_id}/bins")
def create_bin_tag(shelf_id: str, payload: CreateBinTagPayload):
    conn = get_conn()
    shelf = conn.execute("SELECT id FROM shelves WHERE id = ?", (shelf_id,)).fetchone()
    if not shelf:
        conn.close()
        raise HTTPException(status_code=404, detail="Shelf not found")
    bin_id = f"bin-{uuid.uuid4().hex[:8]}"
    with conn:
        conn.execute(
            "INSERT INTO bin_tags (id, shelf_id, label, x_pct, y_pct, w_pct, h_pct) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (bin_id, shelf_id, payload.label, payload.x_pct, payload.y_pct, payload.w_pct, payload.h_pct),
        )
    created = dict(conn.execute("SELECT * FROM bin_tags WHERE id = ?", (bin_id,)).fetchone())
    conn.close()
    return {"bin_tag": created}


@app.patch("/api/storage-units/{unit_id}")
def update_storage_unit(unit_id: str, payload: UpdateStorageUnitPayload):
    conn = get_conn()
    with conn:
        conn.execute(
            "UPDATE storage_units SET map_x = ?, map_y = ? WHERE id = ?",
            (payload.map_x, payload.map_y, unit_id),
        )
    updated = dict(conn.execute("SELECT * FROM storage_units WHERE id = ?", (unit_id,)).fetchone())
    conn.close()
    return {"storage_unit": updated}


UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
THUMBS_DIR.mkdir(parents=True, exist_ok=True)


@app.get("/media/thumbs/{kind}/{filename:path}")
def get_thumbnail(kind: str, filename: str, w: int = Query(default=640, ge=160, le=1280)):
    if kind == "attachments":
        base_dir = ATTACHMENTS_DIR
    elif kind == "uploads":
        base_dir = UPLOADS_DIR
    else:
        raise HTTPException(status_code=404, detail="Unknown media kind")

    src_path = (base_dir / filename).resolve()
    try:
        src_path.relative_to(base_dir.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid media path")

    if not src_path.is_file():
        raise HTTPException(status_code=404, detail="Image not found")

    safe_name = filename.replace("/", "__")
    thumb_path = THUMBS_DIR / f"{kind}__{w}__{safe_name}.jpg"
    if not thumb_path.exists() or thumb_path.stat().st_mtime < src_path.stat().st_mtime:
        THUMBS_DIR.mkdir(parents=True, exist_ok=True)
        with Image.open(src_path) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "L"):
                img = img.convert("RGB")
            if img.width > w:
                ratio = w / img.width
                img = img.resize((w, max(1, int(img.height * ratio))), Image.Resampling.LANCZOS)
            img.save(thumb_path, format="JPEG", quality=62, optimize=True, progressive=True)

    return FileResponse(
        str(thumb_path),
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )


app.mount("/media/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")

if ATTACHMENTS_DIR.exists():
    app.mount("/media/attachments", StaticFiles(directory=str(ATTACHMENTS_DIR)), name="attachments")


@app.get("/")
def root_redirect():
    return RedirectResponse(url="/portal/")


class ImmutableStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope):
        resp = await super().get_response(path, scope)
        if resp.status_code == 200:
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return resp


if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", ImmutableStaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/kiosk")
    @app.get("/kiosk/")
    @app.get("/portal")
    @app.get("/portal/")
    def serve_spa():
        return FileResponse(
            str(FRONTEND_DIST / "index.html"),
            headers={"Cache-Control": "no-cache"},
        )
