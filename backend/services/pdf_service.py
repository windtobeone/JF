"""Pure-Python A4 PDF generator for clean Web Admin HIG styled 《机房巡检日志》 archives."""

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

# Web Admin HIG Palette (clean neutral surfaces + calm sky-blue accent)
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
    """Top HIG sky-blue accent rule aligned exactly with content margins."""

    def __init__(self, width: float = CONTENT_WIDTH, height: float = 2.4):
        super().__init__()
        self.width = width
        self.height = height

    def draw(self):
        self.canv.saveState()
        self.canv.setFillColor(COLOR_ACCENT)
        self.canv.roundRect(0, 0, self.width, self.height, self.height / 2, stroke=0, fill=1)
        self.canv.restoreState()


class _CheckOptionPair(Flowable):
    """Two vertically-aligned vector checkbox options (fixed left/right column offsets)."""

    COL2_OFFSET = 22 * mm
    BOX_SIZE = 8.6
    FONT_SIZE = 9.2

    def __init__(self, ok_text: str, bad_text: str, is_ok: bool):
        super().__init__()
        self.ok_text = ok_text
        self.bad_text = bad_text
        self.is_ok = is_ok
        self.width = 48 * mm
        self.height = 12.5

    def _draw_option(self, x: float, label: str, checked: bool, is_bad: bool) -> None:
        c = self.canv
        box = self.BOX_SIZE
        by = (self.height - box) / 2.0

        if checked and is_bad:
            border_col, fill_col, check_col, text_col = COLOR_BAD_TEXT, COLOR_BAD_BG, COLOR_BAD_TEXT, COLOR_BAD_TEXT
            stroke_w = 0.95
        elif checked:
            border_col, fill_col, check_col, text_col = COLOR_OK_TEXT, COLOR_OK_BG, COLOR_OK_TEXT, COLOR_TEXT
            stroke_w = 0.95
        else:
            border_col, fill_col, check_col, text_col = colors.HexColor("#B0B7C3"), None, None, colors.HexColor("#9CA3AF")
            stroke_w = 0.75

        c.saveState()
        c.setStrokeColor(border_col)
        c.setLineWidth(stroke_w)
        if fill_col is not None:
            c.setFillColor(fill_col)
            c.roundRect(x, by, box, box, 1.4, stroke=1, fill=1)
        else:
            c.roundRect(x, by, box, box, 1.4, stroke=1, fill=0)

        if checked and check_col is not None:
            c.setStrokeColor(check_col)
            c.setLineWidth(1.25)
            c.setLineCap(1)
            c.setLineJoin(1)
            p = c.beginPath()
            p.moveTo(x + box * 0.22, by + box * 0.48)
            p.lineTo(x + box * 0.43, by + box * 0.25)
            p.lineTo(x + box * 0.80, by + box * 0.74)
            c.drawPath(p, stroke=1, fill=0)

        c.setFont(FONT_NAME, self.FONT_SIZE)
        c.setFillColor(text_col)
        c.drawString(x + box + 4.2, by + 1.1, label)
        c.restoreState()

    def draw(self):
        self._draw_option(0, self.ok_text, checked=self.is_ok, is_bad=False)
        self._draw_option(self.COL2_OFFSET, self.bad_text, checked=not self.is_ok, is_bad=True)


def _build_styles(font_name: str) -> dict[str, ParagraphStyle]:
    def ps(name: str, size: float, leading: float, align: int = TA_LEFT, color: colors.Color = COLOR_TEXT, **kw):
        return ParagraphStyle(name, fontName=font_name, fontSize=size, leading=leading, alignment=align, textColor=color, **kw)

    return {
        "title": ps("TitleHIG", 18.5, 24, TA_CENTER, COLOR_TEXT),
        "meta_label": ps("MetaLabelHIG", 7.8, 10.5, TA_LEFT, COLOR_MUTED),
        "meta_val": ps("MetaValHIG", 9.3, 13, TA_LEFT, COLOR_TEXT, wordWrap="CJK"),
        "th": ps("ThHIG", 9, 12, TA_LEFT, COLOR_SECONDARY),
        "th_center": ps("ThCenterHIG", 9, 12, TA_CENTER, COLOR_SECONDARY),
        "group": ps("GroupHIG", 9, 12.5, TA_CENTER, COLOR_TEXT),
        "cell": ps("CellHIG", 9.2, 13, TA_LEFT, COLOR_TEXT, wordWrap="CJK"),
        "small": ps("SmallHIG", 8.3, 12, TA_LEFT, COLOR_SECONDARY, wordWrap="CJK"),
        "sign_right": ps("SignRightHIG", 9.2, 13, TA_RIGHT, COLOR_TEXT),
        "sec_head": ps("SecHeadHIG", 9.5, 13, TA_LEFT, COLOR_TEXT, keepWithNext=True),
    }


def _build_header_and_meta(d: dict[str, Any], styles: dict[str, ParagraphStyle]) -> list[Any]:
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
                ("TOPPADDING", (0, 0), (-1, -1), 5.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5.5),
            ]
        )
    )

    return [
        _AccentBar(),
        Spacer(1, 4 * mm),
        Paragraph("机 房 巡 检 日 志", styles["title"]),
        Spacer(1, 4 * mm),
        meta_tbl,
        Spacer(1, 3.8 * mm),
    ]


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
        is_ok = val == ok_val
        if not is_ok:
            bad_rows.append(len(rows))
        rows.append(
            [
                Paragraph(group_label, g) if group_label else "",
                Paragraph(_esc(item_label), c),
                _CheckOptionPair(ok_t, bad_t, is_ok=is_ok),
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
        ("TOPPADDING", (0, 0), (-1, -1), 5.0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5.0),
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
        body_min_h = 20 * mm if has_resolution else 32 * mm

    events_tbl = Table(
        [[Paragraph("重要事件记载", styles["sec_head"])], [Paragraph(events_html, styles["cell"])]],
        colWidths=[CONTENT_WIDTH],
        rowHeights=[None, body_min_h],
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
                ("TOPPADDING", (0, 0), (-1, -1), 5.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )

    sign_tbl = Table(
        [
            [
                Paragraph(
                    f"值班人员：{_esc(d.get('duty_officer', ''))}&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;复核签字：______________",
                    styles["sign_right"],
                )
            ]
        ],
        colWidths=[CONTENT_WIDTH],
    )
    sign_tbl.setStyle(
        TableStyle(
            [
                ("LINEABOVE", (0, 0), (-1, 0), 0.5, COLOR_BORDER),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 7),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ]
        )
    )
    return [Spacer(1, 4 * mm), events_tbl, Spacer(1, 5 * mm), sign_tbl]


def _build_single_sheet_story(
    d: dict[str, Any],
    photo_files: list[dict[str, Any]],
    styles: dict[str, ParagraphStyle],
) -> list[Any]:
    story = _build_header_and_meta(d, styles)
    res_box = _build_resolution_flowable(d, styles)
    if res_box is not None:
        story.append(res_box)
        story.append(Spacer(1, 3.2 * mm))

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


def generate_logs_pdf(
    entries: list[tuple[dict[str, Any], list[dict[str, Any]]]],
    title: str = "机房巡检手账",
) -> bytes:
    """Render one or multiple inspection logs into a clean A4 PDF byte buffer."""
    font_name = ensure_cjk_font()
    styles = _build_styles(font_name)
    buf = io.BytesIO()
    doc = BaseDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=14 * mm,
        rightMargin=14 * mm,
        topMargin=13 * mm,
        bottomMargin=13 * mm,
        title=title,
        author="JF Inspection Logbook",
    )
    frame = Frame(
        14 * mm,
        13 * mm,
        CONTENT_WIDTH,
        A4[1] - 26 * mm,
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

    doc.build(story)
    return buf.getvalue()
