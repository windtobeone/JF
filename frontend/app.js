/**
 * 机房巡检手账 — Frontend Application (ES Module)
 * Adheres strictly to docs/ARCHITECTURE.md and Web Admin HIG contracts.
 */

const WEEKDAYS_ZH = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const MAX_PHOTOS_PER_LOG = 12;

const CHECK_GROUPS = {
  env: [
    { key: "env_clean", noteKey: "env_clean_note", label: "机房清洁情况", ok: "clean", bad: "dirty", okText: "干净", badText: "不干净" },
    { key: "env_alarm", noteKey: "env_alarm_note", label: "重要报警信息", ok: "none", bad: "yes", okText: "无", badText: "有" },
  ],
  support: [
    { key: "ac_status", noteKey: "ac_note", label: "空调运行状态", ok: "normal", bad: "abnormal", okText: "正常", badText: "不正常" },
    { key: "ups_status", noteKey: "ups_note", label: "UPS 运行", ok: "normal", bad: "abnormal", okText: "正常", badText: "不正常" },
    { key: "fire_status", noteKey: "fire_note", label: "消防系统运行情况", ok: "normal", bad: "abnormal", okText: "正常", badText: "不正常" },
    { key: "pdu_status", noteKey: "pdu_note", label: "配电箱状态", ok: "normal", bad: "abnormal", okText: "正常", badText: "不正常" },
    { key: "monitor_status", noteKey: "monitor_note", label: "监控系统运行情况", ok: "normal", bad: "abnormal", okText: "正常", badText: "不正常" },
  ],
  server: [
    { key: "server_status", noteKey: "server_status_note", label: "设备运行状态", ok: "normal", bad: "abnormal", okText: "正常", badText: "不正常" },
    { key: "server_clean", noteKey: "server_clean_note", label: "设备清洁", ok: "clean", bad: "dirty", okText: "干净", badText: "不干净" },
    { key: "server_alarm", noteKey: "server_alarm_note", label: "设备告警信息", ok: "none", bad: "yes", okText: "无", badText: "有" },
  ],
  storage: [
    { key: "storage_status", noteKey: "storage_status_note", label: "设备运行状态", ok: "normal", bad: "abnormal", okText: "正常", badText: "不正常" },
    { key: "storage_clean", noteKey: "storage_clean_note", label: "设备清洁", ok: "clean", bad: "dirty", okText: "干净", badText: "不干净" },
    { key: "storage_alarm", noteKey: "storage_alarm_note", label: "设备告警信息", ok: "none", bad: "yes", okText: "无", badText: "有" },
  ],
  network: [
    { key: "network_status", noteKey: "network_status_note", label: "设备运行状态", ok: "normal", bad: "abnormal", okText: "正常", badText: "不正常" },
    { key: "network_clean", noteKey: "network_clean_note", label: "设备清洁", ok: "clean", bad: "dirty", okText: "干净", badText: "不干净" },
    { key: "network_alarm", noteKey: "network_alarm_note", label: "设备告警信息", ok: "none", bad: "yes", okText: "无", badText: "有" },
  ],
};

const ALL_CHECKS = Object.values(CHECK_GROUPS).flat();

const state = {
  user: null,
  view: "journal", // journal | detail | editor | users
  viewMode: "journal", // journal | table
  filters: {
    month: currentMonthStr(),
    status: "all",
    q: "",
    page: 1,
    pageSize: 20,
  },
  logsData: { items: [], total: 0, page: 1, page_size: 20, summary: { total_count: 0, abnormal_count: 0, photo_count: 0, today_count: 0 } },
  currentDetail: null,
  editingLogId: null,
  checkValues: {},
  editorPhotos: [], // { kind: 'existing'|'new', id?, file?, previewUrl, caption, origCaption? }
  deletedPhotoIds: [],
  existingDateLogId: null,
  pendingDeleteLogId: null,
  editingUserId: null,
  resetPwdUserId: null,
  lightbox: { photos: [], index: 0, touchStartX: 0 },
  activeModalId: null,
  lastFocusedEl: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function todayDateStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function currentMonthStr() {
  return todayDateStr().slice(0, 7);
}

function currentTimeStr() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function computeWeekdayZh(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return "";
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return WEEKDAYS_ZH[dt.getDay()] || "";
}

function formatDateZh(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || "";
  const [y, m, d] = dateStr.split("-");
  return `${y} 年 ${m} 月 ${d} 日`;
}

// ===========================================================================
// API Client
// ===========================================================================
async function apiFetch(url, options = {}) {
  const opts = { credentials: "same-origin", ...options };
  if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === "object") {
    opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  const resp = await fetch(url, opts);
  if (resp.status === 401 && !url.includes("/api/auth/login")) {
    state.user = null;
    showAuthView();
    throw new Error("登录状态已失效，请重新登录");
  }
  const contentType = resp.headers.get("content-type") || "";
  const data = contentType.includes("application/json") ? await resp.json() : null;
  if (!resp.ok) {
    const detail = data?.detail;
    const msg = Array.isArray(detail) ? detail.map((e) => e.msg).join("；") : detail || `请求失败 (${resp.status})`;
    throw new Error(msg);
  }
  return data;
}

// ===========================================================================
// Single-Slot Toast (In-place replacement, no stacking)
// ===========================================================================
let activeToastEl = null;
let activeToastTimer = null;

function showToast(message, variant = "info") {
  const region = $("toastRegion");
  if (!region) return;
  clearTimeout(activeToastTimer);

  const badgeVariant =
    variant === "success" ? "success" : variant === "destructive" ? "destructive" : variant === "warning" ? "warning" : "accent";

  if (activeToastEl && region.contains(activeToastEl)) {
    activeToastEl.querySelector(".jf-toast-dot").setAttribute("data-variant", badgeVariant);
    activeToastEl.querySelector(".jf-toast-text").textContent = message;
    activeToastEl.removeAttribute("data-updating");
    void activeToastEl.offsetWidth;
    activeToastEl.setAttribute("data-updating", "true");
  } else {
    region.innerHTML = "";
    const el = document.createElement("div");
    el.className = "hig-toast hig-glass";
    el.innerHTML = `
      <span style="display:inline-flex;align-items:center;gap:8px;min-width:0;">
        <span class="hig-badge jf-toast-dot" data-variant="${badgeVariant}" style="padding:0 6px;height:18px;"></span>
        <span class="jf-toast-text">${escapeHtml(message)}</span>
      </span>
      <button type="button" class="hig-btn hig-btn-icon" data-variant="ghost" data-size="sm" aria-label="关闭提示">✕</button>
    `;
    el.querySelector("button").addEventListener("click", dismissToast);
    region.appendChild(el);
    activeToastEl = el;
  }

  activeToastTimer = setTimeout(dismissToast, 3400);
}

function dismissToast() {
  clearTimeout(activeToastTimer);
  activeToastTimer = null;
  if (activeToastEl) {
    activeToastEl.remove();
    activeToastEl = null;
  }
}

// ===========================================================================
// HIG Modal / Drawer Focus Trap & Event-Based Background Scroll Guard
// ===========================================================================
function getFocusableElements(container) {
  return Array.from(
    container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null);
}

function guardBackgroundScroll(event) {
  if (!state.activeModalId) return;
  const backdrop = $(state.activeModalId);
  if (!backdrop) return;
  const scrollHost = event.target.closest(".hig-dialog-body");
  if (!scrollHost || !backdrop.contains(scrollHost)) {
    event.preventDefault();
  }
}

function openModal(backdropId, initialFocusEl = null) {
  closeRowMenu();
  const backdrop = $(backdropId);
  if (!backdrop) return;
  state.lastFocusedEl = document.activeElement;
  state.activeModalId = backdropId;
  backdrop.hidden = false;
  requestAnimationFrame(() => {
    backdrop.setAttribute("data-state", "open");
    const target = initialFocusEl || getFocusableElements(backdrop)[0];
    if (target) target.focus();
  });
  document.addEventListener("wheel", guardBackgroundScroll, { passive: false });
  document.addEventListener("touchmove", guardBackgroundScroll, { passive: false });
}

function closeModal(backdropId) {
  const backdrop = $(backdropId);
  if (!backdrop) return;
  backdrop.setAttribute("data-state", "closed");
  setTimeout(() => {
    if (backdrop.getAttribute("data-state") === "closed") {
      backdrop.hidden = true;
    }
  }, 220);
  if (state.activeModalId === backdropId) {
    state.activeModalId = null;
    document.removeEventListener("wheel", guardBackgroundScroll);
    document.removeEventListener("touchmove", guardBackgroundScroll);
    if (state.lastFocusedEl && typeof state.lastFocusedEl.focus === "function") {
      state.lastFocusedEl.focus();
    }
    state.lastFocusedEl = null;
  }
}

document.addEventListener("keydown", (event) => {
  if (!state.activeModalId) return;
  const backdrop = $(state.activeModalId);
  if (!backdrop) return;

  if (event.key === "Escape") {
    event.preventDefault();
    closeModal(state.activeModalId);
    return;
  }

  if (state.activeModalId === "lightboxBackdrop") {
    if (event.key === "ArrowLeft") {
      stepLightbox(-1);
      return;
    }
    if (event.key === "ArrowRight") {
      stepLightbox(1);
      return;
    }
  }

  if (event.key === "Tab") {
    const focusables = getFocusableElements(backdrop);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});

// ===========================================================================
// Theme & Collapsed Sidebar Tooltip
// ===========================================================================
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("jf_theme", theme);
  const btn = $("themeToggleBtn");
  if (btn) btn.textContent = theme === "dark" ? "浅色模式" : "深色模式";
}

function initTheme() {
  const saved = localStorage.getItem("jf_theme") || "light";
  applyTheme(saved);
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme") || "light";
  applyTheme(cur === "dark" ? "light" : "dark");
}

function initSidebarTooltip() {
  const sidebar = $("sidebar");
  const tooltip = $("sidebarTooltip");
  if (!sidebar || !tooltip) return;

  const showTip = (target) => {
    if (sidebar.getAttribute("data-collapsed") !== "true") return;
    const text = target.getAttribute("data-tooltip");
    if (!text) return;
    const rect = target.getBoundingClientRect();
    tooltip.textContent = text;
    tooltip.style.left = `${rect.right + 10}px`;
    tooltip.style.top = `${rect.top + rect.height / 2 - 13}px`;
    tooltip.setAttribute("data-open", "true");
    tooltip.setAttribute("aria-hidden", "false");
  };

  const hideTip = () => {
    tooltip.setAttribute("data-open", "false");
    tooltip.setAttribute("aria-hidden", "true");
  };

  sidebar.querySelectorAll("[data-tooltip]").forEach((el) => {
    el.addEventListener("mouseenter", () => showTip(el));
    el.addEventListener("focus", () => showTip(el));
    el.addEventListener("mouseleave", hideTip);
    el.addEventListener("blur", hideTip);
  });
}

// ===========================================================================
// Viewport-Pinned Floating Row Action Menu
// ===========================================================================
function openRowMenu(anchorBtn, logItem) {
  const menu = $("rowActionMenu");
  if (!menu) return;
  const actions = [
    `<button type="button" class="hig-menu-item" data-menu-action="view">查看详情</button>`,
  ];
  if (logItem.can_edit) {
    actions.push(`<button type="button" class="hig-menu-item" data-menu-action="edit">编辑日志</button>`);
  }
  if (logItem.can_delete) {
    actions.push(`<div class="hig-menu-divider"></div>`);
    actions.push(`<button type="button" class="hig-menu-item" data-variant="destructive" data-menu-action="delete">删除日志</button>`);
  }
  menu.innerHTML = actions.join("");
  menu.setAttribute("data-open", "true");

  const rect = anchorBtn.getBoundingClientRect();
  const menuW = 180;
  const left = Math.min(Math.max(12, rect.right - menuW), window.innerWidth - menuW - 12);
  const top = Math.min(rect.bottom + 6, window.innerHeight - 140);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  menu.querySelectorAll("[data-menu-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.getAttribute("data-menu-action");
      closeRowMenu();
      if (act === "view") openDetailView(logItem.id);
      if (act === "edit") openEditorView(logItem.id);
      if (act === "delete") promptDeleteLog(logItem.id, `${logItem.inspection_date} ${logItem.shift_label}`);
    });
  });
}

function closeRowMenu() {
  const menu = $("rowActionMenu");
  if (menu) menu.removeAttribute("data-open");
}

document.addEventListener("click", (e) => {
  const menu = $("rowActionMenu");
  if (menu && menu.getAttribute("data-open") === "true" && !menu.contains(e.target) && !e.target.closest("[data-row-more]")) {
    closeRowMenu();
  }
});
window.addEventListener("scroll", closeRowMenu, true);

// ===========================================================================
// Auth & View Switching
// ===========================================================================
function showAuthView() {
  $("authView").hidden = false;
  $("appShell").hidden = true;
  $("loginUsername").focus();
}

function showAppShell() {
  $("authView").hidden = true;
  $("appShell").hidden = false;
  syncUserChrome();
}

function syncUserChrome() {
  const u = state.user;
  if (!u) return;
  const isAdmin = u.role === "admin";
  $("sidebarAvatar").textContent = (u.display_name || u.username).slice(0, 1);
  $("sidebarUserName").textContent = u.display_name;
  $("sidebarUserRole").textContent = isAdmin ? "系统管理员" : "值班人员";
  $("adminNavGroupLabel").hidden = !isAdmin;
  $("navUsersItem").hidden = !isAdmin;
  $("mustChangePwdBanner").hidden = !u.must_change_password;

  $("drawerUserName").textContent = u.display_name;
  $("drawerUserMeta").textContent = `账号：${u.username} · ${isAdmin ? "系统管理员" : "值班人员"}`;
  $("drawerUsersBtn").hidden = !isAdmin;
}

function setActiveView(viewName, breadcrumbHtml) {
  state.view = viewName;
  closeRowMenu();
  $("journalView").hidden = viewName !== "journal";
  $("detailView").hidden = viewName !== "detail";
  $("editorView").hidden = viewName !== "editor";
  $("usersView").hidden = viewName !== "users";
  $("mainContainer").setAttribute("data-layout", viewName === "editor" ? "form" : "default");
  $("headerBreadcrumb").innerHTML = breadcrumbHtml;

  document.querySelectorAll(".hig-sidebar [data-nav]").forEach((a) => {
    const nav = a.getAttribute("data-nav");
    if (nav === viewName || (viewName === "detail" && nav === "journal")) {
      a.setAttribute("aria-current", "page");
    } else {
      a.removeAttribute("aria-current");
    }
  });

  document.querySelectorAll("[data-mobile-nav]").forEach((btn) => {
    const nav = btn.getAttribute("data-mobile-nav");
    if (nav === viewName || (viewName === "detail" && nav === "journal")) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  });
  window.scrollTo({ top: 0, behavior: "instant" });
}

// ===========================================================================
// Journal & Table View + Option A Pagination
// ===========================================================================
function buildPageList(current, totalPages) {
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

async function loadLogs() {
  const qs = new URLSearchParams();
  if (state.filters.month) qs.set("month", state.filters.month);
  qs.set("status", state.filters.status);
  if (state.filters.q.trim()) qs.set("q", state.filters.q.trim());
  qs.set("page", String(state.filters.page));
  qs.set("page_size", String(state.filters.pageSize));

  try {
    const data = await apiFetch(`/api/logs?${qs.toString()}`);
    state.logsData = data;
    renderSummaryKpis(data.summary);
    renderLogsCurrentMode();
    renderPagination();
  } catch (err) {
    showToast(err.message, "destructive");
  }
}

function renderSummaryKpis(summary) {
  $("kpiTotal").textContent = String(summary?.total_count ?? 0);
  $("kpiAbnormal").textContent = String(summary?.abnormal_count ?? 0);
  $("kpiPhotos").textContent = String(summary?.photo_count ?? 0);
  $("kpiToday").textContent = String(summary?.today_count ?? 0);
}

function renderLogsCurrentMode() {
  const isJournal = state.viewMode === "journal";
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
    if (btn) btn.addEventListener("click", () => openEditorView(null));
    return;
  }

  // Group entries by date so multi-entry days are visibly unified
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
    card.addEventListener("click", () => openDetailView(id));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openDetailView(id);
      }
    });
  });
}

function renderJournalEntryCard(item) {
  const isAbnormal = item.abnormal_count > 0;
  const statusBadge = isAbnormal
    ? `<span class="hig-badge" data-variant="destructive">${item.abnormal_count} 项异常</span>`
    : `<span class="hig-badge" data-variant="success">全部正常</span>`;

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

  const abnormalHtml = isAbnormal
    ? `<div class="jf-abnormal-tags">${item.abnormal_items.map((t) => `<span class="jf-abnormal-chip">${escapeHtml(t)}</span>`).join("")}</div>`
    : "";

  const notesHtml = item.important_events
    ? `<p class="jf-entry-notes">${escapeHtml(item.important_events)}</p>`
    : "";

  let thumbsHtml = "";
  if (item.photo_count > 0) {
    const extra = item.photo_count - item.preview_photos.length;
    thumbsHtml = `
      <div class="jf-entry-thumbs">
        ${item.preview_photos
          .map(
            (p) =>
              `<img class="jf-thumb-mini" src="${escapeHtml(p.thumb_url)}" alt="${escapeHtml(p.caption || "现场照片")}" loading="lazy" />`
          )
          .join("")}
        ${extra > 0 ? `<span class="jf-thumb-more hig-tabular-nums">+${extra}</span>` : ""}
      </div>
    `;
  }

  return `
    <article class="jf-entry-card" data-open-log="${item.id}" data-abnormal="${isAbnormal}" tabindex="0" role="button" aria-label="查看 ${escapeHtml(item.inspection_date)} ${escapeHtml(item.shift_label)} 巡检日志">
      <div class="jf-entry-top">
        <div class="jf-entry-title-row">
          <span class="jf-date-pill hig-tabular-nums">${escapeHtml(item.inspection_date)} ${escapeHtml(item.inspection_time)}</span>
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
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--hig-text-secondary);height:96px;">暂无符合条件的巡检记录</td></tr>`;
    return;
  }

  tbody.innerHTML = items
    .map((item) => {
      const badge =
        item.abnormal_count > 0
          ? `<span class="hig-badge" data-variant="destructive">${item.abnormal_count} 项异常</span>`
          : `<span class="hig-badge" data-variant="success">正常</span>`;
      const envStr = item.env_temp || item.env_humidity ? `${item.env_temp || "-"} / ${item.env_humidity || "-"}` : "-";
      const summaryText =
        item.abnormal_count > 0
          ? `异常：${item.abnormal_items.join("、")}${item.important_events ? `；${item.important_events}` : ""}`
          : item.important_events || "设备运行平稳，无异常事件";

      return `
        <tr>
          <td class="hig-tabular-nums"><strong>${escapeHtml(item.inspection_date)}</strong> <span class="hig-caption">${escapeHtml(item.inspection_time)}</span></td>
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
    btn.addEventListener("click", () => openDetailView(Number(btn.getAttribute("data-row-view"))));
  });
  tbody.querySelectorAll("[data-row-edit]").forEach((btn) => {
    btn.addEventListener("click", () => openEditorView(Number(btn.getAttribute("data-row-edit"))));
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

// ===========================================================================
// Detail View (Paper-Faithful 《机房日志》 + Photo Gallery + Lightbox)
// ===========================================================================
async function openDetailView(logId) {
  try {
    const detail = await apiFetch(`/api/logs/${logId}`);
    state.currentDetail = detail;
    renderDetailPaper(detail);
    $("detailMetaId").textContent = `日志 #${detail.id} · ${detail.inspection_date} ${detail.inspection_time}`;
    $("detailEditBtn").hidden = !detail.can_edit;
    $("detailDeleteBtn").hidden = !detail.can_delete;
    setActiveView("detail", `巡检管理 / 巡检手账 / <strong>${escapeHtml(detail.inspection_date)}</strong>`);
  } catch (err) {
    showToast(err.message, "destructive");
  }
}

function renderPaperCheckCell(val, okVal, okText, badText) {
  const isOk = val === okVal;
  return `
    <span class="jf-check-state">
      <span class="jf-check-opt" data-selected="${isOk}" data-tone="ok">${isOk ? "☑" : "☐"} ${okText}</span>
      <span class="jf-check-opt" data-selected="${!isOk}" data-tone="bad">${!isOk ? "☑" : "☐"} ${badText}</span>
    </span>
  `;
}

function renderDetailPaper(d) {
  const checkRow = (groupCell, label, val, okVal, okText, badText, note) => {
    const bad = val !== okVal;
    return `
      <tr class="${bad ? "jf-paper-row-bad" : ""}">
        ${groupCell}
        <td class="jf-paper-sub-cell">${label}</td>
        <td class="jf-paper-val-cell">${renderPaperCheckCell(val, okVal, okText, badText)}</td>
        <td>${escapeHtml(note || "")}</td>
      </tr>
    `;
  };

  const photosHtml =
    d.photos && d.photos.length
      ? `
        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:var(--hig-space-3);">
            <h2 class="hig-card-title">巡检现场照片（<span class="hig-tabular-nums">${d.photos.length}</span> 张）</h2>
            <span class="hig-caption jf-no-print">点击图片可全屏缩放 / 左右滑动浏览</span>
          </div>
          <div class="jf-gallery-grid">
            ${d.photos
              .map(
                (p, idx) => `
                  <figure class="jf-gallery-card" style="margin:0;">
                    <img src="${escapeHtml(p.thumb_url)}" alt="${escapeHtml(p.caption || p.original_name)}" data-lightbox-idx="${idx}" loading="lazy" />
                    <figcaption class="hig-caption" style="word-break:break-word;">${escapeHtml(p.caption || p.original_name)}</figcaption>
                  </figure>
                `
              )
              .join("")}
          </div>
        </div>
      `
      : `<div class="hig-card-subtle hig-caption">本次巡检未上传现场照片。</div>`;

  const container = $("detailPaperContainer");
  container.innerHTML = `
    <div class="jf-paper-header">
      <h1 class="jf-paper-title">机 房 日 志</h1>
      <div class="jf-paper-meta hig-tabular-nums">
        <span>日期：<strong>${escapeHtml(formatDateZh(d.inspection_date))}</strong>（${escapeHtml(d.inspection_time)} · ${escapeHtml(d.shift_label)}）</span>
        <span>星期：<strong>${escapeHtml(d.weekday)}</strong></span>
        <span>天气：<strong>${escapeHtml(d.weather || "未填")}</strong></span>
        <span>温度：<strong>${escapeHtml(d.outdoor_temp || "未填")}</strong></span>
      </div>
    </div>

    <div class="jf-paper-table-wrap">
      <table class="jf-paper-table">
        <thead>
          <tr>
            <th>检查项目</th>
            <th colspan="2">情况收集</th>
            <th>备注</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="jf-paper-group-cell" rowspan="4">机房环境</td>
            <td class="jf-paper-sub-cell">机房环境状态</td>
            <td class="jf-paper-val-cell hig-tabular-nums">温度：<strong>${escapeHtml(d.env_temp || "-")}</strong> &nbsp;&nbsp; 湿度：<strong>${escapeHtml(d.env_humidity || "-")}</strong></td>
            <td>${escapeHtml(d.env_state_note)}</td>
          </tr>
          ${checkRow("", "机房清洁情况", d.env_clean, "clean", "干净", "不干净", d.env_clean_note)}
          ${checkRow("", "重要报警信息", d.env_alarm, "none", "无", "有", d.env_alarm_note)}
          <tr>
            <td colspan="2" class="hig-tabular-nums">
              供电电压：<strong>${escapeHtml(d.power_voltage || "-")}</strong> &nbsp;&nbsp;
              供电电流：<strong>${escapeHtml(d.power_current || "-")}</strong> &nbsp;&nbsp;
              电表值：<strong>${escapeHtml(d.power_meter || "-")}</strong>
            </td>
            <td>${escapeHtml(d.power_note)}</td>
          </tr>

          ${checkRow('<td class="jf-paper-group-cell" rowspan="5">保障设备<br/>运行情况</td>', "空调运行状态", d.ac_status, "normal", "正常", "不正常", d.ac_note)}
          ${checkRow("", "UPS 运行", d.ups_status, "normal", "正常", "不正常", d.ups_note)}
          ${checkRow("", "消防系统运行情况", d.fire_status, "normal", "正常", "不正常", d.fire_note)}
          ${checkRow("", "配电箱状态", d.pdu_status, "normal", "正常", "不正常", d.pdu_note)}
          ${checkRow("", "监控系统运行情况", d.monitor_status, "normal", "正常", "不正常", d.monitor_note)}

          ${checkRow('<td class="jf-paper-group-cell" rowspan="3">服务器<br/>运行情况</td>', "设备运行状态", d.server_status, "normal", "正常", "不正常", d.server_status_note)}
          ${checkRow("", "设备清洁", d.server_clean, "clean", "干净", "不干净", d.server_clean_note)}
          ${checkRow("", "设备告警信息", d.server_alarm, "none", "无", "有", d.server_alarm_note)}

          ${checkRow('<td class="jf-paper-group-cell" rowspan="3">存储设备<br/>运行情况</td>', "设备运行状态", d.storage_status, "normal", "正常", "不正常", d.storage_status_note)}
          ${checkRow("", "设备清洁", d.storage_clean, "clean", "干净", "不干净", d.storage_clean_note)}
          ${checkRow("", "设备告警信息", d.storage_alarm, "none", "无", "有", d.storage_alarm_note)}

          ${checkRow('<td class="jf-paper-group-cell" rowspan="3">网络与安全系统<br/>运行情况</td>', "设备运行状态", d.network_status, "normal", "正常", "不正常", d.network_status_note)}
          ${checkRow("", "设备清洁", d.network_clean, "clean", "干净", "不干净", d.network_clean_note)}
          ${checkRow("", "设备告警信息", d.network_alarm, "none", "无", "有", d.network_alarm_note)}
        </tbody>
      </table>
    </div>

    <div>
      <h2 class="hig-card-title" style="margin-bottom: var(--hig-space-2);">重要事件记载</h2>
      <div class="jf-paper-events">${escapeHtml(d.important_events || "无重要异常事件。")}</div>
    </div>

    ${photosHtml}

    <div class="jf-paper-sign">
      <span class="hig-caption hig-tabular-nums">提交账号：${escapeHtml(d.author_name)} (${escapeHtml(d.author_username)}) · 更新于 ${escapeHtml(d.updated_at.replace("T", " "))}</span>
      <span class="hig-body">值班人员：<strong>${escapeHtml(d.duty_officer)}</strong></span>
    </div>
  `;

  container.querySelectorAll("[data-lightbox-idx]").forEach((img) => {
    img.addEventListener("click", () => openLightbox(d.photos, Number(img.getAttribute("data-lightbox-idx"))));
  });
}

// ===========================================================================
// Fullscreen Photo Lightbox (with touch swipe)
// ===========================================================================
function openLightbox(photos, index) {
  if (!photos || !photos.length) return;
  state.lightbox.photos = photos;
  state.lightbox.index = Math.max(0, Math.min(index, photos.length - 1));
  renderLightboxSlide();
  openModal("lightboxBackdrop");
}

function stepLightbox(delta) {
  const len = state.lightbox.photos.length;
  if (len <= 1) return;
  state.lightbox.index = (state.lightbox.index + delta + len) % len;
  renderLightboxSlide();
}

function renderLightboxSlide() {
  const { photos, index } = state.lightbox;
  const item = photos[index];
  if (!item) return;
  $("lightboxTitle").textContent = `现场照片 ${index + 1} / ${photos.length}`;
  const src = item.file_url || item.previewUrl;
  $("lightboxImg").src = src;
  $("lightboxImg").alt = item.caption || item.original_name || "现场照片";
  $("lightboxCaption").textContent = item.caption || item.original_name || "无图片说明";
  $("lightboxDownloadLink").href = src;
  $("lightboxPrevBtn").disabled = photos.length <= 1;
  $("lightboxNextBtn").disabled = photos.length <= 1;
}

// ===========================================================================
// Inspection Editor (Create / Edit, Mobile Touch Choices, Compression, Draft)
// ===========================================================================
function mountCheckControls() {
  const targets = {
    env: $("envChecksMount"),
    support: $("supportChecksMount"),
    server: $("serverChecksMount"),
    storage: $("storageChecksMount"),
    network: $("networkChecksMount"),
  };

  for (const [groupKey, list] of Object.entries(CHECK_GROUPS)) {
    const mount = targets[groupKey];
    if (!mount) continue;
    mount.innerHTML = list
      .map(
        (item) => `
          <div class="jf-check-row">
            <span class="jf-check-label">${escapeHtml(item.label)}</span>
            <div class="jf-choice-group" role="group" aria-label="${escapeHtml(item.label)}">
              <button type="button" class="jf-choice-btn" data-check-key="${item.key}" data-check-val="${item.ok}" data-tone="ok" aria-pressed="true">${escapeHtml(item.okText)}</button>
              <button type="button" class="jf-choice-btn" data-check-key="${item.key}" data-check-val="${item.bad}" data-tone="bad" aria-pressed="false">${escapeHtml(item.badText)}</button>
            </div>
            <input class="hig-input" data-size="sm" name="${item.noteKey}" id="f_${item.noteKey}" type="text" placeholder="备注（可选）" aria-label="${escapeHtml(item.label)}备注" />
          </div>
        `
      )
      .join("");
  }

  document.querySelectorAll(".jf-choice-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-check-key");
      const val = btn.getAttribute("data-check-val");
      setCheckValue(key, val);
      saveDraftDebounced();
    });
  });
}

function setCheckValue(key, val) {
  state.checkValues[key] = val;
  document.querySelectorAll(`.jf-choice-btn[data-check-key="${key}"]`).forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-check-val") === val ? "true" : "false");
  });
}

function setAllChecksNormal() {
  for (const item of ALL_CHECKS) {
    setCheckValue(item.key, item.ok);
  }
}

function draftStorageKey() {
  return state.user ? `jf_draft_user_${state.user.id}` : "jf_draft_anon";
}

let draftTimer = null;
function saveDraftDebounced() {
  if (state.editingLogId !== null) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try {
      const payload = collectFormPayload();
      localStorage.setItem(draftStorageKey(), JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, 350);
}

function clearDraft() {
  localStorage.removeItem(draftStorageKey());
  $("draftBanner").hidden = true;
}

function revokeNewPhotoUrls() {
  for (const p of state.editorPhotos) {
    if (p.kind === "new" && p.previewUrl) URL.revokeObjectURL(p.previewUrl);
  }
}

async function openEditorView(logId = null) {
  revokeNewPhotoUrls();
  state.editingLogId = logId;
  state.editorPhotos = [];
  state.deletedPhotoIds = [];
  state.existingDateLogId = null;
  $("sameDateBanner").hidden = true;
  $("draftBanner").hidden = true;
  $("fDateMsg").textContent = "";
  $("fDateMsg").removeAttribute("data-error");
  $("fDate").removeAttribute("aria-invalid");

  const isAdmin = state.user?.role === "admin";
  $("fDutyOfficer").readOnly = !isAdmin;
  $("fDutyOfficerMsg").textContent = isAdmin
    ? "管理员可调整代班签名，后台仍自动记录真实提交账号"
    : "自动代入当前登录账号姓名（提交后绑定本人签名）";

  if (logId === null) {
    $("editorTitle").textContent = "新增机房巡检日志";
    $("saveLogBtn").textContent = "保存日志";
    resetFormDefaults();
    // Restore local draft if exists
    const rawDraft = localStorage.getItem(draftStorageKey());
    if (rawDraft) {
      try {
        const draft = JSON.parse(rawDraft);
        populateFormFromData(draft, true);
        $("draftBanner").hidden = false;
      } catch {
        localStorage.removeItem(draftStorageKey());
      }
    }
    updateFormWeekday();
    renderEditorPhotos();
    setActiveView("editor", `巡检管理 / <strong>新增巡检</strong>`);
    checkDateDuplication($("fDate").value);
  } else {
    try {
      const detail = await apiFetch(`/api/logs/${logId}`);
      $("editorTitle").textContent = `编辑巡检日志 #${detail.id}`;
      $("saveLogBtn").textContent = "保存修改";
      populateFormFromData(detail, false);
      state.editorPhotos = (detail.photos || []).map((p) => ({
        kind: "existing",
        id: p.id,
        previewUrl: p.thumb_url,
        file_url: p.file_url,
        caption: p.caption || "",
        origCaption: p.caption || "",
        original_name: p.original_name,
      }));
      updateFormWeekday();
      renderEditorPhotos();
      setActiveView("editor", `巡检管理 / <strong>编辑日志 #${detail.id}</strong>`);
    } catch (err) {
      showToast(err.message, "destructive");
    }
  }
}

function resetFormDefaults() {
  $("inspectionForm").reset();
  $("fDate").value = todayDateStr();
  $("fTime").value = currentTimeStr();
  $("fShift").value = "日常巡检";
  $("fDutyOfficer").value = state.user?.display_name || "";
  setAllChecksNormal();
}

function populateFormFromData(data, isDraft) {
  const form = $("inspectionForm");
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.name === "duty_officer" && isDraft && state.user?.role !== "admin") {
      el.value = state.user?.display_name || "";
      continue;
    }
    if (data[el.name] !== undefined && data[el.name] !== null) {
      el.value = data[el.name];
    }
  }
  for (const item of ALL_CHECKS) {
    setCheckValue(item.key, data[item.key] || item.ok);
  }
}

function collectFormPayload() {
  const form = $("inspectionForm");
  const payload = {};
  for (const el of form.elements) {
    if (el.name) payload[el.name] = el.value.trim();
  }
  for (const item of ALL_CHECKS) {
    payload[item.key] = state.checkValues[item.key] || item.ok;
  }
  return payload;
}

function updateFormWeekday() {
  const w = computeWeekdayZh($("fDate").value);
  $("formWeekdayLabel").textContent = w ? `自动识别：${w}` : "请选择巡检日期";
}

async function checkDateDuplication(dateStr) {
  if (state.editingLogId !== null || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    $("sameDateBanner").hidden = true;
    return;
  }
  try {
    const res = await apiFetch(`/api/logs/check-date?date=${encodeURIComponent(dateStr)}`);
    if (res.count > 0) {
      const latest = res.logs[0];
      state.existingDateLogId = latest.id;
      $("sameDateBannerText").innerHTML = `<strong>当日已有 ${res.count} 条记录：</strong>最近一条为 ${escapeHtml(latest.inspection_time)}「${escapeHtml(latest.shift_label)}」（值班：${escapeHtml(latest.duty_officer)}）。常规巡检可直接查看，特殊情况可切换班次继续新增。`;
      $("sameDateBanner").hidden = false;
    } else {
      state.existingDateLogId = null;
      $("sameDateBanner").hidden = true;
    }
  } catch {
    $("sameDateBanner").hidden = true;
  }
}

// ===========================================================================
// Client-Side Image Compression & Photo Queue Management
// ===========================================================================
async function compressImageFile(file, maxEdge = 1920, quality = 0.82) {
  if (!file.type.startsWith("image/")) {
    throw new Error(`文件 ${file.name} 不是有效图片`);
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) {
    return file; // fallback to original if browser cannot decode bitmap
  }
  try {
    const { width, height } = bitmap;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    // Skip re-encoding if already small enough (< 500KB and within bounds)
    if (scale === 1 && file.size <= 500 * 1024 && ["image/jpeg", "image/webp", "image/png"].includes(file.type)) {
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) return file;
    const baseName = file.name.replace(/\.[^.]+$/, "") || "photo";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}

async function handleSelectedPhotoFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  const remaining = MAX_PHOTOS_PER_LOG - state.editorPhotos.length;
  if (remaining <= 0) {
    showToast(`单篇日志最多添加 ${MAX_PHOTOS_PER_LOG} 张照片`, "warning");
    return;
  }
  const slice = files.slice(0, remaining);
  if (files.length > remaining) {
    showToast(`已截取前 ${remaining} 张（单篇上限 ${MAX_PHOTOS_PER_LOG} 张）`, "warning");
  }

  for (const rawFile of slice) {
    try {
      const compressed = await compressImageFile(rawFile);
      const previewUrl = URL.createObjectURL(compressed);
      state.editorPhotos.push({
        kind: "new",
        file: compressed,
        previewUrl,
        caption: "",
        original_name: compressed.name,
      });
    } catch (err) {
      showToast(err.message, "destructive");
    }
  }
  renderEditorPhotos();
}

function renderEditorPhotos() {
  $("photoCountHint").textContent = `已选 ${state.editorPhotos.length} / ${MAX_PHOTOS_PER_LOG} 张`;
  const grid = $("editorPhotoGrid");
  if (!state.editorPhotos.length) {
    grid.innerHTML = "";
    return;
  }

  grid.innerHTML = state.editorPhotos
    .map(
      (p, idx) => `
        <div class="jf-photo-item">
          <div class="jf-photo-thumb-box">
            <img src="${escapeHtml(p.previewUrl)}" alt="${escapeHtml(p.caption || p.original_name || "待上传照片")}" data-editor-preview="${idx}" />
            <button type="button" class="jf-photo-remove-btn" data-remove-photo="${idx}" aria-label="移除该照片">✕</button>
          </div>
          <input type="text" class="hig-input" data-size="sm" data-photo-caption="${idx}" value="${escapeHtml(p.caption)}" placeholder="图片说明（如：电表读数）" maxlength="200" />
        </div>
      `
    )
    .join("");

  grid.querySelectorAll("[data-remove-photo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-remove-photo"));
      const removed = state.editorPhotos.splice(idx, 1)[0];
      if (removed) {
        if (removed.kind === "existing") {
          state.deletedPhotoIds.push(removed.id);
        } else if (removed.previewUrl) {
          URL.revokeObjectURL(removed.previewUrl);
        }
      }
      renderEditorPhotos();
    });
  });

  grid.querySelectorAll("[data-photo-caption]").forEach((input) => {
    input.addEventListener("input", () => {
      const idx = Number(input.getAttribute("data-photo-caption"));
      if (state.editorPhotos[idx]) state.editorPhotos[idx].caption = input.value;
    });
  });

  grid.querySelectorAll("[data-editor-preview]").forEach((img) => {
    img.addEventListener("click", () => {
      const idx = Number(img.getAttribute("data-editor-preview"));
      openLightbox(state.editorPhotos, idx);
    });
  });
}

async function submitInspectionForm(event) {
  event.preventDefault();
  const payload = collectFormPayload();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.inspection_date)) {
    $("fDate").setAttribute("aria-invalid", "true");
    $("fDateMsg").textContent = "请选择有效的巡检日期";
    $("fDateMsg").setAttribute("data-error", "true");
    $("fDate").focus();
    return;
  }

  const saveBtn = $("saveLogBtn");
  saveBtn.setAttribute("aria-busy", "true");
  saveBtn.disabled = true;

  try {
    let savedLog;
    if (state.editingLogId === null) {
      savedLog = await apiFetch("/api/logs", { method: "POST", body: payload });
    } else {
      savedLog = await apiFetch(`/api/logs/${state.editingLogId}`, { method: "PUT", body: payload });
    }

    // 1. Delete removed existing photos
    for (const pid of state.deletedPhotoIds) {
      await apiFetch(`/api/photos/${pid}`, { method: "DELETE" });
    }

    // 2. Patch modified captions on existing photos
    for (const p of state.editorPhotos) {
      if (p.kind === "existing" && p.caption.trim() !== (p.origCaption || "").trim()) {
        await apiFetch(`/api/photos/${p.id}`, { method: "PATCH", body: { caption: p.caption.trim() } });
      }
    }

    // 3. Upload newly added photos in one multipart batch
    const newPhotos = state.editorPhotos.filter((p) => p.kind === "new");
    if (newPhotos.length > 0) {
      const fd = new FormData();
      for (const np of newPhotos) {
        fd.append("files", np.file, np.file.name);
        fd.append("captions", np.caption.trim());
      }
      await apiFetch(`/api/logs/${savedLog.id}/photos`, { method: "POST", body: fd });
    }

    if (state.editingLogId === null) clearDraft();
    revokeNewPhotoUrls();
    showToast(state.editingLogId === null ? "巡检日志已保存" : "巡检日志已更新", "success");
    await openDetailView(savedLog.id);
  } catch (err) {
    showToast(err.message, "destructive");
  } finally {
    saveBtn.removeAttribute("aria-busy");
    saveBtn.disabled = false;
  }
}

// ===========================================================================
// Delete Log (Plan B Destructive Confirmation)
// ===========================================================================
function promptDeleteLog(logId, label) {
  state.pendingDeleteLogId = logId;
  $("deleteModalDesc").textContent = `确定要永久删除「${label}」的巡检日志及其所有现场照片吗？此操作无法撤销。`;
  // Plan B: initial focus strictly on [Cancel]
  openModal("deleteConfirmBackdrop", $("deleteCancelBtn"));
}

async function executeDeleteLog() {
  const id = state.pendingDeleteLogId;
  if (!id) return;
  const btn = $("deleteConfirmBtn");
  btn.setAttribute("aria-busy", "true");
  btn.disabled = true;
  try {
    await apiFetch(`/api/logs/${id}`, { method: "DELETE" });
    closeModal("deleteConfirmBackdrop");
    showToast("巡检日志已删除", "success");
    setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
    await loadLogs();
  } catch (err) {
    showToast(err.message, "destructive");
  } finally {
    btn.removeAttribute("aria-busy");
    btn.disabled = false;
    state.pendingDeleteLogId = null;
  }
}

// ===========================================================================
// Users Management (Admin Only)
// ===========================================================================
async function loadUsersView() {
  if (state.user?.role !== "admin") return;
  setActiveView("users", `系统管理 / <strong>人员管理</strong>`);
  try {
    const data = await apiFetch("/api/users");
    renderUsersTable(data.items || []);
  } catch (err) {
    showToast(err.message, "destructive");
  }
}

function renderUsersTable(users) {
  const tbody = $("usersTableBody");
  tbody.innerHTML = users
    .map((u) => {
      const roleBadge =
        u.role === "admin"
          ? `<span class="hig-badge" data-variant="accent">管理员</span>`
          : `<span class="hig-badge">值班人员</span>`;
      const statusBadge = u.is_active
        ? `<span class="hig-badge" data-variant="success">启用</span>`
        : `<span class="hig-badge" data-variant="destructive">已停用</span>`;
      const isSelf = u.id === state.user?.id;
      return `
        <tr>
          <td class="hig-mono hig-col-ellipsis">${escapeHtml(u.username)}</td>
          <td class="hig-col-ellipsis"><strong>${escapeHtml(u.display_name)}</strong></td>
          <td>${roleBadge}</td>
          <td>${statusBadge}</td>
          <td class="hig-tabular-nums hig-caption">${escapeHtml(u.created_at.slice(0, 16).replace("T", " "))}</td>
          <td>
            <div class="hig-actions">
              <button type="button" class="hig-btn" data-variant="ghost" data-size="sm" data-u-edit="${u.id}">编辑</button>
              <button type="button" class="hig-btn" data-variant="ghost" data-size="sm" data-u-reset="${u.id}">重置密码</button>
              ${
                !isSelf
                  ? `<button type="button" class="hig-btn" data-variant="ghost" data-size="sm" data-u-toggle="${u.id}">${u.is_active ? "停用" : "启用"}</button>`
                  : ""
              }
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-u-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const u = users.find((x) => x.id === Number(btn.getAttribute("data-u-edit")));
      if (u) openUserModal(u);
    });
  });
  tbody.querySelectorAll("[data-u-reset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const u = users.find((x) => x.id === Number(btn.getAttribute("data-u-reset")));
      if (u) openResetPwdModal(u);
    });
  });
  tbody.querySelectorAll("[data-u-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const u = users.find((x) => x.id === Number(btn.getAttribute("data-u-toggle")));
      if (!u) return;
      try {
        await apiFetch(`/api/users/${u.id}`, { method: "PATCH", body: { is_active: !u.is_active } });
        showToast(u.is_active ? `已停用账号 ${u.display_name}` : `已启用账号 ${u.display_name}`, "success");
        await loadUsersView();
      } catch (err) {
        showToast(err.message, "destructive");
      }
    });
  });
}

function openUserModal(user = null) {
  state.editingUserId = user ? user.id : null;
  $("userForm").reset();
  ["uUsernameMsg", "uDisplayNameMsg", "uPasswordMsg"].forEach((id) => {
    $(id).textContent = "";
    $(id).removeAttribute("data-error");
  });

  if (user) {
    $("userModalTitle").textContent = `编辑人员 · ${user.username}`;
    $("userSaveBtn").textContent = "保存人员";
    $("userUsernameField").hidden = true;
    $("userPasswordField").hidden = true;
    $("uDisplayName").value = user.display_name;
    $("uRole").value = user.role;
  } else {
    $("userModalTitle").textContent = "新增值班人员";
    $("userSaveBtn").textContent = "创建账号";
    $("userUsernameField").hidden = false;
    $("userPasswordField").hidden = false;
    $("uRole").value = "inspector";
  }
  openModal("userModalBackdrop", user ? $("uDisplayName") : $("uUsername"));
}

function openResetPwdModal(user) {
  state.resetPwdUserId = user.id;
  $("resetPwdForm").reset();
  $("resetNewPwdMsg").textContent = "";
  $("resetPwdTargetHint").textContent = `正在为「${user.display_name}（${user.username}）」重置密码，重置后其所有设备需重新登录。`;
  openModal("resetPwdBackdrop", $("resetNewPwd"));
}

// ===========================================================================
// Bootstrap & Event Wiring
// ===========================================================================
function wireEvents() {
  // Modal close buttons & backdrop clicks
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal")));
  });
  document.querySelectorAll(".hig-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd) closeModal(bd.id);
    });
  });

  // Theme toggles (pure UI toggle -> NO toast)
  $("themeToggleBtn").addEventListener("click", toggleTheme);
  $("loginThemeBtn").addEventListener("click", toggleTheme);

  // Sidebar collapse (pure UI toggle -> NO toast)
  $("collapseSidebarBtn").addEventListener("click", () => {
    const sb = $("sidebar");
    const collapsed = sb.getAttribute("data-collapsed") === "true";
    sb.setAttribute("data-collapsed", collapsed ? "false" : "true");
  });

  // Login form
  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = $("loginUsername").value.trim();
    const password = $("loginPassword").value;
    const remember_me = $("loginRemember").checked;
    $("loginFormMsg").textContent = "";
    $("loginFormMsg").removeAttribute("data-error");

    if (!username || !password) {
      $("loginFormMsg").textContent = "请输入登录账号与密码";
      $("loginFormMsg").setAttribute("data-error", "true");
      return;
    }

    const btn = $("loginSubmitBtn");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
    try {
      const res = await apiFetch("/api/auth/login", {
        method: "POST",
        body: { username, password, remember_me },
      });
      state.user = res.user;
      $("loginPassword").value = "";
      showAppShell();
      setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
      await loadLogs();
      showToast(`欢迎回来，${state.user.display_name}`, "success");
    } catch (err) {
      $("loginFormMsg").textContent = err.message;
      $("loginFormMsg").setAttribute("data-error", "true");
    } finally {
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  });

  // Logout
  const doLogout = async () => {
    closeModal("mobileAccountBackdrop");
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    state.user = null;
    showAuthView();
    showToast("已安全退出登录", "info");
  };
  $("sidebarLogoutBtn").addEventListener("click", doLogout);
  $("drawerLogoutBtn").addEventListener("click", doLogout);

  // Navigation items
  document.querySelectorAll("[data-nav]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const target = el.getAttribute("data-nav");
      if (target === "journal") {
        setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
        loadLogs();
      } else if (target === "editor") {
        openEditorView(null);
      } else if (target === "users") {
        loadUsersView();
      }
    });
  });

  document.querySelectorAll("[data-mobile-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-mobile-nav");
      if (target === "journal") {
        setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
        loadLogs();
      } else if (target === "editor") {
        openEditorView(null);
      }
    });
  });

  $("mobileAccountBtn").addEventListener("click", () => openModal("mobileAccountBackdrop"));
  $("drawerUsersBtn").addEventListener("click", () => {
    closeModal("mobileAccountBackdrop");
    loadUsersView();
  });
  $("drawerPwdBtn").addEventListener("click", () => {
    closeModal("mobileAccountBackdrop");
    openPasswordModal();
  });

  // Header & Banner buttons
  $("headerNewLogBtn").addEventListener("click", () => openEditorView(null));
  $("sidebarPwdBtn").addEventListener("click", openPasswordModal);
  $("bannerChangePwdBtn").addEventListener("click", openPasswordModal);

  // View mode tabs (pure UI toggle -> NO toast)
  $("viewModeTabs").querySelectorAll("button[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.viewMode = btn.getAttribute("data-mode");
      $("viewModeTabs").querySelectorAll("button[data-mode]").forEach((b) => {
        b.setAttribute("aria-selected", b === btn ? "true" : "false");
      });
      renderLogsCurrentMode();
    });
  });

  // Filters
  $("filterMonth").value = state.filters.month;
  $("filterMonth").addEventListener("change", () => {
    state.filters.month = $("filterMonth").value;
    state.filters.page = 1;
    loadLogs();
  });
  $("filterAllMonthsBtn").addEventListener("click", () => {
    state.filters.month = "";
    $("filterMonth").value = "";
    state.filters.page = 1;
    loadLogs();
  });
  $("filterStatus").addEventListener("change", () => {
    state.filters.status = $("filterStatus").value;
    state.filters.page = 1;
    loadLogs();
  });

  let searchTimer = null;
  $("filterSearch").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.filters.q = $("filterSearch").value;
      state.filters.page = 1;
      loadLogs();
    }, 280);
  });

  $("resetFilterBtn").addEventListener("click", () => {
    state.filters.month = currentMonthStr();
    state.filters.status = "all";
    state.filters.q = "";
    state.filters.page = 1;
    $("filterMonth").value = state.filters.month;
    $("filterStatus").value = "all";
    $("filterSearch").value = "";
    loadLogs();
  });

  $("pageSizeSelect").addEventListener("change", () => {
    state.filters.pageSize = Number($("pageSizeSelect").value);
    state.filters.page = 1;
    loadLogs();
  });

  $("exportCsvBtn").addEventListener("click", () => {
    const qs = new URLSearchParams();
    if (state.filters.month) qs.set("month", state.filters.month);
    qs.set("status", state.filters.status);
    if (state.filters.q.trim()) qs.set("q", state.filters.q.trim());
    window.location.href = `/api/logs/export.csv?${qs.toString()}`;
  });

  // Detail actions
  $("detailBackBtn").addEventListener("click", () => {
    setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
    loadLogs();
  });
  $("detailEditBtn").addEventListener("click", () => {
    if (state.currentDetail) openEditorView(state.currentDetail.id);
  });
  $("detailPrintBtn").addEventListener("click", () => window.print());
  $("detailDeleteBtn").addEventListener("click", () => {
    if (state.currentDetail) {
      promptDeleteLog(state.currentDetail.id, `${state.currentDetail.inspection_date} ${state.currentDetail.shift_label}`);
    }
  });
  $("deleteConfirmBtn").addEventListener("click", executeDeleteLog);

  // Editor actions
  $("setAllNormalBtn").addEventListener("click", () => {
    setAllChecksNormal();
    saveDraftDebounced();
    showToast("已将 16 项状态全部设为正常/干净/无", "success");
  });
  const backToJournal = () => {
    setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
    loadLogs();
  };
  $("editorBackBtn").addEventListener("click", backToJournal);
  $("cancelEditorBtn").addEventListener("click", backToJournal);
  $("discardDraftBtn").addEventListener("click", () => {
    clearDraft();
    resetFormDefaults();
    updateFormWeekday();
    showToast("已清空本地草稿", "info");
  });
  $("viewExistingDateLogBtn").addEventListener("click", () => {
    if (state.existingDateLogId) openDetailView(state.existingDateLogId);
  });

  $("fDate").addEventListener("change", () => {
    updateFormWeekday();
    checkDateDuplication($("fDate").value);
    saveDraftDebounced();
  });
  $("inspectionForm").addEventListener("input", saveDraftDebounced);
  $("inspectionForm").addEventListener("submit", submitInspectionForm);

  // Mobile dual photo upload inputs
  $("takePhotoBtn").addEventListener("click", () => $("cameraInput").click());
  $("pickGalleryBtn").addEventListener("click", () => $("galleryInput").click());
  $("cameraInput").addEventListener("change", async (e) => {
    await handleSelectedPhotoFiles(e.target.files);
    e.target.value = "";
  });
  $("galleryInput").addEventListener("change", async (e) => {
    await handleSelectedPhotoFiles(e.target.files);
    e.target.value = "";
  });

  // Lightbox controls & swipe
  $("lightboxPrevBtn").addEventListener("click", () => stepLightbox(-1));
  $("lightboxNextBtn").addEventListener("click", () => stepLightbox(1));
  $("lightboxStage").addEventListener("touchstart", (e) => {
    state.lightbox.touchStartX = e.changedTouches[0]?.clientX || 0;
  });
  $("lightboxStage").addEventListener("touchend", (e) => {
    const dx = (e.changedTouches[0]?.clientX || 0) - state.lightbox.touchStartX;
    if (Math.abs(dx) > 40) stepLightbox(dx > 0 ? -1 : 1);
  });

  // Self password form
  $("passwordForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const cur = $("pwdCurrent").value;
    const nw = $("pwdNew").value;
    const cf = $("pwdConfirm").value;
    ["pwdCurrentMsg", "pwdNewMsg", "pwdConfirmMsg"].forEach((id) => {
      $(id).textContent = "";
      $(id).removeAttribute("data-error");
    });

    if (nw.length < 6) {
      $("pwdNewMsg").textContent = "新密码至少 6 位字符";
      $("pwdNewMsg").setAttribute("data-error", "true");
      return;
    }
    if (nw !== cf) {
      $("pwdConfirmMsg").textContent = "两次输入的新密码不一致";
      $("pwdConfirmMsg").setAttribute("data-error", "true");
      return;
    }
    const btn = $("pwdSaveBtn");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
    try {
      const res = await apiFetch("/api/auth/password", {
        method: "PUT",
        body: { current_password: cur, new_password: nw },
      });
      state.user = res.user;
      syncUserChrome();
      closeModal("passwordModalBackdrop");
      showToast("登录密码已修改", "success");
    } catch (err) {
      $("pwdCurrentMsg").textContent = err.message;
      $("pwdCurrentMsg").setAttribute("data-error", "true");
    } finally {
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  });

  // Admin user create/edit
  $("openCreateUserBtn").addEventListener("click", () => openUserModal(null));
  $("userForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("userSaveBtn");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
    try {
      if (state.editingUserId === null) {
        await apiFetch("/api/users", {
          method: "POST",
          body: {
            username: $("uUsername").value.trim(),
            display_name: $("uDisplayName").value.trim(),
            password: $("uPassword").value,
            role: $("uRole").value,
          },
        });
        showToast("值班人员账号已创建", "success");
      } else {
        await apiFetch(`/api/users/${state.editingUserId}`, {
          method: "PATCH",
          body: {
            display_name: $("uDisplayName").value.trim(),
            role: $("uRole").value,
          },
        });
        showToast("人员信息已更新", "success");
      }
      closeModal("userModalBackdrop");
      await loadUsersView();
    } catch (err) {
      $("uDisplayNameMsg").textContent = err.message;
      $("uDisplayNameMsg").setAttribute("data-error", "true");
    } finally {
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  });

  // Admin reset password
  $("resetPwdForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const newPassword = $("resetNewPwd").value;
    if (newPassword.length < 6) {
      $("resetNewPwdMsg").textContent = "新密码至少 6 位字符";
      $("resetNewPwdMsg").setAttribute("data-error", "true");
      return;
    }
    const btn = $("resetPwdSaveBtn");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
    try {
      await apiFetch(`/api/users/${state.resetPwdUserId}/reset-password`, {
        method: "POST",
        body: { new_password: newPassword },
      });
      closeModal("resetPwdBackdrop");
      showToast("密码已重置，对方需使用新密码重新登录", "success");
    } catch (err) {
      $("resetNewPwdMsg").textContent = err.message;
      $("resetNewPwdMsg").setAttribute("data-error", "true");
    } finally {
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  });
}

function openPasswordModal() {
  $("passwordForm").reset();
  ["pwdCurrentMsg", "pwdNewMsg", "pwdConfirmMsg"].forEach((id) => {
    $(id).textContent = "";
    $(id).removeAttribute("data-error");
  });
  openModal("passwordModalBackdrop", $("pwdCurrent"));
}

async function initApp() {
  initTheme();
  mountCheckControls();
  initSidebarTooltip();
  wireEvents();

  try {
    const res = await apiFetch("/api/auth/me");
    state.user = res.user;
    showAppShell();
    setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
    await loadLogs();
  } catch {
    showAuthView();
  }
}

initApp();
