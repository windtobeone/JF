"""Pure-Python A4 PDF generator for Web Admin HIG styled 《机房巡检日志》 single & batch exports."""

from __future__ import annotations

import io
import re
from pathlib import Path
from threading import Lock
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as pdf_canvas
from reportlab.platypus import (
    BaseDocTemplate,
    Flowable,
    Frame,
    Image as RLImage,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

from backend import config

FONT_NAME = "WQYMicroHei"
_FONT_LOCK = Lock()
_FONT_REGISTERED = False

# Web Admin HIG Palette (light print-safe neutral surfaces & calm sky blue accent)
COLOR_ACCENT = colors.HexColor("#2B7DE9")
COLOR_TEXT = colors.HexColor("#1D1D1F")
COLOR_SECONDARY = colors.HexColor("#6E6E73")
COLOR_MUTED = colors.HexColor("#86868B")
COLOR_BORDER = colors.HexColor("#E5E7EB")
COLOR_BORDER_OUTER = colors.HexColor("#D1D5DB")
COLOR_SUBTLE_BG = colors.HexColor("#F5F5F7")
COLOR_HEADER_BG = colors.HexColor("#F2F4F7")
COLOR_BAD_BG = colors.HexColor("#FEF2F2")
COLOR_BAD_TEXT = colors.HexColor("#D92D20")
COLOR_BAD_BORDER = colors.HexColor("#FCA5A5")
COLOR_OK_BG = colors.HexColor("#ECFDF3")
COLOR_OK_TEXT = colors.HexColor("#16803C")
COLOR_OK_BORDER = colors.HexColor("#86EFAC")
COLOR_WARN_BG = colors.HexColor("#FFFBEB")
COLOR_WARN_TEXT = colors.HexColor("#B45309")
COLOR_WARN_BORDER = colors.HexColor("#FCD34D")

CONTENT_WIDTH = 182 * mm


def ensure_cjk_font() -> str:
    """Register bundled WenQuanYi Micro Hei once for thread-safe UTF-8 Chinese subsetting."""
    global _FONT_REGISTERED
    if _FONT_REGISTERED:
        return FONT_NAME
    with _FONT_LOCK:
        if _FONT_REGISTERED:
            return FONT_NAME
        font_path = config.PDF_FONT_PATH
        if not font_path.exists():
            raise FileNotFoundError(f"Bundled CJK font not found: {font_path}")
        pdfmetrics.registerFont(TTFont(FONT_NAME, str(font_path), subfontIndex=0))
        _FONT_REGISTERED = True
    return FONT_NAME


def _esc(val: Any) -> str:
    text = str(val if val is not None else "").replace("℃", "°C").replace("℉", "°F")
    return xml_escape(text)


def _format_date_zh(date_str: str) -> str:
    parts = (date_str or "").split("-")
    if len(parts) == 3:
        return f"{parts[0]}年{parts[1]}月{parts[2]}日"
    return date_str or ""


def _format_display_dt(iso_str: str | None) -> str:
    """Format ISO-8601 timestamp into clean 'YYYY-MM-DD HH:MM' without timezone noise."""
    raw = (iso_str or "").strip()
    if not raw:
        return "-"
    m = re.match(r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})", raw)
    if m:
        return f"{m.group(1)} {m.group(2)}"
    return raw.replace("T", " ")[:16]


class _AccentBar(Flowable):
    """Top HIG sky-blue accent rule."""

    def __init__(self, width: float = CONTENT_WIDTH, height: float = 2.4):
        super().__init__()
        self.width = width
        self.height = height

    def draw(self):
        self.canv.saveState()
        self.canv.setFillColor(COLOR_ACCENT)
        self.canv.roundRect(0, 0, self.width, self.height, self.height / 2, stroke=0, fill=1)
        self.canv.restoreState()


class _StatusPill(Flowable):
    """Rounded HIG status badge aligned on the top-right header."""

    def __init__(self, text: str, bg: colors.Color, fg: colors.Color, border: colors.Color):
        super().__init__()
        self.text = text
        self.bg = bg
        self.fg = fg
        self.border = border
        self.font_size = 8.5
        text_w = pdfmetrics.stringWidth(text, FONT_NAME, self.font_size)
        self.width = text_w + 16
        self.height = 19

    def draw(self):
        c = self.canv
        c.saveState()
        c.setFillColor(self.bg)
        c.setStrokeColor(self.border)
        c.setLineWidth(0.6)
        c.roundRect(0, 0, self.width, self.height, self.height / 2, stroke=1, fill=1)
        c.setFont(FONT_NAME, self.font_size)
        c.setFillColor(self.fg)
        c.drawCentredString(self.width / 2, 6.2, self.text)
        c.restoreState()


def _build_styles(font_name: str) -> dict[str, ParagraphStyle]:
    return {
        "title": ParagraphStyle(
            "TitleHIG",
            fontName=font_name,
            fontSize=17.5,
            leading=22,
            alignment=TA_LEFT,
            textColor=COLOR_TEXT,
        ),
        "subtitle": ParagraphStyle(
            "SubTitleHIG",
            fontName=font_name,
            fontSize=8.5,
            leading=12,
            alignment=TA_LEFT,
            textColor=COLOR_MUTED,
        ),
        "meta_label": ParagraphStyle(
            "MetaLabelHIG",
            fontName=font_name,
            fontSize=7.8,
            leading=10.5,
            alignment=TA_LEFT,
            textColor=COLOR_MUTED,
        ),
        "meta_val": ParagraphStyle(
            "MetaValHIG",
            fontName=font_name,
            fontSize=9.2,
            leading=12.5,
            alignment=TA_LEFT,
            textColor=COLOR_TEXT,
            wordWrap="CJK",
        ),
        "th": ParagraphStyle(
            "ThHIG",
            fontName=font_name,
            fontSize=9,
            leading=12,
            alignment=TA_LEFT,
            textColor=COLOR_SECONDARY,
        ),
        "th_center": ParagraphStyle(
            "ThCenterHIG",
            fontName=font_name,
            fontSize=9,
            leading=12,
            alignment=TA_CENTER,
            textColor=COLOR_SECONDARY,
        ),
        "group": ParagraphStyle(
            "GroupHIG",
            fontName=font_name,
            fontSize=9,
            leading=12.5,
            alignment=TA_CENTER,
            textColor=COLOR_TEXT,
        ),
        "cell": ParagraphStyle(
            "CellHIG",
            fontName=font_name,
            fontSize=9.2,
            leading=12.8,
            alignment=TA_LEFT,
            textColor=COLOR_TEXT,
            wordWrap="CJK",
        ),
        "small": ParagraphStyle(
            "SmallHIG",
            fontName=font_name,
            fontSize=8.2,
            leading=11.8,
            alignment=TA_LEFT,
            textColor=COLOR_SECONDARY,
            wordWrap="CJK",
        ),
        "sign_right": ParagraphStyle(
            "SignRightHIG",
            fontName=font_name,
            fontSize=9,
            leading=13,
            alignment=TA_RIGHT,
            textColor=COLOR_TEXT,
        ),
        "sec_head": ParagraphStyle(
            "SecHeadHIG",
            fontName=font_name,
            fontSize=9.5,
            leading=13,
            alignment=TA_LEFT,
            textColor=COLOR_TEXT,
            keepWithNext=True,
        ),
    }


def _build_header_and_meta(d: dict[str, Any], styles: dict[str, ParagraphStyle]) -> list[Any]:
    abn = int(d.get("abnormal_count") or 0)
    if abn <= 0:
        pill = _StatusPill("● 全部正常", COLOR_OK_BG, COLOR_OK_TEXT, COLOR_OK_BORDER)
    elif d.get("resolution_status") == "resolved":
        pill = _StatusPill(f"● {abn} 项异常 · 已闭环", COLOR_WARN_BG, COLOR_WARN_TEXT, COLOR_WARN_BORDER)
    else:
        pill = _StatusPill(f"● {abn} 项异常 · 待闭环", COLOR_BAD_BG, COLOR_BAD_TEXT, COLOR_BAD_BORDER)

    title_stack = [
        Paragraph("机房巡检日志", styles["title"]),
        Paragraph(f"编号 #{_esc(d.get('id', '-'))} · 纸质归档标准版", styles["subtitle"]),
    ]
    head_tbl = Table([[title_stack, pill]], colWidths=[126 * mm, 56 * mm])
    head_tbl.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("ALIGN", (1, 0), (1, 0), "RIGHT"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]
        )
    )

    room_loc = f"（{d['room_location']}）" if d.get("room_location") else ""
    room_str = f"{d.get('room_name', '')}{room_loc}"
    date_str = f"{_format_date_zh(d.get('inspection_date', ''))}  {d.get('weekday', '')}"
    shift_str = f"{d.get('inspection_time', '')} · {d.get('shift_label', '')}"

    def kv_cell(label: str, val: str) -> list[Any]:
        return [Paragraph(label, styles["meta_label"]), Paragraph(_esc(val or "未填"), styles["meta_val"])]

    meta_rows = [
        [kv_cell("机房位置", room_str), kv_cell("巡检日期", date_str), kv_cell("巡检时间 / 班次", shift_str)],
        [
            kv_cell("天气情况", d.get("weather") or "未填"),
            kv_cell("室外温度", d.get("outdoor_temp") or "未填"),
            kv_cell("值班人员", d.get("duty_officer") or "-"),
        ],
    ]
    meta_tbl = Table(meta_rows, colWidths=[64 * mm, 64 * mm, 54 * mm])
    meta_tbl.setStyle(
        TableStyle(
            [
                ("ROUNDEDCORNERS", [6, 6, 6, 6]),
                ("BACKGROUND", (0, 0), (-1, -1), COLOR_SUBTLE_BG),
                ("BOX", (0, 0), (-1, -1), 0.5, COLOR_BORDER),
                ("LINEBELOW", (0, 0), (-1, 0), 0.4, COLOR_BORDER),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )

    return [_AccentBar(), Spacer(1, 3 * mm), head_tbl, Spacer(1, 3 * mm), meta_tbl, Spacer(1, 3.5 * mm)]


def _check_markup(val: str, ok_val: str, ok_text: str, bad_text: str) -> tuple[str, bool]:
    is_ok = val == ok_val
    if is_ok:
        html = f'<font color="#16803C">✓ {_esc(ok_text)}</font>&nbsp;&nbsp;&nbsp;&nbsp;<font color="#9CA3AF">○ {_esc(bad_text)}</font>'
    else:
        html = f'<font color="#9CA3AF">○ {_esc(ok_text)}</font>&nbsp;&nbsp;&nbsp;&nbsp;<font color="#D92D20">● {_esc(bad_text)}</font>'
    return html, not is_ok


def _build_resolution_flowable(d: dict[str, Any], styles: dict[str, ParagraphStyle]) -> Table | None:
    if int(d.get("abnormal_count") or 0) <= 0:
        return None
    is_resolved = d.get("resolution_status") == "resolved"
    items_str = "、".join(d.get("abnormal_items") or [])
    if is_resolved:
        head = f"异常已闭环 · 处理人：{_esc(d.get('resolved_by_name') or '值班员')} · {_esc(_format_display_dt(d.get('resolved_at')))}"
        bg, fg, border = COLOR_OK_BG, "#16803C", COLOR_OK_BORDER
    else:
        head = f"异常待闭环 · 共 {d['abnormal_count']} 项异常（{_esc(items_str)}）"
        bg, fg, border = COLOR_BAD_BG, "#D92D20", COLOR_BAD_BORDER
    note = f"<br/>处理说明：{_esc(d.get('resolution_note'))}" if d.get("resolution_note") else ""
    p = Paragraph(f'<font color="{fg}">{head}</font>{note}', styles["small"])
    tbl = Table([[p]], colWidths=[CONTENT_WIDTH])
    tbl.setStyle(
        TableStyle(
            [
                ("ROUNDEDCORNERS", [5, 5, 5, 5]),
                ("BACKGROUND", (0, 0), (-1, -1), bg),
                ("BOX", (0, 0), (-1, -1), 0.6, border),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    return tbl


def _paper_check_groups(d: dict[str, Any]) -> list[tuple[str, list[tuple[str, str, str, str, str, str]]]]:
    return [
        (
            "保障设备<br/>运行情况",
            [
                ("空调运行状态", d.get("ac_status", "normal"), "normal", "正常", "不正常", d.get("ac_note", "")),
                ("UPS 运行", d.get("ups_status", "normal"), "normal", "正常", "不正常", d.get("ups_note", "")),
                ("消防系统运行情况", d.get("fire_status", "normal"), "normal", "正常", "不正常", d.get("fire_note", "")),
                ("配电箱状态", d.get("pdu_status", "normal"), "normal", "正常", "不正常", d.get("pdu_note", "")),
                ("监控系统运行情况", d.get("monitor_status", "normal"), "normal", "正常", "不正常", d.get("monitor_note", "")),
            ],
        ),
        (
            "服务器<br/>运行情况",
            [
                ("设备运行状态", d.get("server_status", "normal"), "normal", "正常", "不正常", d.get("server_status_note", "")),
                ("设备清洁", d.get("server_clean", "clean"), "clean", "干净", "不干净", d.get("server_clean_note", "")),
                ("设备告警信息", d.get("server_alarm", "none"), "none", "无", "有", d.get("server_alarm_note", "")),
            ],
        ),
        (
            "存储设备<br/>运行情况",
            [
                ("设备运行状态", d.get("storage_status", "normal"), "normal", "正常", "不正常", d.get("storage_status_note", "")),
                ("设备清洁", d.get("storage_clean", "clean"), "clean", "干净", "不干净", d.get("storage_clean_note", "")),
                ("设备告警信息", d.get("storage_alarm", "none"), "none", "无", "有", d.get("storage_alarm_note", "")),
            ],
        ),
        (
            "网络与安全系统<br/>运行情况",
            [
                ("设备运行状态", d.get("network_status", "normal"), "normal", "正常", "不正常", d.get("network_status_note", "")),
                ("设备清洁", d.get("network_clean", "clean"), "clean", "干净", "不干净", d.get("network_clean_note", "")),
                ("设备告警信息", d.get("network_alarm", "none"), "none", "无", "有", d.get("network_alarm_note", "")),
            ],
        ),
    ]


def _build_paper_table(d: dict[str, Any], styles: dict[str, ParagraphStyle]) -> Table:
    c, g, th, thc = styles["cell"], styles["group"], styles["th"], styles["th_center"]
    rows: list[list[Any]] = [[Paragraph("检查项目", thc), Paragraph("情况收集", th), "", Paragraph("备注", th)]]
    bad_rows: list[int] = []
    span_cmds: list[Any] = [("SPAN", (1, 0), (2, 0)), ("SPAN", (0, 1), (0, 4)), ("SPAN", (1, 4), (2, 4))]

    def append_check(group_label: str, spec: tuple[str, str, str, str, str, str]):
        item_label, val, ok_val, ok_t, bad_t, note = spec
        markup, is_bad = _check_markup(val, ok_val, ok_t, bad_t)
        if is_bad:
            bad_rows.append(len(rows))
        rows.append(
            [
                Paragraph(group_label, g) if group_label else "",
                Paragraph(_esc(item_label), c),
                Paragraph(markup, c),
                Paragraph(_esc(note or ""), c),
            ]
        )

    # Group 1: 机房环境 (rows 1..4)
    env_read = (
        f'<font color="#6E6E73">温度：</font>{_esc(d.get("env_temp") or "-")}'
        f'&nbsp;&nbsp;&nbsp;&nbsp;<font color="#6E6E73">湿度：</font>{_esc(d.get("env_humidity") or "-")}'
    )
    rows.append([Paragraph("机房环境", g), Paragraph("机房环境状态", c), Paragraph(env_read, c), Paragraph(_esc(d.get("env_state_note") or ""), c)])
    append_check("", ("机房清洁情况", d.get("env_clean", "clean"), "clean", "干净", "不干净", d.get("env_clean_note", "")))
    append_check("", ("重要报警信息", d.get("env_alarm", "none"), "none", "无", "有", d.get("env_alarm_note", "")))
    power_read = (
        f'<font color="#6E6E73">供电电压：</font>{_esc(d.get("power_voltage") or "-")}'
        f'&nbsp;&nbsp;&nbsp;&nbsp;<font color="#6E6E73">供电电流：</font>{_esc(d.get("power_current") or "-")}'
        f'&nbsp;&nbsp;&nbsp;&nbsp;<font color="#6E6E73">电表值：</font>{_esc(d.get("power_meter") or "-")}'
    )
    rows.append(["", Paragraph(power_read, c), "", Paragraph(_esc(d.get("power_note") or ""), c)])

    # Groups 2..5
    for grp_title, specs in _paper_check_groups(d):
        start_idx = len(rows)
        for i, spec in enumerate(specs):
            append_check(grp_title if i == 0 else "", spec)
        span_cmds.append(("SPAN", (0, start_idx), (0, len(rows) - 1)))

    style_cmds: list[Any] = [
        ("INNERGRID", (0, 0), (-1, -1), 0.45, COLOR_BORDER),
        ("BOX", (0, 0), (-1, -1), 0.7, COLOR_BORDER_OUTER),
        ("LINEBELOW", (0, 0), (-1, 0), 0.7, COLOR_BORDER_OUTER),
        ("BACKGROUND", (0, 0), (-1, 0), COLOR_HEADER_BG),
        ("BACKGROUND", (0, 1), (0, -1), COLOR_SUBTLE_BG),
        *span_cmds,
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 4.8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.8),
    ]
    for r_idx in bad_rows:
        style_cmds.append(("BACKGROUND", (1, r_idx), (3, r_idx), COLOR_BAD_BG))

    table = Table(rows, colWidths=[31 * mm, 35 * mm, 54 * mm, 62 * mm], repeatRows=1)
    table.setStyle(TableStyle(style_cmds))
    return table


def _prepare_photo_image(file_path: Path, max_w: float, max_h: float) -> RLImage | None:
    if not file_path.exists() or not file_path.is_file():
        return None
    try:
        with PILImage.open(file_path) as im:
            im.load()
            if im.mode != "RGB":
                if im.mode in ("RGBA", "LA", "P"):
                    bg = PILImage.new("RGB", im.size, (255, 255, 255))
                    rgba = im.convert("RGBA")
                    bg.paste(rgba, mask=rgba.split()[-1])
                    im = bg
                else:
                    im = im.convert("RGB")
            im.thumbnail((960, 960), PILImage.Resampling.LANCZOS)
            w_px, h_px = im.size
            if w_px <= 0 or h_px <= 0:
                return None
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=82, optimize=True)
            buf.seek(0)
        scale = min(max_w / w_px, max_h / h_px)
        return RLImage(buf, width=w_px * scale, height=h_px * scale)
    except Exception:
        return None


def _build_photos_flowables(photos: list[dict[str, Any]], styles: dict[str, ParagraphStyle]) -> list[Any]:
    if not photos:
        return []
    cells: list[Any] = []
    for p in photos:
        img_path = p.get("abs_path")
        rl_img = _prepare_photo_image(img_path, 84 * mm, 56 * mm) if isinstance(img_path, Path) else None
        if rl_img is None:
            continue
        caption = _esc(p.get("caption") or p.get("original_name") or "现场照片")
        card = Table([[rl_img], [Paragraph(caption, styles["small"])]], colWidths=[88 * mm])
        card.setStyle(
            TableStyle(
                [
                    ("ROUNDEDCORNERS", [5, 5, 5, 5]),
                    ("BOX", (0, 0), (-1, -1), 0.5, COLOR_BORDER),
                    ("BACKGROUND", (0, 0), (-1, -1), COLOR_SUBTLE_BG),
                    ("ALIGN", (0, 0), (0, 0), "CENTER"),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 5),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ]
            )
        )
        cells.append(card)

    if not cells:
        return []

    grid_rows: list[list[Any]] = []
    for i in range(0, len(cells), 2):
        row = cells[i : i + 2]
        if len(row) == 1:
            row.append("")
        grid_rows.append(row)

    grid = Table(grid_rows, colWidths=[91 * mm, 91 * mm])
    grid.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 1.5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 1.5),
                ("TOPPADDING", (0, 0), (-1, -1), 2),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    return [
        Spacer(1, 5 * mm),
        Paragraph(f"巡检现场照片（共 {len(cells)} 张）", styles["sec_head"]),
        Spacer(1, 2 * mm),
        grid,
    ]


def _build_events_and_signoff(
    d: dict[str, Any],
    has_photos: bool,
    has_resolution: bool,
    styles: dict[str, ParagraphStyle],
) -> list[Any]:
    events_raw = (d.get("important_events") or "").strip()
    events_html = (
        _esc(events_raw).replace("\n", "<br/>")
        if events_raw
        else '<font color="#86868B">无重要异常事件。</font>'
    )
    body_min_h = None
    if not has_photos:
        body_min_h = 18 * mm if has_resolution else 26 * mm

    row_heights = [None, body_min_h]
    events_tbl = Table(
        [[Paragraph("重要事件记载", styles["sec_head"])], [Paragraph(events_html, styles["cell"])]],
        colWidths=[CONTENT_WIDTH],
        rowHeights=row_heights,
    )
    events_tbl.setStyle(
        TableStyle(
            [
                ("ROUNDEDCORNERS", [6, 6, 6, 6]),
                ("BOX", (0, 0), (-1, -1), 0.6, COLOR_BORDER_OUTER),
                ("BACKGROUND", (0, 0), (0, 0), COLOR_HEADER_BG),
                ("BACKGROUND", (0, 1), (0, 1), colors.white),
                ("LINEBELOW", (0, 0), (0, 0), 0.5, COLOR_BORDER),
                ("VALIGN", (0, 1), (0, 1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )

    updated_str = _format_display_dt(d.get("updated_at"))
    sign_tbl = Table(
        [
            [
                Paragraph(
                    f"提交账号：{_esc(d.get('author_name', ''))} ({_esc(d.get('author_username', ''))}) · 更新于 {_esc(updated_str)}",
                    styles["small"],
                ),
                Paragraph(
                    f"值班人员：{_esc(d.get('duty_officer', ''))}&nbsp;&nbsp;&nbsp;&nbsp;复核签字：____________",
                    styles["sign_right"],
                ),
            ]
        ],
        colWidths=[96 * mm, 86 * mm],
    )
    sign_tbl.setStyle(
        TableStyle(
            [
                ("LINEABOVE", (0, 0), (-1, 0), 0.5, COLOR_BORDER),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ]
        )
    )
    return [Spacer(1, 3.5 * mm), events_tbl, Spacer(1, 4 * mm), sign_tbl]


def _build_single_sheet_story(
    d: dict[str, Any],
    photo_files: list[dict[str, Any]],
    styles: dict[str, ParagraphStyle],
) -> list[Any]:
    story = _build_header_and_meta(d, styles)
    res_box = _build_resolution_flowable(d, styles)
    if res_box is not None:
        story.append(res_box)
        story.append(Spacer(1, 3 * mm))

    story.append(_build_paper_table(d, styles))
    story.extend(
        _build_events_and_signoff(
            d,
            has_photos=bool(photo_files),
            has_resolution=res_box is not None,
            styles=styles,
        )
    )
    story.extend(_build_photos_flowables(photo_files, styles))
    return story


class _NumberedCanvas(pdf_canvas.Canvas):
    """Two-pass canvas drawing HIG footer rule + document tag & 'Page X / Y' on every A4 sheet."""

    footer_left_label = "机房巡检手账"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states: list[dict[str, Any]] = []

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        total = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self._draw_footer(total)
            super().showPage()
        super().save()

    def _draw_footer(self, page_count: int) -> None:
        self.saveState()
        self.setStrokeColor(COLOR_BORDER)
        self.setLineWidth(0.5)
        self.line(14 * mm, 11.5 * mm, A4[0] - 14 * mm, 11.5 * mm)
        self.setFont(FONT_NAME, 7.8)
        self.setFillColor(COLOR_MUTED)
        self.drawString(14 * mm, 7.5 * mm, self.footer_left_label)
        self.drawRightString(A4[0] - 14 * mm, 7.5 * mm, f"第 {self._pageNumber} 页 / 共 {page_count} 页")
        self.restoreState()


def generate_logs_pdf(
    entries: list[tuple[dict[str, Any], list[dict[str, Any]]]],
    title: str = "机房巡检手账",
) -> bytes:
    """Render one or multiple inspection logs into a Web Admin HIG styled A4 PDF byte buffer."""
    font_name = ensure_cjk_font()
    styles = _build_styles(font_name)
    buf = io.BytesIO()
    doc = BaseDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=14 * mm,
        rightMargin=14 * mm,
        topMargin=12 * mm,
        bottomMargin=15 * mm,
        title=title,
        author="JF Inspection Logbook",
    )
    frame = Frame(
        14 * mm,
        15 * mm,
        CONTENT_WIDTH,
        A4[1] - 27 * mm,
        leftPadding=0,
        rightPadding=0,
        topPadding=0,
        bottomPadding=0,
        id="main_frame",
    )
    doc.addPageTemplates([PageTemplate(id="a4", frames=[frame])])

    story: list[Any] = []
    for idx, (detail, photo_files) in enumerate(entries):
        if idx > 0:
            story.append(PageBreak())
        story.extend(_build_single_sheet_story(detail, photo_files, styles))

    left_label = (
        f"机房巡检手账 · 日志 #{entries[0][0].get('id', '-')}"
        if len(entries) == 1
        else f"机房巡检手账 · 批量台账（共 {len(entries)} 篇）"
    )

    class _BoundCanvas(_NumberedCanvas):
        footer_left_label = left_label

    doc.build(story, canvasmaker=_BoundCanvas)
    return buf.getvalue()
