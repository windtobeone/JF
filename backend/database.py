"""SQLite database initialization, WAL configuration, and connection context manager."""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from backend import config
from backend.security import hash_password

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'inspector')),
    is_active INTEGER NOT NULL DEFAULT 1,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    location TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rooms_sort ON rooms(sort_order ASC, id ASC);

CREATE TABLE IF NOT EXISTS inspection_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL DEFAULT 1,
    inspection_date TEXT NOT NULL,
    inspection_time TEXT NOT NULL,
    shift_label TEXT NOT NULL DEFAULT '日常巡检',
    weekday TEXT NOT NULL,
    weather TEXT NOT NULL DEFAULT '',
    outdoor_temp TEXT NOT NULL DEFAULT '',

    env_temp TEXT NOT NULL DEFAULT '',
    env_humidity TEXT NOT NULL DEFAULT '',
    env_state_note TEXT NOT NULL DEFAULT '',
    env_clean TEXT NOT NULL CHECK(env_clean IN ('clean', 'dirty')) DEFAULT 'clean',
    env_clean_note TEXT NOT NULL DEFAULT '',
    env_alarm TEXT NOT NULL CHECK(env_alarm IN ('none', 'yes')) DEFAULT 'none',
    env_alarm_note TEXT NOT NULL DEFAULT '',

    power_voltage TEXT NOT NULL DEFAULT '',
    power_current TEXT NOT NULL DEFAULT '',
    power_meter TEXT NOT NULL DEFAULT '',
    power_note TEXT NOT NULL DEFAULT '',

    ac_status TEXT NOT NULL CHECK(ac_status IN ('normal', 'abnormal')) DEFAULT 'normal',
    ac_note TEXT NOT NULL DEFAULT '',
    ups_status TEXT NOT NULL CHECK(ups_status IN ('normal', 'abnormal')) DEFAULT 'normal',
    ups_note TEXT NOT NULL DEFAULT '',
    fire_status TEXT NOT NULL CHECK(fire_status IN ('normal', 'abnormal')) DEFAULT 'normal',
    fire_note TEXT NOT NULL DEFAULT '',
    pdu_status TEXT NOT NULL CHECK(pdu_status IN ('normal', 'abnormal')) DEFAULT 'normal',
    pdu_note TEXT NOT NULL DEFAULT '',
    monitor_status TEXT NOT NULL CHECK(monitor_status IN ('normal', 'abnormal')) DEFAULT 'normal',
    monitor_note TEXT NOT NULL DEFAULT '',

    server_status TEXT NOT NULL CHECK(server_status IN ('normal', 'abnormal')) DEFAULT 'normal',
    server_status_note TEXT NOT NULL DEFAULT '',
    server_clean TEXT NOT NULL CHECK(server_clean IN ('clean', 'dirty')) DEFAULT 'clean',
    server_clean_note TEXT NOT NULL DEFAULT '',
    server_alarm TEXT NOT NULL CHECK(server_alarm IN ('none', 'yes')) DEFAULT 'none',
    server_alarm_note TEXT NOT NULL DEFAULT '',

    storage_status TEXT NOT NULL CHECK(storage_status IN ('normal', 'abnormal')) DEFAULT 'normal',
    storage_status_note TEXT NOT NULL DEFAULT '',
    storage_clean TEXT NOT NULL CHECK(storage_clean IN ('clean', 'dirty')) DEFAULT 'clean',
    storage_clean_note TEXT NOT NULL DEFAULT '',
    storage_alarm TEXT NOT NULL CHECK(storage_alarm IN ('none', 'yes')) DEFAULT 'none',
    storage_alarm_note TEXT NOT NULL DEFAULT '',

    network_status TEXT NOT NULL CHECK(network_status IN ('normal', 'abnormal')) DEFAULT 'normal',
    network_status_note TEXT NOT NULL DEFAULT '',
    network_clean TEXT NOT NULL CHECK(network_clean IN ('clean', 'dirty')) DEFAULT 'clean',
    network_clean_note TEXT NOT NULL DEFAULT '',
    network_alarm TEXT NOT NULL CHECK(network_alarm IN ('none', 'yes')) DEFAULT 'none',
    network_alarm_note TEXT NOT NULL DEFAULT '',

    important_events TEXT NOT NULL DEFAULT '',
    duty_officer TEXT NOT NULL,
    abnormal_count INTEGER NOT NULL DEFAULT 0,
    resolution_status TEXT NOT NULL CHECK(resolution_status IN ('none', 'pending', 'resolved')) DEFAULT 'none',
    resolution_note TEXT NOT NULL DEFAULT '',
    resolved_by INTEGER NULL,
    resolved_at TEXT NULL,
    created_by INTEGER NOT NULL,
    updated_by INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,

    FOREIGN KEY (room_id) REFERENCES rooms(id),
    FOREIGN KEY (created_by) REFERENCES users(id),
    FOREIGN KEY (updated_by) REFERENCES users(id),
    FOREIGN KEY (resolved_by) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_logs_date_desc ON inspection_logs(inspection_date DESC, inspection_time DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_logs_abnormal ON inspection_logs(abnormal_count);
CREATE INDEX IF NOT EXISTS idx_logs_created_by ON inspection_logs(created_by);

CREATE TABLE IF NOT EXISTS inspection_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    log_id INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    thumb_path TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    uploaded_by INTEGER NOT NULL,
    created_at TEXT NOT NULL,

    FOREIGN KEY (log_id) REFERENCES inspection_logs(id) ON DELETE CASCADE,
    FOREIGN KEY (uploaded_by) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_photos_log_id ON inspection_photos(log_id, sort_order, id);
"""


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def now_utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def get_connection(db_path: Path | None = None) -> sqlite3.Connection:
    target = db_path or config.DB_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target), timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    return conn


def _tighten_permissions(path: Path, mode: int) -> None:
    try:
        if path.exists():
            os.chmod(path, mode)
    except OSError:
        pass


@contextmanager
def db_session(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    conn = get_connection(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _migrate_v1_1_resolution_columns(conn: sqlite3.Connection) -> None:
    """Idempotently add v1.1.0 abnormal resolution tracking columns to existing databases."""
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(inspection_logs)").fetchall()}
    if "resolution_status" not in cols:
        conn.execute(
            "ALTER TABLE inspection_logs ADD COLUMN resolution_status TEXT NOT NULL DEFAULT 'none'"
        )
    if "resolution_note" not in cols:
        conn.execute("ALTER TABLE inspection_logs ADD COLUMN resolution_note TEXT NOT NULL DEFAULT ''")
    if "resolved_by" not in cols:
        conn.execute("ALTER TABLE inspection_logs ADD COLUMN resolved_by INTEGER NULL")
    if "resolved_at" not in cols:
        conn.execute("ALTER TABLE inspection_logs ADD COLUMN resolved_at TEXT NULL")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_logs_resolution ON inspection_logs(resolution_status);")
    # Backfill existing abnormal logs that defaulted to 'none'
    conn.execute(
        "UPDATE inspection_logs SET resolution_status = 'pending' "
        "WHERE abnormal_count > 0 AND resolution_status = 'none'"
    )


def _migrate_v1_2_rooms(conn: sqlite3.Connection) -> None:
    """Idempotently ensure default room exists and migrate inspection_logs.room_id."""
    room_row = conn.execute("SELECT id FROM rooms ORDER BY sort_order ASC, id ASC LIMIT 1").fetchone()
    if not room_row:
        ts = now_iso()
        cur = conn.execute(
            """
            INSERT INTO rooms (name, location, sort_order, is_active, created_at, updated_at)
            VALUES (?, ?, 0, 1, ?, ?)
            """,
            ("默认机房", "", ts, ts),
        )
        default_room_id = cur.lastrowid
    else:
        default_room_id = room_row["id"]

    cols = {row["name"] for row in conn.execute("PRAGMA table_info(inspection_logs)").fetchall()}
    if "room_id" not in cols:
        conn.execute(
            f"ALTER TABLE inspection_logs ADD COLUMN room_id INTEGER NOT NULL DEFAULT {int(default_room_id)}"
        )
    # Backfill any invalid/missing room_id to default room
    conn.execute(
        """
        UPDATE inspection_logs
        SET room_id = ?
        WHERE room_id IS NULL
           OR room_id NOT IN (SELECT id FROM rooms)
        """,
        (default_room_id,),
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_logs_room_date "
        "ON inspection_logs(room_id, inspection_date DESC, inspection_time DESC, id DESC);"
    )


def init_db(db_path: Path | None = None) -> None:
    target = db_path or config.DB_PATH
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    config.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    _tighten_permissions(config.DATA_DIR, 0o700)
    _tighten_permissions(config.UPLOAD_DIR, 0o700)
    with db_session(target) as conn:
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.executescript(SCHEMA_SQL)
        _migrate_v1_1_resolution_columns(conn)
        _migrate_v1_2_rooms(conn)
        count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if count == 0:
            ts = now_iso()
            conn.execute(
                """
                INSERT INTO users (
                    username, display_name, password_hash, role,
                    is_active, must_change_password, created_at, updated_at
                ) VALUES (?, ?, ?, 'admin', 1, 1, ?, ?)
                """,
                (
                    config.DEFAULT_ADMIN_USERNAME,
                    config.DEFAULT_ADMIN_DISPLAY_NAME,
                    hash_password(config.DEFAULT_ADMIN_PASSWORD),
                    ts,
                    ts,
                ),
            )
    _tighten_permissions(target, 0o600)
    for suffix in ("-wal", "-shm"):
        _tighten_permissions(Path(f"{target}{suffix}"), 0o600)

