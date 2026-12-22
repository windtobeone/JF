"""FastAPI application entry point for JF Server Room Inspection Logbook."""

from __future__ import annotations

import sqlite3
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from backend import config
from backend.database import db_session, init_db, now_iso, now_utc_iso
from backend.schemas import (
    LogDetailOut,
    LogPayload,
    LoginRequest,
    PasswordChangeRequest,
    PhotoCaptionUpdate,
    ResolveLogRequest,
    RoomCreateRequest,
    RoomOut,
    RoomUpdateRequest,
    UserCreateRequest,
    UserOut,
    UserResetPasswordRequest,
    UserUpdateRequest,
)
from backend.security import (
    generate_session_token,
    hash_password,
    hash_session_token,
    ip_login_rate_limiter,
    login_rate_limiter,
    verify_password,
    verify_password_constant_time,
    verify_same_origin_csrf,
)
from backend.services.image_service import (
    delete_stored_files,
    resolve_upload_file,
    validate_and_store_image,
)
from backend.services.inspection_service import (
    build_trend_points,
    compute_weekday,
    evaluate_abnormals,
    format_photo_out,
    generate_logs_csv,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title=config.APP_TITLE,
    version=config.APP_VERSION,
    lifespan=lifespan,
    docs_url="/docs" if config.ENABLE_DOCS else None,
    redoc_url="/redoc" if config.ENABLE_DOCS else None,
    openapi_url="/openapi.json" if config.ENABLE_DOCS else None,
)

MONTH_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])$"
DATE_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$"
CSP_POLICY = (
    "default-src 'self'; "
    "img-src 'self' blob: data:; "
    "style-src 'self' 'unsafe-inline'; "
    "script-src 'self'; "
    "object-src 'none'; "
    "frame-ancestors 'none'; "
    "base-uri 'self'"
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    if request.url.path.startswith("/api/"):
        try:
            verify_same_origin_csrf(request)
        except HTTPException as exc:
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    if not (config.ENABLE_DOCS and request.url.path in ("/docs", "/redoc")):
        response.headers.setdefault("Content-Security-Policy", CSP_POLICY)
    if request.url.path.startswith(("/static/", "/hig/")):
        response.headers.setdefault("Cache-Control", "public, max-age=3600, must-revalidate")
    return response


def ensure_valid_date_param(date_str: str | None) -> str | None:
    if date_str is None:
        return None
    val = date_str.strip()
    if not val:
        return None
    try:
        datetime.strptime(val, "%Y-%m-%d")
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="日期不是有效的日历日期") from exc
    return val


# ---------------------------------------------------------------------------
# Helpers & Auth Dependencies
# ---------------------------------------------------------------------------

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
    # Allow keeping existing room when editing a historical log even if that room was later disabled
    if not room["is_active"] and requested_room_id != existing_room_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="所选机房已停用，请选择其他启用机房")
    return room["id"]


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


def can_modify_log(log_row: sqlite3.Row, user: sqlite3.Row) -> bool:
    return user["role"] == "admin" or log_row["created_by"] == user["id"]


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


# ---------------------------------------------------------------------------
# Health & Auth Routes
# ---------------------------------------------------------------------------

@app.get("/api/health")
def health_check():
    return {"status": "ok", "version": config.APP_VERSION}


@app.post("/api/auth/login")
def login(payload: LoginRequest, request: Request, response: Response):
    username = payload.username.strip()
    client_ip = request.client.host if request.client else "unknown"
    rate_key = f"{client_ip}:{username.lower()}"

    if ip_login_rate_limiter.is_limited(client_ip) or login_rate_limiter.is_limited(rate_key):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="登录尝试过于频繁，请 5 分钟后再试",
        )

    with db_session() as conn:
        user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        stored_hash = user["password_hash"] if user else None
        if not verify_password_constant_time(payload.password, stored_hash) or not user:
            login_rate_limiter.record_failure(rate_key)
            ip_login_rate_limiter.record_failure(client_ip)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="账号或密码错误")
        if not user["is_active"]:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="该账号已被停用，请联系管理员")

        login_rate_limiter.clear(rate_key)
        ttl_days = config.SESSION_REMEMBER_DAYS if payload.remember_me else config.SESSION_TTL_DAYS
        raw_token, token_hash = generate_session_token()
        expires_at = (datetime.now(timezone.utc) + timedelta(days=ttl_days)).isoformat(timespec="seconds")
        ua = (request.headers.get("user-agent") or "")[:200]

        # Opportunistically clean expired sessions
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_utc_iso(),))
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)",
            (token_hash, user["id"], expires_at, now_utc_iso(), ua),
        )

    set_session_cookie(response, raw_token, ttl_days)
    return {"user": row_to_user_out(user)}


@app.post("/api/auth/logout")
def logout(request: Request, response: Response):
    raw_token = request.cookies.get(config.SESSION_COOKIE_NAME)
    if raw_token:
        with db_session() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (hash_session_token(raw_token),))
    clear_session_cookie(response)
    return {"ok": True}


@app.get("/api/auth/me")
def get_me(current_user: sqlite3.Row = Depends(get_current_user)):
    return {"user": row_to_user_out(current_user)}


@app.put("/api/auth/password")
def change_password(
    payload: PasswordChangeRequest,
    request: Request,
    response: Response,
    current_user: sqlite3.Row = Depends(get_current_user),
):
    if not verify_password(payload.current_password, current_user["password_hash"]):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="当前密码不正确")
    if payload.current_password == payload.new_password:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="新密码不能与当前密码相同")

    ts = now_iso()
    new_hash = hash_password(payload.new_password)
    raw_token, token_hash = generate_session_token()
    expires_at = (datetime.now(timezone.utc) + timedelta(days=config.SESSION_TTL_DAYS)).isoformat(timespec="seconds")
    ua = (request.headers.get("user-agent") or "")[:200]

    with db_session() as conn:
        conn.execute(
            "UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?",
            (new_hash, ts, current_user["id"]),
        )
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (current_user["id"],))
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)",
            (token_hash, current_user["id"], expires_at, now_utc_iso(), ua),
        )
        updated = conn.execute("SELECT * FROM users WHERE id = ?", (current_user["id"],)).fetchone()

    set_session_cookie(response, raw_token, config.SESSION_TTL_DAYS)
    return {"user": row_to_user_out(updated)}


# ---------------------------------------------------------------------------
# User Management Routes (Admin Only)
# ---------------------------------------------------------------------------

@app.get("/api/users")
def list_users(_admin: sqlite3.Row = Depends(require_admin)):
    with db_session() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY id ASC").fetchall()
    items = [row_to_user_out(r) for r in rows]
    return {"items": items, "total": len(items)}


@app.post("/api/users", status_code=status.HTTP_201_CREATED)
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


@app.patch("/api/users/{user_id}")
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

        # Prevent removing the last active admin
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


@app.post("/api/users/{user_id}/reset-password")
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


# ---------------------------------------------------------------------------
# Room Management Routes (List: Authenticated | Mutate: Admin Only)
# ---------------------------------------------------------------------------

@app.get("/api/rooms")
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


@app.post("/api/rooms", status_code=status.HTTP_201_CREATED, response_model=RoomOut)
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


@app.patch("/api/rooms/{room_id}", response_model=RoomOut)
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


@app.delete("/api/rooms/{room_id}")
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


# ---------------------------------------------------------------------------
# Inspection Logs Routes
# ---------------------------------------------------------------------------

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
        params.extend([like, like, like, like, like, like, like, like])
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    return where_sql, params


@app.get("/api/logs/check-date")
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
    return {
        "date": date,
        "room_id": room_id,
        "count": len(rows),
        "logs": [dict(r) for r in rows],
    }


@app.get("/api/logs/latest-readings")
def get_latest_readings(
    room_id: int | None = Query(default=None, ge=1),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    """Return latest non-empty environmental & power meter readings as form reference hints."""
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


@app.get("/api/logs/calendar")
def get_calendar_summary(
    month: str = Query(..., pattern=MONTH_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    """Aggregate per-day inspection check-in status for the monthly calendar grid."""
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


@app.get("/api/logs/trends")
def get_logs_trends(
    month: str | None = Query(default=None, pattern=MONTH_PATTERN),
    room_id: int | None = Query(default=None, ge=1),
    _current_user: sqlite3.Row = Depends(get_current_user),
):
    """Return chronologically sorted parsed temperature, humidity, and power meter series."""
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


@app.get("/api/logs/batch-print")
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
    """Return up to 100 full inspection logs (with photos) for monthly A4 binder printing."""
    where_sql, params = build_log_filter_sql(month, None, status_filter, q, room_id)
    dir_sql = "ASC" if order == "asc" else "DESC"
    with db_session() as conn:
        rows = conn.execute(
            f"""
            SELECT l.id
            FROM inspection_logs l
            JOIN users u ON u.id = l.created_by
            JOIN rooms rm ON rm.id = l.room_id
            {where_sql}
            ORDER BY l.inspection_date {dir_sql}, l.inspection_time {dir_sql}, l.id {dir_sql}
            LIMIT 100
            """,
            params,
        ).fetchall()
        items = [build_log_detail(conn, r["id"], current_user) for r in rows]

    return {"month": month or "", "room_id": room_id, "total": len(items), "items": items}


@app.get("/api/logs/export.csv")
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


@app.get("/api/logs")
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


@app.post("/api/logs", status_code=status.HTTP_201_CREATED, response_model=LogDetailOut)
def create_log(payload: LogPayload, current_user: sqlite3.Row = Depends(get_current_user)):
    data = payload.model_dump()
    # Default duty officer from logged-in account display_name; inspectors always bind to their own signature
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


@app.get("/api/logs/{log_id}", response_model=LogDetailOut)
def get_log_detail(log_id: int, current_user: sqlite3.Row = Depends(get_current_user)):
    with db_session() as conn:
        return build_log_detail(conn, log_id, current_user)


@app.put("/api/logs/{log_id}", response_model=LogDetailOut)
def update_log(log_id: int, payload: LogPayload, current_user: sqlite3.Row = Depends(get_current_user)):
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM inspection_logs WHERE id = ?", (log_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="巡检日志不存在")
        if not can_modify_log(existing, current_user):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="仅日志创建人或管理员可编辑")

        resolved_room_id = resolve_room_id_for_write(conn, payload.room_id, existing["room_id"])
        data = payload.model_dump()
        if current_user["role"] == "admin" and payload.duty_officer and payload.duty_officer.strip():
            duty_officer = payload.duty_officer.strip()
        else:
            duty_officer = existing["duty_officer"]

        weekday = compute_weekday(payload.inspection_date)
        abnormal_count, _ = evaluate_abnormals(data)
        if abnormal_count == 0:
            next_res_status = "none"
            next_res_note = ""
            next_res_by = None
            next_res_at = None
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


@app.post("/api/logs/{log_id}/resolve", response_model=LogDetailOut)
def resolve_abnormal_log(
    log_id: int,
    payload: ResolveLogRequest,
    current_user: sqlite3.Row = Depends(get_current_user),
):
    """Mark an abnormal log as resolved (with handling notes) or reopen it to pending."""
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
                SET resolution_status = 'resolved', resolution_note = ?, resolved_by = ?, resolved_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (note, current_user["id"], ts, ts, log_id),
            )
        else:
            conn.execute(
                """
                UPDATE inspection_logs
                SET resolution_status = 'pending', resolution_note = ?, resolved_by = NULL, resolved_at = NULL, updated_at = ?
                WHERE id = ?
                """,
                (note, ts, log_id),
            )
        return build_log_detail(conn, log_id, current_user)


@app.delete("/api/logs/{log_id}")
def delete_log(log_id: int, current_user: sqlite3.Row = Depends(get_current_user)):
    files_to_remove: list[tuple[str, str]] = []
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM inspection_logs WHERE id = ?", (log_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="巡检日志不存在")
        if not can_modify_log(existing, current_user):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="仅日志创建人或管理员可删除")

        photos = conn.execute("SELECT file_path, thumb_path FROM inspection_photos WHERE log_id = ?", (log_id,)).fetchall()
        files_to_remove = [(p["file_path"], p["thumb_path"]) for p in photos]
        conn.execute("DELETE FROM inspection_logs WHERE id = ?", (log_id,))

    for file_path, thumb_path in files_to_remove:
        delete_stored_files(file_path, thumb_path)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Photo Upload & Authenticated Media Routes
# ---------------------------------------------------------------------------

@app.post("/api/logs/{log_id}/photos", status_code=status.HTTP_201_CREATED)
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


@app.patch("/api/photos/{photo_id}")
def update_photo_caption(
    photo_id: int,
    payload: PhotoCaptionUpdate,
    current_user: sqlite3.Row = Depends(get_current_user),
):
    with db_session() as conn:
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
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="无权修改该照片说明")
        conn.execute(
            "UPDATE inspection_photos SET caption = ? WHERE id = ?",
            (payload.caption.strip(), photo_id),
        )
        updated = conn.execute("SELECT * FROM inspection_photos WHERE id = ?", (photo_id,)).fetchone()
    return format_photo_out(updated)


@app.delete("/api/photos/{photo_id}")
def delete_photo(photo_id: int, current_user: sqlite3.Row = Depends(get_current_user)):
    with db_session() as conn:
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
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="无权删除该照片")
        file_path, thumb_path = photo["file_path"], photo["thumb_path"]
        conn.execute("DELETE FROM inspection_photos WHERE id = ?", (photo_id,))

    delete_stored_files(file_path, thumb_path)
    return {"ok": True}


@app.get("/api/photos/{photo_id}/file")
def get_photo_file(photo_id: int, _current_user: sqlite3.Row = Depends(get_current_user)):
    with db_session() as conn:
        photo = conn.execute("SELECT file_path, mime_type FROM inspection_photos WHERE id = ?", (photo_id,)).fetchone()
        if not photo:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="照片不存在")
    path = resolve_upload_file(photo["file_path"])
    return FileResponse(
        path,
        media_type=photo["mime_type"],
        headers={"Cache-Control": "private, max-age=86400"},
    )


@app.get("/api/photos/{photo_id}/thumb")
def get_photo_thumb(photo_id: int, _current_user: sqlite3.Row = Depends(get_current_user)):
    with db_session() as conn:
        photo = conn.execute("SELECT thumb_path FROM inspection_photos WHERE id = ?", (photo_id,)).fetchone()
        if not photo:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="照片不存在")
    path = resolve_upload_file(photo["thumb_path"])
    return FileResponse(
        path,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=86400"},
    )


# ---------------------------------------------------------------------------
# Static Frontend & Runtime-Only HIG Assets
# ---------------------------------------------------------------------------

if (config.HIG_DIR / "styles").exists():
    app.mount("/hig/styles", StaticFiles(directory=str(config.HIG_DIR / "styles")), name="hig_styles")


@app.get("/hig/tokens/hig-tokens.css")
def serve_hig_tokens_css():
    tokens_css = config.HIG_DIR / "tokens" / "hig-tokens.css"
    if not tokens_css.exists():
        return JSONResponse({"detail": "HIG tokens not found"}, status_code=404)
    return FileResponse(tokens_css, media_type="text/css; charset=utf-8")


if config.FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(config.FRONTEND_DIR)), name="static")


@app.get("/")
def serve_index():
    index_path = config.FRONTEND_DIR / "index.html"
    if not index_path.exists():
        return JSONResponse({"detail": "Frontend not built"}, status_code=404)
    return FileResponse(
        index_path,
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )

