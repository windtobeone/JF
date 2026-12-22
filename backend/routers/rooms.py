"""Server room location management routes (list: authenticated; mutate: admin only)."""

from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Query, status

from backend.database import db_session, now_iso
from backend.deps import get_current_user, require_admin, row_to_room_out
from backend.schemas import RoomCreateRequest, RoomOut, RoomUpdateRequest

router = APIRouter(prefix="/api/rooms", tags=["rooms"])


@router.get("")
def list_rooms(
    include_inactive: bool = Query(default=False),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    where_sql = "" if include_inactive else "WHERE rm.is_active = 1"
    with db_session() as conn:
        rows = conn.execute(
            f"""
            SELECT rm.*,
                   (SELECT COUNT(*) FROM inspection_logs l WHERE l.room_id = rm.id) AS log_count
            FROM rooms rm
            {where_sql}
            ORDER BY rm.sort_order ASC, rm.id ASC
            """
        ).fetchall()
    items = [row_to_room_out(r) for r in rows]
    return {"items": items, "total": len(items)}


@router.post("", status_code=status.HTTP_201_CREATED, response_model=RoomOut)
def create_room(payload: RoomCreateRequest, _admin: sqlite3.Row = Depends(require_admin)):
    ts = now_iso()
    with db_session() as conn:
        dup = conn.execute("SELECT id FROM rooms WHERE lower(name) = lower(?)", (payload.name,)).fetchone()
        if dup:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="该机房名称已存在")
        cur = conn.execute(
            """
            INSERT INTO rooms (name, location, sort_order, is_active, created_at, updated_at)
            VALUES (?, ?, ?, 1, ?, ?)
            """,
            (payload.name, payload.location, payload.sort_order, ts, ts),
        )
        row = conn.execute(
            "SELECT rm.*, 0 AS log_count FROM rooms rm WHERE rm.id = ?",
            (cur.lastrowid,),
        ).fetchone()
    return row_to_room_out(row)


@router.patch("/{room_id}", response_model=RoomOut)
def update_room(
    room_id: int,
    payload: RoomUpdateRequest,
    _admin: sqlite3.Row = Depends(require_admin),
):
    with db_session() as conn:
        target = conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
        if not target:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="机房不存在")

        new_name = payload.name if payload.name is not None else target["name"]
        new_loc = payload.location if payload.location is not None else target["location"]
        new_sort = payload.sort_order if payload.sort_order is not None else target["sort_order"]
        new_active = payload.is_active if payload.is_active is not None else bool(target["is_active"])

        if new_name.lower() != target["name"].lower():
            dup = conn.execute(
                "SELECT id FROM rooms WHERE lower(name) = lower(?) AND id != ?",
                (new_name, room_id),
            ).fetchone()
            if dup:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="该机房名称已存在")

        if bool(target["is_active"]) and not new_active:
            other_active = conn.execute(
                "SELECT COUNT(*) FROM rooms WHERE is_active = 1 AND id != ?",
                (room_id,),
            ).fetchone()[0]
            if other_active == 0:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="系统至少需要保留一个启用状态的机房")

        conn.execute(
            """
            UPDATE rooms
            SET name = ?, location = ?, sort_order = ?, is_active = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_name, new_loc, new_sort, 1 if new_active else 0, now_iso(), room_id),
        )
        row = conn.execute(
            """
            SELECT rm.*,
                   (SELECT COUNT(*) FROM inspection_logs l WHERE l.room_id = rm.id) AS log_count
            FROM rooms rm WHERE rm.id = ?
            """,
            (room_id,),
        ).fetchone()
    return row_to_room_out(row)


@router.delete("/{room_id}")
def delete_room(room_id: int, _admin: sqlite3.Row = Depends(require_admin)):
    with db_session() as conn:
        target = conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
        if not target:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="机房不存在")
        log_count = conn.execute("SELECT COUNT(*) FROM inspection_logs WHERE room_id = ?", (room_id,)).fetchone()[0]
        if log_count > 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"该机房已关联 {log_count} 条巡检日志，不可删除，请改用「停用」",
            )
        if bool(target["is_active"]):
            other_active = conn.execute(
                "SELECT COUNT(*) FROM rooms WHERE is_active = 1 AND id != ?",
                (room_id,),
            ).fetchone()[0]
            if other_active == 0:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="系统至少需要保留一个启用状态的机房")
        conn.execute("DELETE FROM rooms WHERE id = ?", (room_id,))
    return {"ok": True}
