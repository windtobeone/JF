"""Shared FastAPI dependencies, auth/RBAC guards, query validators, and row mappers."""

from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Any

from fastapi import Depends, HTTPException, Request, Response, status

from backend import config
from backend.database import db_session, now_utc_iso
from backend.schemas import RoomOut, UserOut
from backend.security import hash_session_token
from backend.services.inspection_service import evaluate_abnormals, format_photo_out

MONTH_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])$"
DATE_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$"


def ensure_valid_date_param(date_str: str | None) -> str | None:
    if date_str is None:
        return None
    val = date_str.strip()
    if not val:
        return None
    try:
        datetime.strptime(val, "%Y-%m-%d")
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="日期不是有效的日历日期",
        ) from exc
    return val


def row_to_user_out(row: sqlite3.Row) -> UserOut:
    return UserOut(
        id=row["id"],
        username=row["username"],
        display_name=row["display_name"],
        role=row["role"],
        is_active=bool(row["is_active"]),
        must_change_password=bool(row["must_change_password"]),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def row_to_room_out(row: sqlite3.Row) -> RoomOut:
    return RoomOut(
        id=row["id"],
        name=row["name"],
        location=row["location"],
        sort_order=row["sort_order"],
        is_active=bool(row["is_active"]),
        log_count=row["log_count"] if "log_count" in row.keys() else 0,
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def set_session_cookie(response: Response, raw_token: str, days: int) -> None:
    response.set_cookie(
        key=config.SESSION_COOKIE_NAME,
        value=raw_token,
        max_age=days * 86400,
        httponly=True,
        samesite="lax",
        secure=config.COOKIE_SECURE,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(
        key=config.SESSION_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        secure=config.COOKIE_SECURE,
        path="/",
    )


def get_current_user(request: Request) -> sqlite3.Row:
    raw_token = request.cookies.get(config.SESSION_COOKIE_NAME)
    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="请先登录系统")
    token_hash = hash_session_token(raw_token)
    now_utc = now_utc_iso()
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT u.*
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1
            """,
            (token_hash, now_utc),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录状态已失效，请重新登录")
        return row


def require_admin(current_user: sqlite3.Row = Depends(get_current_user)) -> sqlite3.Row:
    if current_user["role"] != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="仅管理员可执行此操作")
    return current_user


def _is_created_today(created_at: str | None) -> bool:
    if not created_at or len(created_at) < 10:
        return False
    today_local = datetime.now().astimezone().strftime("%Y-%m-%d")
    return created_at[:10] == today_local


def can_modify_log(log_row: sqlite3.Row | dict[str, Any], user: sqlite3.Row) -> bool:
    """Admin may modify any log; inspectors may modify/delete only their own logs created today."""
    if user["role"] == "admin":
        return True
    if log_row["created_by"] != user["id"]:
        return False
    return _is_created_today(log_row["created_at"])


def ensure_can_modify_log(
    log_row: sqlite3.Row | dict[str, Any],
    user: sqlite3.Row,
    action: str = "修改",
) -> None:
    """Enforce Strategy B RBAC with clear 403 error distinctions."""
    if user["role"] == "admin":
        return
    if log_row["created_by"] != user["id"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"仅日志创建人或管理员可{action}",
        )
    if not _is_created_today(log_row["created_at"]):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"普通值班员仅可{action}当天提交的记录，历史记录已锁定，如需修正请联系管理员",
        )


def resolve_room_id_for_write(
    conn: sqlite3.Connection,
    requested_room_id: int | None,
    existing_room_id: int | None = None,
) -> int:
    """Resolve and validate target room_id for create/update operations."""
    if requested_room_id is None:
        if existing_room_id is not None:
            return existing_room_id
        fallback = conn.execute(
            "SELECT id FROM rooms WHERE is_active = 1 ORDER BY sort_order ASC, id ASC LIMIT 1"
        ).fetchone()
        if not fallback:
            fallback = conn.execute("SELECT id FROM rooms ORDER BY sort_order ASC, id ASC LIMIT 1").fetchone()
        if not fallback:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="系统尚未配置可用机房，请联系管理员")
        return fallback["id"]

    room = conn.execute("SELECT id, is_active FROM rooms WHERE id = ?", (requested_room_id,)).fetchone()
    if not room:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="所选机房不存在")
    if not room["is_active"] and requested_room_id != existing_room_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="所选机房已停用，请选择其他启用机房")
    return room["id"]


def build_log_detail(conn: sqlite3.Connection, log_id: int, current_user: sqlite3.Row) -> dict[str, Any]:
    row = conn.execute(
        """
        SELECT l.*, u.username AS author_username, u.display_name AS author_name,
               ru.display_name AS resolved_by_name,
               rm.name AS room_name, rm.location AS room_location
        FROM inspection_logs l
        JOIN users u ON u.id = l.created_by
        JOIN rooms rm ON rm.id = l.room_id
        LEFT JOIN users ru ON ru.id = l.resolved_by
        WHERE l.id = ?
        """,
        (log_id,),
    ).fetchone()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="巡检日志不存在")
    photos = conn.execute(
        "SELECT * FROM inspection_photos WHERE log_id = ? ORDER BY sort_order ASC, id ASC",
        (log_id,),
    ).fetchall()
    _, abnormal_items = evaluate_abnormals(row)
    editable = can_modify_log(row, current_user)
    data = dict(row)
    data["abnormal_items"] = abnormal_items
    data["can_edit"] = editable
    data["can_delete"] = editable
    data["photos"] = [format_photo_out(p) for p in photos]
    return data
