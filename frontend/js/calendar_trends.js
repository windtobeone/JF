/**
 * Monthly check-in calendar (distinguishing uninspected today vs past missed days)
 * and pure SVG temperature/humidity/power trend charts.
 */

import { apiFetch } from "./api.js";
import {
  $,
  CAL_WEEKDAYS,
  computeWeekdayZh,
  currentMonthStr,
  escapeHtml,
  getRoomById,
  navigateTo,
  reqSeq,
  state,
  todayDateStr,
} from "./state.js";
import { showToast } from "./ui.js";

let calendarFilterCallback = null;

export function registerCalendarFilterCallback(fn) {
  calendarFilterCallback = fn;
}

export async function loadCalendar() {
  const seq = ++reqSeq.calendar;
  const month = state.filters.month || currentMonthStr();
  const qs = new URLSearchParams({ month });
  if (state.filters.roomId) qs.set("room_id", state.filters.roomId);
  try {
    const data = await apiFetch(`/api/logs/calendar?${qs.toString()}`);
    if (seq !== reqSeq.calendar) return;
    state.calendarData = data;
    renderCalendarGrid();
  } catch (err) {
    if (seq === reqSeq.calendar) showToast(err.message, "destructive");
  }
}

function classifyCalendarDay(ds, info, today) {
  const isToday = ds === today;
  const isFuture = ds > today;
  if (info && info.count > 0) {
    const tone = info.pending_count > 0 ? "pending" : info.resolved_count > 0 ? "resolved" : "ok";
    return {
      cellState: tone,
      ariaStatus: `已巡检 ${info.count} 次`,
      subHtml: `<span class="jf-cal-day-sub hig-tabular-nums"><i class="jf-cal-dot" data-tone="${tone}" style="margin:0;"></i>${info.count > 1 ? `×${info.count}` : ""}</span>`,
      checked: true,
      missed: false,
      todayPending: false,
      pendingCount: info.pending_count || 0,
    };
  }
  if (isToday) {
    return {
      cellState: "today-pending",
      ariaStatus: "今日未检",
      subHtml: `<span class="jf-cal-day-sub">未检</span>`,
      checked: false,
      missed: false,
      todayPending: true,
      pendingCount: 0,
    };
  }
  if (!isFuture) {
    return {
      cellState: "missed",
      ariaStatus: "漏检",
      subHtml: `<span class="jf-cal-day-sub">漏检</span>`,
      checked: false,
      missed: true,
      todayPending: false,
      pendingCount: 0,
    };
  }
  return {
    cellState: "future",
    ariaStatus: "未来日期",
    subHtml: `<span class="jf-cal-day-sub">·</span>`,
    checked: false,
    missed: false,
    todayPending: false,
    pendingCount: 0,
  };
}

const CAL_IDLE_HINT = "点日期查看详情，点漏检或未检日快速补录";

export function syncCalendarStatusBar() {
  const bar = $("calendarStatusBar");
  const textEl = $("calendarStatusText");
  const actionsEl = $("calendarStatusActions");
  const primaryBtn = $("backfillDayBtn");
  const secondaryBtn = $("dismissMissedDayBtn");
  if (!bar || !textEl || !actionsEl) return;

  const today = todayDateStr();
  if (state.selectedMissedDate) {
    const ds = state.selectedMissedDate;
    const shortWk = computeWeekdayZh(ds).replace("星期", "周");
    bar.setAttribute("data-mode", "backfill");
    if (ds === today) {
      textEl.innerHTML = `<strong class="jf-cal-status-main hig-tabular-nums">${escapeHtml(ds)} ${escapeHtml(shortWk)}</strong><span class="jf-cal-status-sub">今日尚未巡检</span>`;
      primaryBtn.textContent = "登记巡检";
    } else if (ds > today) {
      textEl.innerHTML = `<strong class="jf-cal-status-main hig-tabular-nums">${escapeHtml(ds)} ${escapeHtml(shortWk)}</strong><span class="jf-cal-status-sub">未来日期可预填</span>`;
      primaryBtn.textContent = "预填巡检";
    } else {
      textEl.innerHTML = `<strong class="jf-cal-status-main hig-tabular-nums">${escapeHtml(ds)} ${escapeHtml(shortWk)}</strong><span class="jf-cal-status-sub">暂无巡检记录</span>`;
      primaryBtn.textContent = "补录巡检";
    }
    primaryBtn.hidden = false;
    secondaryBtn.textContent = "取消";
    actionsEl.hidden = false;
    return;
  }

  if (state.filters.date) {
    const ds = state.filters.date;
    const info = (state.calendarData.days || {})[ds];
    const cnt = info ? info.count : 0;
    bar.setAttribute("data-mode", "filtered");
    textEl.innerHTML = `<strong class="jf-cal-status-main hig-tabular-nums">${escapeHtml(ds)} · 共 ${cnt} 条</strong><span class="jf-cal-status-sub">已筛选该日记录</span>`;
    primaryBtn.hidden = true;
    secondaryBtn.textContent = "查看全月";
    actionsEl.hidden = false;
    return;
  }

  bar.setAttribute("data-mode", "idle");
  textEl.innerHTML = `<span class="jf-cal-status-idle">${CAL_IDLE_HINT}</span>`;
  actionsEl.hidden = true;
}

function handleCalendarCellClick(ds, info) {
  const count = info ? Number(info.count || 0) : 0;
  if (count === 1 && info.latest_log_id) {
    state.selectedMissedDate = null;
    state.filters.date = "";
    navigateTo(`#log/${info.latest_log_id}`);
    return;
  }

  if (count >= 2) {
    state.selectedMissedDate = null;
    state.filters.date = state.filters.date === ds ? "" : ds;
    state.filters.page = 1;
    renderCalendarGrid();
    if (calendarFilterCallback) calendarFilterCallback();
    return;
  }

  const hadDateFilter = Boolean(state.filters.date);
  state.filters.date = "";
  state.selectedMissedDate = state.selectedMissedDate === ds ? null : ds;
  renderCalendarGrid();
  if (hadDateFilter && calendarFilterCallback) {
    state.filters.page = 1;
    calendarFilterCallback();
  }
}

export function renderCalendarGrid() {
  const month = state.calendarData.month || state.filters.month || currentMonthStr();
  const daysMap = state.calendarData.days || {};
  const [yStr, mStr] = month.split("-");
  const year = Number(yStr);
  const monthNum = Number(mStr);
  const daysInMonth = new Date(year, monthNum, 0).getDate();
  const firstDow = (new Date(year, monthNum - 1, 1).getDay() + 6) % 7;
  const today = todayDateStr();

  let checkedDays = 0;
  let missedDays = 0;
  let todayPending = false;
  let pendingTotal = 0;

  const cells = CAL_WEEKDAYS.map((w) => `<div class="jf-cal-weekday">${w}</div>`);
  for (let i = 0; i < firstDow; i++) {
    cells.push(`<div class="jf-cal-cell" data-empty="true" aria-hidden="true"></div>`);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const ds = `${year}-${String(monthNum).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const info = daysMap[ds];
    const meta = classifyCalendarDay(ds, info, today);
    if (meta.checked) checkedDays++;
    if (meta.missed) missedDays++;
    if (meta.todayPending) todayPending = true;
    pendingTotal += meta.pendingCount;
    const isSelected = state.filters.date === ds || state.selectedMissedDate === ds;

    cells.push(`
      <button type="button" class="jf-cal-cell" data-cal-date="${ds}" data-state="${meta.cellState}" data-today="${ds === today}" data-future="${ds > today}" data-selected="${isSelected}" aria-label="${ds} ${meta.ariaStatus}">
        <span class="jf-cal-day-num hig-tabular-nums">${d}</span>
        ${meta.subHtml}
      </button>
    `);
  }

  const selectedRoom = state.filters.roomId ? getRoomById(state.filters.roomId) : null;
  const roomPrefix = selectedRoom ? `${selectedRoom.name} · ` : "";
  $("calendarTitle").textContent = `${roomPrefix}${year} 年 ${monthNum} 月打卡日历`;
  const todaySegment = todayPending ? " · 今日未检" : "";
  $("calendarSummary").textContent = `已巡检 ${checkedDays} 天 · 漏检 ${missedDays} 天${todaySegment} · 待闭环异常 ${pendingTotal} 条`;
  $("calendarGrid").innerHTML = cells.join("");

  $("calendarGrid").querySelectorAll("button[data-cal-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ds = btn.getAttribute("data-cal-date");
      handleCalendarCellClick(ds, daysMap[ds] || null);
    });
  });

  syncCalendarStatusBar();
}

// ===========================================================================
// Trends Mini-Charts (Pure SVG + HIG Tokens)
// ===========================================================================
export async function loadTrends() {
  const seq = ++reqSeq.trends;
  const qs = new URLSearchParams();
  if (state.filters.month) qs.set("month", state.filters.month);
  if (state.filters.roomId) qs.set("room_id", state.filters.roomId);
  const queryStr = qs.toString() ? `?${qs.toString()}` : "";
  try {
    const data = await apiFetch(`/api/logs/trends${queryStr}`);
    if (seq !== reqSeq.trends) return;
    state.trendsData = data;
    renderTrendsCharts();
  } catch (err) {
    if (seq === reqSeq.trends) showToast(err.message, "destructive");
  }
}

export function renderTrendsCharts() {
  const points = state.trendsData.points || [];
  const selectedRoom = state.filters.roomId ? getRoomById(state.filters.roomId) : null;
  const roomTag = selectedRoom ? `${selectedRoom.name} · ` : "全部机房 · ";
  const labelMonth = state.trendsData.month ? `${state.trendsData.month} 月度数据` : "近 31 条记录";
  $("trendsSubtitle").textContent = `${roomTag}${labelMonth} · 自动从温湿度及电表读数中提取数值趋势`;

  const envPts = points.filter((p) => p.env_temp !== null || p.env_humidity !== null);
  const powerPts = points.filter((p) => p.power_delta !== null);
  const meterPts = points.filter((p) => p.power_meter !== null);
  $("trendsContent").innerHTML = `${buildEnvSvgCard(envPts)}${buildPowerSvgCard(powerPts, meterPts)}`;
}

function buildPolylinePath(coords) {
  return coords.map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
}

function buildEnvSvgCard(pts) {
  if (pts.length < 2) {
    const single = pts[0];
    const hint = single
      ? `当前仅有 1 条有效温湿度读数（${single.date}：${single.env_temp ?? "-"}℃ / ${single.env_humidity ?? "-"}%），至少 2 条即可生成趋势曲线。`
      : "当前周期暂无可解析的机房温湿度数值，填报机房温度与湿度后自动生成曲线。";
    return `<div class="jf-chart-box"><div class="jf-chart-head"><h3 class="hig-card-title">机房温湿度趋势</h3></div><p class="hig-caption" style="margin:0;">${escapeHtml(hint)}</p></div>`;
  }

  const temps = pts.map((p) => p.env_temp).filter((v) => v !== null);
  const hums = pts.map((p) => p.env_humidity).filter((v) => v !== null);
  const [tMin, tMax] = temps.length ? [Math.min(...temps), Math.max(...temps)] : [0, 30];
  const [hMin, hMax] = hums.length ? [Math.min(...hums), Math.max(...hums)] : [0, 100];

  const [w, h, padL, padR, padT, padB] = [360, 140, 28, 14, 14, 24];
  const [innerW, innerH] = [w - padL - padR, h - padT - padB];
  const xOf = (i) => padL + (pts.length === 1 ? innerW / 2 : (i / (pts.length - 1)) * innerW);
  const yOf = (val, minV, maxV) => {
    const span = maxV - minV || 10;
    const lo = minV - span * 0.15;
    const hi = maxV + span * 0.15;
    return padT + innerH - ((val - lo) / (hi - lo)) * innerH;
  };

  const tempCoords = pts.map((p, i) => (p.env_temp !== null ? { x: xOf(i), y: yOf(p.env_temp, tMin, tMax), p } : null)).filter(Boolean);
  const humCoords = pts.map((p, i) => (p.env_humidity !== null ? { x: xOf(i), y: yOf(p.env_humidity, hMin, hMax), p } : null)).filter(Boolean);
  const latestT = temps.length ? `${temps[temps.length - 1]}℃` : "-";
  const latestH = hums.length ? `${hums[hums.length - 1]}%` : "-";

  return `
    <div class="jf-chart-box">
      <div class="jf-chart-head">
        <h3 class="hig-card-title">机房温湿度趋势</h3>
        <span class="hig-caption hig-tabular-nums">最新 ${latestT} / ${latestH} · 温度范围 ${temps.length ? `${tMin}~${tMax}℃` : "-"}</span>
      </div>
      <svg class="jf-svg-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="机房温湿度趋势折线图">
        <line class="jf-svg-grid" x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" />
        <line class="jf-svg-grid" x1="${padL}" y1="${padT + innerH / 2}" x2="${w - padR}" y2="${padT + innerH / 2}" />
        <line class="jf-svg-grid" x1="${padL}" y1="${padT + innerH}" x2="${w - padR}" y2="${padT + innerH}" />
        ${tempCoords.length ? `<path class="jf-svg-line-temp" d="${buildPolylinePath(tempCoords)}" />` : ""}
        ${humCoords.length ? `<path class="jf-svg-line-hum" d="${buildPolylinePath(humCoords)}" />` : ""}
        ${tempCoords.map((c) => `<circle class="jf-svg-dot-temp" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.2"><title>${escapeHtml(c.p.date)} 温度 ${c.p.env_temp}℃</title></circle>`).join("")}
        ${humCoords.map((c) => `<circle class="jf-svg-dot-hum" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="2.8"><title>${escapeHtml(c.p.date)} 湿度 ${c.p.env_humidity}%</title></circle>`).join("")}
        <text class="jf-svg-label hig-tabular-nums" x="${padL}" y="${h - 6}">${escapeHtml(pts[0].date.slice(5))}</text>
        <text class="jf-svg-label hig-tabular-nums" x="${w - padR}" y="${h - 6}" text-anchor="end">${escapeHtml(pts[pts.length - 1].date.slice(5))}</text>
      </svg>
      <div class="hig-caption">实线：机房温度 (℃) &nbsp;&nbsp; 虚线：机房湿度 (%)</div>
    </div>
  `;
}

function buildPowerSvgCard(deltaPts, meterPts) {
  const latestMeter = meterPts.length ? meterPts[meterPts.length - 1].power_meter : null;
  if (!deltaPts.length) {
    const hint =
      latestMeter !== null
        ? `当前最新电表读数 ${latestMeter} kWh，连续记录 2 次及以上电表读数后将自动计算每次用电增量。`
        : "当前周期暂无电表读数，录入「电表值」后自动绘制用电增量柱状图。";
    return `<div class="jf-chart-box"><div class="jf-chart-head"><h3 class="hig-card-title">电表增量趋势</h3></div><p class="hig-caption" style="margin:0;">${escapeHtml(hint)}</p></div>`;
  }

  const totalDelta = deltaPts.reduce((acc, p) => acc + (p.power_delta || 0), 0);
  const maxVal = Math.max(...deltaPts.map((p) => p.power_delta || 0), 1);
  const [w, h, padL, padR, padT, padB] = [360, 140, 28, 14, 14, 24];
  const [innerW, innerH] = [w - padL - padR, h - padT - padB];
  const step = innerW / deltaPts.length;
  const barW = Math.max(6, Math.min(26, step * 0.62));

  const bars = deltaPts
    .map((p, i) => {
      const val = p.power_delta || 0;
      const bh = Math.max(3, (val / maxVal) * innerH);
      const x = padL + i * step + (step - barW) / 2;
      const y = padT + innerH - bh;
      return `<rect class="jf-svg-bar-power" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3"><title>${escapeHtml(p.date)} ${escapeHtml(p.room_name || "")} 电表 ${p.power_meter}（增量 +${val} kWh）</title></rect>`;
    })
    .join("");

  return `
    <div class="jf-chart-box">
      <div class="jf-chart-head">
        <h3 class="hig-card-title">电表增量趋势 (kWh)</h3>
        <span class="hig-caption hig-tabular-nums">累计 +${totalDelta.toFixed(1)} kWh · 最新 ${latestMeter ?? "-"}</span>
      </div>
      <svg class="jf-svg-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="电表增量柱状图">
        <line class="jf-svg-grid" x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" />
        <line class="jf-svg-grid" x1="${padL}" y1="${padT + innerH / 2}" x2="${w - padR}" y2="${padT + innerH / 2}" />
        <line class="jf-svg-grid" x1="${padL}" y1="${padT + innerH}" x2="${w - padR}" y2="${padT + innerH}" />
        ${bars}
        <text class="jf-svg-label hig-tabular-nums" x="${padL}" y="${h - 6}">${escapeHtml(deltaPts[0].date.slice(5))}</text>
        <text class="jf-svg-label hig-tabular-nums" x="${w - padR}" y="${h - 6}" text-anchor="end">${escapeHtml(deltaPts[deltaPts.length - 1].date.slice(5))}</text>
      </svg>
      <div class="hig-caption">柱高表示相较上次抄表的用电增量（kWh），悬停可查看具体读数</div>
    </div>
  `;
}
