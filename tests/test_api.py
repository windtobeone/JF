"""End-to-end automated tests for JF Server Room Inspection Logbook."""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from backend import config
from backend.database import init_db
from backend.main import app
from backend.security import login_rate_limiter


def make_test_image(fmt: str = "JPEG", size: tuple[int, int] = (800, 600), color: tuple[int, int, int] = (43, 125, 233)) -> bytes:
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


@pytest.fixture()
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    db_path = data_dir / "test.db"
    upload_dir = data_dir / "uploads"
    monkeypatch.setattr(config, "DATA_DIR", data_dir)
    monkeypatch.setattr(config, "DB_PATH", db_path)
    monkeypatch.setattr(config, "UPLOAD_DIR", upload_dir)
    login_rate_limiter._buckets.clear()
    init_db(db_path)
    return {"data_dir": data_dir, "db_path": db_path, "upload_dir": upload_dir}


def login_as(client: TestClient, username: str, password: str, remember_me: bool = False):
    resp = client.post(
        "/api/auth/login",
        json={"username": username, "password": password, "remember_me": remember_me},
    )
    return resp


def test_health_and_unauthenticated_protection(isolated_env):
    with TestClient(app) as client:
        assert client.get("/api/health").json()["status"] == "ok"
        assert client.get("/api/logs").status_code == 401
        assert client.get("/api/users").status_code == 401
        assert client.get("/api/photos/1/file").status_code == 401
        # Static UI & HIG assets are served
        idx = client.get("/")
        assert idx.status_code == 200
        assert "机房巡检手账" in idx.text
        assert client.get("/hig/tokens/hig-tokens.css").status_code == 200
        assert client.get("/static/app.js").status_code == 200


def test_auth_user_management_and_rbac(isolated_env):
    with TestClient(app) as admin_client, TestClient(app) as insp_client, TestClient(app) as peer_client:
        # 1. Default admin login
        r = login_as(admin_client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD, True)
        assert r.status_code == 200
        admin_user = r.json()["user"]
        assert admin_user["role"] == "admin"
        assert admin_user["must_change_password"] is True

        # 2. Create two inspectors
        r1 = admin_client.post(
            "/api/users",
            json={"username": "zhangsan", "display_name": "张三", "password": "Password123", "role": "inspector"},
        )
        assert r1.status_code == 201
        u1 = r1.json()
        assert u1["display_name"] == "张三"

        # Duplicate username rejected
        dup = admin_client.post(
            "/api/users",
            json={"username": "zhangsan", "display_name": "张三2", "password": "Password123", "role": "inspector"},
        )
        assert dup.status_code == 409

        r2 = admin_client.post(
            "/api/users",
            json={"username": "lisi", "display_name": "李四", "password": "Password123", "role": "inspector"},
        )
        assert r2.status_code == 201

        # Cannot disable self or demote last admin
        assert admin_client.patch(f"/api/users/{admin_user['id']}", json={"is_active": False}).status_code == 400
        assert admin_client.patch(f"/api/users/{admin_user['id']}", json={"role": "inspector"}).status_code == 400

        # 3. Inspector logins & cannot access /api/users
        assert login_as(insp_client, "zhangsan", "Password123").status_code == 200
        assert login_as(peer_client, "lisi", "Password123").status_code == 200
        assert insp_client.get("/api/users").status_code == 403

        # 4. Inspector creates a log -> signature auto-bound to "张三" even if spoofed in payload
        create_resp = insp_client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-16",
                "inspection_time": "09:15",
                "shift_label": "日常巡检",
                "weather": "晴",
                "outdoor_temp": "12℃",
                "env_temp": "22.5℃",
                "env_humidity": "46%",
                "power_voltage": "220V",
                "power_current": "34.5A",
                "power_meter": "12845.6",
                "ac_status": "abnormal",
                "ac_note": "2号空调滤网告警",
                "server_alarm": "yes",
                "server_alarm_note": "机柜B3硬盘黄灯",
                "important_events": "已联系维保更换备用盘",
                "duty_officer": "冒名顶替者",
            },
        )
        assert create_resp.status_code == 201
        log1 = create_resp.json()
        assert log1["duty_officer"] == "张三"
        assert log1["weekday"] == "星期三"
        assert log1["abnormal_count"] == 2
        assert set(log1["abnormal_items"]) == {"空调运行", "服务器告警"}

        # 5. Same-day multi-entry check + second entry on same date
        chk = insp_client.get("/api/logs/check-date", params={"date": "2026-12-16"})
        assert chk.status_code == 200
        assert chk.json()["count"] == 1

        create_resp2 = insp_client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-16",
                "inspection_time": "19:30",
                "shift_label": "复检",
                "important_events": "维保已完成更换，全部恢复正常",
            },
        )
        assert create_resp2.status_code == 201
        log2 = create_resp2.json()
        assert log2["abnormal_count"] == 0
        assert insp_client.get("/api/logs/check-date", params={"date": "2026-12-16"}).json()["count"] == 2

        # 6. Peer inspector can view handover log, CANNOT edit or delete it
        peer_detail = peer_client.get(f"/api/logs/{log1['id']}")
        assert peer_detail.status_code == 200
        assert peer_detail.json()["can_edit"] is False
        assert peer_client.put(f"/api/logs/{log1['id']}", json={"inspection_date": "2026-12-16", "inspection_time": "09:15"}).status_code == 403
        assert peer_client.delete(f"/api/logs/{log1['id']}").status_code == 403

        # 7. Disabling inspector immediately invalidates active session
        assert admin_client.patch(f"/api/users/{u1['id']}", json={"is_active": False}).status_code == 200
        assert insp_client.get("/api/auth/me").status_code == 401


def test_photos_upload_auth_export_and_cleanup(isolated_env):
    upload_dir: Path = isolated_env["upload_dir"]
    with TestClient(app) as client, TestClient(app) as anon_client:
        assert login_as(client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200

        # Create log
        log = client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-16",
                "inspection_time": "10:00",
                "env_temp": "21.8℃",
                "env_humidity": "45%",
                "power_meter": "12900",
                "important_events": "例行拍照归档",
            },
        ).json()
        log_id = log["id"]

        # Upload 2 valid photos (JPEG + PNG)
        jpg_bytes = make_test_image("JPEG", (1200, 900))
        png_bytes = make_test_image("PNG", (640, 480), (22, 128, 60))
        up = client.post(
            f"/api/logs/{log_id}/photos",
            files=[
                ("files", ("meter.jpg", jpg_bytes, "image/jpeg")),
                ("files", ("rack.png", png_bytes, "image/png")),
            ],
            data={"captions": ["电表读数 12900", "A区机柜指示灯"]},
        )
        assert up.status_code == 201
        photos = up.json()["photos"]
        assert len(photos) == 2
        assert photos[0]["caption"] == "电表读数 12900"
        assert photos[1]["caption"] == "A区机柜指示灯"

        # Reject fake non-image upload
        bad_up = client.post(
            f"/api/logs/{log_id}/photos",
            files=[("files", ("evil.jpg", b"not-a-real-image", "image/jpeg"))],
        )
        assert bad_up.status_code == 400

        # Authenticated photo streaming works; unauthenticated is blocked (401)
        p0 = photos[0]
        assert client.get(p0["file_url"]).status_code == 200
        assert client.get(p0["thumb_url"]).status_code == 200
        assert anon_client.get(p0["file_url"]).status_code == 401
        assert anon_client.get(p0["thumb_url"]).status_code == 401

        # Caption update
        patched = client.patch(f"/api/photos/{p0['id']}", json={"caption": "更新后的电表说明"})
        assert patched.status_code == 200
        assert patched.json()["caption"] == "更新后的电表说明"

        # List filtering & summary KPIs
        lst = client.get("/api/logs", params={"month": "2026-12", "status": "normal", "q": "拍照"}).json()
        assert lst["total"] == 1
        assert lst["summary"]["photo_count"] == 2
        assert lst["items"][0]["photo_count"] == 2
        assert len(lst["items"][0]["preview_photos"]) == 2

        # CSV export (UTF-8 BOM)
        csv_resp = client.get("/api/logs/export.csv", params={"month": "2026-12"})
        assert csv_resp.status_code == 200
        assert csv_resp.text.startswith("\ufeff")
        assert "电表值" in csv_resp.text
        assert "12900" in csv_resp.text

        # Files exist on disk before delete
        files_before = list(upload_dir.rglob("*.*"))
        assert len(files_before) == 4  # 2 originals + 2 thumbnails

        # Delete log cleans up all photo files on disk
        del_resp = client.delete(f"/api/logs/{log_id}")
        assert del_resp.status_code == 200
        files_after = [p for p in upload_dir.rglob("*.*") if p.is_file()]
        assert len(files_after) == 0


def test_login_rate_limiting_and_password_change(isolated_env):
    with TestClient(app) as client:
        for _ in range(config.LOGIN_RATE_LIMIT_MAX):
            r = login_as(client, "admin", "wrong-password")
            assert r.status_code == 401
        # Next attempt hits 429 Too Many Requests
        blocked = login_as(client, "admin", "wrong-password")
        assert blocked.status_code == 429

        # Clear bucket and test password change
        login_rate_limiter._buckets.clear()
        assert login_as(client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200
        ch = client.put(
            "/api/auth/password",
            json={"current_password": config.DEFAULT_ADMIN_PASSWORD, "new_password": "NewSecurePassword99"},
        )
        assert ch.status_code == 200
        assert ch.json()["user"]["must_change_password"] is False
        assert client.get("/api/auth/me").status_code == 200
