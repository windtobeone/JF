"""Health check and cookie-session authentication routes."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from backend import config
from backend.database import db_session, now_iso, now_utc_iso
from backend.deps import clear_session_cookie, get_current_user, row_to_user_out, set_session_cookie
from backend.schemas import LoginRequest, PasswordChangeRequest
from backend.security import (
    generate_session_token,
    hash_password,
    hash_session_token,
    ip_login_rate_limiter,
    login_rate_limiter,
    verify_password,
    verify_password_constant_time,
)

router = APIRouter(tags=["auth"])


@router.get("/api/health")
def health_check():
    return {"status": "ok", "version": config.APP_VERSION}


@router.post("/api/auth/login")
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

        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_utc_iso(),))
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)",
            (token_hash, user["id"], expires_at, now_utc_iso(), ua),
        )

    set_session_cookie(response, raw_token, ttl_days)
    return {"user": row_to_user_out(user)}


@router.post("/api/auth/logout")
def logout(request: Request, response: Response):
    raw_token = request.cookies.get(config.SESSION_COOKIE_NAME)
    if raw_token:
        with db_session() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (hash_session_token(raw_token),))
    clear_session_cookie(response)
    return {"ok": True}


@router.get("/api/auth/me")
def get_me(current_user: sqlite3.Row = Depends(get_current_user)):
    return {"user": row_to_user_out(current_user)}


@router.put("/api/auth/password")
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
