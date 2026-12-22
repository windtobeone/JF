"""Admin-only user account management routes."""

from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, HTTPException, status

from backend.database import db_session, now_iso
from backend.deps import require_admin, row_to_user_out
from backend.schemas import UserCreateRequest, UserResetPasswordRequest, UserUpdateRequest
from backend.security import hash_password

router = APIRouter(prefix="/api/users", tags=["users"])


@router.get("")
def list_users(_admin: sqlite3.Row = Depends(require_admin)):
    with db_session() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY id ASC").fetchall()
    items = [row_to_user_out(r) for r in rows]
    return {"items": items, "total": len(items)}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_user(payload: UserCreateRequest, _admin: sqlite3.Row = Depends(require_admin)):
    ts = now_iso()
    with db_session() as conn:
        existing = conn.execute("SELECT id FROM users WHERE lower(username) = lower(?)", (payload.username,)).fetchone()
        if existing:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="该登录账号已存在")
        cur = conn.execute(
            """
            INSERT INTO users (
                username, display_name, password_hash, role,
                is_active, must_change_password, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 1, 0, ?, ?)
            """,
            (
                payload.username,
                payload.display_name,
                hash_password(payload.password),
                payload.role,
                ts,
                ts,
            ),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    return row_to_user_out(row)


@router.patch("/{user_id}")
def update_user(
    user_id: int,
    payload: UserUpdateRequest,
    admin: sqlite3.Row = Depends(require_admin),
):
    with db_session() as conn:
        target = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not target:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="用户不存在")

        new_name = payload.display_name if payload.display_name is not None else target["display_name"]
        new_role = payload.role if payload.role is not None else target["role"]
        new_active = payload.is_active if payload.is_active is not None else bool(target["is_active"])

        if user_id == admin["id"] and not new_active:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="不能停用当前登录的管理员账号")

        if target["role"] == "admin" and bool(target["is_active"]) and (new_role != "admin" or not new_active):
            other_admins = conn.execute(
                "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?",
                (user_id,),
            ).fetchone()[0]
            if other_admins == 0:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="系统至少需要保留一名启用状态的管理员")

        conn.execute(
            "UPDATE users SET display_name = ?, role = ?, is_active = ?, updated_at = ? WHERE id = ?",
            (new_name, new_role, 1 if new_active else 0, now_iso(), user_id),
        )
        if not new_active:
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        updated = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return row_to_user_out(updated)


@router.post("/{user_id}/reset-password")
def reset_user_password(
    user_id: int,
    payload: UserResetPasswordRequest,
    _admin: sqlite3.Row = Depends(require_admin),
):
    with db_session() as conn:
        target = conn.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
        if not target:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="用户不存在")
        conn.execute(
            "UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?",
            (hash_password(payload.new_password), now_iso(), user_id),
        )
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    return {"ok": True}
