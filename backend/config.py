"""Centralized runtime configuration for JF Inspection Logbook."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("JF_DATA_DIR", str(BASE_DIR / "data"))).resolve()
DB_PATH = Path(os.getenv("JF_DB_PATH", str(DATA_DIR / "jf_logbook.db"))).resolve()
UPLOAD_DIR = Path(os.getenv("JF_UPLOAD_DIR", str(DATA_DIR / "uploads"))).resolve()
FRONTEND_DIR = BASE_DIR / "frontend"
HIG_DIR = BASE_DIR / "hig"
PDF_FONT_PATH = BASE_DIR / "backend" / "assets" / "fonts" / "NotoSansSC-Regular.ttf"
MAX_PDF_BATCH_LOGS = 100

APP_VERSION = "1.3.0"
APP_TITLE = "机房巡检手账"
ENABLE_DOCS = os.getenv("JF_ENABLE_DOCS", "0").lower() in ("1", "true", "yes")

# Authentication & Session
SESSION_COOKIE_NAME = "jf_session"
SESSION_TTL_DAYS = int(os.getenv("JF_SESSION_TTL_DAYS", "7"))
SESSION_REMEMBER_DAYS = int(os.getenv("JF_SESSION_REMEMBER_DAYS", "30"))
COOKIE_SECURE = os.getenv("JF_COOKIE_SECURE", "0").lower() in ("1", "true", "yes")

# Initial bootstrap admin (created only when users table is empty)
DEFAULT_ADMIN_USERNAME = os.getenv("JF_ADMIN_USERNAME", "admin")
DEFAULT_ADMIN_DISPLAY_NAME = os.getenv("JF_ADMIN_DISPLAY_NAME", "系统管理员")
DEFAULT_ADMIN_PASSWORD = os.getenv("JF_ADMIN_PASSWORD", "Admin@123456")

# Rate limiting for login
LOGIN_RATE_LIMIT_MAX = int(os.getenv("JF_LOGIN_RATE_LIMIT_MAX", "10"))
LOGIN_RATE_LIMIT_IP_MAX = int(os.getenv("JF_LOGIN_RATE_LIMIT_IP_MAX", "30"))
LOGIN_RATE_LIMIT_WINDOW_SEC = int(os.getenv("JF_LOGIN_RATE_LIMIT_WINDOW_SEC", "300"))
LOGIN_RATE_LIMIT_MAX_KEYS = int(os.getenv("JF_LOGIN_RATE_LIMIT_MAX_KEYS", "10000"))

# Image upload limits
MAX_PHOTOS_PER_LOG = int(os.getenv("JF_MAX_PHOTOS_PER_LOG", "12"))
MAX_PHOTO_SIZE_BYTES = int(os.getenv("JF_MAX_PHOTO_SIZE_BYTES", str(10 * 1024 * 1024)))  # 10 MB
MAX_IMAGE_PIXELS = int(os.getenv("JF_MAX_IMAGE_PIXELS", "25000000"))  # 25M pixels anti-bomb cap
THUMB_MAX_EDGE = 480
ALLOWED_IMAGE_FORMATS = {"JPEG", "PNG", "WEBP"}

