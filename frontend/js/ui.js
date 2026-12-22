/**
 * Web Admin HIG UI primitives: single-slot Toast, focus-trapped Modal/Drawer,
 * theme, collapsed sidebar tooltip, viewport-pinned floating menu, lightbox, and shell state.
 */

import { $, currentMonthStr, escapeHtml, navigateTo, reqSeq, state, timers } from "./state.js";

// ===========================================================================
// Single-Slot Toast (In-place replacement, max 1 visible)
// ===========================================================================
let activeToastEl = null;
let activeToastTimer = null;

export function showToast(message, variant = "info") {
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

export function dismissToast() {
  clearTimeout(activeToastTimer);
  activeToastTimer = null;
  if (activeToastEl) {
    activeToastEl.remove();
    activeToastEl = null;
  }
}

// ===========================================================================
// Modal / Drawer Focus Trap & Event-Based Background Scroll Guard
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

function isTouchPointer() {
  return Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
}

let modalHistoryActive = false;
let ignoreNextPopstate = false;

export function openModal(backdropId, initialFocusEl = null) {
  closeRowMenu();
  const backdrop = $(backdropId);
  if (!backdrop) return;
  if (state.activeModalId && state.activeModalId !== backdropId) {
    closeModal(state.activeModalId, { restoreFocus: false, keepHistory: true });
  }
  const activeEl = document.activeElement;
  if (!activeEl || !activeEl.closest(".hig-backdrop")) {
    state.lastFocusedEl = activeEl;
  }
  state.activeModalId = backdropId;
  if (!modalHistoryActive) {
    window.history.pushState({ jfModal: backdropId }, "", window.location.href);
    modalHistoryActive = true;
  } else {
    window.history.replaceState({ jfModal: backdropId }, "", window.location.href);
  }
  backdrop.hidden = false;
  requestAnimationFrame(() => {
    backdrop.setAttribute("data-state", "open");
    const target = initialFocusEl || (!isTouchPointer() ? getFocusableElements(backdrop)[0] : null);
    if (target) target.focus();
  });
  document.addEventListener("wheel", guardBackgroundScroll, { passive: false });
  document.addEventListener("touchmove", guardBackgroundScroll, { passive: false });
}

export function closeModal(
  backdropId,
  { restoreFocus = true, fromPopstate = false, keepHistory = false, consumeHistory = false } = {}
) {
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
    if (fromPopstate || consumeHistory) {
      modalHistoryActive = false;
    } else if (!keepHistory && modalHistoryActive) {
      modalHistoryActive = false;
      ignoreNextPopstate = true;
      window.history.back();
      setTimeout(() => {
        ignoreNextPopstate = false;
      }, 120);
    }
    if (
      restoreFocus &&
      !isTouchPointer() &&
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

export function initModalKeyboard() {
  window.addEventListener("popstate", () => {
    if (ignoreNextPopstate) {
      ignoreNextPopstate = false;
      return;
    }
    if (state.activeModalId) {
      closeModal(state.activeModalId, { fromPopstate: true });
    } else {
      modalHistoryActive = false;
    }
  });

  document.querySelectorAll(".hig-drawer").forEach((drawer) => {
    let startX = 0;
    let startY = 0;
    drawer.addEventListener(
      "touchstart",
      (e) => {
        startX = e.changedTouches[0]?.clientX || 0;
        startY = e.changedTouches[0]?.clientY || 0;
      },
      { passive: true }
    );
    drawer.addEventListener(
      "touchend",
      (e) => {
        const dx = (e.changedTouches[0]?.clientX || 0) - startX;
        const dy = (e.changedTouches[0]?.clientY || 0) - startY;
        if (dx > 60 && Math.abs(dx) > Math.abs(dy) * 1.4 && state.activeModalId) {
          closeModal(state.activeModalId);
        }
      },
      { passive: true }
    );
  });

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
      if (event.key === "ArrowLeft") return stepLightbox(-1);
      if (event.key === "ArrowRight") return stepLightbox(1);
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
}

// ===========================================================================
// Theme & Collapsed Sidebar Tooltip
// ===========================================================================
export function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("jf_theme", theme);
  const btn = $("themeToggleBtn");
  if (btn) btn.textContent = theme === "dark" ? "浅色模式" : "深色模式";
}

export function initTheme() {
  applyTheme(localStorage.getItem("jf_theme") || "light");
}

export function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme") || "light";
  applyTheme(cur === "dark" ? "light" : "dark");
}

export function initSidebarTooltip() {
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
// Viewport-Pinned Floating Menu
// ===========================================================================
export function openFloatingMenu(anchorBtn, itemsSpec) {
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

export function openRowMenu(anchorBtn, logItem) {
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

export function closeRowMenu() {
  const menu = $("rowActionMenu");
  if (menu) menu.removeAttribute("data-open");
}

export function initFloatingMenuGlobalDismiss() {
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
}

// ===========================================================================
// Plan B Destructive Delete Prompts & Password Modal
// ===========================================================================
export function promptDeleteLog(logId, label) {
  state.pendingDeleteTarget = { type: "log", id: logId };
  $("deleteModalTitle").textContent = "删除巡检日志";
  $("deleteModalDesc").textContent = `确定要永久删除「${label}」的巡检日志及其所有现场照片吗？此操作无法撤销。`;
  openModal("deleteConfirmBackdrop", $("deleteCancelBtn"));
}

export function promptDeleteRoom(room) {
  state.pendingDeleteTarget = { type: "room", id: room.id };
  $("deleteModalTitle").textContent = "删除机房位置";
  $("deleteModalDesc").textContent = `确定要永久删除空闲机房「${room.name}」吗？此操作无法撤销。`;
  openModal("deleteConfirmBackdrop", $("deleteCancelBtn"));
}

export function openPasswordModal() {
  $("passwordForm").reset();
  ["pwdCurrentMsg", "pwdNewMsg", "pwdConfirmMsg"].forEach((id) => {
    $(id).textContent = "";
    $(id).removeAttribute("data-error");
  });
  openModal("passwordModalBackdrop", $("pwdCurrent"));
}

// ===========================================================================
// Fullscreen Photo Lightbox
// ===========================================================================
export function openLightbox(photos, index) {
  if (!photos || !photos.length) return;
  state.lightbox.photos = photos;
  state.lightbox.index = Math.max(0, Math.min(index, photos.length - 1));
  renderLightboxSlide();
  openModal("lightboxBackdrop");
}

export function stepLightbox(delta) {
  const len = state.lightbox.photos.length;
  if (len <= 1) return;
  state.lightbox.index = (state.lightbox.index + delta + len) % len;
  renderLightboxSlide();
}

export function renderLightboxSlide() {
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
// Session Cleanup & Shell View Switching
// ===========================================================================
export function revokeNewPhotoUrls() {
  for (const p of state.editorPhotos) {
    if (p.kind === "new" && p.previewUrl) URL.revokeObjectURL(p.previewUrl);
  }
}

export function resetSessionState() {
  clearTimeout(timers.draft);
  timers.draft = null;
  clearTimeout(timers.search);
  timers.search = null;
  revokeNewPhotoUrls();
  closeRowMenu();
  if (state.activeModalId) closeModal(state.activeModalId, { restoreFocus: false, consumeHistory: true });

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
  if ($("calendarStatusBar")) $("calendarStatusBar").setAttribute("data-mode", "idle");
  if ($("calendarStatusActions")) $("calendarStatusActions").hidden = true;
  if ($("pendingAlertBanner")) $("pendingAlertBanner").hidden = true;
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

export function showAuthView() {
  delete document.body.dataset.view;
  $("authView").hidden = false;
  $("appShell").hidden = true;
  $("loginUsername").focus();
}

export function showAppShell() {
  $("authView").hidden = true;
  $("appShell").hidden = false;
  syncUserChrome();
}

export function syncUserChrome() {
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

export function setActiveView(viewName, breadcrumbHtml) {
  state.view = viewName;
  closeRowMenu();
  document.body.dataset.view = viewName;
  document.body.dataset.printMode = viewName === "print" ? "batch" : "single";

  const mobileNav = document.querySelector(".jf-mobile-nav");
  if (mobileNav) {
    const hideNav = viewName === "editor" || viewName === "detail" || viewName === "print";
    mobileNav.setAttribute("aria-hidden", hideNav ? "true" : "false");
  }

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
