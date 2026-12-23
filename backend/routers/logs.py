"""Inspection log CRUD, calendar, trends, latest readings, resolution, batch print, and CSV export routes."""

from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Any

from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse

from backend import config
from backend.database import db_session, now_iso
from backend.deps import (
    DATE_PATTERN,
    MONTH_PATTERN,
    build_log_detail,
    can_modify_log,
    ensure_can_modify_log,
    ensure_valid_date_param,
    get_current_user,
    resolve_room_id_for_write,
)
from backend.schemas import LogDetailOut, LogListOut, LogPayload, ResolveLogRequest
from backend.services.image_service import delete_stored_files, resolve_upload_file
from backend.services.inspection_service import (
    build_trend_points,
    compute_weekday,
    evaluate_abnormals,
    generate_logs_csv,
)
from backend.services.pdf_service import generate_logs_pdf

router = APIRouter(prefix="/api/logs", tags=["logs"])

LOG_DATA_FIELDS = [
    "inspection_date",
    "inspection_time",
    "shift_label",
    "weather",
    "outdoor_temp",
    "env_temp",
    "env_humidity",
    "env_state_note",
    "env_clean",
    "env_clean_note",
    "env_alarm",
    "env_alarm_note",
    "power_voltage",
    "power_current",
    "power_meter",
    "power_note",
    "ac_status",
    "ac_note",
    "ups_status",
    "ups_note",
    "fire_status",
    "fire_note",
    "pdu_status",
    "pdu_note",
    "monitor_status",
    "monitor_note",
    "server_status",
    "server_status_note",
    "server_clean",
    "server_clean_note",
    "server_alarm",
    "server_alarm_note",
    "storage_status",
    "storage_status_note",
    "storage_clean",
    "storage_clean_note",
    "storage_alarm",
    "storage_alarm_note",
    "network_status",
    "network_status_note",
    "network_clean",
    "network_clean_note",
    "network_alarm",
    "network_alarm_note",
    "important_events",
]


def build_log_filter_sql(
    month: str | None,
    date: str | None,
    status_filter: str,
    q: str | None,
    room_id: int | None = None,
) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if room_id is not None:
        clauses.append("l.room_id = ?")
        params.append(room_id)
    if date:
        clauses.append("l.inspection_date = ?")
        params.append(date.strip())
    elif month:
        clauses.append("l.inspection_date LIKE ?")
        params.append(f"{month.strip()}-%")
    if status_filter == "normal":
        clauses.append("l.abnormal_count = 0")
    elif status_filter == "abnormal":
        clauses.append("l.abnormal_count > 0")
    elif status_filter == "pending":
        clauses.append("l.resolution_status = 'pending'")
    elif status_filter == "resolved":
        clauses.append("l.resolution_status = 'resolved'")
    if q and q.strip():
        like = f"%{q.strip()}%"
        clauses.append(
            "(l.duty_officer LIKE ? OR l.important_events LIKE ? OR l.shift_label LIKE ? "
            "OR l.weather LIKE ? OR u.display_name LIKE ? OR l.inspection_date LIKE ? "
            "OR rm.name LIKE ? OR rm.location LIKE ?)"
        )
        params.extend([like] * 8)
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    return where_sql, params


@router.get("/check-date")
def check_date_logs(
    date: str = Query(..., pattern=DATE_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    date = ensure_valid_date_param(date) or date
    clauses = ["l.inspection_date = ?"]
    params: list[Any] = [date]
    if room_id is not None:
        clauses.append("l.room_id = ?")
        params.append(room_id)
    with db_session() as conn:
        rows = conn.execute(
            f"""
            SELECT l.id, l.room_id, rm.name AS room_name, l.inspection_time,
                   l.shift_label, l.duty_officer, l.abnormal_count
            FROM inspection_logs l
            JOIN rooms rm ON rm.id = l.room_id
            WHERE {' AND '.join(clauses)}
            ORDER BY l.inspection_time DESC, l.id DESC
            """,
            params,
        ).fetchall()
    return {"date": date, "room_id": room_id, "count": len(rows), "logs": [dict(r) for r in rows]}


@router.get("/latest-readings")
def get_latest_readings(
    room_id: int | None = Query(default=None, ge=1),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    fields = ("env_temp", "env_humidity", "power_voltage", "power_current", "power_meter")
    result: dict[str, Any] = {"found": False, "room_id": room_id, "inspection_date": None}
    for f in fields:
        result[f] = ""
        result[f"{f}_date"] = None

    where_sql = "WHERE room_id = ?" if room_id is not None else ""
    params: list[Any] = [room_id] if room_id is not None else []
    with db_session() as conn:
        rows = conn.execute(
            f"""
            SELECT inspection_date, env_temp, env_humidity, power_voltage, power_current, power_meter
            FROM inspection_logs
            {where_sql}
            ORDER BY inspection_date DESC, inspection_time DESC, id DESC
            LIMIT 30
            """,
            params,
        ).fetchall()

    for row in rows:
        for f in fields:
            val = (row[f] or "").strip()
            if val and not result[f]:
                result[f] = val
                result[f"{f}_date"] = row["inspection_date"]
                result["found"] = True
                if result["inspection_date"] is None:
                    result["inspection_date"] = row["inspection_date"]
    return result


@router.get("/calendar")
def get_calendar_summary(
    month: str = Query(..., pattern=MONTH_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    clauses = ["inspection_date LIKE ?"]
    params: list[Any] = [f"{month}-%"]
    if room_id is not None:
        clauses.append("room_id = ?")
        params.append(room_id)
    with db_session() as conn:
        rows = conn.execute(
            f"""
            SELECT id, inspection_date, abnormal_count, resolution_status
            FROM inspection_logs
            WHERE {' AND '.join(clauses)}
            ORDER BY inspection_date ASC, inspection_time DESC, id DESC
            """,
            params,
        ).fetchall()

    days: dict[str, dict[str, Any]] = {}
    for r in rows:
        d = r["inspection_date"]
        entry = days.get(d)
        if not entry:
            entry = {
                "count": 0,
                "abnormal_count": 0,
                "pending_count": 0,
                "resolved_count": 0,
                "latest_log_id": r["id"],
            }
            days[d] = entry
        entry["count"] += 1
        if r["abnormal_count"] > 0:
            entry["abnormal_count"] += 1
        if r["resolution_status"] == "pending":
            entry["pending_count"] += 1
        elif r["resolution_status"] == "resolved":
            entry["resolved_count"] += 1

    return {"month": month, "room_id": room_id, "days": days}


@router.get("/trends")
def get_logs_trends(
    month: str | None = Query(default=None, pattern=MONTH_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    clauses: list[str] = []
    params: list[Any] = []
    if room_id is not None:
        clauses.append("l.room_id = ?")
        params.append(room_id)

    with db_session() as conn:
        if month and month.strip():
            clauses.append("l.inspection_date LIKE ?")
            params.append(f"{month.strip()}-%")
            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            rows = conn.execute(
                f"""
                SELECT l.id, l.room_id, rm.name AS room_name, l.inspection_date, l.inspection_time,
                       l.env_temp, l.env_humidity, l.power_meter, l.abnormal_count
                FROM inspection_logs l
                JOIN rooms rm ON rm.id = l.room_id
                {where_sql}
                ORDER BY l.inspection_date ASC, l.inspection_time ASC, l.id ASC
                """,
                params,
            ).fetchall()
        else:
            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            raw = conn.execute(
                f"""
                SELECT l.id, l.room_id, rm.name AS room_name, l.inspection_date, l.inspection_time,
                       l.env_temp, l.env_humidity, l.power_meter, l.abnormal_count
                FROM inspection_logs l
                JOIN rooms rm ON rm.id = l.room_id
                {where_sql}
                ORDER BY l.inspection_date DESC, l.inspection_time DESC, l.id DESC
                LIMIT 31
                """,
                params,
            ).fetchall()
            rows = list(reversed(raw))

    return {"month": month or "", "room_id": room_id, "points": build_trend_points(rows)}


def _query_batch_log_ids(
    conn: sqlite3.Connection,
    month: str | None,
    room_id: int | None,
    status_filter: str,
    q: str | None,
    order: str,
) -> list[int]:
    where_sql, params = build_log_filter_sql(month, None, status_filter, q, room_id)
    dir_sql = "ASC" if order == "asc" else "DESC"
    rows = conn.execute(
        f"""
        SELECT l.id
        FROM inspection_logs l
        JOIN users u ON u.id = l.created_by
        JOIN rooms rm ON rm.id = l.room_id
        {where_sql}
        ORDER BY l.inspection_date {dir_sql}, l.inspection_time {dir_sql}, l.id {dir_sql}
        LIMIT ?
        """,
        [*params, config.MAX_PDF_BATCH_LOGS],
    ).fetchall()
    return [r["id"] for r in rows]


def _load_pdf_entry(
    conn: sqlite3.Connection,
    log_id: int,
    current_user: sqlite3.Row,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    detail = build_log_detail(conn, log_id, current_user)
    p_rows = conn.execute(
        """
        SELECT file_path, caption, original_name
        FROM inspection_photos
        WHERE log_id = ?
        ORDER BY sort_order ASC, id ASC
        """,
        (log_id,),
    ).fetchall()
    resolved_photos: list[dict[str, Any]] = []
    for p in p_rows:
        try:
            abs_path = resolve_upload_file(p["file_path"])
        except HTTPException:
            continue
        resolved_photos.append(
            {
                "abs_path": abs_path,
                "caption": p["caption"],
                "original_name": p["original_name"],
            }
        )
    return detail, resolved_photos


def _pdf_response_headers(ascii_name: str, utf8_name: str, inline: bool = False) -> dict[str, str]:
    disposition = "inline" if inline else "attachment"
    return {
        "Content-Disposition": f"{disposition}; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(utf8_name)}",
        "Cache-Control": "private, no-store",
    }


@router.get("/batch-print")
def get_batch_print_logs(
    month: str | None = Query(default=None, pattern=MONTH_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    status_filter: str = Query(
        default="all", alias="status", pattern=r"^(all|normal|abnormal|pending|resolved)$"
    ),
    q: str | None = Query(default=None),
    order: str = Query(default="asc", pattern=r"^(asc|desc)$"),
    current_user: sqlite3.Row = Depends(get_current_user),
):
    with db_session() as conn:
        log_ids = _query_batch_log_ids(conn, month, room_id, status_filter, q, order)
        items = [build_log_detail(conn, lid, current_user) for lid in log_ids]

    return {"month": month or "", "room_id": room_id, "total": len(items), "items": items}


@router.get("/batch-export.pdf")
async def export_batch_logs_pdf(
    month: str | None = Query(default=None, pattern=MONTH_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    status_filter: str = Query(
        default="all", alias="status", pattern=r"^(all|normal|abnormal|pending|resolved)$"
    ),
    q: str | None = Query(default=None),
    order: str = Query(default="asc", pattern=r"^(asc|desc)$"),
    inline: bool = Query(default=False),
    current_user: sqlite3.Row = Depends(get_current_user),
):
    with db_session() as conn:
        log_ids = _query_batch_log_ids(conn, month, room_id, status_filter, q, order)
        if not log_ids:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="当前筛选条件下没有可导出的巡检日志")
        entries = [_load_pdf_entry(conn, lid, current_user) for lid in log_ids]

    suffix = month if month else "all"
    pdf_bytes = await run_in_threadpool(generate_logs_pdf, entries, f"机房巡检手账-{suffix}")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers=_pdf_response_headers(
            f"jf_inspection_logs_{suffix}.pdf",
            f"机房日志批量台账_{suffix}.pdf",
            inline=inline,
        ),
    )


@router.get("/export.csv")
def export_logs_csv(
    month: str | None = Query(default=None, pattern=MONTH_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    status_filter: str = Query(
        default="all", alias="status", pattern=r"^(all|normal|abnormal|pending|resolved)$"
    ),
    q: str | None = Query(default=None),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    where_sql, params = build_log_filter_sql(month, None, status_filter, q, room_id)
    with db_session() as conn:
        rows = conn.execute(
            f"""
            SELECT l.*, u.username AS author_username, rm.name AS room_name,
                   (SELECT COUNT(*) FROM inspection_photos p WHERE p.log_id = l.id) AS photo_count
            FROM inspection_logs l
            JOIN users u ON u.id = l.created_by
            JOIN rooms rm ON rm.id = l.room_id
            {where_sql}
            ORDER BY l.inspection_date DESC, l.inspection_time DESC, l.id DESC
            """,
            params,
        ).fetchall()

    csv_text = generate_logs_csv(rows)
    suffix = month if month else "all"
    filename = f"jf_inspection_logs_{suffix}.csv"
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("", response_model=LogListOut)
def list_logs(
    month: str | None = Query(default=None, pattern=MONTH_PATTERN),
    date: str | None = Query(default=None, pattern=DATE_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    status_filter: str = Query(
        default="all", alias="status", pattern=r"^(all|normal|abnormal|pending|resolved)$"
    ),
    q: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: sqlite3.Row = Depends(get_current_user),
):
    date = ensure_valid_date_param(date)
    where_sql, params = build_log_filter_sql(month, date, status_filter, q, room_id)
    today_str = datetime.now().strftime("%Y-%m-%d")
    offset = (page - 1) * page_size

    with db_session() as conn:
        total = conn.execute(
            f"""
            SELECT COUNT(*)
            FROM inspection_logs l
            JOIN users u ON u.id = l.created_by
            JOIN rooms rm ON rm.id = l.room_id
            {where_sql}
            """,
            params,
        ).fetchone()[0]

        summary_row = conn.execute(
            f"""
            SELECT
                COUNT(*) AS total_count,
                COALESCE(SUM(CASE WHEN l.abnormal_count > 0 THEN 1 ELSE 0 END), 0) AS abnormal_count,
                COALESCE(SUM(CASE WHEN l.resolution_status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count,
                COALESCE(SUM((SELECT COUNT(*) FROM inspection_photos p WHERE p.log_id = l.id)), 0) AS photo_count
            FROM inspection_logs l
            JOIN users u ON u.id = l.created_by
            JOIN rooms rm ON rm.id = l.room_id
            {where_sql}
            """,
            params,
        ).fetchone()

        if room_id is not None:
            today_count = conn.execute(
                "SELECT COUNT(*) FROM inspection_logs WHERE inspection_date = ? AND room_id = ?",
                (today_str, room_id),
            ).fetchone()[0]
        else:
            today_count = conn.execute(
                "SELECT COUNT(*) FROM inspection_logs WHERE inspection_date = ?",
                (today_str,),
            ).fetchone()[0]

        rows = conn.execute(
            f"""
            SELECT l.*, u.username AS author_username, u.display_name AS author_name,
                   ru.display_name AS resolved_by_name,
                   rm.name AS room_name, rm.location AS room_location
            FROM inspection_logs l
            JOIN users u ON u.id = l.created_by
            JOIN rooms rm ON rm.id = l.room_id
            LEFT JOIN users ru ON ru.id = l.resolved_by
            {where_sql}
            ORDER BY l.inspection_date DESC, l.inspection_time DESC, l.id DESC
            LIMIT ? OFFSET ?
            """,
            [*params, page_size, offset],
        ).fetchall()

        log_ids = [r["id"] for r in rows]
        photos_by_log: dict[int, list[sqlite3.Row]] = {lid: [] for lid in log_ids}
        if log_ids:
            placeholders = ",".join("?" for _ in log_ids)
            p_rows = conn.execute(
                f"""
                SELECT id, log_id, caption
                FROM inspection_photos
                WHERE log_id IN ({placeholders})
                ORDER BY sort_order ASC, id ASC
                """,
                log_ids,
            ).fetchall()
            for pr in p_rows:
                photos_by_log[pr["log_id"]].append(pr)

    items = []
    for r in rows:
        _, abnormal_items = evaluate_abnormals(r)
        p_list = photos_by_log.get(r["id"], [])
        editable = can_modify_log(r, current_user)
        items.append(
            {
                "id": r["id"],
                "room_id": r["room_id"],
                "room_name": r["room_name"],
                "room_location": r["room_location"],
                "inspection_date": r["inspection_date"],
                "inspection_time": r["inspection_time"],
                "shift_label": r["shift_label"],
                "weekday": r["weekday"],
                "weather": r["weather"],
                "outdoor_temp": r["outdoor_temp"],
                "env_temp": r["env_temp"],
                "env_humidity": r["env_humidity"],
                "power_meter": r["power_meter"],
                "important_events": r["important_events"],
                "duty_officer": r["duty_officer"],
                "abnormal_count": r["abnormal_count"],
                "abnormal_items": abnormal_items,
                "resolution_status": r["resolution_status"],
                "resolution_note": r["resolution_note"],
                "resolved_by": r["resolved_by"],
                "resolved_by_name": r["resolved_by_name"],
                "resolved_at": r["resolved_at"],
                "photo_count": len(p_list),
                "preview_photos": [
                    {"id": p["id"], "thumb_url": f"/api/photos/{p['id']}/thumb", "caption": p["caption"]}
                    for p in p_list[:3]
                ],
                "created_by": r["created_by"],
                "author_username": r["author_username"],
                "author_name": r["author_name"],
                "can_edit": editable,
                "can_delete": editable,
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
        )

    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "summary": {
            "total_count": summary_row["total_count"],
            "abnormal_count": summary_row["abnormal_count"],
            "pending_count": summary_row["pending_count"],
            "photo_count": summary_row["photo_count"],
            "today_count": today_count,
        },
    }


@router.post("", status_code=status.HTTP_201_CREATED, response_model=LogDetailOut)
def create_log(payload: LogPayload, current_user: sqlite3.Row = Depends(get_current_user)):
    data = payload.model_dump()
    if current_user["role"] == "admin" and payload.duty_officer and payload.duty_officer.strip():
        duty_officer = payload.duty_officer.strip()
    else:
        duty_officer = current_user["display_name"]

    weekday = compute_weekday(payload.inspection_date)
    abnormal_count, _ = evaluate_abnormals(data)
    resolution_status = "pending" if abnormal_count > 0 else "none"
    ts = now_iso()

    with db_session() as conn:
        resolved_room_id = resolve_room_id_for_write(conn, payload.room_id)
        cols = [
            "room_id",
            *LOG_DATA_FIELDS,
            "weekday",
            "duty_officer",
            "abnormal_count",
            "resolution_status",
            "created_by",
            "updated_by",
            "created_at",
            "updated_at",
        ]
        values = [
            resolved_room_id,
            *(data[f] for f in LOG_DATA_FIELDS),
            weekday,
            duty_officer,
            abnormal_count,
            resolution_status,
            current_user["id"],
            current_user["id"],
            ts,
            ts,
        ]
        placeholders = ",".join("?" for _ in cols)
        cur = conn.execute(f"INSERT INTO inspection_logs ({','.join(cols)}) VALUES ({placeholders})", values)
        return build_log_detail(conn, cur.lastrowid, current_user)


@router.get("/{log_id}/export.pdf")
async def export_single_log_pdf(
    log_id: int,
    inline: bool = Query(default=False),
    current_user: sqlite3.Row = Depends(get_current_user),
):
    with db_session() as conn:
        entry = _load_pdf_entry(conn, log_id, current_user)
    detail = entry[0]
    date_part = detail["inspection_date"]
    pdf_bytes = await run_in_threadpool(generate_logs_pdf, [entry], f"机房日志-{date_part}")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers=_pdf_response_headers(
            f"jf_log_{log_id}_{date_part}.pdf",
            f"机房日志_{date_part}_#{log_id}.pdf",
            inline=inline,
        ),
    )


@router.get("/{log_id}", response_model=LogDetailOut)
def get_log_detail(log_id: int, current_user: sqlite3.Row = Depends(get_current_user)):
    with db_session() as conn:
        return build_log_detail(conn, log_id, current_user)


@router.put("/{log_id}", response_model=LogDetailOut)
def update_log(log_id: int, payload: LogPayload, current_user: sqlite3.Row = Depends(get_current_user)):
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM inspection_logs WHERE id = ?", (log_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="巡检日志不存在")
        ensure_can_modify_log(existing, current_user, action="编辑")

        resolved_room_id = resolve_room_id_for_write(conn, payload.room_id, existing["room_id"])
        data = payload.model_dump()
        if current_user["role"] == "admin" and payload.duty_officer and payload.duty_officer.strip():
            duty_officer = payload.duty_officer.strip()
        else:
            duty_officer = existing["duty_officer"]

        weekday = compute_weekday(payload.inspection_date)
        abnormal_count, _ = evaluate_abnormals(data)
        if abnormal_count == 0:
            next_res_status, next_res_note, next_res_by, next_res_at = "none", "", None, None
        elif existing["resolution_status"] == "resolved":
            next_res_status = "resolved"
            next_res_note = existing["resolution_note"]
            next_res_by = existing["resolved_by"]
            next_res_at = existing["resolved_at"]
        else:
            next_res_status = "pending"
            next_res_note = existing["resolution_note"]
            next_res_by = existing["resolved_by"]
            next_res_at = existing["resolved_at"]
        ts = now_iso()

        set_cols = [
            "room_id",
            *LOG_DATA_FIELDS,
            "weekday",
            "duty_officer",
            "abnormal_count",
            "resolution_status",
            "resolution_note",
            "resolved_by",
            "resolved_at",
            "updated_by",
            "updated_at",
        ]
        set_clause = ", ".join(f"{c} = ?" for c in set_cols)
        values = [
            resolved_room_id,
            *(data[f] for f in LOG_DATA_FIELDS),
            weekday,
            duty_officer,
            abnormal_count,
            next_res_status,
            next_res_note,
            next_res_by,
            next_res_at,
            current_user["id"],
            ts,
            log_id,
        ]
        conn.execute(f"UPDATE inspection_logs SET {set_clause} WHERE id = ?", values)
        return build_log_detail(conn, log_id, current_user)


@router.post("/{log_id}/resolve", response_model=LogDetailOut)
def resolve_abnormal_log(
    log_id: int,
    payload: ResolveLogRequest,
    current_user: sqlite3.Row = Depends(get_current_user),
):
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM inspection_logs WHERE id = ?", (log_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="巡检日志不存在")
        if existing["abnormal_count"] == 0:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="该日志无异常项，无需闭环操作")

        ts = now_iso()
        note = payload.note.strip()
        if payload.status == "resolved":
            conn.execute(
                """
                UPDATE inspection_logs
                SET resolution_status = 'resolved', resolution_note = ?, resolved_by = ?, resolved_at = ?,
                    updated_by = ?, updated_at = ?
                WHERE id = ?
                """,
                (note, current_user["id"], ts, current_user["id"], ts, log_id),
            )
        else:
            conn.execute(
                """
                UPDATE inspection_logs
                SET resolution_status = 'pending', resolution_note = ?, resolved_by = NULL, resolved_at = NULL,
                    updated_by = ?, updated_at = ?
                WHERE id = ?
                """,
                (note, current_user["id"], ts, log_id),
            )
        return build_log_detail(conn, log_id, current_user)


@router.delete("/{log_id}")
def delete_log(log_id: int, current_user: sqlite3.Row = Depends(get_current_user)):
    files_to_remove: list[tuple[str, str]] = []
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM inspection_logs WHERE id = ?", (log_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="巡检日志不存在")
        ensure_can_modify_log(existing, current_user, action="删除")

        photos = conn.execute("SELECT file_path, thumb_path FROM inspection_photos WHERE log_id = ?", (log_id,)).fetchall()
        files_to_remove = [(p["file_path"], p["thumb_path"]) for p in photos]
        conn.execute("DELETE FROM inspection_logs WHERE id = ?", (log_id,))

    for file_path, thumb_path in files_to_remove:
        delete_stored_files(file_path, thumb_path)
    return {"ok": True}
