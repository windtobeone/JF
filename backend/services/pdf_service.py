"""Pure-Python A4 PDF generator for paper-faithful 《机房日志》 single and batch exports."""

from __future__ import annotations

import io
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
    Image as RLImage,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from backend import config

FONT_NAME = "WQYMicroHei"
_FONT_LOCK = Lock()
_FONT_REGISTERED = False

COLOR_TEXT = colors.HexColor("#1D1D1F")
COLOR_SECONDARY = colors.HexColor("#52525B")
COLOR_MUTED = colors.HexColor("#86868B")
COLOR_BORDER = colors.HexColor("#CBD5E1")
COLOR_HEADER_BG = colors.HexColor("#F1F5F9")
COLOR_SUBTLE_BG = colors.HexColor("#F8FAFC")
COLOR_BAD_BG = colors.HexColor("#FEF2F2")
COLOR_BAD_TEXT = colors.HexColor("#B42318")
COLOR_OK_BG = colors.HexColor("#ECFDF3")
COLOR_OK_TEXT = colors.HexColor("#16803C")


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
    return xml_escape(str(val if val is not None else ""))


def _format_date_zh(date_str: str) -> str:
    parts = (date_str or "").split("-")
    if len(parts) == 3:
        return f"{parts[0]} 年 {parts[1]} 月 {parts[2]} 日"
    return date_str or ""


def _build_styles(font_name: str) -> dict[str, ParagraphStyle]:
    return {
        "title": ParagraphStyle(
            "TitleCN",
            fontName=font_name,
            fontSize=16,
            leading=22,
            alignment=TA_CENTER,
            textColor=COLOR_TEXT,
        ),
        "meta": ParagraphStyle(
            "MetaCN",
            fontName=font_name,
            fontSize=8.5,
            leading=13,
            alignment=TA_CENTER,
            textColor=COLOR_SECONDARY,
        ),
        "th": ParagraphStyle(
            "ThCN",
            fontName=font_name,
            fontSize=8.5,
            leading=11.5,
            alignment=TA_CENTER,
            textColor=COLOR_TEXT,
        ),
        "group": ParagraphStyle(
            "GroupCN",
            fontName=font_name,
            fontSize=8.5,
            leading=12,
            alignment=TA_CENTER,
            textColor=COLOR_TEXT,
        ),
        "cell": ParagraphStyle(
            "CellCN",
            fontName=font_name,
            fontSize=8.5,
            leading=12,
            alignment=TA_LEFT,
            textColor=COLOR_TEXT,
            wordWrap="CJK",
        ),
        "small": ParagraphStyle(
            "SmallCN",
            fontName=font_name,
            fontSize=8,
            leading=11.5,
            alignment=TA_LEFT,
            textColor=COLOR_SECONDARY,
            wordWrap="CJK",
        ),
        "sign_right": ParagraphStyle(
            "SignRightCN",
            fontName=font_name,
            fontSize=9,
            leading=13,
            alignment=TA_RIGHT,
            textColor=COLOR_TEXT,
        ),
        "sec_head": ParagraphStyle(
            "SecHeadCN",
            fontName=font_name,
            fontSize=9.5,
            leading=13,
            alignment=TA_LEFT,
            textColor=COLOR_TEXT,
            keepWithNext=True,
        ),
    }


def _check_markup(val: str, ok_val: str, ok_text: str, bad_text: str) -> tuple[str, bool]:
    is_ok = val == ok_val
    if is_ok:
        html = f'<font color="#1D1D1F">■ {_esc(ok_text)}</font>&nbsp;&nbsp;&nbsp;<font color="#86868B">□ {_esc(bad_text)}</font>'
    else:
        html = f'<font color="#86868B">□ {_esc(ok_text)}</font>&nbsp;&nbsp;&nbsp;<font color="#B42318">■ {_esc(bad_text)}</font>'
    return html, not is_ok


def _build_resolution_flowable(d: dict[str, Any], styles: dict[str, ParagraphStyle]) -> Table | None:
    if int(d.get("abnormal_count") or 0) <= 0:
        return None
    is_resolved = d.get("resolution_status") == "resolved"
    items_str = "、".join(d.get("abnormal_items") or [])
    if is_resolved:
        head = f"异常已闭环 · 处理人：{_esc(d.get('resolved_by_name') or '值班员')} · {_esc((d.get('resolved_at') or '').replace('T', ' '))}"
        note = f"<br/>处理说明：{_esc(d.get('resolution_note'))}" if d.get("resolution_note") else ""
        bg, fg = COLOR_OK_BG, "#16803C"
    else:
        head = f"异常待闭环 · 共 {d['abnormal_count']} 项异常（{_esc(items_str)}）"
        note = f"<br/>处理说明：{_esc(d.get('resolution_note'))}" if d.get("resolution_note") else ""
        bg, fg = COLOR_BAD_BG, "#B42318"
    p = Paragraph(f'<font color="{fg}">{head}</font>{note}', styles["small"])
    tbl = Table([[p]], colWidths=[182 * mm])
    tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), bg),
                ("BOX", (0, 0), (-1, -1), 0.6, COLOR_OK_TEXT if is_resolved else COLOR_BAD_TEXT),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    return tbl


def _build_paper_table(d: dict[str, Any], styles: dict[str, ParagraphStyle]) -> Table:
    c = styles["cell"]
    g = styles["group"]
    th = styles["th"]

    rows: list[list[Any]] = [
        [Paragraph("检查项目", th), Paragraph("情况收集", th), "", Paragraph("备注", th)]
    ]
    bad_rows: list[int] = []

    def add_check_row(group_label: str, item_label: str, val: str, ok_val: str, ok_t: str, bad_t: str, note: str):
        markup, is_bad = _check_markup(val, ok_val, ok_t, bad_t)
        row_idx = len(rows)
        if is_bad:
            bad_rows.append(row_idx)
        rows.append(
            [
                Paragraph(group_label, g) if group_label else "",
                Paragraph(_esc(item_label), c),
                Paragraph(markup, c),
                Paragraph(_esc(note or ""), c),
            ]
        )

    # Group 1: 机房环境 (rows 1..4)
    rows.append(
        [
            Paragraph("机房环境", g),
            Paragraph("机房环境状态", c),
            Paragraph(
                f"温度：{_esc(d.get('env_temp') or '-')}&nbsp;&nbsp;&nbsp;湿度：{_esc(d.get('env_humidity') or '-')}",
                c,
            ),
            Paragraph(_esc(d.get("env_state_note") or ""), c),
        ]
    )
    add_check_row("", "机房清洁情况", d.get("env_clean", "clean"), "clean", "干净", "不干净", d.get("env_clean_note", ""))
    add_check_row("", "重要报警信息", d.get("env_alarm", "none"), "none", "无", "有", d.get("env_alarm_note", ""))
    rows.append(
        [
            "",
            Paragraph(
                f"供电电压：{_esc(d.get('power_voltage') or '-')}&nbsp;&nbsp;&nbsp;"
                f"供电电流：{_esc(d.get('power_current') or '-')}&nbsp;&nbsp;&nbsp;"
                f"电表值：{_esc(d.get('power_meter') or '-')}",
                c,
            ),
            "",
            Paragraph(_esc(d.get("power_note") or ""), c),
        ]
    )

    # Group 2: 保障设备运行情况 (rows 5..9)
    add_check_row("保障设备<br/>运行情况", "空调运行状态", d.get("ac_status", "normal"), "normal", "正常", "不正常", d.get("ac_note", ""))
    add_check_row("", "UPS 运行", d.get("ups_status", "normal"), "normal", "正常", "不正常", d.get("ups_note", ""))
    add_check_row("", "消防系统运行情况", d.get("fire_status", "normal"), "normal", "正常", "不正常", d.get("fire_note", ""))
    add_check_row("", "配电箱状态", d.get("pdu_status", "normal"), "normal", "正常", "不正常", d.get("pdu_note", ""))
    add_check_row("", "监控系统运行情况", d.get("monitor_status", "normal"), "normal", "正常", "不正常", d.get("monitor_note", ""))

    # Group 3: 服务器运行情况 (rows 10..12)
    add_check_row("服务器<br/>运行情况", "设备运行状态", d.get("server_status", "normal"), "normal", "正常", "不正常", d.get("server_status_note", ""))
    add_check_row("", "设备清洁", d.get("server_clean", "clean"), "clean", "干净", "不干净", d.get("server_clean_note", ""))
    add_check_row("", "设备告警信息", d.get("server_alarm", "none"), "none", "无", "有", d.get("server_alarm_note", ""))

    # Group 4: 存储设备运行情况 (rows 13..15)
    add_check_row("存储设备<br/>运行情况", "设备运行状态", d.get("storage_status", "normal"), "normal", "正常", "不正常", d.get("storage_status_note", ""))
    add_check_row("", "设备清洁", d.get("storage_clean", "clean"), "clean", "干净", "不干净", d.get("storage_clean_note", ""))
    add_check_row("", "设备告警信息", d.get("storage_alarm", "none"), "none", "无", "有", d.get("storage_alarm_note", ""))

    # Group 5: 网络与安全系统运行情况 (rows 16..18)
    add_check_row("网络与安全系统<br/>运行情况", "设备运行状态", d.get("network_status", "normal"), "normal", "正常", "不正常", d.get("network_status_note", ""))
    add_check_row("", "设备清洁", d.get("network_clean", "clean"), "clean", "干净", "不干净", d.get("network_clean_note", ""))
    add_check_row("", "设备告警信息", d.get("network_alarm", "none"), "none", "无", "有", d.get("network_alarm_note", ""))

    style_cmds: list[Any] = [
        ("GRID", (0, 0), (-1, -1), 0.5, COLOR_BORDER),
        ("BOX", (0, 0), (-1, -1), 0.8, COLOR_TEXT),
        ("BACKGROUND", (0, 0), (-1, 0), COLOR_HEADER_BG),
        ("BACKGROUND", (0, 1), (0, -1), COLOR_SUBTLE_BG),
        ("SPAN", (1, 0), (2, 0)),
        ("SPAN", (0, 1), (0, 4)),
        ("SPAN", (1, 4), (2, 4)),
        ("SPAN", (0, 5), (0, 9)),
        ("SPAN", (0, 10), (0, 12)),
        ("SPAN", (0, 13), (0, 15)),
        ("SPAN", (0, 16), (0, 18)),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]
    for r_idx in bad_rows:
        style_cmds.append(("BACKGROUND", (1, r_idx), (3, r_idx), COLOR_BAD_BG))

    table = Table(rows, colWidths=[30 * mm, 34 * mm, 56 * mm, 62 * mm], repeatRows=1)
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


def _build_photos_flowables(
    photos: list[dict[str, Any]],
    styles: dict[str, ParagraphStyle],
) -> list[Any]:
    if not photos:
        return []
    cells: list[Any] = []
    for p in photos:
        img_path = p.get("abs_path")
        rl_img = _prepare_photo_image(img_path, 84 * mm, 56 * mm) if isinstance(img_path, Path) else None
        if rl_img is None:
            continue
        caption = _esc(p.get("caption") or p.get("original_name") or "现场照片")
        cap_p = Paragraph(caption, styles["small"])
        card = Table([[rl_img], [cap_p]], colWidths=[88 * mm])
        card.setStyle(
            TableStyle(
                [
                    ("BOX", (0, 0), (-1, -1), 0.5, COLOR_BORDER),
                    ("BACKGROUND", (0, 0), (-1, -1), COLOR_SUBTLE_BG),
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
        Spacer(1, 4 * mm),
        Paragraph(f"巡检现场照片（共 {len(cells)} 张）", styles["sec_head"]),
        Spacer(1, 2 * mm),
        grid,
    ]


def _build_single_sheet_story(
    d: dict[str, Any],
    photo_files: list[dict[str, Any]],
    styles: dict[str, ParagraphStyle],
) -> list[Any]:
    story: list[Any] = []
    room_loc = f"（{d['room_location']}）" if d.get("room_location") else ""
    meta_html = (
        f"机房：{_esc(d.get('room_name', ''))}{_esc(room_loc)}&nbsp;&nbsp;|&nbsp;&nbsp;"
        f"日期：{_esc(_format_date_zh(d.get('inspection_date', '')))} "
        f"（{_esc(d.get('inspection_time', ''))} · {_esc(d.get('shift_label', ''))}）<br/>"
        f"星期：{_esc(d.get('weekday', ''))}&nbsp;&nbsp;&nbsp;&nbsp;"
        f"天气：{_esc(d.get('weather') or '未填')}&nbsp;&nbsp;&nbsp;&nbsp;"
        f"室外温度：{_esc(d.get('outdoor_temp') or '未填')}"
    )
    story.append(Paragraph("机 房 日 志", styles["title"]))
    story.append(Spacer(1, 1.5 * mm))
    story.append(Paragraph(meta_html, styles["meta"]))
    story.append(Spacer(1, 3 * mm))

    res_box = _build_resolution_flowable(d, styles)
    if res_box is not None:
        story.append(res_box)
        story.append(Spacer(1, 3 * mm))

    story.append(_build_paper_table(d, styles))
    story.append(Spacer(1, 3 * mm))

    events_text = _esc(d.get("important_events") or "无重要异常事件。").replace("\n", "<br/>")
    events_tbl = Table(
        [[Paragraph("重要事件记载", styles["sec_head"])], [Paragraph(events_text, styles["cell"])]],
        colWidths=[182 * mm],
    )
    events_tbl.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.6, COLOR_BORDER),
                ("BACKGROUND", (0, 0), (0, 0), COLOR_HEADER_BG),
                ("BACKGROUND", (0, 1), (0, 1), COLOR_SUBTLE_BG),
                ("LINEBELOW", (0, 0), (0, 0), 0.4, COLOR_BORDER),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(events_tbl)
    story.append(Spacer(1, 3 * mm))

    updated_str = (d.get("updated_at") or "").replace("T", " ")
    sign_tbl = Table(
        [
            [
                Paragraph(
                    f"提交账号：{_esc(d.get('author_name', ''))} ({_esc(d.get('author_username', ''))}) · 更新于 {_esc(updated_str)}",
                    styles["small"],
                ),
                Paragraph(f"值班人员：{_esc(d.get('duty_officer', ''))}", styles["sign_right"]),
            ]
        ],
        colWidths=[122 * mm, 60 * mm],
    )
    sign_tbl.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 2),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ]
        )
    )
    story.append(sign_tbl)
    story.extend(_build_photos_flowables(photo_files, styles))
    return story


class _NumberedCanvas(pdf_canvas.Canvas):
    """Two-pass canvas drawing subtle 'Page X / Y' footer on every A4 sheet."""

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
        self.setFont(FONT_NAME, 7.5)
        self.setFillColor(COLOR_MUTED)
        self.drawRightString(A4[0] - 14 * mm, 8 * mm, f"机房巡检手账 · 第 {self._pageNumber} 页 / 共 {page_count} 页")
        self.restoreState()


def generate_logs_pdf(
    entries: list[tuple[dict[str, Any], list[dict[str, Any]]]],
    title: str = "机房巡检手账",
) -> bytes:
    """Render one or multiple inspection logs into a standards-compliant A4 PDF byte buffer."""
    font_name = ensure_cjk_font()
    styles = _build_styles(font_name)
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=14 * mm,
        rightMargin=14 * mm,
        topMargin=13 * mm,
        bottomMargin=14 * mm,
        title=title,
        author="JF Inspection Logbook",
    )

    story: list[Any] = []
    for idx, (detail, photo_files) in enumerate(entries):
        if idx > 0:
            story.append(PageBreak())
        story.extend(_build_single_sheet_story(detail, photo_files, styles))

    doc.build(story, canvasmaker=_NumberedCanvas)
    return buf.getvalue()
