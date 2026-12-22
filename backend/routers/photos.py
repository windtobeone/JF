"""Inspection photo upload, caption editing, deletion, and authenticated media routes."""

from __future__ import annotations

import sqlite3
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from backend import config
from backend.database import db_session, now_iso
from backend.deps import can_modify_log, get_current_user
from backend.schemas import PhotoCaptionUpdate
from backend.services.image_service import (
    delete_stored_files,
    resolve_upload_file,
    validate_and_store_image,
)
from backend.services.inspection_service import format_photo_out

router = APIRouter(tags=["photos"])


def _get_photo_for_write(conn: sqlite3.Connection, photo_id: int, current_user: sqlite3.Row) -> sqlite3.Row:
    photo = conn.execute(
        """
        SELECT p.*, l.created_by AS log_created_by
        FROM inspection_photos p
        JOIN inspection_logs l ON l.id = p.log_id
        WHERE p.id = ?
        """,
        (photo_id,),
    ).fetchone()
    if not photo:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="照片不存在")
    if current_user["role"] != "admin" and photo["log_created_by"] != current_user["id"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="无权操作该照片")
    return photo


def _serve_photo_asset(photo_id: int, *, thumbnail: bool) -> FileResponse:
    with db_session() as conn:
        photo = conn.execute(
            "SELECT file_path, thumb_path, mime_type FROM inspection_photos WHERE id = ?",
            (photo_id,),
        ).fetchone()
        if not photo:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="照片不存在")
    rel_path = photo["thumb_path"] if thumbnail else photo["file_path"]
    media_type = "image/jpeg" if thumbnail else photo["mime_type"]
    path = resolve_upload_file(rel_path)
    return FileResponse(
        path,
        media_type=media_type,
        headers={"Cache-Control": "private, max-age=86400"},
    )


@router.post("/api/logs/{log_id}/photos", status_code=status.HTTP_201_CREATED)
async def upload_photos(
    log_id: int,
    files: list[UploadFile] = File(...),
    captions: list[str] | None = Form(default=None),
    current_user: sqlite3.Row = Depends(get_current_user),
):
    if not files:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="请选择至少一张图片")

    with db_session() as conn:
        log_row = conn.execute("SELECT * FROM inspection_logs WHERE id = ?", (log_id,)).fetchone()
        if not log_row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="巡检日志不存在")
        if not can_modify_log(log_row, current_user):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="仅日志创建人或管理员可上传照片")
        existing_count = conn.execute("SELECT COUNT(*) FROM inspection_photos WHERE log_id = ?", (log_id,)).fetchone()[0]
        if existing_count + len(files) > config.MAX_PHOTOS_PER_LOG:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"单篇日志最多保存 {config.MAX_PHOTOS_PER_LOG} 张照片（当前已有 {existing_count} 张）",
            )
        inspection_date = log_row["inspection_date"]

    stored_items: list[dict[str, Any]] = []
    max_mb = config.MAX_PHOTO_SIZE_BYTES // (1024 * 1024)
    try:
        for idx, upload in enumerate(files):
            raw_bytes = await upload.read(config.MAX_PHOTO_SIZE_BYTES + 1)
            if len(raw_bytes) > config.MAX_PHOTO_SIZE_BYTES:
                raise HTTPException(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    detail=f"单张图片不能超过 {max_mb}MB",
                )
            info = await run_in_threadpool(
                validate_and_store_image,
                raw_bytes,
                upload.filename or "photo.jpg",
                inspection_date,
            )
            caption = ""
            if captions and idx < len(captions):
                caption = (captions[idx] or "").strip()[:200]
            info["caption"] = caption
            stored_items.append(info)
    except Exception:
        for item in stored_items:
            delete_stored_files(item["file_path"], item["thumb_path"])
        raise

    created_photos: list[dict[str, Any]] = []
    ts = now_iso()
    try:
        with db_session() as conn:
            conn.execute("BEGIN IMMEDIATE")
            still_exists = conn.execute("SELECT id FROM inspection_logs WHERE id = ?", (log_id,)).fetchone()
            if not still_exists:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="巡检日志不存在")
            cur_count = conn.execute("SELECT COUNT(*) FROM inspection_photos WHERE log_id = ?", (log_id,)).fetchone()[0]
            if cur_count + len(stored_items) > config.MAX_PHOTOS_PER_LOG:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"单篇日志最多保存 {config.MAX_PHOTOS_PER_LOG} 张照片（当前已有 {cur_count} 张）",
                )
            max_order = conn.execute(
                "SELECT COALESCE(MAX(sort_order), -1) FROM inspection_photos WHERE log_id = ?",
                (log_id,),
            ).fetchone()[0]
            for offset, item in enumerate(stored_items, start=1):
                cur = conn.execute(
                    """
                    INSERT INTO inspection_photos (
                        log_id, file_path, thumb_path, original_name, mime_type,
                        file_size, width, height, caption, sort_order, uploaded_by, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        log_id,
                        item["file_path"],
                        item["thumb_path"],
                        item["original_name"],
                        item["mime_type"],
                        item["file_size"],
                        item["width"],
                        item["height"],
                        item["caption"],
                        max_order + offset,
                        current_user["id"],
                        ts,
                    ),
                )
                row = conn.execute("SELECT * FROM inspection_photos WHERE id = ?", (cur.lastrowid,)).fetchone()
                created_photos.append(format_photo_out(row))
    except Exception:
        for item in stored_items:
            delete_stored_files(item["file_path"], item["thumb_path"])
        raise

    return {"photos": created_photos}


@router.patch("/api/photos/{photo_id}")
def update_photo_caption(
    photo_id: int,
    payload: PhotoCaptionUpdate,
    current_user: sqlite3.Row = Depends(get_current_user),
):
    with db_session() as conn:
        _get_photo_for_write(conn, photo_id, current_user)
        conn.execute("UPDATE inspection_photos SET caption = ? WHERE id = ?", (payload.caption.strip(), photo_id))
        updated = conn.execute("SELECT * FROM inspection_photos WHERE id = ?", (photo_id,)).fetchone()
    return format_photo_out(updated)


@router.delete("/api/photos/{photo_id}")
def delete_photo(photo_id: int, current_user: sqlite3.Row = Depends(get_current_user)):
    with db_session() as conn:
        photo = _get_photo_for_write(conn, photo_id, current_user)
        file_path, thumb_path = photo["file_path"], photo["thumb_path"]
        conn.execute("DELETE FROM inspection_photos WHERE id = ?", (photo_id,))

    delete_stored_files(file_path, thumb_path)
    return {"ok": True}


@router.get("/api/photos/{photo_id}/file")
def get_photo_file(photo_id: int, _current_user: sqlite3.Row = Depends(get_current_user)):
    return _serve_photo_asset(photo_id, thumbnail=False)


@router.get("/api/photos/{photo_id}/thumb")
def get_photo_thumb(photo_id: int, _current_user: sqlite3.Row = Depends(get_current_user)):
    return _serve_photo_asset(photo_id, thumbnail=True)
