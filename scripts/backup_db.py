#!/usr/bin/env python3
"""Back up the Lab Inventory SQLite database locally and (optionally) to SharePoint.

How it works:
  1. Takes a consistent snapshot with SQLite's online backup API. This is safe
     while uvicorn is running, even in WAL mode.
  2. Runs `PRAGMA integrity_check` on the snapshot and refuses to keep a corrupt copy.
  3. Gzips it to backups/inventory-YYYY-MM-DD_HHMMSS.db.gz (written atomically).
  4. Deletes old local backups, keeping the newest BACKUP_KEEP_LOCAL files.
  5. If BACKUP_RCLONE_REMOTE is set, uploads the file with rclone (e.g. to a
     SharePoint document library). It can also prune remote backups older than
     BACKUP_REMOTE_KEEP_DAYS.

Configuration is read from environment variables, which can also be set in
scripts/backup.env (gitignored). See scripts/backup.env.example.

Exit codes: 0 = success, 1 = local backup failed, 2 = local OK but remote upload failed.
"""
from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import gzip
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SYSTEM_DATA_DIR = Path("/var/lib/lab-inventory-tracker")
DEFAULT_ENV_FILE = REPO_ROOT / "scripts" / "backup.env"
BACKUP_PREFIX = "inventory-"
BACKUP_SUFFIX = ".db.gz"


def resolve_default_paths() -> tuple[Path, Path]:
    """Match backend/db.py data/backups directory resolution."""
    data_override = os.environ.get("LAB_INVENTORY_DATA_DIR", "").strip()
    if data_override:
        data_dir = Path(data_override).expanduser().resolve()
        default_dest = data_dir / "backups"
    elif SYSTEM_DATA_DIR.is_dir() and os.access(SYSTEM_DATA_DIR, os.W_OK):
        data_dir = SYSTEM_DATA_DIR
        default_dest = data_dir / "backups"
    else:
        data_dir = REPO_ROOT / "backend" / "data"
        default_dest = REPO_ROOT / "backups"

    backups_override = os.environ.get("LAB_INVENTORY_BACKUPS_DIR", "").strip()
    if backups_override:
        default_dest = Path(backups_override).expanduser().resolve()

    return data_dir / "inventory.db", default_dest


def log(msg: str) -> None:
    stamp = dt.datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S %Z")
    print(f"[{stamp}] {msg}", flush=True)


def load_env_file(path: Path) -> None:
    """Minimal KEY=VALUE loader. Real environment variables take precedence."""
    if not path.is_file():
        return
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def snapshot_database(db_path: Path, out_path: Path) -> None:
    src = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=30)
    try:
        dst = sqlite3.connect(out_path)
        try:
            src.backup(dst)
            dst.execute("PRAGMA journal_mode = DELETE")  # self-contained file, no -wal sidecar
            result = dst.execute("PRAGMA integrity_check").fetchone()[0]
            if result != "ok":
                raise RuntimeError(f"integrity_check failed on snapshot: {result}")
        finally:
            dst.close()
    finally:
        src.close()


def gzip_atomic(src: Path, final_path: Path) -> None:
    tmp_path = final_path.with_suffix(final_path.suffix + ".partial")
    with open(src, "rb") as fin, gzip.open(tmp_path, "wb", compresslevel=9) as fout:
        shutil.copyfileobj(fin, fout)
    os.chmod(tmp_path, 0o600)  # contains confidential inventory data
    os.replace(tmp_path, final_path)


def prune_local(dest: Path, keep: int) -> list[Path]:
    backups = sorted(dest.glob(f"{BACKUP_PREFIX}*{BACKUP_SUFFIX}"))
    stale = backups[:-keep] if keep > 0 else []
    for path in stale:
        path.unlink(missing_ok=True)
    return stale


def upload_remote(backup_file: Path, remote: str, rclone_bin: str, keep_days: int) -> None:
    remote = remote.rstrip("/")
    cmd = [rclone_bin, "copyto", str(backup_file), f"{remote}/{backup_file.name}", "--retries", "3"]
    log(f"Uploading to {remote}/{backup_file.name}")
    subprocess.run(cmd, check=True, timeout=600)

    if keep_days > 0:
        log(f"Pruning remote backups older than {keep_days} days")
        subprocess.run(
            [
                rclone_bin, "delete", remote,
                "--min-age", f"{keep_days}d",
                "--include", f"{BACKUP_PREFIX}*{BACKUP_SUFFIX}",
            ],
            check=True,
            timeout=600,
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--env-file", type=Path, default=DEFAULT_ENV_FILE)
    parser.add_argument("--db", type=Path, default=None, help="path to inventory.db (defaults to LAB_INVENTORY_DATA_DIR or /var/lib/lab-inventory-tracker)")
    parser.add_argument("--dest", type=Path, default=None, help="destination backups directory")
    parser.add_argument("--local-only", action="store_true", help="skip the remote upload even if one is configured")
    args = parser.parse_args()

    load_env_file(args.env_file)
    default_db, default_dest = resolve_default_paths()
    db_path = (args.db or Path(os.environ.get("BACKUP_DB_PATH") or default_db)).resolve()
    dest = (args.dest or Path(os.environ.get("BACKUP_DIR") or default_dest)).resolve()
    keep_local = int(os.environ.get("BACKUP_KEEP_LOCAL", "20"))
    remote = os.environ.get("BACKUP_RCLONE_REMOTE", "").strip()
    rclone_bin = os.environ.get("BACKUP_RCLONE_BIN", "rclone")
    keep_remote_days = int(os.environ.get("BACKUP_REMOTE_KEEP_DAYS", "0"))

    if not db_path.is_file():
        log(f"ERROR: database not found at {db_path}")
        return 1

    dest.mkdir(parents=True, exist_ok=True)
    os.chmod(dest, 0o700)

    # Single-instance lock so a slow upload never overlaps the next run
    lock_file = open(dest / ".backup.lock", "w")
    try:
        fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        log("Another backup is already running; exiting.")
        return 1

    stamp = dt.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    final_path = dest / f"{BACKUP_PREFIX}{stamp}{BACKUP_SUFFIX}"

    try:
        with tempfile.TemporaryDirectory(dir=dest, prefix=".snapshot-") as tmp:
            snap = Path(tmp) / "inventory.db"
            snapshot_database(db_path, snap)
            raw_size = snap.stat().st_size
            gzip_atomic(snap, final_path)
        log(f"Local backup OK: {final_path} ({raw_size / 1024:.1f} KB raw -> {final_path.stat().st_size / 1024:.1f} KB gz)")
    except Exception as exc:  # noqa: BLE001
        log(f"ERROR: local backup failed: {exc}")
        return 1

    removed = prune_local(dest, keep_local)
    if removed:
        log(f"Pruned {len(removed)} old local backup(s); keeping newest {keep_local}")

    if not remote or args.local_only:
        if not remote:
            log("No BACKUP_RCLONE_REMOTE configured; skipping SharePoint upload.")
        return 0

    try:
        upload_remote(final_path, remote, rclone_bin, keep_remote_days)
        log("Remote upload OK")
    except FileNotFoundError:
        log(f"ERROR: rclone binary not found ({rclone_bin}); local backup kept.")
        return 2
    except subprocess.CalledProcessError as exc:
        log(f"ERROR: remote upload failed (exit {exc.returncode}); local backup kept.")
        return 2
    except subprocess.TimeoutExpired:
        log("ERROR: remote upload timed out; local backup kept.")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
