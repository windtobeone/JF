"""Password hashing (PBKDF2-HMAC-SHA256), session token helpers, and bounded login rate limiters."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from collections import OrderedDict, deque
from threading import Lock
from urllib.parse import urlparse

from fastapi import HTTPException, Request, status

from backend.config import (
    LOGIN_RATE_LIMIT_IP_MAX,
    LOGIN_RATE_LIMIT_MAX,
    LOGIN_RATE_LIMIT_MAX_KEYS,
    LOGIN_RATE_LIMIT_WINDOW_SEC,
    SESSION_COOKIE_NAME,
)

PBKDF2_ITERATIONS = 260_000


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    salt_b64 = base64.b64encode(salt).decode("ascii")
    digest_b64 = base64.b64encode(digest).decode("ascii")
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt_b64}${digest_b64}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, iter_str, salt_b64, digest_b64 = stored_hash.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        salt = base64.b64decode(salt_b64.encode("ascii"))
        expected = base64.b64decode(digest_b64.encode("ascii"))
    except Exception:
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return hmac.compare_digest(actual, expected)


_DUMMY_PASSWORD_HASH = hash_password("jf_constant_time_dummy_pad")


def verify_password_constant_time(password: str, stored_hash: str | None) -> bool:
    """Run PBKDF2 even for unknown accounts to reduce username timing side-channels."""
    candidate = stored_hash if stored_hash else _DUMMY_PASSWORD_HASH
    matched = verify_password(password, candidate)
    return bool(stored_hash) and matched


def verify_same_origin_csrf(request: Request) -> None:
    """Reject cross-site state-changing requests carrying session cookies."""
    if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
        return
    if not request.cookies.get(SESSION_COOKIE_NAME):
        return

    sec_fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if sec_fetch_site == "cross-site":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="已拦截跨站请求（CSRF 防护）")

    req_host = (request.headers.get("host") or "").strip().lower()
    origin = (request.headers.get("origin") or "").strip()
    if origin:
        origin_host = (urlparse(origin).netloc or "").strip().lower()
        if not origin_host or (req_host and origin_host != req_host):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="请求来源不匹配（CSRF 防护）")
        return

    referer = (request.headers.get("referer") or "").strip()
    if referer:
        ref_host = (urlparse(referer).netloc or "").strip().lower()
        if not ref_host or (req_host and ref_host != req_host):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="请求来源不匹配（CSRF 防护）")


def generate_session_token() -> tuple[str, str]:
    """Return (raw_token_for_cookie, sha256_hex_for_db)."""
    raw_token = secrets.token_urlsafe(32)
    return raw_token, hash_session_token(raw_token)


def hash_session_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


class SlidingWindowRateLimiter:
    """Bounded in-memory sliding window rate limiter with TTL key eviction (anti-OOM)."""

    def __init__(
        self,
        max_attempts: int = LOGIN_RATE_LIMIT_MAX,
        window_seconds: int = LOGIN_RATE_LIMIT_WINDOW_SEC,
        max_keys: int = LOGIN_RATE_LIMIT_MAX_KEYS,
    ):
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self.max_keys = max(1, max_keys)
        self._buckets: OrderedDict[str, deque[float]] = OrderedDict()
        self._lock = Lock()
        self._ops = 0

    def _prune_bucket(self, bucket: deque[float], now: float) -> None:
        cutoff = now - self.window_seconds
        while bucket and bucket[0] < cutoff:
            bucket.popleft()

    def _evict_stale(self, now: float) -> None:
        stale_keys: list[str] = []
        for k, b in self._buckets.items():
            self._prune_bucket(b, now)
            if not b:
                stale_keys.append(k)
        for k in stale_keys:
            self._buckets.pop(k, None)
        while len(self._buckets) >= self.max_keys:
            self._buckets.popitem(last=False)

    def is_limited(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                return False
            self._prune_bucket(bucket, now)
            if not bucket:
                self._buckets.pop(key, None)
                return False
            return len(bucket) >= self.max_attempts

    def record_failure(self, key: str) -> None:
        now = time.monotonic()
        with self._lock:
            self._ops += 1
            if key in self._buckets:
                bucket = self._buckets[key]
                self._buckets.move_to_end(key)
            else:
                if len(self._buckets) >= self.max_keys or self._ops % 256 == 0:
                    self._evict_stale(now)
                bucket = deque()
                self._buckets[key] = bucket
            self._prune_bucket(bucket, now)
            bucket.append(now)

    def clear(self, key: str) -> None:
        with self._lock:
            self._buckets.pop(key, None)

    def reset_all(self) -> None:
        with self._lock:
            self._buckets.clear()


login_rate_limiter = SlidingWindowRateLimiter(
    max_attempts=LOGIN_RATE_LIMIT_MAX,
    window_seconds=LOGIN_RATE_LIMIT_WINDOW_SEC,
    max_keys=LOGIN_RATE_LIMIT_MAX_KEYS,
)
ip_login_rate_limiter = SlidingWindowRateLimiter(
    max_attempts=LOGIN_RATE_LIMIT_IP_MAX,
    window_seconds=LOGIN_RATE_LIMIT_WINDOW_SEC,
    max_keys=LOGIN_RATE_LIMIT_MAX_KEYS,
)
