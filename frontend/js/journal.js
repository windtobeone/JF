/**
 * Journal timeline view, HIG fixed-layout table view, pending abnormal alert, and Option A pagination.
 */

import { apiFetch } from "./api.js";
import { loadCalendar, loadTrends, registerCalendarFilterCallback } from "./calendar_trends.js";
import { $, computeWeekdayZh, escapeHtml, navigateTo, reqSeq, state } from "./state.js";
import { openRowMenu, showToast } from "./ui.js";

export function syncDateChipUi() {
  const chip = $("activeDateChip");
  if (!chip) return;
  if (state.filters.date) {
    $("activeDateChipText").textContent = `日期：${state.filters.date}`;
    chip.hidden = false;
  } else {
    chip.hidden = true;
  }
}

export async function refreshJournalWorkspace() {
  syncDateChipUi();
  const tasks = [loadLogs()];
  if (state.showCalendar) tasks.push(loadCalendar());
  if (state.showTrends) tasks.push(loadTrends());
  await Promise.all(tasks);
}

registerCalendarFilterCallback(() => {
  syncDateChipUi();
  loadLogs();
});

export function buildPageList(current, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = [1];
  if (current > 3) pages.push("...");
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  for (let p = start; p <= end; p++) pages.push(p);
  if (current < totalPages - 2) pages.push("...");
  pages.push(totalPages);
  return pages;
}

export async function loadLogs() {
  const seq = ++reqSeq.logs;
  const qs = new URLSearchParams();
  if (state.filters.roomId) qs.set("room_id", state.filters.roomId);
  if (state.filters.date) {
    qs.set("date", state.filters.date);
  } else if (state.filters.month) {
    qs.set("month", state.filters.month);
  }
  qs.set("status", state.filters.status);
  if (state.filters.q.trim()) qs.set("q", state.filters.q.trim());
  qs.set("page", String(state.filters.page));
  qs.set("page_size", String(state.filters.pageSize));

  try {
    const data = await apiFetch(`/api/logs?${qs.toString()}`);
    if (seq !== reqSeq.logs) return;
    state.logsData = data;
    renderPendingAlert(data.summary);
    renderLogsCurrentMode();
    renderPagination();
  } catch (err) {
    if (seq === reqSeq.logs) showToast(err.message, "destructive");
  }
}

function renderPendingAlert(summary) {
  const banner = $("pendingAlertBanner");
  if (!banner) return;
  const pending = Number(summary?.pending_count ?? 0);
  if (pending <= 0) {
    banner.hidden = true;
    return;
  }
  $("pendingAlertText").textContent = `当前筛选范围内有 ${pending} 条待闭环异常记录，请及时跟进处理。`;
  $("filterPendingNowBtn").hidden = state.filters.status === "pending";
  banner.hidden = false;
}

function renderStatusBadge(item) {
  if (item.abnormal_count === 0) {
    return `<span class="hig-badge" data-variant="success">全部正常</span>`;
  }
  if (item.resolution_status === "resolved") {
    return `<span class="hig-badge" data-variant="warning">${item.abnormal_count} 项异常 · 已闭环</span>`;
  }
  return `<span class="hig-badge" data-variant="destructive">${item.abnormal_count} 项异常 · 待闭环</span>`;
}

export function renderLogsCurrentMode() {
  const isJournal = state.viewMode === "journal" || window.innerWidth < 768;
  $("journalListWrap").hidden = !isJournal;
  $("tableListWrap").hidden = isJournal;
  if (isJournal) {
    renderJournalTimeline();
  } else {
    renderLogsTable();
  }
}

function renderJournalTimeline() {
  const wrap = $("journalListWrap");
  const items = state.logsData.items || [];
  if (!items.length) {
    wrap.innerHTML = `
      <div class="jf-empty-state">
        <div class="jf-empty-icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="4" y="3" width="16" height="18" rx="3" stroke="currentColor" stroke-width="1.6"/><path d="M8 8H16M8 12H16M8 16H12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        </div>
        <div>
          <div class="hig-card-title">当前筛选条件下暂无巡检手账</div>
          <p class="hig-caption" style="margin: 4px 0 0;">点击下方按钮记录今日机房环境与现场照片</p>
        </div>
        <button type="button" class="hig-btn" data-variant="primary" data-size="sm" id="emptyNewLogBtn">新增巡检</button>
      </div>
    `;
    const btn = $("emptyNewLogBtn");
    if (btn) btn.addEventListener("click", () => navigateTo("#create"));
    return;
  }

  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.inspection_date)) groups.set(item.inspection_date, []);
    groups.get(item.inspection_date).push(item);
  }

  const htmlParts = [];
  for (const [dateStr, dayLogs] of groups.entries()) {
    const weekday = dayLogs[0].weekday || computeWeekdayZh(dateStr);
    const countLabel = dayLogs.length > 1 ? ` · 共 ${dayLogs.length} 条记录` : "";
    htmlParts.push(`
      <div class="jf-date-group">
        <div class="jf-date-divider">
          <span class="jf-date-divider-label hig-tabular-nums">${escapeHtml(dateStr)} ${escapeHtml(weekday)}${escapeHtml(countLabel)}</span>
          <span class="jf-date-divider-line"></span>
        </div>
        ${dayLogs.map(renderJournalEntryCard).join("")}
      </div>
    `);
  }

  wrap.innerHTML = htmlParts.join("");
  wrap.querySelectorAll("[data-open-log]").forEach((card) => {
    const id = Number(card.getAttribute("data-open-log"));
    card.addEventListener("click", () => navigateTo(`#log/${id}`));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        navigateTo(`#log/${id}`);
      }
    });
  });
}

function renderJournalEntryCard(item) {
  const isPending = item.abnormal_count > 0 && item.resolution_status !== "resolved";
  const statusBadge = renderStatusBadge(item);

  const metrics = [];
  if (item.env_temp || item.env_humidity) {
    metrics.push(`<span class="jf-metric-pill hig-tabular-nums">机房温湿度 <strong>${escapeHtml(item.env_temp || "-")} / ${escapeHtml(item.env_humidity || "-")}</strong></span>`);
  }
  if (item.power_meter) {
    metrics.push(`<span class="jf-metric-pill hig-tabular-nums">电表值 <strong>${escapeHtml(item.power_meter)}</strong></span>`);
  }
  if (item.weather || item.outdoor_temp) {
    metrics.push(`<span class="jf-metric-pill">天气 <strong>${escapeHtml(item.weather || "-")} ${escapeHtml(item.outdoor_temp || "")}</strong></span>`);
  }

  const abnormalHtml =
    item.abnormal_count > 0
      ? `<div class="jf-abnormal-tags">${item.abnormal_items.map((t) => `<span class="jf-abnormal-chip">${escapeHtml(t)}</span>`).join("")}</div>`
      : "";
  const notesHtml = item.important_events ? `<p class="jf-entry-notes">${escapeHtml(item.important_events)}</p>` : "";

  let thumbsHtml = "";
  if (item.photo_count > 0) {
    const extra = item.photo_count - item.preview_photos.length;
    thumbsHtml = `
      <div class="jf-entry-thumbs">
        ${item.preview_photos
          .map((p) => `<img class="jf-thumb-mini" src="${escapeHtml(p.thumb_url)}" alt="${escapeHtml(p.caption || "现场照片")}" loading="lazy" />`)
          .join("")}
        ${extra > 0 ? `<span class="jf-thumb-more hig-tabular-nums">+${extra}</span>` : ""}
      </div>
    `;
  }

  return `
    <article class="jf-entry-card" data-open-log="${item.id}" data-abnormal="${isPending}" tabindex="0" role="button" aria-label="查看 ${escapeHtml(item.inspection_date)} ${escapeHtml(item.room_name)} ${escapeHtml(item.shift_label)} 巡检日志">
      <div class="jf-entry-top">
        <div class="jf-entry-title-row">
          <span class="jf-date-pill hig-tabular-nums">${escapeHtml(item.inspection_date)} ${escapeHtml(item.inspection_time)}</span>
          <span class="jf-room-tag">${escapeHtml(item.room_name)}</span>
          <span class="jf-shift-tag">${escapeHtml(item.shift_label)}</span>
          ${statusBadge}
        </div>
        <span class="hig-caption hig-tabular-nums">#${item.id}</span>
      </div>
      ${metrics.length ? `<div class="jf-entry-metrics">${metrics.join("")}</div>` : ""}
      ${abnormalHtml}
      ${notesHtml}
      ${thumbsHtml}
      <div class="jf-entry-foot">
        <span class="jf-inline-meta">值班人员：<strong>${escapeHtml(item.duty_officer)}</strong>${item.photo_count ? ` · 附图 ${item.photo_count} 张` : ""}</span>
        <span>点击查看完整表格 →</span>
      </div>
    </article>
  `;
}

function renderLogsTable() {
  const tbody = $("logsTableBody");
  const items = state.logsData.items || [];
  if (!items.length) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:var(--hig-text-secondary);height:96px;">暂无符合条件的巡检记录</td></tr>`;
    return;
  }

  tbody.innerHTML = items
    .map((item) => {
      const badge = renderStatusBadge(item);
      const envStr = item.env_temp || item.env_humidity ? `${item.env_temp || "-"} / ${item.env_humidity || "-"}` : "-";
      const summaryText =
        item.abnormal_count > 0
          ? `异常：${item.abnormal_items.join("、")}${item.important_events ? `；${item.important_events}` : ""}`
          : item.important_events || "设备运行平稳，无异常事件";

      return `
        <tr>
          <td class="hig-tabular-nums"><strong>${escapeHtml(item.inspection_date)}</strong> <span class="hig-caption">${escapeHtml(item.inspection_time)}</span></td>
          <td class="hig-col-ellipsis" title="${escapeHtml(item.room_name)}"><span class="jf-room-tag">${escapeHtml(item.room_name)}</span></td>
          <td class="hig-col-ellipsis">${escapeHtml(item.shift_label)}</td>
          <td>${badge}</td>
          <td class="hig-tabular-nums hig-col-ellipsis">${escapeHtml(envStr)}</td>
          <td class="hig-col-ellipsis">${escapeHtml(item.duty_officer)}</td>
          <td class="hig-col-ellipsis" title="${escapeHtml(summaryText)}">${escapeHtml(summaryText)}</td>
          <td class="hig-col-num">${item.photo_count}</td>
          <td>
            <div class="hig-actions">
              <button type="button" class="hig-btn" data-variant="ghost" data-size="sm" data-row-view="${item.id}">查看</button>
              ${item.can_edit ? `<button type="button" class="hig-btn" data-variant="ghost" data-size="sm" data-row-edit="${item.id}">编辑</button>` : ""}
              <button type="button" class="hig-btn hig-btn-icon" data-variant="ghost" data-size="sm" data-row-more="${item.id}" aria-label="更多操作">···</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-row-view]").forEach((btn) => {
    btn.addEventListener("click", () => navigateTo(`#log/${btn.getAttribute("data-row-view")}`));
  });
  tbody.querySelectorAll("[data-row-edit]").forEach((btn) => {
    btn.addEventListener("click", () => navigateTo(`#edit/${btn.getAttribute("data-row-edit")}`));
  });
  tbody.querySelectorAll("[data-row-more]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = Number(btn.getAttribute("data-row-more"));
      const logItem = items.find((i) => i.id === id);
      if (logItem) openRowMenu(btn, logItem);
    });
  });
}

function renderPagination() {
  const total = state.logsData.total || 0;
  const page = state.filters.page;
  const pageSize = state.filters.pageSize;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  $("paginationTotalText").textContent = `共 ${total} 条记录`;
  const container = $("paginationPages");
  const pages = buildPageList(page, totalPages);

  const html = [
    `<button type="button" class="hig-page-btn" data-page="${page - 1}" ${page <= 1 ? "disabled" : ""} aria-label="上一页">‹</button>`,
    ...pages.map((p) =>
      p === "..."
        ? `<span class="hig-page-ellipsis">···</span>`
        : `<button type="button" class="hig-page-btn" data-page="${p}" ${p === page ? 'aria-current="page"' : ""}>${p}</button>`
    ),
    `<button type="button" class="hig-page-btn" data-page="${page + 1}" ${page >= totalPages ? "disabled" : ""} aria-label="下一页">›</button>`,
  ];
  container.innerHTML = html.join("");

  container.querySelectorAll("button[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = Number(btn.getAttribute("data-page"));
      if (next >= 1 && next <= totalPages && next !== state.filters.page) {
        state.filters.page = next;
        loadLogs();
      }
    });
  });
}
