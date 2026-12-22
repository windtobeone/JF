#!/usr/bin/env python3
"""Container entrypoint: harden /app/data ownership/permissions, drop root, and exec Uvicorn."""

from __future__ import annotations

import os
import sys
from pathlib import Path


def _is_truthy(value: str | None) -> bool:
    return (value or "").strip().lower() in ("1", "true", "yes", "on")


def _parse_int_env(name: str, default: int) -> int:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        val = int(raw)
        return val if val >= 0 else default
    except ValueError:
        return default


def prepare_data_dir(data_dir: Path, uid: int, gid: int, is_root: bool) -> None:
    """Ensure DATA_DIR and uploads/ exist with secure permissions and matching ownership."""
    uploads_dir = data_dir / "uploads"
    data_dir.mkdir(parents=True, exist_ok=True)
    uploads_dir.mkdir(parents=True, exist_ok=True)

    if not is_root:
        return

    # Align ownership so bind-mounted host ./data directories work seamlessly under non-root UID
    for target in (data_dir, uploads_dir):
        try:
            st = target.stat()
            if st.st_uid != uid or st.st_gid != gid:
                os.chown(target, uid, gid)
            os.chmod(target, 0o700)
        except OSError:
            pass

    for root, dirs, files in os.walk(data_dir):
        root_path = Path(root)
        for name in dirs:
            p = root_path / name
            try:
                st = p.lstat()
                if st.st_uid != uid or st.st_gid != gid:
                    os.chown(p, uid, gid)
            except OSError:
                pass
        for name in files:
            p = root_path / name
            try:
                st = p.lstat()
                if st.st_uid != uid or st.st_gid != gid:
                    os.chown(p, uid, gid)
                if name.startswith("jf_logbook.db"):
                    os.chmod(p, 0o600)
            except OSError:
                pass


def build_uvicorn_command(app_dir: str = "/app") -> list[str]:
    """Build single-worker Uvicorn command with optional trusted reverse-proxy flags."""
    host = (os.getenv("JF_HOST") or "0.0.0.0").strip() or "0.0.0.0"
    port = (os.getenv("JF_PORT") or "8080").strip() or "8080"
    cmd = [
        sys.executable,
        "-m",
        "uvicorn",
        "backend.main:app",
        "--app-dir",
        app_dir,
        "--host",
        host,
        "--port",
        port,
        "--workers",
        "1",
    ]
    if _is_truthy(os.getenv("JF_PROXY_HEADERS")):
        allow_ips = (os.getenv("JF_FORWARDED_ALLOW_IPS") or "127.0.0.1").strip() or "127.0.0.1"
        cmd.extend(["--proxy-headers", "--forwarded-allow-ips", allow_ips])
    return cmd


def main() -> None:
    os.umask(0o077)
    data_dir = Path(os.getenv("JF_DATA_DIR", "/app/data")).resolve()
    uid = _parse_int_env("JF_UID", 1000)
    gid = _parse_int_env("JF_GID", 1000)
    is_root = os.geteuid() == 0

    prepare_data_dir(data_dir, uid, gid, is_root=is_root)

    if is_root and uid > 0:
        os.setgroups([])
        os.setgid(gid)
        os.setuid(uid)
        os.environ["HOME"] = "/tmp"

    cmd = build_uvicorn_command(app_dir=os.getenv("JF_APP_DIR", "/app"))
    os.execvp(cmd[0], cmd)


if __name__ == "__main__":
    main()
