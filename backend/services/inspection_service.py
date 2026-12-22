"""Business helpers for weekday computation, abnormal detection, and CSV export."""

from __future__ import annotations

import csv
import io
import re
import sqlite3
from datetime import datetime
from typing import Any, Mapping

FLOAT_RE = re.compile(r"[-+]?\d+(?:\.\d+)?")
SAFE_NEGATIVE_READING_RE = re.compile(r"^-\d+(?:\.\d+)?(?:\s*(?:℃|°C|°|%|V|A|kWh)?)?$")
CSV_FORMULA_PREFIXES = ("=", "+", "@", "\t", "\r")


def sanitize_csv_cell(value: Any) -> Any:
    """Neutralize spreadsheet formula injection while preserving legitimate negative readings."""
    if not isinstance(value, str) or not value:
        return value
    stripped_lead = value.lstrip(" ")
    if not stripped_lead:
        return value
    first = stripped_lead[0]
    if first in CSV_FORMULA_PREFIXES:
        return f"'{value}"
    if first == "-" and not SAFE_NEGATIVE_READING_RE.match(stripped_lead):
        return f"'{value}"
    return value

RESOLUTION_LABELS = {
    "none": "无异常",
    "pending": "待闭环",
    "resolved": "已闭环",
}

WEEKDAYS_ZH = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"]

# All 16 binary inspection checks: (column_name, expected_ok_value, human_label)
CHECK_SPECS: list[tuple[str, str, str]] = [
    ("env_clean", "clean", "机房清洁"),
    ("env_alarm", "none", "机房重要报警"),
    ("ac_status", "normal", "空调运行"),
    ("ups_status", "normal", "UPS运行"),
    ("fire_status", "normal", "消防系统"),
    ("pdu_status", "normal", "配电箱状态"),
    ("monitor_status", "normal", "监控系统"),
    ("server_status", "normal", "服务器运行"),
    ("server_clean", "clean", "服务器清洁"),
    ("server_alarm", "none", "服务器告警"),
    ("storage_status", "normal", "存储运行"),
    ("storage_clean", "clean", "存储清洁"),
    ("storage_alarm", "none", "存储告警"),
    ("network_status", "normal", "网安设备运行"),
    ("network_clean", "clean", "网安设备清洁"),
    ("network_alarm", "none", "网安设备告警"),
]

VALUE_LABELS = {
    "normal": "正常",
    "abnormal": "不正常",
    "clean": "干净",
    "dirty": "不干净",
    "none": "无",
    "yes": "有",
}


def compute_weekday(date_str: str) -> str:
    try:
        dt = datetime.strptime(date_str, "%Y-%m-%d")
        return WEEKDAYS_ZH[dt.weekday()]
    except ValueError:
        return ""


def evaluate_abnormals(record: Mapping[str, Any]) -> tuple[int, list[str]]:
    abnormal_items: list[str] = []
    for col, ok_val, label in CHECK_SPECS:
        if record[col] != ok_val:
            abnormal_items.append(label)
    return len(abnormal_items), abnormal_items


def parse_leading_float(raw: str | None) -> float | None:
    """Safely extract numeric reading from strings like '22.5℃', '46%', '12845.6 kWh'."""
    if not raw:
        return None
    m = FLOAT_RE.search(str(raw))
    if not m:
        return None
    try:
        return float(m.group(0))
    except ValueError:
        return None


def build_trend_points(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    """Build chronologically sorted trend series for temperature, humidity, and power meter.

    Power meter increments are tracked per room_id so cross-room meters are never subtracted.
    """
    points: list[dict[str, Any]] = []
    prev_meter_by_room: dict[int, float] = {}
    for r in rows:
        rid = r["room_id"]
        temp = parse_leading_float(r["env_temp"])
        hum = parse_leading_float(r["env_humidity"])
        meter = parse_leading_float(r["power_meter"])
        delta: float | None = None
        prev_meter = prev_meter_by_room.get(rid)
        if meter is not None and prev_meter is not None:
            diff = round(meter - prev_meter, 2)
            # Only report non-negative realistic increments
            if diff >= 0:
                delta = diff
        if meter is not None:
            prev_meter_by_room[rid] = meter
        points.append(
            {
                "id": r["id"],
                "room_id": rid,
                "room_name": r["room_name"],
                "date": r["inspection_date"],
                "time": r["inspection_time"],
                "env_temp": temp,
                "env_humidity": hum,
                "power_meter": meter,
                "power_delta": delta,
                "abnormal_count": r["abnormal_count"],
            }
        )
    return points


def format_photo_out(row: sqlite3.Row) -> dict[str, Any]:
    pid = row["id"]
    return {
        "id": pid,
        "log_id": row["log_id"],
        "original_name": row["original_name"],
        "mime_type": row["mime_type"],
        "file_size": row["file_size"],
        "width": row["width"],
        "height": row["height"],
        "caption": row["caption"],
        "sort_order": row["sort_order"],
        "file_url": f"/api/photos/{pid}/file",
        "thumb_url": f"/api/photos/{pid}/thumb",
        "created_at": row["created_at"],
    }


def generate_logs_csv(rows: list[sqlite3.Row]) -> str:
    """Export inspection logs to UTF-8 BOM CSV for seamless Excel opening."""
    buf = io.StringIO()
    buf.write("\ufeff")
    writer = csv.writer(buf)
    writer.writerow(
        [
            "编号",
            "机房位置",
            "巡检日期",
            "星期",
            "巡检时间",
            "班次/类型",
            "值班人员",
            "提交账号",
            "天气",
            "室外温度",
            "机房温度",
            "机房湿度",
            "机房清洁",
            "机房重要报警",
            "供电电压",
            "供电电流",
            "电表值",
            "空调",
            "UPS",
            "消防系统",
            "配电箱",
            "监控系统",
            "服务器运行",
            "服务器清洁",
            "服务器告警",
            "存储运行",
            "存储清洁",
            "存储告警",
            "网安运行",
            "网安清洁",
            "网安告警",
            "异常项数",
            "异常摘要",
            "闭环状态",
            "闭环说明",
            "现场照片数",
            "重要事件记载",
            "创建时间",
        ]
    )

    for r in rows:
        _, abnormal_items = evaluate_abnormals(r)
        raw_row = [
            r["id"],
            r["room_name"],
            r["inspection_date"],
            r["weekday"],
            r["inspection_time"],
            r["shift_label"],
            r["duty_officer"],
            r["author_username"],
            r["weather"],
            r["outdoor_temp"],
            r["env_temp"],
            r["env_humidity"],
            VALUE_LABELS.get(r["env_clean"], r["env_clean"]),
            VALUE_LABELS.get(r["env_alarm"], r["env_alarm"]),
            r["power_voltage"],
            r["power_current"],
            r["power_meter"],
            VALUE_LABELS.get(r["ac_status"], r["ac_status"]),
            VALUE_LABELS.get(r["ups_status"], r["ups_status"]),
            VALUE_LABELS.get(r["fire_status"], r["fire_status"]),
            VALUE_LABELS.get(r["pdu_status"], r["pdu_status"]),
            VALUE_LABELS.get(r["monitor_status"], r["monitor_status"]),
            VALUE_LABELS.get(r["server_status"], r["server_status"]),
            VALUE_LABELS.get(r["server_clean"], r["server_clean"]),
            VALUE_LABELS.get(r["server_alarm"], r["server_alarm"]),
            VALUE_LABELS.get(r["storage_status"], r["storage_status"]),
            VALUE_LABELS.get(r["storage_clean"], r["storage_clean"]),
            VALUE_LABELS.get(r["storage_alarm"], r["storage_alarm"]),
            VALUE_LABELS.get(r["network_status"], r["network_status"]),
            VALUE_LABELS.get(r["network_clean"], r["network_clean"]),
            VALUE_LABELS.get(r["network_alarm"], r["network_alarm"]),
            r["abnormal_count"],
            "、".join(abnormal_items),
            RESOLUTION_LABELS.get(r["resolution_status"], r["resolution_status"]),
            (r["resolution_note"] or "").replace("\r\n", " ").replace("\n", " "),
            r["photo_count"],
            r["important_events"].replace("\r\n", " ").replace("\n", " "),
            r["created_at"],
        ]
        writer.writerow([sanitize_csv_cell(cell) for cell in raw_row])
    return buf.getvalue()

