/**
 * Shared constants, global state store, request sequence trackers, and pure helpers.
 */

export const WEEKDAYS_ZH = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
export const CAL_WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
export const MAX_PHOTOS_PER_LOG = 12;

export const CHECK_GROUPS = {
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

export const ALL_CHECKS = Object.values(CHECK_GROUPS).flat();
export const CHECK_BY_KEY = Object.fromEntries(ALL_CHECKS.map((c) => [c.key, c]));

export const $ = (id) => document.getElementById(id);

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function todayDateStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function currentMonthStr() {
  return todayDateStr().slice(0, 7);
}

export function currentTimeStr() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function computeWeekdayZh(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return "";
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return WEEKDAYS_ZH[dt.getDay()] || "";
}

export function formatDateZh(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || "";
  const [y, m, d] = dateStr.split("-");
  return `${y} 年 ${m} 月 ${d} 日`;
}

export const state = {
  user: null,
  rooms: [],
  pendingHash: "",
  view: "journal",
  viewMode: "journal",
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
  editorPhotos: [],
  deletedPhotoIds: [],
  existingDateLogId: null,
  pendingDeleteTarget: null,
  editingRoomId: null,
  editingUserId: null,
  resetPwdUserId: null,
  lightbox: { photos: [], index: 0, touchStartX: 0 },
  activeModalId: null,
  lastFocusedEl: null,
};

export const reqSeq = {
  logs: 0,
  calendar: 0,
  trends: 0,
  latestReadings: 0,
  checkDate: 0,
};

export const timers = {
  draft: null,
  search: null,
};

export function roomStorageKey() {
  return state.user ? `jf_last_room_user_${state.user.id}` : "jf_last_room_anon";
}

export function draftStorageKey() {
  return state.user ? `jf_draft_user_${state.user.id}` : "jf_draft_anon";
}

export function getActiveRooms() {
  return (state.rooms || []).filter((r) => r.is_active);
}

export function getRoomById(roomId) {
  const num = Number(roomId);
  return (state.rooms || []).find((r) => r.id === num) || null;
}

let routeHandler = null;

export function registerRouteHandler(fn) {
  routeHandler = fn;
}

export function navigateTo(hash, replace = false) {
  const normalized = hash.startsWith("#") ? hash : `#${hash}`;
  if (window.location.hash === normalized) {
    if (routeHandler) routeHandler();
    return;
  }
  if (replace) {
    window.history.replaceState(null, "", normalized);
    if (routeHandler) routeHandler();
  } else {
    window.location.hash = normalized;
  }
}
