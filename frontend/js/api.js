/**
 * API fetch wrapper (with CSRF header & 401 session cleanup) and room cache helpers.
 */

import { $, escapeHtml, getActiveRooms, getRoomById, state } from "./state.js";
import { resetSessionState, showAuthView, showToast } from "./ui.js";

export async function apiFetch(url, options = {}) {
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

export function renderFilterRoomSelect() {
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

export async function loadRooms() {
  try {
    const res = await apiFetch("/api/rooms?include_inactive=true");
    state.rooms = res.items || [];
    renderFilterRoomSelect();
  } catch (err) {
    showToast(err.message, "destructive");
  }
}

export function populateEditorRoomSelect(preferredRoomId = null, allowInactiveId = null) {
  const sel = $("fRoom");
  if (!sel) return;
  const list = [...getActiveRooms()];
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

  const chosen = preferredRoomId !== null && preferredRoomId !== "" ? String(preferredRoomId) : "";
  if (chosen && list.some((r) => String(r.id) === chosen)) {
    sel.value = chosen;
  } else if (list.length > 0) {
    sel.value = String(list[0].id);
  }
}

export function getSelectedEditorRoomName() {
  const sel = $("fRoom");
  if (!sel || !sel.value) return "机房巡检";
  const r = getRoomById(sel.value);
  return r ? r.name : "机房巡检";
}
