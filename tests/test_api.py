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
from backend.security import SlidingWindowRateLimiter, ip_login_rate_limiter, login_rate_limiter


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
    login_rate_limiter.reset_all()
    ip_login_rate_limiter.reset_all()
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
        assert client.get("/static/js/main.js").status_code == 200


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

        # Clear buckets and test password change
        login_rate_limiter.reset_all()
        ip_login_rate_limiter.reset_all()
        assert login_as(client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200
        ch = client.put(
            "/api/auth/password",
            json={"current_password": config.DEFAULT_ADMIN_PASSWORD, "new_password": "NewSecurePassword99"},
        )
        assert ch.status_code == 200
        assert ch.json()["user"]["must_change_password"] is False
        assert client.get("/api/auth/me").status_code == 200


def test_p0_p1_calendar_readings_trends_resolution_and_batch_print(isolated_env):
    with TestClient(app) as client:
        assert login_as(client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200

        # Create Day 1 log (normal, with readings + photo)
        log1 = client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-14",
                "inspection_time": "09:00",
                "env_temp": "21.5℃",
                "env_humidity": "44%",
                "power_voltage": "221V",
                "power_current": "32.0A",
                "power_meter": "12800.5 kWh",
                "important_events": "运行平稳",
            },
        ).json()
        assert log1["resolution_status"] == "none"
        # Cannot resolve a normal log
        assert client.post(f"/api/logs/{log1['id']}/resolve", json={"status": "resolved", "note": "n/a"}).status_code == 400

        # Create Day 2 log (abnormal -> automatically 'pending', higher meter)
        log2 = client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-15",
                "inspection_time": "10:30",
                "env_temp": "23.2℃",
                "env_humidity": "48%",
                "power_meter": "12845.5",
                "ups_status": "abnormal",
                "ups_note": "电池组告警",
                "important_events": "已报修 UPS 厂商",
            },
        ).json()
        assert log2["abnormal_count"] == 1
        assert log2["resolution_status"] == "pending"

        # Upload a photo to log2 for batch print inclusion check
        up = client.post(
            f"/api/logs/{log2['id']}/photos",
            files=[("files", ("ups.jpg", make_test_image("JPEG"), "image/jpeg"))],
            data={"captions": ["UPS 告警灯"]},
        )
        assert up.status_code == 201

        # 1. Latest readings merges latest non-empty fields across recent logs
        lr = client.get("/api/logs/latest-readings").json()
        assert lr["found"] is True
        assert lr["env_temp"] == "23.2℃"
        assert lr["power_meter"] == "12845.5"
        assert lr["power_voltage"] == "221V"  # inherited from log1 because log2 omitted voltage

        # 2. Calendar summary shows day 14 ok and day 15 pending
        cal = client.get("/api/logs/calendar", params={"month": "2026-12"}).json()
        assert cal["days"]["2026-12-14"]["count"] == 1
        assert cal["days"]["2026-12-14"]["pending_count"] == 0
        assert cal["days"]["2026-12-15"]["pending_count"] == 1

        # 3. Filter status=pending returns only log2
        pending_list = client.get("/api/logs", params={"month": "2026-12", "status": "pending"}).json()
        assert pending_list["total"] == 1
        assert pending_list["items"][0]["id"] == log2["id"]
        assert pending_list["summary"]["pending_count"] == 1

        # 4. Resolve log2 -> resolution_status becomes 'resolved'
        resolved = client.post(
            f"/api/logs/{log2['id']}/resolve",
            json={"status": "resolved", "note": "厂商已更换电池模块，复测正常"},
        )
        assert resolved.status_code == 200
        res_data = resolved.json()
        assert res_data["resolution_status"] == "resolved"
        assert res_data["resolution_note"] == "厂商已更换电池模块，复测正常"
        assert res_data["resolved_by_name"] == config.DEFAULT_ADMIN_DISPLAY_NAME
        assert res_data["resolved_at"] is not None

        # Calendar & status=resolved reflect update
        cal2 = client.get("/api/logs/calendar", params={"month": "2026-12"}).json()
        assert cal2["days"]["2026-12-15"]["pending_count"] == 0
        assert cal2["days"]["2026-12-15"]["resolved_count"] == 1
        assert client.get("/api/logs", params={"month": "2026-12", "status": "resolved"}).json()["total"] == 1

        # 5. Trends parsing & power delta calculation (12845.5 - 12800.5 = 45.0)
        trends = client.get("/api/logs/trends", params={"month": "2026-12"}).json()
        pts = trends["points"]
        assert len(pts) == 2
        assert pts[0]["env_temp"] == 21.5
        assert pts[0]["env_humidity"] == 44.0
        assert pts[0]["power_delta"] is None
        assert pts[1]["env_temp"] == 23.2
        assert pts[1]["power_delta"] == 45.0

        # 6. Batch print returns ascending order with embedded photos
        bp = client.get("/api/logs/batch-print", params={"month": "2026-12", "order": "asc"}).json()
        assert bp["total"] == 2
        assert bp["items"][0]["inspection_date"] == "2026-12-14"
        assert bp["items"][1]["inspection_date"] == "2026-12-15"
        assert len(bp["items"][1]["photos"]) == 1


def test_idempotent_v1_0_to_v1_1_db_migration(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Ensure existing v1.0.0 databases without resolution_* columns migrate cleanly."""
    import sqlite3

    data_dir = tmp_path / "legacy_data"
    db_path = data_dir / "legacy.db"
    upload_dir = data_dir / "uploads"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(config, "DATA_DIR", data_dir)
    monkeypatch.setattr(config, "DB_PATH", db_path)
    monkeypatch.setattr(config, "UPLOAD_DIR", upload_dir)

    # Create a legacy v1.0.0 inspection_logs table missing resolution_* columns
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            must_change_password INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        INSERT INTO users (username, display_name, password_hash, role, created_at, updated_at)
        VALUES ('admin', '管理员', 'hash', 'admin', '2026-12-01T00:00:00', '2026-12-01T00:00:00');
        CREATE TABLE inspection_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            inspection_date TEXT NOT NULL,
            inspection_time TEXT NOT NULL,
            shift_label TEXT NOT NULL DEFAULT '日常巡检',
            weekday TEXT NOT NULL,
            weather TEXT NOT NULL DEFAULT '',
            outdoor_temp TEXT NOT NULL DEFAULT '',
            env_temp TEXT NOT NULL DEFAULT '',
            env_humidity TEXT NOT NULL DEFAULT '',
            env_state_note TEXT NOT NULL DEFAULT '',
            env_clean TEXT NOT NULL DEFAULT 'clean',
            env_clean_note TEXT NOT NULL DEFAULT '',
            env_alarm TEXT NOT NULL DEFAULT 'none',
            env_alarm_note TEXT NOT NULL DEFAULT '',
            power_voltage TEXT NOT NULL DEFAULT '',
            power_current TEXT NOT NULL DEFAULT '',
            power_meter TEXT NOT NULL DEFAULT '',
            power_note TEXT NOT NULL DEFAULT '',
            ac_status TEXT NOT NULL DEFAULT 'normal',
            ac_note TEXT NOT NULL DEFAULT '',
            ups_status TEXT NOT NULL DEFAULT 'normal',
            ups_note TEXT NOT NULL DEFAULT '',
            fire_status TEXT NOT NULL DEFAULT 'normal',
            fire_note TEXT NOT NULL DEFAULT '',
            pdu_status TEXT NOT NULL DEFAULT 'normal',
            pdu_note TEXT NOT NULL DEFAULT '',
            monitor_status TEXT NOT NULL DEFAULT 'normal',
            monitor_note TEXT NOT NULL DEFAULT '',
            server_status TEXT NOT NULL DEFAULT 'normal',
            server_status_note TEXT NOT NULL DEFAULT '',
            server_clean TEXT NOT NULL DEFAULT 'clean',
            server_clean_note TEXT NOT NULL DEFAULT '',
            server_alarm TEXT NOT NULL DEFAULT 'none',
            server_alarm_note TEXT NOT NULL DEFAULT '',
            storage_status TEXT NOT NULL DEFAULT 'normal',
            storage_status_note TEXT NOT NULL DEFAULT '',
            storage_clean TEXT NOT NULL DEFAULT 'clean',
            storage_clean_note TEXT NOT NULL DEFAULT '',
            storage_alarm TEXT NOT NULL DEFAULT 'none',
            storage_alarm_note TEXT NOT NULL DEFAULT '',
            network_status TEXT NOT NULL DEFAULT 'normal',
            network_status_note TEXT NOT NULL DEFAULT '',
            network_clean TEXT NOT NULL DEFAULT 'clean',
            network_clean_note TEXT NOT NULL DEFAULT '',
            network_alarm TEXT NOT NULL DEFAULT 'none',
            network_alarm_note TEXT NOT NULL DEFAULT '',
            important_events TEXT NOT NULL DEFAULT '',
            duty_officer TEXT NOT NULL,
            abnormal_count INTEGER NOT NULL DEFAULT 0,
            created_by INTEGER NOT NULL,
            updated_by INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        INSERT INTO inspection_logs (
            inspection_date, inspection_time, weekday, ac_status, duty_officer,
            abnormal_count, created_by, updated_by, created_at, updated_at
        ) VALUES ('2026-12-10', '09:00', '星期四', 'abnormal', '管理员', 1, 1, 1, '2026-12-10T09:00:00', '2026-12-10T09:00:00');
        """
    )
    conn.commit()
    conn.close()

    # Running init_db migrates schema and backfills abnormal row to 'pending' and room_id to default room
    init_db(db_path)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    row = conn.execute(
        """
        SELECT l.resolution_status, l.resolution_note, l.room_id, r.name AS room_name
        FROM inspection_logs l
        JOIN rooms r ON r.id = l.room_id
        WHERE l.id = 1
        """
    ).fetchone()
    conn.close()
    assert row["resolution_status"] == "pending"
    assert row["resolution_note"] == ""
    assert row["room_id"] >= 1
    assert row["room_name"] == "默认机房"


def test_v1_2_multi_room_management_and_log_isolation(isolated_env):
    with TestClient(app) as admin_client, TestClient(app) as insp_client:
        assert login_as(admin_client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200

        # Create inspector to verify RBAC on rooms
        assert admin_client.post(
            "/api/users",
            json={"username": "op1", "display_name": "运维甲", "password": "Password123", "role": "inspector"},
        ).status_code == 201
        assert login_as(insp_client, "op1", "Password123").status_code == 200

        # 1. Default room auto-seeded; inspector can read rooms but cannot mutate
        rooms_res = insp_client.get("/api/rooms").json()
        assert rooms_res["total"] == 1
        default_room = rooms_res["items"][0]
        assert default_room["name"] == "默认机房"
        assert insp_client.post("/api/rooms", json={"name": "越权机房"}).status_code == 403
        assert insp_client.patch(f"/api/rooms/{default_room['id']}", json={"name": "改名"}).status_code == 403
        assert insp_client.delete(f"/api/rooms/{default_room['id']}").status_code == 403

        # 2. Admin cannot disable or delete the sole active room
        assert admin_client.patch(f"/api/rooms/{default_room['id']}", json={"is_active": False}).status_code == 400
        assert admin_client.delete(f"/api/rooms/{default_room['id']}").status_code == 400

        # 3. Admin creates Room B & Room C; duplicate name rejected
        room_b = admin_client.post(
            "/api/rooms",
            json={"name": "二楼核心机房", "location": "综合楼2F", "sort_order": 10},
        ).json()
        assert room_b["name"] == "二楼核心机房"
        assert admin_client.post("/api/rooms", json={"name": "二楼核心机房"}).status_code == 409

        room_c = admin_client.post(
            "/api/rooms",
            json={"name": "临时弱电间", "location": "3F东侧", "sort_order": 20},
        ).json()

        # 4. Inspector logs for Default Room & Room B on the same date with distinct meters
        log_a = insp_client.post(
            "/api/logs",
            json={
                "room_id": default_room["id"],
                "inspection_date": "2026-12-18",
                "inspection_time": "09:00",
                "env_temp": "21.0℃",
                "power_meter": "10000",
            },
        ).json()
        assert log_a["room_id"] == default_room["id"]
        assert log_a["room_name"] == "默认机房"

        # Check-date isolated per room: Room B has 0 logs on 2026-12-18
        assert insp_client.get("/api/logs/check-date", params={"date": "2026-12-18", "room_id": default_room["id"]}).json()["count"] == 1
        assert insp_client.get("/api/logs/check-date", params={"date": "2026-12-18", "room_id": room_b["id"]}).json()["count"] == 0

        log_b1 = insp_client.post(
            "/api/logs",
            json={
                "room_id": room_b["id"],
                "inspection_date": "2026-12-18",
                "inspection_time": "09:30",
                "env_temp": "24.5℃",
                "power_meter": "5000",
            },
        ).json()
        assert log_b1["room_name"] == "二楼核心机房"

        # 5. Latest readings strictly isolated per room
        lr_a = insp_client.get("/api/logs/latest-readings", params={"room_id": default_room["id"]}).json()
        lr_b = insp_client.get("/api/logs/latest-readings", params={"room_id": room_b["id"]}).json()
        assert lr_a["power_meter"] == "10000"
        assert lr_b["power_meter"] == "5000"

        # 6. Trends per-room meter delta never subtracts cross-room meters
        insp_client.post(
            "/api/logs",
            json={
                "room_id": room_b["id"],
                "inspection_date": "2026-12-19",
                "inspection_time": "09:30",
                "env_temp": "24.0℃",
                "power_meter": "5032.5",
            },
        )
        trends_all = insp_client.get("/api/logs/trends", params={"month": "2026-12"}).json()["points"]
        # First points of default room & room B have None delta; second point of room B has +32.5
        deltas = [p["power_delta"] for p in trends_all]
        assert deltas == [None, None, 32.5]

        # 7. Calendar, list, batch-print, and CSV all filter by room_id
        cal_b = insp_client.get("/api/logs/calendar", params={"month": "2026-12", "room_id": room_b["id"]}).json()
        assert set(cal_b["days"].keys()) == {"2026-12-18", "2026-12-19"}
        list_b = insp_client.get("/api/logs", params={"room_id": room_b["id"]}).json()
        assert list_b["total"] == 2
        bp_b = insp_client.get("/api/logs/batch-print", params={"room_id": room_b["id"]}).json()
        assert bp_b["total"] == 2
        csv_b = insp_client.get("/api/logs/export.csv", params={"room_id": room_b["id"]}).text
        assert "机房位置" in csv_b
        assert "二楼核心机房" in csv_b
        assert "默认机房" not in csv_b

        # 8. Room with logs cannot be deleted, only disabled; disabled room blocked on new log, allowed on editing existing log
        assert admin_client.delete(f"/api/rooms/{room_b['id']}").status_code == 400
        assert admin_client.patch(f"/api/rooms/{room_b['id']}", json={"is_active": False}).status_code == 200
        assert insp_client.post(
            "/api/logs",
            json={"room_id": room_b["id"], "inspection_date": "2026-12-20", "inspection_time": "09:00"},
        ).status_code == 400
        # Editing historical log in disabled room succeeds when keeping same room_id
        upd = insp_client.put(
            f"/api/logs/{log_b1['id']}",
            json={"room_id": room_b["id"], "inspection_date": "2026-12-18", "inspection_time": "09:30", "weather": "晴"},
        )
        assert upd.status_code == 200
        assert upd.json()["room_id"] == room_b["id"]

        # 9. Empty Room C can be physically deleted by admin
        assert admin_client.delete(f"/api/rooms/{room_c['id']}").status_code == 200


def test_v1_3_security_headers_docs_exposure_validation_csv_and_upload_caps(isolated_env, monkeypatch):
    with TestClient(app) as client:
        # 1. Security headers & Cache-Control on root and static assets
        idx = client.get("/")
        assert idx.status_code == 200
        assert idx.headers.get("x-content-type-options") == "nosniff"
        assert idx.headers.get("x-frame-options") == "DENY"
        assert idx.headers.get("referrer-policy") == "same-origin"
        assert "default-src 'self'" in (idx.headers.get("content-security-policy") or "")
        assert "no-cache" in (idx.headers.get("cache-control") or "")

        css = client.get("/hig/tokens/hig-tokens.css")
        assert css.status_code == 200
        assert "max-age=" in (css.headers.get("cache-control") or "")
        etag = css.headers.get("etag")
        assert etag
        css_304 = client.get("/hig/tokens/hig-tokens.css", headers={"If-None-Match": etag})
        assert css_304.status_code == 304
        assert css_304.headers.get("x-content-type-options") == "nosniff"

        # Native ES modules must revalidate via ETag (no-cache) to prevent HTML/JS version skew
        js_mod = client.get("/static/js/journal.js")
        assert js_mod.status_code == 200
        assert "no-cache" in (js_mod.headers.get("cache-control") or "")
        js_etag = js_mod.headers.get("etag")
        assert js_etag
        js_304 = client.get("/static/js/journal.js", headers={"If-None-Match": js_etag})
        assert js_304.status_code == 304
        assert "no-cache" in (js_304.headers.get("cache-control") or "")

        # 2. Public OpenAPI docs and non-runtime HIG dev files return 404
        for blocked_path in (
            "/docs",
            "/redoc",
            "/openapi.json",
            "/hig/tokens/tokens.json",
            "/hig/tokens/hig-tailwind.preset.js",
        ):
            assert client.get(blocked_path).status_code == 404, blocked_path

        # 3. Authenticated validation: reject invalid calendar dates & bad month header injection
        assert login_as(client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200
        assert client.post(
            "/api/logs",
            json={"inspection_date": "2026-02-31", "inspection_time": "09:00"},
        ).status_code == 422
        assert client.get("/api/logs/check-date", params={"date": "2026-02-30"}).status_code == 422
        assert client.get(
            "/api/logs/export.csv",
            params={"month": '2026-12"; filename="evil.exe'},
        ).status_code == 422
        assert client.get("/api/logs/calendar", params={"month": "2026-13"}).status_code == 422

        # 4. CSV formula injection neutralization (while preserving legitimate negative temps)
        log = client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-22",
                "inspection_time": "10:00",
                "outdoor_temp": "-5.5℃",
                "weather": "+SUM(1,1)",
                "important_events": "=CMD|' /C calc'!A0",
                "ac_status": "abnormal",
                "ac_note": "@alert",
            },
        ).json()
        client.post(f"/api/logs/{log['id']}/resolve", json={"status": "resolved", "note": "-cmd|exploit"})
        csv_text = client.get("/api/logs/export.csv", params={"month": "2026-12"}).text
        assert "'-cmd|exploit" in csv_text
        assert "'=CMD|' /C calc'!A0" in csv_text
        assert "'+SUM(1,1)" in csv_text
        assert ",-5.5℃," in csv_text  # legitimate negative reading preserved

        # 5. Oversized upload capped with 413 & pixel bomb rejected with 400
        monkeypatch.setattr(config, "MAX_PHOTO_SIZE_BYTES", 2048)
        big_resp = client.post(
            f"/api/logs/{log['id']}/photos",
            files=[("files", ("big.jpg", b"\xff\xd8" + b"0" * 4096, "image/jpeg"))],
        )
        assert big_resp.status_code == 413

        monkeypatch.setattr(config, "MAX_PHOTO_SIZE_BYTES", 10 * 1024 * 1024)
        monkeypatch.setattr(config, "MAX_IMAGE_PIXELS", 1000)
        bomb_img = make_test_image("PNG", (100, 100))  # 10,000 pixels > 1,000 cap
        bomb_resp = client.post(
            f"/api/logs/{log['id']}/photos",
            files=[("files", ("bomb.png", bomb_img, "image/png"))],
        )
        assert bomb_resp.status_code == 400

    # 6. Bounded rate limiter key eviction prevents unbounded memory growth
    rl = SlidingWindowRateLimiter(max_attempts=3, window_seconds=60, max_keys=5)
    for i in range(20):
        rl.record_failure(f"10.0.0.1:user{i}")
    assert len(rl._buckets) <= 5

    # 7. Cross-site CSRF protection on cookie-authenticated mutations
    with TestClient(app) as client:
        assert login_as(client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200
        # Cross-origin Origin header rejected with 403
        csrf_origin = client.post(
            "/api/rooms",
            json={"name": "CSRF房间"},
            headers={"Origin": "https://evil.example.com"},
        )
        assert csrf_origin.status_code == 403
        assert csrf_origin.headers.get("x-content-type-options") == "nosniff"
        # Cross-site Sec-Fetch-Site header rejected with 403
        csrf_sfs = client.post(
            "/api/auth/logout",
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        assert csrf_sfs.status_code == 403
        # Same-origin Origin header succeeds
        same_origin = client.post(
            "/api/rooms",
            json={"name": "同源验证机房"},
            headers={"Origin": "http://testserver"},
        )
        assert same_origin.status_code == 201


def test_v1_3_pdf_single_and_batch_exports(isolated_env):
    with TestClient(app) as client:
        # Unauthenticated PDF exports rejected with 401
        assert client.get("/api/logs/1/export.pdf").status_code == 401
        assert client.get("/api/logs/batch-export.pdf").status_code == 401

        assert login_as(client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200

        # Empty filter batch PDF returns 404; invalid month returns 422
        assert client.get("/api/logs/batch-export.pdf", params={"month": "2026-12"}).status_code == 404
        assert client.get("/api/logs/batch-export.pdf", params={"month": "2026-13"}).status_code == 422

        # Create normal + abnormal logs and attach 2 photos to test image embedding & multi-page PDF
        log1 = client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-21",
                "inspection_time": "09:00",
                "weather": "晴",
                "outdoor_temp": "6℃",
                "env_temp": "22.5℃",
                "env_humidity": "46%",
                "power_voltage": "222V",
                "power_current": "15A",
                "power_meter": "12000.5",
                "important_events": "例行检查正常 & <安全测试>",
            },
        ).json()
        log2 = client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-22",
                "inspection_time": "14:30",
                "ac_status": "abnormal",
                "ac_note": "2号空调告警，已联系维保",
                "important_events": "空调异常跟进",
            },
        ).json()
        client.post(f"/api/logs/{log2['id']}/resolve", json={"status": "resolved", "note": "已复位恢复正常"})

        img_bytes = make_test_image("JPEG", (640, 480))
        up = client.post(
            f"/api/logs/{log2['id']}/photos",
            files=[
                ("files", ("ac1.jpg", img_bytes, "image/jpeg")),
                ("files", ("ac2.jpg", img_bytes, "image/jpeg")),
            ],
            data={"captions": ["空调面板", "复位后状态"]},
        )
        assert up.status_code == 201

        # 1. Single log PDF (with embedded CJK font + abnormal resolution + 2 photos)
        single_resp = client.get(f"/api/logs/{log2['id']}/export.pdf")
        assert single_resp.status_code == 200
        assert single_resp.headers["content-type"] == "application/pdf"
        assert "attachment;" in single_resp.headers["content-disposition"]
        assert single_resp.content.startswith(b"%PDF-")
        assert len(single_resp.content) > 15_000  # includes subsetted CJK font + images

        # 1b. Inline mode for Scheme A direct browser PDF printing
        inline_resp = client.get(f"/api/logs/{log2['id']}/export.pdf", params={"inline": "1"})
        assert inline_resp.status_code == 200
        assert inline_resp.headers["content-type"] == "application/pdf"
        assert "inline;" in inline_resp.headers["content-disposition"]
        assert inline_resp.content.startswith(b"%PDF-")

        # 2. Batch PDF across both logs
        batch_resp = client.get("/api/logs/batch-export.pdf", params={"month": "2026-12", "order": "asc"})
        assert batch_resp.status_code == 200
        assert batch_resp.headers["content-type"] == "application/pdf"
        assert "jf_inspection_logs_2026-12.pdf" in batch_resp.headers["content-disposition"]
        assert batch_resp.content.startswith(b"%PDF-")
        assert len(batch_resp.content) > len(single_resp.content)

        # 2b. Batch inline mode
        batch_inline = client.get("/api/logs/batch-export.pdf", params={"month": "2026-12", "order": "asc", "inline": "1"})
        assert batch_inline.status_code == 200
        assert "inline;" in batch_inline.headers["content-disposition"]


def test_inspector_same_day_edit_delete_lock_and_admin_override(isolated_env):
    """Strategy B: inspectors may edit/delete only their own logs created today; admin is unrestricted."""
    import sqlite3
    from datetime import datetime, timedelta

    with TestClient(app) as admin_client, TestClient(app) as insp_client:
        assert login_as(admin_client, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD).status_code == 200
        assert admin_client.post(
            "/api/users",
            json={"username": "duty1", "display_name": "值班员A", "password": "Password123", "role": "inspector"},
        ).status_code == 201
        assert login_as(insp_client, "duty1", "Password123").status_code == 200

        # 1. Inspector creates a log today (even backfilling an earlier inspection_date) -> editable/deletable today
        log = insp_client.post(
            "/api/logs",
            json={
                "inspection_date": "2026-12-20",
                "inspection_time": "09:00",
                "ac_status": "abnormal",
                "ac_note": "今日补录前日告警",
            },
        ).json()
        assert log["can_edit"] is True
        assert log["can_delete"] is True

        # Inspector can upload & edit photo on same-day log
        img_bytes = make_test_image("JPEG", (320, 240))
        photo = insp_client.post(
            f"/api/logs/{log['id']}/photos",
            files=[("files", ("p1.jpg", img_bytes, "image/jpeg"))],
            data={"captions": ["初始图"]},
        ).json()["photos"][0]
        assert insp_client.patch(f"/api/photos/{photo['id']}", json={"caption": "当天可改图说"}).status_code == 200

        # 2. Simulate crossing midnight: backdate created_at to yesterday
        yesterday_iso = (datetime.now().astimezone() - timedelta(days=1)).isoformat(timespec="seconds")
        conn = sqlite3.connect(str(isolated_env["db_path"]))
        conn.execute("UPDATE inspection_logs SET created_at = ? WHERE id = ?", (yesterday_iso, log["id"]))
        conn.commit()
        conn.close()

        # Inspector now sees can_edit/can_delete == False in both detail & list
        locked_detail = insp_client.get(f"/api/logs/{log['id']}").json()
        assert locked_detail["can_edit"] is False
        assert locked_detail["can_delete"] is False
        locked_list_item = insp_client.get("/api/logs", params={"month": "2026-12"}).json()["items"][0]
        assert locked_list_item["can_edit"] is False
        assert locked_list_item["can_delete"] is False

        # All 5 mutating log/photo endpoints return 403 for inspector on yesterday's log
        assert insp_client.put(
            f"/api/logs/{log['id']}",
            json={"inspection_date": "2026-12-20", "inspection_time": "09:00", "weather": "篡改"},
        ).status_code == 403
        assert insp_client.delete(f"/api/logs/{log['id']}").status_code == 403
        assert insp_client.post(
            f"/api/logs/{log['id']}/photos",
            files=[("files", ("p2.jpg", img_bytes, "image/jpeg"))],
        ).status_code == 403
        assert insp_client.patch(f"/api/photos/{photo['id']}", json={"caption": "越权改图说"}).status_code == 403
        assert insp_client.delete(f"/api/photos/{photo['id']}").status_code == 403

        # Exception: cross-day abnormal resolution remains allowed for shift handovers
        res_resp = insp_client.post(
            f"/api/logs/{log['id']}/resolve",
            json={"status": "resolved", "note": "次日接班已处理闭环"},
        )
        assert res_resp.status_code == 200
        assert res_resp.json()["resolution_status"] == "resolved"

        # 3. Admin remains completely unrestricted on yesterday's log & photos
        admin_detail = admin_client.get(f"/api/logs/{log['id']}").json()
        assert admin_detail["can_edit"] is True
        assert admin_detail["can_delete"] is True
        assert admin_client.put(
            f"/api/logs/{log['id']}",
            json={"inspection_date": "2026-12-20", "inspection_time": "09:00", "weather": "管理员订正"},
        ).status_code == 200
        assert admin_client.patch(f"/api/photos/{photo['id']}", json={"caption": "管理员改图说"}).status_code == 200
        assert admin_client.delete(f"/api/photos/{photo['id']}").status_code == 200
        assert admin_client.delete(f"/api/logs/{log['id']}").status_code == 200






