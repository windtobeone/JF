/**
 * 机房巡检手账 — Frontend Application v1.2.0 (ES Module)
 * Adheres strictly to docs/ARCHITECTURE.md and Web Admin HIG contracts.
 * Includes Multi-Room Dropdown & Admin Management, Hash Routing, Monthly Check-in Calendar,
 * Latest Readings Hints, Abnormal Note Guidance & Resolution Tracking, Photo Watermark +
 * Sequential Progress Upload, Monthly Batch A4 Print, and SVG Trend Charts.
 */

const WEEKDAYS_ZH = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const CAL_WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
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
const CHECK_BY_KEY = Object.fromEntries(ALL_CHECKS.map((c) => [c.key, c]));

const state = {
  user: null,
  rooms: [], // all rooms (active + inactive for historical filtering)
  pendingHash: "",
  view: "journal", // journal | detail | editor | rooms | users | print
  viewMode: "journal", // journal | table
  showCalendar: true,
  showTrends: false,
  selectedMissedDate: null,
  filters: {
    roomId: "",
    month: currentMonthStr(),
    date: "",
    status: "all",
    q: "",
    page: 1,
    pageSize: 20,
  },
  logsData: {
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    summary: { total_count: 0, abnormal_count: 0, pending_count: 0, photo_count: 0, today_count: 0 },
  },
  calendarData: { month: "", days: {} },
  trendsData: { month: "", points: [] },
  currentDetail: null,
  editingLogId: null,
  checkValues: {},
  editorPhotos: [], // { kind: 'existing'|'new', id?, file?, previewUrl, file_url?, caption, origCaption?, failed? }
  deletedPhotoIds: [],
  existingDateLogId: null,
  pendingDeleteTarget: null, // { type: 'log'|'room', id: number }
  editingRoomId: null,
  editingUserId: null,
  resetPwdUserId: null,
  lightbox: { photos: [], index: 0, touchStartX: 0 },
  activeModalId: null,
  lastFocusedEl: null,
};

const reqSeq = {
  logs: 0,
  calendar: 0,
  trends: 0,
  latestReadings: 0,
  checkDate: 0,
};

let searchTimer = null;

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
  const method = (options.method || "GET").toUpperCase();
  const baseHeaders = { ...(options.headers || {}) };
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    baseHeaders["X-Requested-With"] = "fetch";
  }
  const opts = { credentials: "same-origin", ...options, headers: baseHeaders };
  if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === "object") {
    opts.headers = { "Content-Type": "application/json", ...opts.headers };
    opts.body = JSON.stringify(opts.body);
  }
  const resp = await fetch(url, opts);
  if (resp.status === 401 && !url.includes("/api/auth/login")) {
    const resumeHash = window.location.hash || "#journal";
    resetSessionState();
    state.pendingHash = resumeHash;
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
// Single-Slot Toast (In-place replacement, max 1 visible)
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
  if (state.activeModalId && state.activeModalId !== backdropId) {
    closeModal(state.activeModalId, { restoreFocus: false });
  }
  const activeEl = document.activeElement;
  if (!activeEl || !activeEl.closest(".hig-backdrop")) {
    state.lastFocusedEl = activeEl;
  }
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

function closeModal(backdropId, { restoreFocus = true } = {}) {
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
    if (
      restoreFocus &&
      state.lastFocusedEl &&
      document.contains(state.lastFocusedEl) &&
      state.lastFocusedEl.offsetParent !== null &&
      typeof state.lastFocusedEl.focus === "function"
    ) {
      state.lastFocusedEl.focus();
    }
    if (restoreFocus) state.lastFocusedEl = null;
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
// Viewport-Pinned Floating Row Action Menu (Shared by Logs / Rooms / Users)
// ===========================================================================
function openFloatingMenu(anchorBtn, itemsSpec) {
  const menu = $("rowActionMenu");
  if (!menu) return;
  menu.innerHTML = itemsSpec
    .map((entry, idx) =>
      entry.divider
        ? `<div class="hig-menu-divider"></div>`
        : `<button type="button" class="hig-menu-item" ${entry.destructive ? 'data-variant="destructive"' : ""} data-menu-idx="${idx}">${escapeHtml(entry.label)}</button>`
    )
    .join("");
  menu.setAttribute("data-open", "true");

  const rect = anchorBtn.getBoundingClientRect();
  const menuW = 180;
  const approxH = itemsSpec.length * 36 + 16;
  const left = Math.min(Math.max(12, rect.right - menuW), window.innerWidth - menuW - 12);
  const top =
    rect.bottom + approxH + 8 > window.innerHeight
      ? Math.max(12, rect.top - approxH - 6)
      : rect.bottom + 6;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  menu.querySelectorAll("[data-menu-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const spec = itemsSpec[Number(btn.getAttribute("data-menu-idx"))];
      closeRowMenu();
      if (spec && typeof spec.onClick === "function") spec.onClick();
    });
  });
}

function openRowMenu(anchorBtn, logItem) {
  const itemsSpec = [{ label: "查看详情", onClick: () => navigateTo(`#log/${logItem.id}`) }];
  if (logItem.can_edit) {
    itemsSpec.push({ label: "编辑日志", onClick: () => navigateTo(`#edit/${logItem.id}`) });
  }
  if (logItem.can_delete) {
    itemsSpec.push({ divider: true });
    itemsSpec.push({
      label: "删除日志",
      destructive: true,
      onClick: () => promptDeleteLog(logItem.id, `${logItem.inspection_date} ${logItem.shift_label}`),
    });
  }
  openFloatingMenu(anchorBtn, itemsSpec);
}

function closeRowMenu() {
  const menu = $("rowActionMenu");
  if (menu) menu.removeAttribute("data-open");
}

document.addEventListener("click", (e) => {
  const menu = $("rowActionMenu");
  if (
    menu &&
    menu.getAttribute("data-open") === "true" &&
    !menu.contains(e.target) &&
    !e.target.closest("[data-row-more],[data-r-more],[data-u-more]")
  ) {
    closeRowMenu();
  }
});
window.addEventListener("scroll", closeRowMenu, true);

// ===========================================================================
// Hash Router (P0: Mobile Back Gesture & Shareable Links)
// ===========================================================================
function navigateTo(hash, replace = false) {
  const normalized = hash.startsWith("#") ? hash : `#${hash}`;
  if (window.location.hash === normalized) {
    handleHashRoute();
    return;
  }
  if (replace) {
    window.history.replaceState(null, "", normalized);
    handleHashRoute();
  } else {
    window.location.hash = normalized;
  }
}

async function handleHashRoute() {
  if (!state.user) return;
  if (state.activeModalId) closeModal(state.activeModalId);

  const raw = (window.location.hash || "#journal").replace(/^#/, "");
  const [route, arg] = raw.split("/");

  if (route === "log" && arg && /^\d+$/.test(arg)) {
    await openDetailView(Number(arg));
    return;
  }
  if (route === "create") {
    const presetDate = arg && /^\d{4}-\d{2}-\d{2}$/.test(arg) ? arg : null;
    await openEditorView(null, presetDate);
    return;
  }
  if (route === "edit" && arg && /^\d+$/.test(arg)) {
    await openEditorView(Number(arg), null);
    return;
  }
  if (route === "rooms") {
    if (state.user.role === "admin") {
      await loadRoomsView();
      return;
    }
    navigateTo("#journal", true);
    return;
  }
  if (route === "users") {
    if (state.user.role === "admin") {
      await loadUsersView();
      return;
    }
    navigateTo("#journal", true);
    return;
  }
  if (route === "print") {
    await openBatchPrintView();
    return;
  }

  setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
  await refreshJournalWorkspace();
}

// ===========================================================================
// Auth & View Switching
// ===========================================================================
function resetSessionState() {
  clearTimeout(draftTimer);
  draftTimer = null;
  clearTimeout(searchTimer);
  searchTimer = null;
  revokeNewPhotoUrls();
  closeRowMenu();
  if (state.activeModalId) closeModal(state.activeModalId, { restoreFocus: false });

  // Invalidate any in-flight async responses
  Object.keys(reqSeq).forEach((k) => {
    reqSeq[k] += 1;
  });

  state.user = null;
  state.rooms = [];
  state.currentDetail = null;
  state.editingLogId = null;
  state.editorPhotos = [];
  state.deletedPhotoIds = [];
  state.existingDateLogId = null;
  state.selectedMissedDate = null;
  state.pendingDeleteTarget = null;
  state.filters = {
    roomId: "",
    month: currentMonthStr(),
    date: "",
    status: "all",
    q: "",
    page: 1,
    pageSize: 20,
  };
  state.logsData = {
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    summary: { total_count: 0, abnormal_count: 0, pending_count: 0, photo_count: 0, today_count: 0 },
  };
  state.calendarData = { month: "", days: {} };
  state.trendsData = { month: "", points: [] };

  if ($("filterRoom")) $("filterRoom").innerHTML = '<option value="">全部机房</option>';
  if ($("filterMonth")) $("filterMonth").value = state.filters.month;
  if ($("filterStatus")) $("filterStatus").value = "all";
  if ($("filterSearch")) $("filterSearch").value = "";
  if ($("missedDayBanner")) $("missedDayBanner").hidden = true;
  if ($("activeDateChip")) $("activeDateChip").hidden = true;

  [
    "journalListWrap",
    "logsTableBody",
    "detailPaperContainer",
    "batchPrintContainer",
    "roomsTableBody",
    "usersTableBody",
    "calendarGrid",
    "trendsContent",
    "editorPhotoGrid",
  ].forEach((id) => {
    if ($(id)) $(id).innerHTML = "";
  });
}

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
  $("navRoomsItem").hidden = !isAdmin;
  $("navUsersItem").hidden = !isAdmin;
  $("mustChangePwdBanner").hidden = !u.must_change_password;

  $("drawerUserName").textContent = u.display_name;
  $("drawerUserMeta").textContent = `账号：${u.username} · ${isAdmin ? "系统管理员" : "值班人员"}`;
  $("drawerRoomsBtn").hidden = !isAdmin;
  $("drawerUsersBtn").hidden = !isAdmin;
}

function setActiveView(viewName, breadcrumbHtml) {
  state.view = viewName;
  closeRowMenu();
  document.body.dataset.printMode = viewName === "print" ? "batch" : "single";

  $("journalView").hidden = viewName !== "journal";
  $("detailView").hidden = viewName !== "detail";
  $("editorView").hidden = viewName !== "editor";
  $("batchPrintView").hidden = viewName !== "print";
  $("roomsView").hidden = viewName !== "rooms";
  $("usersView").hidden = viewName !== "users";
  $("mainContainer").setAttribute("data-layout", viewName === "editor" ? "form" : "default");
  $("headerBreadcrumb").innerHTML = breadcrumbHtml;

  document.querySelectorAll(".hig-sidebar [data-nav]").forEach((a) => {
    const nav = a.getAttribute("data-nav");
    if (nav === viewName || ((viewName === "detail" || viewName === "print") && nav === "journal")) {
      a.setAttribute("aria-current", "page");
    } else {
      a.removeAttribute("aria-current");
    }
  });

  document.querySelectorAll("[data-mobile-nav]").forEach((btn) => {
    const nav = btn.getAttribute("data-mobile-nav");
    if (nav === viewName || ((viewName === "detail" || viewName === "print") && nav === "journal")) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  });
  window.scrollTo({ top: 0, behavior: "instant" });
}

// ===========================================================================
// Rooms Cache & Select Sync (v1.2.0 Multi-Room)
// ===========================================================================
function roomStorageKey() {
  return state.user ? `jf_last_room_user_${state.user.id}` : "jf_last_room_anon";
}

function getActiveRooms() {
  return (state.rooms || []).filter((r) => r.is_active);
}

function getRoomById(roomId) {
  const num = Number(roomId);
  return (state.rooms || []).find((r) => r.id === num) || null;
}

function renderFilterRoomSelect() {
  const sel = $("filterRoom");
  if (!sel) return;
  const currentVal = state.filters.roomId || "";
  const opts = ['<option value="">全部机房</option>'];
  for (const r of state.rooms || []) {
    const suffix = r.is_active ? "" : "（已停用）";
    opts.push(`<option value="${r.id}">${escapeHtml(r.name)}${suffix}</option>`);
  }
  sel.innerHTML = opts.join("");
  sel.value = currentVal;
  if (sel.value !== currentVal) {
    state.filters.roomId = "";
    sel.value = "";
  }
}

async function loadRooms() {
  try {
    const res = await apiFetch("/api/rooms?include_inactive=true");
    state.rooms = res.items || [];
    renderFilterRoomSelect();
  } catch (err) {
    showToast(err.message, "destructive");
  }
}

function populateEditorRoomSelect(preferredRoomId = null, allowInactiveId = null) {
  const sel = $("fRoom");
  if (!sel) return;
  const active = getActiveRooms();
  const list = [...active];
  if (allowInactiveId !== null && !list.some((r) => r.id === Number(allowInactiveId))) {
    const inactiveRoom = getRoomById(allowInactiveId);
    if (inactiveRoom) list.push(inactiveRoom);
  }
  sel.innerHTML = list
    .map((r) => {
      const label = r.location ? `${r.name}（${r.location}）` : r.name;
      const suffix = r.is_active ? "" : " [已停用]";
      return `<option value="${r.id}">${escapeHtml(label)}${suffix}</option>`;
    })
    .join("");

  let chosen = preferredRoomId !== null && preferredRoomId !== "" ? String(preferredRoomId) : "";
  if (chosen && list.some((r) => String(r.id) === chosen)) {
    sel.value = chosen;
  } else if (list.length > 0) {
    sel.value = String(list[0].id);
  }
}

function getSelectedEditorRoomName() {
  const sel = $("fRoom");
  if (!sel || !sel.value) return "机房巡检";
  const r = getRoomById(sel.value);
  return r ? r.name : "机房巡检";
}

// ===========================================================================
// Journal Workspace Refresh (Logs + Calendar + Optional Trends)
// ===========================================================================
async function refreshJournalWorkspace() {
  syncDateChipUi();
  const tasks = [loadLogs()];
  if (state.showCalendar) tasks.push(loadCalendar());
  if (state.showTrends) tasks.push(loadTrends());
  await Promise.all(tasks);
}

function syncDateChipUi() {
  const chip = $("activeDateChip");
  if (!chip) return;
  if (state.filters.date) {
    $("activeDateChipText").textContent = `日期：${state.filters.date}`;
    chip.hidden = false;
  } else {
    chip.hidden = true;
  }
}

// ===========================================================================
// Monthly Check-in Calendar (P0)
// ===========================================================================
async function loadCalendar() {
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

function renderCalendarGrid() {
  const month = state.calendarData.month || state.filters.month || currentMonthStr();
  const daysMap = state.calendarData.days || {};
  const [yStr, mStr] = month.split("-");
  const year = Number(yStr);
  const monthNum = Number(mStr);
  const daysInMonth = new Date(year, monthNum, 0).getDate();
  const firstDow = (new Date(year, monthNum - 1, 1).getDay() + 6) % 7; // Monday = 0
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
    const isToday = ds === today;
    const isFuture = ds > today;
    const isSelected = state.filters.date === ds;

    let cellState = "missed";
    let dotTone = "missed";
    let subHtml = "";
    let ariaStatus = "漏检";

    if (info && info.count > 0) {
      checkedDays++;
      pendingTotal += info.pending_count || 0;
      if (info.pending_count > 0) {
        cellState = "pending";
        dotTone = "pending";
      } else if (info.resolved_count > 0) {
        cellState = "resolved";
        dotTone = "resolved";
      } else {
        cellState = "ok";
        dotTone = "ok";
      }
      ariaStatus = `已巡检 ${info.count} 次`;
      subHtml = `<span class="jf-cal-day-sub hig-tabular-nums"><i class="jf-cal-dot" data-tone="${dotTone}" style="margin:0;"></i>${info.count > 1 ? `×${info.count}` : ""}</span>`;
    } else if (isToday) {
      todayPending = true;
      cellState = "today-pending";
      ariaStatus = "今日未检";
      subHtml = `<span class="jf-cal-day-sub">未检</span>`;
    } else if (!isFuture) {
      missedDays++;
      ariaStatus = "漏检";
      subHtml = `<span class="jf-cal-day-sub">漏检</span>`;
    } else {
      cellState = "future";
      ariaStatus = "未来日期";
      subHtml = `<span class="jf-cal-day-sub">·</span>`;
    }

    cells.push(`
      <button type="button" class="jf-cal-cell" data-cal-date="${ds}" data-cal-count="${info ? info.count : 0}" data-state="${cellState}" data-today="${isToday}" data-future="${isFuture}" data-selected="${isSelected}" aria-label="${ds} ${ariaStatus}">
        <span class="jf-cal-day-num hig-tabular-nums">${d}</span>
        ${subHtml}
      </button>
    `);
  }

  const selectedRoom = state.filters.roomId ? getRoomById(state.filters.roomId) : null;
  const roomPrefix = selectedRoom ? `${selectedRoom.name} · ` : "";
  $("calendarTitle").textContent = `${roomPrefix}${year} 年 ${monthNum} 月打卡日历`;
  const todaySegment = todayPending ? " · 今日未检" : "";
  $("calendarSummary").textContent = `已巡检 ${checkedDays} 天 · 漏检 ${missedDays} 天${todaySegment} · 待闭环异常 ${pendingTotal} 条（点击日期快速筛选或补录）`;
  $("calendarGrid").innerHTML = cells.join("");

  $("calendarGrid").querySelectorAll("button[data-cal-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ds = btn.getAttribute("data-cal-date");
      const count = Number(btn.getAttribute("data-cal-count"));
      if (count > 0) {
        $("missedDayBanner").hidden = true;
        state.selectedMissedDate = null;
        state.filters.date = state.filters.date === ds ? "" : ds;
        state.filters.page = 1;
        syncDateChipUi();
        renderCalendarGrid();
        loadLogs();
      } else {
        state.selectedMissedDate = ds;
        const wk = computeWeekdayZh(ds);
        if (ds === today) {
          $("missedDayText").innerHTML = `<strong>今日（${escapeHtml(ds)} ${escapeHtml(wk)}）</strong> 尚未登记巡检，是否立即开始今日机房巡检？`;
          $("backfillDayBtn").textContent = "登记今日巡检";
        } else if (ds > today) {
          $("missedDayText").innerHTML = `<strong>${escapeHtml(ds)}（${escapeHtml(wk)}）</strong> 为未来日期，如需提前预填可点击右侧按钮。`;
          $("backfillDayBtn").textContent = "预填该日巡检";
        } else {
          $("missedDayText").innerHTML = `<strong>${escapeHtml(ds)}（${escapeHtml(wk)}）</strong> 暂无巡检记录，是否立即补录该日机房日志？`;
          $("backfillDayBtn").textContent = "补录该日巡检";
        }
        $("missedDayBanner").hidden = false;
      }
    });
  });
}

// ===========================================================================
// Trends Mini-Charts (P1: Pure SVG + HIG Tokens)
// ===========================================================================
async function loadTrends() {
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

function renderTrendsCharts() {
  const points = state.trendsData.points || [];
  const mount = $("trendsContent");
  const selectedRoom = state.filters.roomId ? getRoomById(state.filters.roomId) : null;
  const roomTag = selectedRoom ? `${selectedRoom.name} · ` : "全部机房 · ";
  const labelMonth = state.trendsData.month ? `${state.trendsData.month} 月度数据` : "近 31 条记录";
  $("trendsSubtitle").textContent = `${roomTag}${labelMonth} · 自动从温湿度及电表读数中提取数值趋势`;

  const envPts = points.filter((p) => p.env_temp !== null || p.env_humidity !== null);
  const powerPts = points.filter((p) => p.power_delta !== null);
  const meterPts = points.filter((p) => p.power_meter !== null);

  mount.innerHTML = `${buildEnvSvgCard(envPts)}${buildPowerSvgCard(powerPts, meterPts)}`;
}

function buildEnvSvgCard(pts) {
  if (pts.length < 2) {
    const single = pts[0];
    const hint = single
      ? `当前仅有 1 条有效温湿度读数（${single.date}：${single.env_temp ?? "-"}℃ / ${single.env_humidity ?? "-"}%），至少 2 条即可生成趋势曲线。`
      : "当前周期暂无可解析的机房温湿度数值，填报机房温度与湿度后自动生成曲线。";
    return `
      <div class="jf-chart-box">
        <div class="jf-chart-head"><h3 class="hig-card-title">机房温湿度趋势</h3></div>
        <p class="hig-caption" style="margin:0;">${escapeHtml(hint)}</p>
      </div>
    `;
  }

  const temps = pts.map((p) => p.env_temp).filter((v) => v !== null);
  const hums = pts.map((p) => p.env_humidity).filter((v) => v !== null);
  const tMin = temps.length ? Math.min(...temps) : 0;
  const tMax = temps.length ? Math.max(...temps) : 30;
  const hMin = hums.length ? Math.min(...hums) : 0;
  const hMax = hums.length ? Math.max(...hums) : 100;

  const w = 360;
  const h = 140;
  const padL = 28;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const xOf = (i) => padL + (pts.length === 1 ? innerW / 2 : (i / (pts.length - 1)) * innerW);
  const yOf = (val, minV, maxV) => {
    const span = maxV - minV || 10;
    const lo = minV - span * 0.15;
    const hi = maxV + span * 0.15;
    return padT + innerH - ((val - lo) / (hi - lo)) * innerH;
  };

  const tempCoords = pts
    .map((p, i) => (p.env_temp !== null ? { x: xOf(i), y: yOf(p.env_temp, tMin, tMax), p } : null))
    .filter(Boolean);
  const humCoords = pts
    .map((p, i) => (p.env_humidity !== null ? { x: xOf(i), y: yOf(p.env_humidity, hMin, hMax), p } : null))
    .filter(Boolean);

  const tempPath = tempCoords.map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const humPath = humCoords.map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");

  const firstDate = pts[0].date.slice(5);
  const lastDate = pts[pts.length - 1].date.slice(5);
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
        ${tempPath ? `<path class="jf-svg-line-temp" d="${tempPath}" />` : ""}
        ${humPath ? `<path class="jf-svg-line-hum" d="${humPath}" />` : ""}
        ${tempCoords
          .map(
            (c) =>
              `<circle class="jf-svg-dot-temp" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.2"><title>${escapeHtml(c.p.date)} 温度 ${c.p.env_temp}℃</title></circle>`
          )
          .join("")}
        ${humCoords
          .map(
            (c) =>
              `<circle class="jf-svg-dot-hum" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="2.8"><title>${escapeHtml(c.p.date)} 湿度 ${c.p.env_humidity}%</title></circle>`
          )
          .join("")}
        <text class="jf-svg-label hig-tabular-nums" x="${padL}" y="${h - 6}">${escapeHtml(firstDate)}</text>
        <text class="jf-svg-label hig-tabular-nums" x="${w - padR}" y="${h - 6}" text-anchor="end">${escapeHtml(lastDate)}</text>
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
    return `
      <div class="jf-chart-box">
        <div class="jf-chart-head"><h3 class="hig-card-title">电表增量趋势</h3></div>
        <p class="hig-caption" style="margin:0;">${escapeHtml(hint)}</p>
      </div>
    `;
  }

  const totalDelta = deltaPts.reduce((acc, p) => acc + (p.power_delta || 0), 0);
  const maxVal = Math.max(...deltaPts.map((p) => p.power_delta || 0), 1);

  const w = 360;
  const h = 140;
  const padL = 28;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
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

  const firstDate = deltaPts[0].date.slice(5);
  const lastDate = deltaPts[deltaPts.length - 1].date.slice(5);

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
        <text class="jf-svg-label hig-tabular-nums" x="${padL}" y="${h - 6}">${escapeHtml(firstDate)}</text>
        <text class="jf-svg-label hig-tabular-nums" x="${w - padR}" y="${h - 6}" text-anchor="end">${escapeHtml(lastDate)}</text>
      </svg>
      <div class="hig-caption">柱高表示相较上次抄表的用电增量（kWh），悬停可查看具体读数</div>
    </div>
  `;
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
    renderSummaryKpis(data.summary);
    renderLogsCurrentMode();
    renderPagination();
  } catch (err) {
    if (seq === reqSeq.logs) showToast(err.message, "destructive");
  }
}

function renderSummaryKpis(summary) {
  $("kpiTotal").textContent = String(summary?.total_count ?? 0);
  $("kpiAbnormal").textContent = String(summary?.pending_count ?? 0);
  $("kpiPhotos").textContent = String(summary?.photo_count ?? 0);
  $("kpiToday").textContent = String(summary?.today_count ?? 0);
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

// ===========================================================================
// Detail View & Reusable Paper Sheet Renderer (+ Abnormal Resolution + Batch Print)
// ===========================================================================
async function openDetailView(logId) {
  try {
    const detail = await apiFetch(`/api/logs/${logId}`);
    state.currentDetail = detail;
    renderDetailPaper(detail);
    $("detailMetaId").textContent = `日志 #${detail.id} · ${detail.room_name} · ${detail.inspection_date} ${detail.inspection_time}`;
    $("detailEditBtn").hidden = !detail.can_edit;
    $("detailDeleteBtn").hidden = !detail.can_delete;
    setActiveView("detail", `巡检管理 / 巡检手账 / <strong>${escapeHtml(detail.room_name)} · ${escapeHtml(detail.inspection_date)}</strong>`);
  } catch (err) {
    showToast(err.message, "destructive");
    navigateTo("#journal", true);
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

function buildPaperSheetHtml(d, { isBatch = false } = {}) {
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

  let resolutionHtml = "";
  if (d.abnormal_count > 0) {
    const isResolved = d.resolution_status === "resolved";
    const metaText = isResolved
      ? `已闭环 · 处理人：${escapeHtml(d.resolved_by_name || "值班员")} · ${(d.resolved_at || "").replace("T", " ")}`
      : `包含 ${d.abnormal_count} 项异常（${escapeHtml((d.abnormal_items || []).join("、"))}），当前处于待闭环跟进状态`;
    resolutionHtml = `
      <div class="jf-resolution-box" data-status="${isResolved ? "resolved" : "pending"}">
        <div>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
            <span class="hig-badge" data-variant="${isResolved ? "success" : "destructive"}">${isResolved ? "异常已闭环" : "异常待闭环"}</span>
            <span class="hig-caption hig-tabular-nums">${metaText}</span>
          </div>
          ${d.resolution_note ? `<div class="hig-body">处理说明：${escapeHtml(d.resolution_note)}</div>` : ""}
        </div>
        ${
          !isBatch
            ? `<div class="hig-actions jf-no-print">
                <button type="button" class="hig-btn" data-variant="${isResolved ? "secondary" : "primary"}" data-size="sm" id="openResolveModalBtn">${isResolved ? "更新闭环说明" : "标记异常已闭环"}</button>
              </div>`
            : ""
        }
      </div>
    `;
  }

  const photosHtml =
    d.photos && d.photos.length
      ? `
        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:var(--hig-space-3);">
            <h2 class="hig-card-title">巡检现场照片（<span class="hig-tabular-nums">${d.photos.length}</span> 张）</h2>
            ${!isBatch ? `<span class="hig-caption jf-no-print">点击图片可全屏缩放 / 左右滑动浏览</span>` : ""}
          </div>
          <div class="jf-gallery-grid">
            ${d.photos
              .map(
                (p, idx) => `
                  <figure class="jf-gallery-card" style="margin:0;">
                    <img src="${escapeHtml(p.thumb_url)}" alt="${escapeHtml(p.caption || p.original_name)}" ${!isBatch ? `data-lightbox-idx="${idx}"` : ""} loading="lazy" />
                    <figcaption class="hig-caption" style="word-break:break-word;">${escapeHtml(p.caption || p.original_name)}</figcaption>
                  </figure>
                `
              )
              .join("")}
          </div>
        </div>
      `
      : !isBatch
      ? `<div class="hig-card-subtle hig-caption">本次巡检未上传现场照片。</div>`
      : "";

  return `
    <div class="jf-paper-header">
      <h1 class="jf-paper-title">机 房 日 志</h1>
      <div class="jf-paper-meta hig-tabular-nums">
        <span>机房：<strong>${escapeHtml(d.room_name)}${d.room_location ? `（${escapeHtml(d.room_location)}）` : ""}</strong></span>
        <span>日期：<strong>${escapeHtml(formatDateZh(d.inspection_date))}</strong>（${escapeHtml(d.inspection_time)} · ${escapeHtml(d.shift_label)}）</span>
        <span>星期：<strong>${escapeHtml(d.weekday)}</strong></span>
        <span>天气：<strong>${escapeHtml(d.weather || "未填")}</strong></span>
        <span>温度：<strong>${escapeHtml(d.outdoor_temp || "未填")}</strong></span>
      </div>
    </div>

    ${resolutionHtml}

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
}

function renderDetailPaper(d) {
  const container = $("detailPaperContainer");
  container.innerHTML = buildPaperSheetHtml(d, { isBatch: false });

  container.querySelectorAll("[data-lightbox-idx]").forEach((img) => {
    img.addEventListener("click", () => openLightbox(d.photos, Number(img.getAttribute("data-lightbox-idx"))));
  });

  const resolveBtn = $("openResolveModalBtn");
  if (resolveBtn) {
    resolveBtn.addEventListener("click", () => {
      $("resolveStatusSelect").value = "resolved";
      $("resolveNoteInput").value = d.resolution_note || "";
      $("resolveNoteMsg").textContent = "";
      openModal("resolveModalBackdrop", $("resolveNoteInput"));
    });
  }
}

async function openBatchPrintView() {
  const qs = new URLSearchParams();
  if (state.filters.roomId) qs.set("room_id", state.filters.roomId);
  if (state.filters.month) qs.set("month", state.filters.month);
  qs.set("status", state.filters.status);
  if (state.filters.q.trim()) qs.set("q", state.filters.q.trim());
  qs.set("order", "asc");

  try {
    const res = await apiFetch(`/api/logs/batch-print?${qs.toString()}`);
    const items = res.items || [];
    const selectedRoom = state.filters.roomId ? getRoomById(state.filters.roomId) : null;
    const roomPrefix = selectedRoom ? `${selectedRoom.name} · ` : "";
    const scopeLabel = state.filters.month ? `${roomPrefix}${state.filters.month} 月度台账` : `${roomPrefix}全部筛选台账`;
    $("batchPrintTitle").textContent = `${scopeLabel} · 批量 A4 打印预览`;
    $("batchPrintSubtitle").textContent = `共 ${items.length} 篇《机房日志》（按日期正序排列，打印时自动分页装订）`;

    const container = $("batchPrintContainer");
    if (!items.length) {
      container.innerHTML = `<div class="hig-card jf-empty-state"><div class="hig-card-title">当前筛选条件下没有可打印的巡检日志</div></div>`;
    } else {
      container.innerHTML = items
        .map((d) => `<article class="jf-batch-sheet-item jf-paper-sheet">${buildPaperSheetHtml(d, { isBatch: true })}</article>`)
        .join("");
    }
    setActiveView("print", `巡检管理 / 巡检手账 / <strong>批量打印预览</strong>`);
  } catch (err) {
    showToast(err.message, "destructive");
    navigateTo("#journal", true);
  }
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
// Inspection Editor (Checks + Note Guidance + Latest Readings + Watermark + Sequential Upload)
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
            <input class="hig-input" data-size="sm" name="${item.noteKey}" id="f_${item.noteKey}" data-note-for="${item.key}" type="text" placeholder="备注（可选）" aria-label="${escapeHtml(item.label)}备注" />
          </div>
        `
      )
      .join("");
  }

  document.querySelectorAll(".jf-choice-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-check-key");
      const val = btn.getAttribute("data-check-val");
      setCheckValue(key, val, true);
      saveDraftDebounced();
    });
  });

  document.querySelectorAll("input[data-note-for]").forEach((input) => {
    input.addEventListener("input", () => {
      const key = input.getAttribute("data-note-for");
      syncNoteGuidance(key, false);
    });
  });
}

function syncNoteGuidance(key, focusIfEmpty = false) {
  const spec = CHECK_BY_KEY[key];
  if (!spec) return;
  const noteInput = $(`f_${spec.noteKey}`);
  if (!noteInput) return;
  const isBad = state.checkValues[key] === spec.bad;
  const isEmpty = !noteInput.value.trim();

  if (isBad && isEmpty) {
    noteInput.classList.add("jf-note-required");
    noteInput.placeholder = "请补充异常现象、设备编号或处理情况";
    if (focusIfEmpty) noteInput.focus();
  } else {
    noteInput.classList.remove("jf-note-required");
    noteInput.placeholder = isBad ? "已填写异常备注" : "备注（可选）";
  }
}

function setCheckValue(key, val, userInitiated = false) {
  state.checkValues[key] = val;
  document.querySelectorAll(`.jf-choice-btn[data-check-key="${key}"]`).forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-check-val") === val ? "true" : "false");
  });
  syncNoteGuidance(key, userInitiated);
}

function setAllChecksNormal() {
  for (const item of ALL_CHECKS) {
    setCheckValue(item.key, item.ok, false);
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

function clearLatestReadingHints() {
  ["fEnvTempMsg", "fEnvHumidityMsg", "fVoltageMsg", "fCurrentMsg", "fMeterMsg"].forEach((id) => {
    const el = $(id);
    if (el) el.textContent = "";
  });
}

async function loadLatestReadingHints(roomId = null) {
  const seq = ++reqSeq.latestReadings;
  clearLatestReadingHints();
  const qs = roomId ? `?room_id=${encodeURIComponent(roomId)}` : "";
  try {
    const res = await apiFetch(`/api/logs/latest-readings${qs}`);
    if (seq !== reqSeq.latestReadings || !res?.found) return;
    const mapping = [
      ["env_temp", "fEnvTempMsg"],
      ["env_humidity", "fEnvHumidityMsg"],
      ["power_voltage", "fVoltageMsg"],
      ["power_current", "fCurrentMsg"],
      ["power_meter", "fMeterMsg"],
    ];
    for (const [field, elId] of mapping) {
      const val = res[field];
      const dt = res[`${field}_date`];
      if (val && $(elId)) {
        const shortDt = dt ? dt.slice(5) : "";
        $(elId).textContent = `上次${shortDt ? `(${shortDt})` : ""}：${val}`;
      }
    }
  } catch {
    // non-critical helper hint
  }
}

async function openEditorView(logId = null, presetDate = null) {
  if (!state.rooms.length) await loadRooms();
  revokeNewPhotoUrls();
  state.editingLogId = logId;
  state.editorPhotos = [];
  state.deletedPhotoIds = [];
  state.existingDateLogId = null;
  $("sameDateBanner").hidden = true;
  $("draftBanner").hidden = true;
  $("uploadProgressWrap").hidden = true;
  $("fDateMsg").textContent = "";
  $("fDateMsg").removeAttribute("data-error");
  $("fDate").removeAttribute("aria-invalid");
  $("fRoomMsg").textContent = "选择本次巡检的机房位置";
  $("fRoomMsg").removeAttribute("data-error");
  $("fRoom").removeAttribute("aria-invalid");

  const savedWm = localStorage.getItem("jf_watermark");
  $("watermarkSwitch").checked = savedWm === null ? true : savedWm === "1";

  const isAdmin = state.user?.role === "admin";
  $("fDutyOfficer").readOnly = !isAdmin;
  $("fDutyOfficerMsg").textContent = isAdmin
    ? "管理员可调整代班签名，后台仍自动记录真实提交账号"
    : "自动代入当前登录账号姓名（提交后绑定本人签名）";

  if (logId === null) {
    $("editorTitle").textContent = presetDate ? `补录巡检日志（${presetDate}）` : "新增机房巡检日志";
    $("saveLogBtn").textContent = "保存日志";
    const filterRoom = state.filters.roomId && getRoomById(state.filters.roomId)?.is_active ? state.filters.roomId : null;
    const savedRoom = localStorage.getItem(roomStorageKey());
    populateEditorRoomSelect(filterRoom || savedRoom);
    resetFormDefaults(presetDate);

    if (!presetDate) {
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
    }
    // Ensure valid room selected after reset/draft
    if (!$("fRoom").value) populateEditorRoomSelect(filterRoom || savedRoom);
    updateFormWeekday();
    renderEditorPhotos();
    setActiveView("editor", `巡检管理 / <strong>${presetDate ? `补录 ${escapeHtml(presetDate)}` : "新增巡检"}</strong>`);
    const curRoomId = $("fRoom").value;
    checkDateDuplication($("fDate").value, curRoomId);
    loadLatestReadingHints(curRoomId);
  } else {
    clearLatestReadingHints();
    try {
      const detail = await apiFetch(`/api/logs/${logId}`);
      $("editorTitle").textContent = `编辑巡检日志 #${detail.id}`;
      $("saveLogBtn").textContent = "保存修改";
      populateEditorRoomSelect(detail.room_id, detail.room_id);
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
      navigateTo("#journal", true);
    }
  }
}

function resetFormDefaults(presetDate = null) {
  const prevRoomVal = $("fRoom").value;
  $("inspectionForm").reset();
  if (prevRoomVal) $("fRoom").value = prevRoomVal;
  $("fDate").value = presetDate || todayDateStr();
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
    setCheckValue(item.key, data[item.key] || item.ok, false);
  }
}

function collectFormPayload() {
  const form = $("inspectionForm");
  const payload = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.name === "room_id") {
      payload.room_id = el.value ? Number(el.value) : null;
    } else {
      payload[el.name] = el.value.trim();
    }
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

async function checkDateDuplication(dateStr, roomId = null) {
  const seq = ++reqSeq.checkDate;
  if (state.editingLogId !== null || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    $("sameDateBanner").hidden = true;
    return;
  }
  const qs = new URLSearchParams({ date: dateStr });
  if (roomId) qs.set("room_id", String(roomId));
  try {
    const res = await apiFetch(`/api/logs/check-date?${qs.toString()}`);
    if (seq !== reqSeq.checkDate) return;
    if (res.count > 0) {
      const latest = res.logs[0];
      state.existingDateLogId = latest.id;
      const roomLabel = latest.room_name ? `「${escapeHtml(latest.room_name)}」` : "";
      $("sameDateBannerText").innerHTML = `<strong>${roomLabel}当日已有 ${res.count} 条记录：</strong>最近一条为 ${escapeHtml(latest.inspection_time)}「${escapeHtml(latest.shift_label)}」（值班：${escapeHtml(latest.duty_officer)}）。常规巡检可直接查看，特殊情况可切换班次继续新增。`;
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
// Client-Side Image Compression + Optional Watermark + Sequential Upload
// ===========================================================================
function buildWatermarkText() {
  const dateStr = $("fDate")?.value || todayDateStr();
  const timeStr = $("fTime")?.value || currentTimeStr();
  const roomName = getSelectedEditorRoomName();
  const officer = $("fDutyOfficer")?.value || state.user?.display_name || "值班员";
  return `${dateStr} ${timeStr} · ${roomName} · 值班：${officer}`;
}

async function compressImageFile(file, { maxEdge = 1920, quality = 0.82, watermarkText = "" } = {}) {
  if (!file.type.startsWith("image/")) {
    throw new Error(`文件 ${file.name} 不是有效图片`);
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) {
    return file;
  }
  try {
    const { width, height } = bitmap;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    if (!watermarkText && scale === 1 && file.size <= 500 * 1024 && ["image/jpeg", "image/webp", "image/png"].includes(file.type)) {
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    // Optional inspection timestamp & officer watermark
    if (watermarkText) {
      const fontSize = Math.max(15, Math.round(Math.min(targetW, targetH) * 0.026));
      const padX = Math.round(fontSize * 0.75);
      const padY = Math.round(fontSize * 0.45);
      const margin = Math.round(fontSize * 0.9);
      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
      const textW = ctx.measureText(watermarkText).width;
      const boxW = Math.min(targetW - margin * 2, textW + padX * 2);
      const boxH = fontSize + padY * 2;
      const bx = targetW - boxW - margin;
      const by = targetH - boxH - margin;

      ctx.fillStyle = "rgba(0, 0, 0, 0.56)";
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
      ctx.textBaseline = "middle";
      ctx.fillText(watermarkText, bx + padX, by + boxH / 2, boxW - padX * 2);
    }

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

  const watermarkText = $("watermarkSwitch").checked ? buildWatermarkText() : "";
  for (const rawFile of slice) {
    try {
      const compressed = await compressImageFile(rawFile, { watermarkText });
      const previewUrl = URL.createObjectURL(compressed);
      state.editorPhotos.push({
        kind: "new",
        file: compressed,
        previewUrl,
        caption: "",
        original_name: compressed.name,
        failed: false,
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
          ${p.failed ? `<span class="jf-photo-status-tag">${escapeHtml(p.errorMsg || "上传失败")}，重新点击保存即可续传</span>` : ""}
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

function updateUploadProgress(done, total) {
  const wrap = $("uploadProgressWrap");
  if (total <= 0) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const pct = Math.round((done / total) * 100);
  $("uploadProgressText").textContent = done < total ? `正在上传现场照片 ${done + 1} / ${total}...` : `全部 ${total} 张照片上传完成`;
  $("uploadProgressPct").textContent = `${pct}%`;
  $("uploadProgressFill").style.width = `${pct}%`;
}

async function submitInspectionForm(event) {
  event.preventDefault();
  const payload = collectFormPayload();

  if (!payload.room_id) {
    $("fRoom").setAttribute("aria-invalid", "true");
    $("fRoomMsg").textContent = "请选择本次巡检的机房位置";
    $("fRoomMsg").setAttribute("data-error", "true");
    $("fRoom").focus();
    return;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.inspection_date)) {
    $("fDate").setAttribute("aria-invalid", "true");
    $("fDateMsg").textContent = "请选择有效的巡检日期";
    $("fDateMsg").setAttribute("data-error", "true");
    $("fDate").focus();
    return;
  }

  $("fTime").removeAttribute("aria-invalid");
  $("fTimeMsg").textContent = "";
  $("fTimeMsg").removeAttribute("data-error");
  if (!/^\d{2}:\d{2}$/.test(payload.inspection_time)) {
    $("fTime").setAttribute("aria-invalid", "true");
    $("fTimeMsg").textContent = "请选择有效的巡检时间";
    $("fTimeMsg").setAttribute("data-error", "true");
    $("fTime").focus();
    return;
  }

  // Highlight any abnormal items missing remarks (non-blocking guidance)
  let missingAbnormalNoteCount = 0;
  for (const item of ALL_CHECKS) {
    if (payload[item.key] === item.bad && !payload[item.noteKey]) {
      missingAbnormalNoteCount++;
      syncNoteGuidance(item.key, false);
    }
  }

  const saveBtn = $("saveLogBtn");
  saveBtn.setAttribute("aria-busy", "true");
  saveBtn.disabled = true;

  try {
    let savedLog;
    const wasCreate = state.editingLogId === null;
    if (wasCreate) {
      if (payload.room_id) localStorage.setItem(roomStorageKey(), String(payload.room_id));
      savedLog = await apiFetch("/api/logs", { method: "POST", body: payload });
      // Promote to edit mode immediately so if photo upload fails partway, retry will update instead of duplicating
      state.editingLogId = savedLog.id;
      $("editorTitle").textContent = `编辑巡检日志 #${savedLog.id}`;
      $("saveLogBtn").textContent = "保存修改";
      clearDraft();
    } else {
      savedLog = await apiFetch(`/api/logs/${state.editingLogId}`, { method: "PUT", body: payload });
    }

    // 1. Delete removed existing photos
    while (state.deletedPhotoIds.length > 0) {
      const pid = state.deletedPhotoIds[0];
      await apiFetch(`/api/photos/${pid}`, { method: "DELETE" });
      state.deletedPhotoIds.shift();
    }

    // 2. Patch modified captions on existing photos
    for (const p of state.editorPhotos) {
      if (p.kind === "existing" && p.caption.trim() !== (p.origCaption || "").trim()) {
        await apiFetch(`/api/photos/${p.id}`, { method: "PATCH", body: { caption: p.caption.trim() } });
        p.origCaption = p.caption.trim();
      }
    }

    // 3. Sequential per-photo upload with live progress & resilient partial retry
    const newPhotos = state.editorPhotos.filter((p) => p.kind === "new");
    let failedCount = 0;
    if (newPhotos.length > 0) {
      updateUploadProgress(0, newPhotos.length);
      for (let i = 0; i < newPhotos.length; i++) {
        const np = newPhotos[i];
        try {
          const fd = new FormData();
          fd.append("files", np.file, np.file.name);
          fd.append("captions", np.caption.trim());
          const res = await apiFetch(`/api/logs/${savedLog.id}/photos`, { method: "POST", body: fd });
          const created = res.photos?.[0];
          if (created) {
            if (np.previewUrl) URL.revokeObjectURL(np.previewUrl);
            np.kind = "existing";
            np.id = created.id;
            np.previewUrl = created.thumb_url;
            np.file_url = created.file_url;
            np.origCaption = created.caption || "";
            np.failed = false;
            np.errorMsg = "";
            delete np.file;
          }
        } catch (err) {
          np.failed = true;
          np.errorMsg = err?.message || "上传失败";
          failedCount++;
        }
        updateUploadProgress(i + 1, newPhotos.length);
      }
    }

    if (failedCount > 0) {
      renderEditorPhotos();
      showToast(`日志已保存，但有 ${failedCount} 张照片上传失败，请重新点击「保存修改」续传`, "warning");
      return;
    }

    const extraHint = missingAbnormalNoteCount > 0 ? `（另有 ${missingAbnormalNoteCount} 项异常未填备注，可随时补充）` : "";
    showToast(`${wasCreate ? "巡检日志已保存" : "巡检日志已更新"}${extraHint}`, missingAbnormalNoteCount > 0 ? "warning" : "success");
    navigateTo(`#log/${savedLog.id}`, true);
  } catch (err) {
    showToast(err.message, "destructive");
  } finally {
    saveBtn.removeAttribute("aria-busy");
    saveBtn.disabled = false;
  }
}

// ===========================================================================
// Plan B Destructive Confirmation (Log / Empty Room)
// ===========================================================================
function promptDeleteLog(logId, label) {
  state.pendingDeleteTarget = { type: "log", id: logId };
  $("deleteModalTitle").textContent = "删除巡检日志";
  $("deleteModalDesc").textContent = `确定要永久删除「${label}」的巡检日志及其所有现场照片吗？此操作无法撤销。`;
  openModal("deleteConfirmBackdrop", $("deleteCancelBtn"));
}

function promptDeleteRoom(room) {
  state.pendingDeleteTarget = { type: "room", id: room.id };
  $("deleteModalTitle").textContent = "删除机房位置";
  $("deleteModalDesc").textContent = `确定要永久删除空闲机房「${room.name}」吗？此操作无法撤销。`;
  openModal("deleteConfirmBackdrop", $("deleteCancelBtn"));
}

async function executeDeleteTarget() {
  const target = state.pendingDeleteTarget;
  if (!target) return;
  const btn = $("deleteConfirmBtn");
  btn.setAttribute("aria-busy", "true");
  btn.disabled = true;
  try {
    if (target.type === "log") {
      await apiFetch(`/api/logs/${target.id}`, { method: "DELETE" });
      closeModal("deleteConfirmBackdrop");
      showToast("巡检日志已删除", "success");
      navigateTo("#journal", true);
    } else if (target.type === "room") {
      await apiFetch(`/api/rooms/${target.id}`, { method: "DELETE" });
      closeModal("deleteConfirmBackdrop");
      showToast("机房位置已删除", "success");
      await loadRooms();
      await loadRoomsView();
    }
  } catch (err) {
    showToast(err.message, "destructive");
  } finally {
    btn.removeAttribute("aria-busy");
    btn.disabled = false;
    state.pendingDeleteTarget = null;
  }
}

// ===========================================================================
// Rooms Management (Admin Only)
// ===========================================================================
async function loadRoomsView() {
  if (state.user?.role !== "admin") return;
  setActiveView("rooms", `系统管理 / <strong>机房管理</strong>`);
  await loadRooms();
  renderRoomsTable(state.rooms);
}

function renderRoomsTable(rooms) {
  const tbody = $("roomsTableBody");
  if (!rooms.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--hig-text-secondary);height:84px;">暂无机房配置</td></tr>`;
    return;
  }
  tbody.innerHTML = rooms
    .map((r) => {
      const statusBadge = r.is_active
        ? `<span class="hig-badge" data-variant="success">启用</span>`
        : `<span class="hig-badge" data-variant="destructive">已停用</span>`;
      const canDelete = r.log_count === 0;
      return `
        <tr>
          <td class="hig-col-num">${r.sort_order}</td>
          <td class="hig-col-ellipsis"><strong>${escapeHtml(r.name)}</strong></td>
          <td class="hig-col-ellipsis hig-caption">${escapeHtml(r.location || "—")}</td>
          <td class="hig-col-num">${r.log_count}</td>
          <td>${statusBadge}</td>
          <td>
            <div class="hig-actions">
              <button type="button" class="hig-btn" data-variant="ghost" data-size="sm" data-r-edit="${r.id}">编辑</button>
              <button type="button" class="hig-btn" data-variant="ghost" data-size="sm" data-r-toggle="${r.id}">${r.is_active ? "停用" : "启用"}</button>
              ${
                canDelete
                  ? `<button type="button" class="hig-btn hig-btn-icon" data-variant="ghost" data-size="sm" data-r-more="${r.id}" aria-label="更多操作">···</button>`
                  : ""
              }
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-r-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = rooms.find((x) => x.id === Number(btn.getAttribute("data-r-edit")));
      if (r) openRoomModal(r);
    });
  });
  tbody.querySelectorAll("[data-r-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const r = rooms.find((x) => x.id === Number(btn.getAttribute("data-r-toggle")));
      if (!r) return;
      try {
        await apiFetch(`/api/rooms/${r.id}`, { method: "PATCH", body: { is_active: !r.is_active } });
        showToast(r.is_active ? `已停用机房「${r.name}」` : `已启用机房「${r.name}」`, "success");
        await loadRoomsView();
      } catch (err) {
        showToast(err.message, "destructive");
      }
    });
  });
  tbody.querySelectorAll("[data-r-more]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const r = rooms.find((x) => x.id === Number(btn.getAttribute("data-r-more")));
      if (r) {
        openFloatingMenu(btn, [
          { label: "删除空闲机房", destructive: true, onClick: () => promptDeleteRoom(r) },
        ]);
      }
    });
  });
}

function openRoomModal(room = null) {
  state.editingRoomId = room ? room.id : null;
  $("roomForm").reset();
  $("rNameMsg").textContent = "显示在填报下拉框与《机房日志》抬头中";
  $("rNameMsg").removeAttribute("data-error");
  $("rLocationMsg").textContent = "";
  $("rLocationMsg").removeAttribute("data-error");

  if (room) {
    $("roomModalTitle").textContent = `编辑机房 · ${room.name}`;
    $("roomSaveBtn").textContent = "保存机房";
    $("rName").value = room.name;
    $("rLocation").value = room.location || "";
    $("rSortOrder").value = String(room.sort_order ?? 0);
  } else {
    $("roomModalTitle").textContent = "新增机房位置";
    $("roomSaveBtn").textContent = "创建机房";
    $("rSortOrder").value = String(state.rooms.length * 10);
  }
  openModal("roomModalBackdrop", $("rName"));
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
                  ? `<button type="button" class="hig-btn hig-btn-icon" data-variant="ghost" data-size="sm" data-u-more="${u.id}" aria-label="更多操作">···</button>`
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
  tbody.querySelectorAll("[data-u-more]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const u = users.find((x) => x.id === Number(btn.getAttribute("data-u-more")));
      if (!u) return;
      openFloatingMenu(btn, [
        {
          label: u.is_active ? "停用账号" : "启用账号",
          destructive: u.is_active,
          onClick: async () => {
            try {
              await apiFetch(`/api/users/${u.id}`, { method: "PATCH", body: { is_active: !u.is_active } });
              showToast(u.is_active ? `已停用账号 ${u.display_name}` : `已启用账号 ${u.display_name}`, "success");
              await loadUsersView();
            } catch (err) {
              showToast(err.message, "destructive");
            }
          },
        },
      ]);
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
  window.addEventListener("hashchange", handleHashRoute);

  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal")));
  });
  document.querySelectorAll(".hig-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd) closeModal(bd.id);
    });
  });

  // Pure UI toggles (NO Toast)
  $("themeToggleBtn").addEventListener("click", toggleTheme);
  $("loginThemeBtn").addEventListener("click", toggleTheme);
  $("collapseSidebarBtn").addEventListener("click", () => {
    const sb = $("sidebar");
    sb.setAttribute("data-collapsed", sb.getAttribute("data-collapsed") === "true" ? "false" : "true");
  });

  $("toggleCalendarBtn").addEventListener("click", () => {
    state.showCalendar = !state.showCalendar;
    $("calendarPanel").hidden = !state.showCalendar;
    $("toggleCalendarBtn").textContent = state.showCalendar ? "隐藏日历" : "打卡日历";
    $("toggleCalendarBtn").setAttribute("aria-expanded", String(state.showCalendar));
    if (state.showCalendar) loadCalendar();
  });

  $("toggleTrendsBtn").addEventListener("click", () => {
    state.showTrends = !state.showTrends;
    $("trendsPanel").hidden = !state.showTrends;
    $("toggleTrendsBtn").textContent = state.showTrends ? "隐藏趋势" : "趋势图表";
    $("toggleTrendsBtn").setAttribute("aria-expanded", String(state.showTrends));
    if (state.showTrends) loadTrends();
  });

  $("backfillDayBtn").addEventListener("click", () => {
    const target = state.selectedMissedDate;
    $("missedDayBanner").hidden = true;
    if (!target || target === todayDateStr()) {
      navigateTo("#create");
    } else {
      navigateTo(`#create/${target}`);
    }
  });
  $("dismissMissedDayBtn").addEventListener("click", () => {
    $("missedDayBanner").hidden = true;
    state.selectedMissedDate = null;
  });

  $("clearDateFilterBtn").addEventListener("click", () => {
    state.filters.date = "";
    state.filters.page = 1;
    syncDateChipUi();
    renderCalendarGrid();
    loadLogs();
  });

  // Login form
  ["loginUsername", "loginPassword"].forEach((id) => {
    $(id).addEventListener("input", () => {
      $(id).removeAttribute("aria-invalid");
      $(`${id}Msg`).textContent = "";
      $(`${id}Msg`).removeAttribute("data-error");
    });
  });
  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = $("loginUsername").value.trim();
    const password = $("loginPassword").value;
    const remember_me = $("loginRemember").checked;
    ["loginUsernameMsg", "loginPasswordMsg", "loginFormMsg"].forEach((id) => {
      $(id).textContent = "";
      $(id).removeAttribute("data-error");
    });
    $("loginUsername").removeAttribute("aria-invalid");
    $("loginPassword").removeAttribute("aria-invalid");

    if (!username) {
      $("loginUsername").setAttribute("aria-invalid", "true");
      $("loginUsernameMsg").textContent = "请输入登录账号";
      $("loginUsernameMsg").setAttribute("data-error", "true");
      $("loginUsername").focus();
      return;
    }
    if (!password) {
      $("loginPassword").setAttribute("aria-invalid", "true");
      $("loginPasswordMsg").textContent = "请输入登录密码";
      $("loginPasswordMsg").setAttribute("data-error", "true");
      $("loginPassword").focus();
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
      await loadRooms();
      const targetHash = state.pendingHash || window.location.hash || "#journal";
      state.pendingHash = "";
      navigateTo(targetHash, true);
      showToast(`欢迎回来，${state.user.display_name}`, "success");
    } catch (err) {
      $("loginFormMsg").textContent = err.message;
      $("loginFormMsg").setAttribute("data-error", "true");
    } finally {
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  });

  const doLogout = async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    resetSessionState();
    state.pendingHash = "";
    window.history.replaceState(null, "", "#journal");
    showAuthView();
    showToast("已安全退出登录", "info");
  };
  $("sidebarLogoutBtn").addEventListener("click", doLogout);
  $("drawerLogoutBtn").addEventListener("click", doLogout);

  // Navigation via Hash Router
  document.querySelectorAll("[data-nav]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const target = el.getAttribute("data-nav");
      if (target === "journal") navigateTo("#journal");
      else if (target === "editor") navigateTo("#create");
      else if (target === "rooms") navigateTo("#rooms");
      else if (target === "users") navigateTo("#users");
    });
  });

  document.querySelectorAll("[data-mobile-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-mobile-nav");
      if (target === "journal") navigateTo("#journal");
      else if (target === "editor") navigateTo("#create");
    });
  });

  $("mobileAccountBtn").addEventListener("click", () => openModal("mobileAccountBackdrop"));
  $("drawerRoomsBtn").addEventListener("click", () => {
    closeModal("mobileAccountBackdrop");
    navigateTo("#rooms");
  });
  $("drawerUsersBtn").addEventListener("click", () => {
    closeModal("mobileAccountBackdrop");
    navigateTo("#users");
  });
  $("drawerPwdBtn").addEventListener("click", () => {
    closeModal("mobileAccountBackdrop", { restoreFocus: false });
    openPasswordModal();
  });

  $("headerNewLogBtn").addEventListener("click", () => navigateTo("#create"));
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
  $("filterRoom").addEventListener("change", () => {
    state.filters.roomId = $("filterRoom").value;
    state.filters.date = "";
    state.filters.page = 1;
    $("missedDayBanner").hidden = true;
    refreshJournalWorkspace();
  });
  $("filterMonth").value = state.filters.month;
  $("filterMonth").addEventListener("change", () => {
    state.filters.month = $("filterMonth").value;
    state.filters.date = "";
    state.filters.page = 1;
    $("missedDayBanner").hidden = true;
    refreshJournalWorkspace();
  });
  $("filterAllMonthsBtn").addEventListener("click", () => {
    state.filters.month = "";
    state.filters.date = "";
    $("filterMonth").value = "";
    state.filters.page = 1;
    $("missedDayBanner").hidden = true;
    refreshJournalWorkspace();
  });
  $("filterStatus").addEventListener("change", () => {
    state.filters.status = $("filterStatus").value;
    state.filters.page = 1;
    loadLogs();
  });

  $("filterSearch").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.filters.q = $("filterSearch").value;
      state.filters.page = 1;
      loadLogs();
    }, 280);
  });

  $("resetFilterBtn").addEventListener("click", () => {
    state.filters.roomId = "";
    state.filters.month = currentMonthStr();
    state.filters.date = "";
    state.filters.status = "all";
    state.filters.q = "";
    state.filters.page = 1;
    $("filterRoom").value = "";
    $("filterMonth").value = state.filters.month;
    $("filterStatus").value = "all";
    $("filterSearch").value = "";
    $("missedDayBanner").hidden = true;
    refreshJournalWorkspace();
  });

  $("pageSizeSelect").addEventListener("change", () => {
    state.filters.pageSize = Number($("pageSizeSelect").value);
    state.filters.page = 1;
    loadLogs();
  });

  $("batchPrintBtn").addEventListener("click", () => navigateTo("#print"));
  $("triggerBatchPrintBtn").addEventListener("click", () => window.print());
  $("batchPrintBackBtn").addEventListener("click", () => navigateTo("#journal"));

  $("exportCsvBtn").addEventListener("click", () => {
    const qs = new URLSearchParams();
    if (state.filters.roomId) qs.set("room_id", state.filters.roomId);
    if (state.filters.month) qs.set("month", state.filters.month);
    qs.set("status", state.filters.status);
    if (state.filters.q.trim()) qs.set("q", state.filters.q.trim());
    window.location.href = `/api/logs/export.csv?${qs.toString()}`;
  });

  // Detail actions
  $("detailBackBtn").addEventListener("click", () => navigateTo("#journal"));
  $("detailEditBtn").addEventListener("click", () => {
    if (state.currentDetail) navigateTo(`#edit/${state.currentDetail.id}`);
  });
  $("detailPrintBtn").addEventListener("click", () => {
    document.body.dataset.printMode = "single";
    window.print();
  });
  $("detailDeleteBtn").addEventListener("click", () => {
    if (state.currentDetail) {
      promptDeleteLog(state.currentDetail.id, `${state.currentDetail.inspection_date} ${state.currentDetail.shift_label}`);
    }
  });
  $("deleteConfirmBtn").addEventListener("click", executeDeleteTarget);

  // Abnormal resolution submit
  $("resolveForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.currentDetail) return;
    const btn = $("resolveSaveBtn");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
    try {
      const updated = await apiFetch(`/api/logs/${state.currentDetail.id}/resolve`, {
        method: "POST",
        body: {
          status: $("resolveStatusSelect").value,
          note: $("resolveNoteInput").value.trim(),
        },
      });
      state.currentDetail = updated;
      renderDetailPaper(updated);
      closeModal("resolveModalBackdrop");
      showToast(updated.resolution_status === "resolved" ? "异常已标记为闭环" : "异常已重新标记为待闭环", "success");
    } catch (err) {
      $("resolveNoteMsg").textContent = err.message;
      $("resolveNoteMsg").setAttribute("data-error", "true");
    } finally {
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  });

  // Editor actions
  $("setAllNormalBtn").addEventListener("click", () => {
    setAllChecksNormal();
    saveDraftDebounced();
    showToast("已将 16 项状态全部设为正常/干净/无", "success");
  });
  $("editorBackBtn").addEventListener("click", () => navigateTo("#journal"));
  $("cancelEditorBtn").addEventListener("click", () => navigateTo("#journal"));
  $("discardDraftBtn").addEventListener("click", () => {
    clearDraft();
    resetFormDefaults();
    updateFormWeekday();
    showToast("已清空本地草稿", "info");
  });
  $("viewExistingDateLogBtn").addEventListener("click", () => {
    if (state.existingDateLogId) navigateTo(`#log/${state.existingDateLogId}`);
  });

  $("watermarkSwitch").addEventListener("change", () => {
    localStorage.setItem("jf_watermark", $("watermarkSwitch").checked ? "1" : "0");
  });

  $("fRoom").addEventListener("change", () => {
    const rid = $("fRoom").value;
    $("fRoom").removeAttribute("aria-invalid");
    $("fRoomMsg").textContent = "选择本次巡检的机房位置";
    $("fRoomMsg").removeAttribute("data-error");
    if (rid && state.editingLogId === null) {
      localStorage.setItem(roomStorageKey(), rid);
      checkDateDuplication($("fDate").value, rid);
      loadLatestReadingHints(rid);
    }
    saveDraftDebounced();
  });

  $("fDate").addEventListener("change", () => {
    updateFormWeekday();
    checkDateDuplication($("fDate").value, $("fRoom").value);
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

  // Admin room create/edit
  $("openCreateRoomBtn").addEventListener("click", () => openRoomModal(null));
  $("roomForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("rNameMsg").textContent = "显示在填报下拉框与《机房日志》抬头中";
    $("rNameMsg").removeAttribute("data-error");
    const name = $("rName").value.trim();
    const location = $("rLocation").value.trim();
    const sort_order = Number($("rSortOrder").value || 0);
    if (!name) {
      $("rNameMsg").textContent = "请输入机房名称";
      $("rNameMsg").setAttribute("data-error", "true");
      $("rName").focus();
      return;
    }
    const btn = $("roomSaveBtn");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
    try {
      if (state.editingRoomId === null) {
        await apiFetch("/api/rooms", {
          method: "POST",
          body: { name, location, sort_order },
        });
        showToast(`机房「${name}」已创建`, "success");
      } else {
        await apiFetch(`/api/rooms/${state.editingRoomId}`, {
          method: "PATCH",
          body: { name, location, sort_order },
        });
        showToast(`机房「${name}」已更新`, "success");
      }
      closeModal("roomModalBackdrop");
      await loadRoomsView();
    } catch (err) {
      $("rNameMsg").textContent = err.message || "保存失败";
      $("rNameMsg").setAttribute("data-error", "true");
    } finally {
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  });

  // Admin user create/edit
  $("openCreateUserBtn").addEventListener("click", () => openUserModal(null));
  $("userForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    ["uUsernameMsg", "uDisplayNameMsg", "uPasswordMsg"].forEach((id) => {
      $(id).textContent = "";
      $(id).removeAttribute("data-error");
    });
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
      const msg = err.message || "保存失败";
      if (msg.includes("账号")) {
        $("uUsernameMsg").textContent = msg;
        $("uUsernameMsg").setAttribute("data-error", "true");
      } else if (msg.includes("密码")) {
        $("uPasswordMsg").textContent = msg;
        $("uPasswordMsg").setAttribute("data-error", "true");
      } else {
        $("uDisplayNameMsg").textContent = msg;
        $("uDisplayNameMsg").setAttribute("data-error", "true");
      }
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
    await loadRooms();
    if (!window.location.hash) {
      navigateTo("#journal", true);
    } else {
      await handleHashRoute();
    }
  } catch {
    state.pendingHash = window.location.hash || "#journal";
    showAuthView();
  }
}

initApp();
