"""Pure-Python A4 PDF generator matching the official paper 《机房日志》 template 1:1."""

from __future__ import annotations

import io
import math
import re
from pathlib import Path
from threading import Lock
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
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

FONT_NAME = "NotoSansSC"
_FONT_LOCK = Lock()
_FONT_REGISTERED = False

COLOR_INK = colors.HexColor("#000000")
COLOR_OUTER = COLOR_INK
COLOR_GRID = COLOR_INK
COLOR_MUTED = colors.HexColor("#4B5563")
COLOR_UNCHECKED_BOX = COLOR_INK
COLOR_BAD_BG = colors.HexColor("#FEF2F2")
COLOR_BAD_TEXT = colors.HexColor("#D92D20")
COLOR_PHOTO_BG = colors.HexColor("#F8FAFC")
COLOR_PHOTO_BORDER = colors.HexColor("#9CA3AF")

MARGIN_X = 14 * mm
MARGIN_TOP = 10.4 * mm
MARGIN_BOTTOM = 12 * mm
CONTENT_WIDTH = A4[0] - 2 * MARGIN_X  # 182 mm


def ensure_cjk_font() -> str:
    """Register bundled Noto Sans SC Regular once for thread-safe UTF-8 Chinese subsetting."""
    global _FONT_REGISTERED
    if _FONT_REGISTERED:
        return FONT_NAME
    with _FONT_LOCK:
        if _FONT_REGISTERED:
            return FONT_NAME
        font_path = config.PDF_FONT_PATH
        if not font_path.exists():
            raise FileNotFoundError(f"Bundled CJK font not found: {font_path}")
        pdfmetrics.registerFont(TTFont(FONT_NAME, str(font_path)))
        _FONT_REGISTERED = True
    return FONT_NAME


def _clean_text(val: Any) -> str:
    return str(val if val is not None else "")


def _esc(val: Any) -> str:
    return xml_escape(_clean_text(val))


def _format_date_zh(date_str: str) -> str:
    parts = (date_str or "").split("-")
    if len(parts) == 3:
        return f"{parts[0]} 年 {parts[1]} 月 {parts[2]} 日"
    return date_str or ""


def _format_display_dt(iso_str: str | None) -> str:
    raw = (iso_str or "").strip()
    if not raw:
        return ""
    m = re.match(r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})", raw)
    return f"{m.group(1)} {m.group(2)}" if m else raw.replace("T", " ")[:16]


class _CheckOptionPair(Flowable):
    """Two ruler-aligned vector checkbox options (Option B: normal left, abnormal right)."""

    COL2_OFFSET = 22 * mm
    BOX_SIZE = 7.6
    FONT_SIZE = 9.2

    def __init__(self, ok_text: str, bad_text: str, is_ok: bool):
        super().__init__()
        self.ok_text = ok_text
        self.bad_text = bad_text
        self.is_ok = is_ok
        self.width = 46 * mm
        self.height = 12.4

    def _draw_option(self, x: float, label: str, checked: bool, is_bad: bool) -> None:
        c = self.canv
        box = self.BOX_SIZE
        by = (self.height - box) / 2.0

        if checked and is_bad:
            border_col, check_col, text_col = COLOR_BAD_TEXT, COLOR_BAD_TEXT, COLOR_BAD_TEXT
            stroke_w = 0.8
        elif checked:
            border_col, check_col, text_col = COLOR_INK, COLOR_INK, COLOR_INK
            stroke_w = 0.75
        else:
            border_col, check_col, text_col = COLOR_UNCHECKED_BOX, None, COLOR_INK
            stroke_w = 0.7

        c.saveState()
        c.setStrokeColor(border_col)
        c.setLineWidth(stroke_w)
        c.roundRect(x, by, box, box, 1.0, stroke=1, fill=0)

        if checked and check_col is not None:
            c.setStrokeColor(check_col)
            c.setLineWidth(1.1)
            c.setLineCap(1)
            c.setLineJoin(1)
            p = c.beginPath()
            p.moveTo(x + box * 0.21, by + box * 0.48)
            p.lineTo(x + box * 0.43, by + box * 0.24)
            p.lineTo(x + box * 0.81, by + box * 0.76)
            c.drawPath(p, stroke=1, fill=0)

        c.setFont(FONT_NAME, self.FONT_SIZE)
        c.setFillColor(text_col)
        c.drawString(x + box + 3.6, by + 0.9, label)
        c.restoreState()

    def draw(self):
        self._draw_option(0, self.ok_text, checked=self.is_ok, is_bad=False)
        self._draw_option(self.COL2_OFFSET, self.bad_text, checked=not self.is_ok, is_bad=True)


class _SpacedTitle(Flowable):
    """Dead-centered wide-tracked Chinese document title matching browser print geometry."""

    def __init__(self, text: str, font_size: float = 21.0, char_gap: float = 11.0, width: float = CONTENT_WIDTH):
        super().__init__()
        self.chars = list(text)
        self.font_size = font_size
        self.char_gap = char_gap
        self.width = width
        self.height = 27.0

    def draw(self):
        c = self.canv
        c.saveState()
        c.setFont(FONT_NAME, self.font_size)
        c.setFillColor(COLOR_INK)
        widths = [pdfmetrics.stringWidth(ch, FONT_NAME, self.font_size) for ch in self.chars]
        total_w = sum(widths) + self.char_gap * max(0, len(self.chars) - 1)
        x = max(0.0, (self.width - total_w) / 2.0)
        for ch, w in zip(self.chars, widths):
            c.drawString(x, 1.5, ch)
            x += w + self.char_gap
        c.restoreState()


class _CenteredMetaRow(Flowable):
    """Single centered horizontal metadata bar with uniform inter-item spacing."""

    FONT_SIZE = 9.3
    DEFAULT_GAP = 9.2 * mm
    MIN_GAP = 3.5 * mm

    def __init__(self, items: list[str], width: float = CONTENT_WIDTH):
        super().__init__()
        self.items = [_clean_text(s) for s in items]
        self.width = width
        self.height = 13.5

    def draw(self):
        c = self.canv
        c.saveState()
        c.setFont(FONT_NAME, self.FONT_SIZE)
        c.setFillColor(COLOR_INK)
        widths = [pdfmetrics.stringWidth(text, FONT_NAME, self.FONT_SIZE) for text in self.items]
        n = len(self.items)
        text_total = sum(widths)
        if n > 1:
            gap = min(self.DEFAULT_GAP, max(self.MIN_GAP, (self.width - text_total) / (n - 1)))
        else:
            gap = 0.0
        group_w = text_total + gap * max(0, n - 1)
        x = max(0.0, (self.width - group_w) / 2.0)
        for text, w in zip(self.items, widths):
            c.drawString(x, 2.5, text)
            x += w + gap
        c.restoreState()


class _SignLine(Flowable):
    """Right-aligned paper sign-off line: '值班人员：___系统管理员___'."""

    def __init__(self, officer: str, width: float = CONTENT_WIDTH):
        super().__init__()
        self.officer = _clean_text(officer)
        self.width = width
        self.height = 16

    def draw(self):
        c = self.canv
        c.saveState()
        c.setFont(FONT_NAME, 10)
        c.setFillColor(COLOR_INK)
        label = "值班人员："
        line_w = 36 * mm
        label_w = pdfmetrics.stringWidth(label, FONT_NAME, 10)
        x_end = self.width
        x_line_start = x_end - line_w
        x_label = x_line_start - label_w
        c.drawString(x_label, 4, label)
        c.setStrokeColor(COLOR_OUTER)
        c.setLineWidth(0.7)
        c.line(x_line_start, 2, x_end, 2)
        if self.officer:
            c.drawCentredString(x_line_start + line_w / 2, 4.5, self.officer)
        c.restoreState()


def _build_styles(font_name: str) -> dict[str, ParagraphStyle]:
    def ps(name: str, size: float, leading: float, align: int = TA_LEFT, color: colors.Color = COLOR_INK, **kw):
        return ParagraphStyle(name, fontName=font_name, fontSize=size, leading=leading, alignment=align, textColor=color, **kw)

    return {
        "th": ps("PaperTh", 9.5, 13.4, TA_CENTER, COLOR_INK),
        "group": ps("PaperGroup", 9.2, 13.2, TA_CENTER, COLOR_INK),
        "sub": ps("PaperSub", 9.2, 13.0, TA_CENTER, COLOR_INK, wordWrap="CJK"),
        "cell": ps("PaperCell", 9.2, 13.0, TA_LEFT, COLOR_INK, wordWrap="CJK"),
        "events": ps("PaperEvents", 9.3, 14.2, TA_LEFT, COLOR_INK, wordWrap="CJK"),
        "small": ps("PaperSmall", 8.2, 11.8, TA_LEFT, COLOR_MUTED, wordWrap="CJK"),
        "sec_head": ps("PaperSecHead", 9.5, 13.4, TA_LEFT, COLOR_INK, keepWithNext=True),
    }


def _build_header_and_meta(d: dict[str, Any], _styles: dict[str, ParagraphStyle]) -> list[Any]:
    meta_items = [
        f"机房：{d.get('room_name') or ''}",
        _format_date_zh(d.get("inspection_date", "")),
        d.get("weekday") or "",
        f"天气：{d.get('weather') or ''}",
        f"温度：{d.get('outdoor_temp') or ''}",
    ]
    return [
        _SpacedTitle("机房日志", font_size=21.0, char_gap=11.0),
        Spacer(1, 3.2 * mm),
        _CenteredMetaRow(meta_items),
        Spacer(1, 3.5 * mm),
    ]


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


def _build_events_cell_html(d: dict[str, Any]) -> str:
    parts = ["重要事件记载："]
    events_raw = (d.get("important_events") or "").strip()
    if events_raw:
        parts.append("<br/>" + _esc(events_raw).replace("\n", "<br/>"))
    if int(d.get("abnormal_count") or 0) > 0:
        if d.get("resolution_status") == "resolved":
            who = _esc(d.get("resolved_by_name") or "值班员")
            when = _esc(_format_display_dt(d.get("resolved_at")))
            note = f" — {_esc(d.get('resolution_note'))}" if d.get("resolution_note") else ""
            parts.append(f"<br/><br/>【异常已闭环】处理人：{who}（{when}）{note}")
        elif d.get("resolution_note"):
            parts.append(f"<br/><br/>【异常跟进】{_esc(d.get('resolution_note'))}")
    return "".join(parts)


def _estimate_extra_note_lines(notes: list[str], note_col_usable_w: float) -> int:
    extra = 0
    for note in notes:
        txt = _clean_text(note).strip()
        if not txt:
            continue
        for para in txt.splitlines():
            w = pdfmetrics.stringWidth(para, FONT_NAME, 9.2)
            lines = max(1, math.ceil(w / max(10.0, note_col_usable_w)))
            extra += lines - 1
        extra += max(0, len(txt.splitlines()) - 1)
    return extra


def _build_master_paper_table(d: dict[str, Any], has_photos: bool, styles: dict[str, ParagraphStyle]) -> Table:
    c, sub, g, th = styles["cell"], styles["sub"], styles["group"], styles["th"]
    rows: list[list[Any]] = [[Paragraph("检查项目", th), Paragraph("情况收集", th), "", Paragraph("备注", th)]]
    bad_rows: list[int] = []
    all_notes: list[str] = [d.get("env_state_note") or "", d.get("power_note") or ""]
    span_cmds: list[Any] = [("SPAN", (1, 0), (2, 0)), ("SPAN", (0, 1), (0, 4)), ("SPAN", (1, 4), (2, 4))]

    def append_check(group_label: str, spec: tuple[str, str, str, str, str, str]):
        item_label, val, ok_val, ok_t, bad_t, note = spec
        is_ok = val == ok_val
        if not is_ok:
            bad_rows.append(len(rows))
        all_notes.append(note or "")
        rows.append(
            [
                Paragraph(group_label, g) if group_label else "",
                Paragraph(_esc(item_label), sub),
                _CheckOptionPair(ok_t, bad_t, is_ok=is_ok),
                Paragraph(_esc(note or ""), c),
            ]
        )

    # Group 1: 机房环境 (rows 1..4); 湿度 starts at exact 22mm to align with col-2 checkboxes
    env_sub_tbl = Table(
        [[Paragraph(f"温度：{_esc(d.get('env_temp') or '')}", c), Paragraph(f"湿度：{_esc(d.get('env_humidity') or '')}", c)]],
        colWidths=[22 * mm, 24.5 * mm],
    )
    env_sub_tbl.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]
        )
    )
    rows.append([Paragraph("机房环境", g), Paragraph("机房环境状态", sub), env_sub_tbl, Paragraph(_esc(d.get("env_state_note") or ""), c)])
    append_check("", ("机房清洁情况", d.get("env_clean", "clean"), "clean", "干净", "不干净", d.get("env_clean_note", "")))
    append_check("", ("重要报警信息", d.get("env_alarm", "none"), "none", "无", "有", d.get("env_alarm_note", "")))
    power_sub_tbl = Table(
        [
            [
                Paragraph(f"供电电压：{_esc(d.get('power_voltage') or '')}", c),
                Paragraph(f"供电电流：{_esc(d.get('power_current') or '')}", c),
                Paragraph(f"电表值：{_esc(d.get('power_meter') or '')}", c),
            ]
        ],
        colWidths=[28 * mm, 28 * mm, 29 * mm],
    )
    power_sub_tbl.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]
        )
    )
    rows.append(["", power_sub_tbl, "", Paragraph(_esc(d.get("power_note") or ""), c)])

    # Groups 2..5 (rows 5..18)
    for grp_title, specs in _paper_check_groups(d):
        start_idx = len(rows)
        for i, spec in enumerate(specs):
            append_check(grp_title if i == 0 else "", spec)
        span_cmds.append(("SPAN", (0, start_idx), (0, len(rows) - 1)))

    # Row 19: Embedded 重要事件记载 spanning all 4 columns inside the same master frame
    events_row_idx = len(rows)
    rows.append([Paragraph(_build_events_cell_html(d), styles["events"]), "", "", ""])
    span_cmds.append(("SPAN", (0, events_row_idx), (3, events_row_idx)))

    # Dynamically compensate wrapped remark lines so single-page A4 fills symmetrically without spilling
    extra_lines = _estimate_extra_note_lines(all_notes, 58 * mm - 12)
    base_events_mm = 26 if has_photos else max(48, 74 - extra_lines * 4.7)
    row_heights: list[float | None] = [None] * len(rows)
    row_heights[events_row_idx] = base_events_mm * mm

    style_cmds: list[Any] = [
        ("INNERGRID", (0, 0), (-1, -1), 0.7, COLOR_GRID),
        ("BOX", (0, 0), (-1, -1), 0.85, COLOR_OUTER),
        *span_cmds,
        ("VALIGN", (0, 0), (-1, events_row_idx - 1), "MIDDLE"),
        ("VALIGN", (0, events_row_idx), (-1, events_row_idx), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, 0), 6.0),
        ("BOTTOMPADDING", (0, 0), (-1, 0), 6.0),
        ("TOPPADDING", (0, 1), (-1, events_row_idx - 1), 5.4),
        ("BOTTOMPADDING", (0, 1), (-1, events_row_idx - 1), 5.4),
        ("TOPPADDING", (0, events_row_idx), (-1, events_row_idx), 7),
        ("BOTTOMPADDING", (0, events_row_idx), (-1, events_row_idx), 7),
    ]
    for r_idx in bad_rows:
        style_cmds.append(("BACKGROUND", (1, r_idx), (3, r_idx), COLOR_BAD_BG))

    table = Table(rows, colWidths=[34.5 * mm, 38.5 * mm, 51 * mm, 58 * mm], rowHeights=row_heights, repeatRows=1)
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
                    ("BOX", (0, 0), (-1, -1), 0.45, COLOR_PHOTO_BORDER),
                    ("BACKGROUND", (0, 0), (-1, -1), COLOR_PHOTO_BG),
                    ("ALIGN", (0, 0), (0, 0), "CENTER"),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                    ("LEFTPADDING", (0, 0), (-1, -1), 4),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 4),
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


def _build_single_sheet_story(
    d: dict[str, Any],
    photo_files: list[dict[str, Any]],
    styles: dict[str, ParagraphStyle],
) -> list[Any]:
    story = _build_header_and_meta(d, styles)
    story.append(_build_master_paper_table(d, has_photos=bool(photo_files), styles=styles))
    story.append(Spacer(1, 5.8 * mm))
    story.append(_SignLine(d.get("duty_officer") or ""))
    story.extend(_build_photos_flowables(photo_files, styles))
    return story


def generate_logs_pdf(
    entries: list[tuple[dict[str, Any], list[dict[str, Any]]]],
    title: str = "机房日志",
) -> bytes:
    """Render one or multiple inspection logs into standard A4 《机房日志》 PDF bytes."""
    font_name = ensure_cjk_font()
    styles = _build_styles(font_name)
    buf = io.BytesIO()
    doc = BaseDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=MARGIN_X,
        rightMargin=MARGIN_X,
        topMargin=MARGIN_TOP,
        bottomMargin=MARGIN_BOTTOM,
        title=title,
        author="JF Inspection Logbook",
    )
    frame = Frame(
        MARGIN_X,
        MARGIN_BOTTOM,
        CONTENT_WIDTH,
        A4[1] - MARGIN_TOP - MARGIN_BOTTOM,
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
