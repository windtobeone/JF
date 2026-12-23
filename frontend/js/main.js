/**
 * Application entry point: Hash Router dispatcher, domain event binders, and bootstrap.
 */

import {
  executeDeleteTarget,
  loadRoomsView,
  loadUsersView,
  openRoomModal,
  openUserModal,
  submitResetPwdForm,
  submitRoomForm,
  submitUserForm,
} from "./admin.js";
import { apiFetch, loadRooms } from "./api.js";
import { loadCalendar, loadTrends, renderCalendarGrid, syncCalendarStatusBar } from "./calendar_trends.js";
import { openBatchPrintView, openDetailView, submitResolveForm } from "./detail_print.js";
import {
  checkDateDuplication,
  clearDraft,
  handleSelectedPhotoFiles,
  loadLatestReadingHints,
  mountCheckControls,
  openEditorView,
  resetFormDefaults,
  saveDraftDebounced,
  setAllChecksNormal,
  submitInspectionForm,
  updateFormWeekday,
} from "./editor.js";
import { loadLogs, refreshJournalWorkspace, renderLogsCurrentMode, syncDateChipUi } from "./journal.js";
import {
  $,
  currentMonthStr,
  navigateTo,
  registerRouteHandler,
  roomStorageKey,
  state,
  timers,
  todayDateStr,
} from "./state.js";
import {
  closeModal,
  initFloatingMenuGlobalDismiss,
  initModalKeyboard,
  initSidebarTooltip,
  initTheme,
  openModal,
  openPasswordModal,
  promptDeleteLog,
  resetSessionState,
  setActiveView,
  showAppShell,
  showAuthView,
  showToast,
  stepLightbox,
  syncUserChrome,
  toggleTheme,
} from "./ui.js";

// ===========================================================================
// Hash Router
// ===========================================================================
async function handleHashRoute() {
  if (!state.user) return;
  if (state.activeModalId) closeModal(state.activeModalId, { restoreFocus: false, consumeHistory: true });

  const raw = (window.location.hash || "#journal").replace(/^#/, "");
  const [route, arg] = raw.split("/");

  if (route === "log" && arg && /^\d+$/.test(arg)) return openDetailView(Number(arg));
  if (route === "create") {
    const presetDate = arg && /^\d{4}-\d{2}-\d{2}$/.test(arg) ? arg : null;
    return openEditorView(null, presetDate);
  }
  if (route === "edit" && arg && /^\d+$/.test(arg)) return openEditorView(Number(arg), null);
  if (route === "rooms") return state.user.role === "admin" ? loadRoomsView() : navigateTo("#journal", true);
  if (route === "users") return state.user.role === "admin" ? loadUsersView() : navigateTo("#journal", true);
  if (route === "print") return openBatchPrintView();

  setActiveView("journal", `巡检管理 / <strong>巡检手账</strong>`);
  await refreshJournalWorkspace();
}

registerRouteHandler(handleHashRoute);

// ===========================================================================
// Domain-Split Event Binders (Shallow, Readable, Zero God Function)
// ===========================================================================
function wireAuthAndShellEvents() {
  window.addEventListener("hashchange", handleHashRoute);

  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal")));
  });
  document.querySelectorAll(".hig-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd) closeModal(bd.id);
    });
  });

  $("themeToggleBtn").addEventListener("click", toggleTheme);
  $("loginThemeBtn").addEventListener("click", toggleTheme);
  $("collapseSidebarBtn").addEventListener("click", () => {
    const sb = $("sidebar");
    sb.setAttribute("data-collapsed", sb.getAttribute("data-collapsed") === "true" ? "false" : "true");
  });

  ["loginUsername", "loginPassword"].forEach((id) => {
    $(id).addEventListener("input", () => {
      $(id).removeAttribute("aria-invalid");
      $(`${id}Msg`).textContent = "";
      $(`${id}Msg`).removeAttribute("data-error");
    });
  });

  $("loginForm").addEventListener("submit", submitLoginForm);
  $("passwordForm").addEventListener("submit", submitSelfPasswordForm);

  const doLogout = async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore network error on logout
    }
    resetSessionState();
    state.pendingHash = "";
    window.history.replaceState(null, "", "#journal");
    showAuthView();
    showToast("已安全退出登录", "info");
  };
  $("sidebarLogoutBtn").addEventListener("click", doLogout);
  $("drawerLogoutBtn").addEventListener("click", doLogout);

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
      navigateTo(target === "editor" ? "#create" : "#journal");
    });
  });

  $("mobileAccountBtn").addEventListener("click", () => openModal("mobileAccountBackdrop"));
  const navigateFromDrawer = (targetHash) => {
    if (window.location.hash === targetHash) {
      closeModal("mobileAccountBackdrop", { restoreFocus: false });
      return;
    }
    closeModal("mobileAccountBackdrop", { restoreFocus: false, consumeHistory: true });
    navigateTo(targetHash, true);
  };
  $("drawerRoomsBtn").addEventListener("click", () => navigateFromDrawer("#rooms"));
  $("drawerUsersBtn").addEventListener("click", () => navigateFromDrawer("#users"));
  $("drawerPwdBtn").addEventListener("click", () => openPasswordModal());

  $("headerNewLogBtn").addEventListener("click", () => navigateTo("#create"));
  $("sidebarPwdBtn").addEventListener("click", openPasswordModal);
  $("bannerChangePwdBtn").addEventListener("click", openPasswordModal);
}

async function submitLoginForm(e) {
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
    const res = await apiFetch("/api/auth/login", { method: "POST", body: { username, password, remember_me } });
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
}

async function submitSelfPasswordForm(e) {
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
}

function wireJournalFilterEvents() {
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
    state.selectedMissedDate = null;
    syncCalendarStatusBar();
    navigateTo(!target || target === todayDateStr() ? "#create" : `#create/${target}`);
  });
  $("dismissMissedDayBtn").addEventListener("click", () => {
    if (state.filters.date) {
      state.filters.date = "";
      state.filters.page = 1;
      syncDateChipUi();
      renderCalendarGrid();
      loadLogs();
      return;
    }
    state.selectedMissedDate = null;
    renderCalendarGrid();
  });
  $("clearDateFilterBtn").addEventListener("click", () => {
    state.filters.date = "";
    state.filters.page = 1;
    syncDateChipUi();
    renderCalendarGrid();
    loadLogs();
  });
  $("filterPendingNowBtn").addEventListener("click", () => {
    state.filters.status = "pending";
    state.filters.page = 1;
    $("filterStatus").value = "pending";
    loadLogs();
  });

  $("viewModeTabs").querySelectorAll("button[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.viewMode = btn.getAttribute("data-mode");
      $("viewModeTabs").querySelectorAll("button[data-mode]").forEach((b) => {
        b.setAttribute("aria-selected", b === btn ? "true" : "false");
      });
      renderLogsCurrentMode();
    });
  });

  $("filterRoom").addEventListener("change", () => {
    state.filters.roomId = $("filterRoom").value;
    state.filters.date = "";
    state.filters.page = 1;
    state.selectedMissedDate = null;
    syncCalendarStatusBar();
    refreshJournalWorkspace();
  });
  $("filterMonth").value = state.filters.month;
  $("filterMonth").addEventListener("change", () => {
    state.filters.month = $("filterMonth").value;
    state.filters.date = "";
    state.filters.page = 1;
    state.selectedMissedDate = null;
    syncCalendarStatusBar();
    refreshJournalWorkspace();
  });
  $("filterAllMonthsBtn").addEventListener("click", () => {
    state.filters.month = "";
    state.filters.date = "";
    $("filterMonth").value = "";
    state.filters.page = 1;
    state.selectedMissedDate = null;
    syncCalendarStatusBar();
    refreshJournalWorkspace();
  });
  $("filterStatus").addEventListener("change", () => {
    state.filters.status = $("filterStatus").value;
    state.filters.page = 1;
    loadLogs();
  });
  $("filterSearch").addEventListener("input", () => {
    clearTimeout(timers.search);
    timers.search = setTimeout(() => {
      state.filters.q = $("filterSearch").value;
      state.filters.page = 1;
      loadLogs();
    }, 280);
  });
  $("resetFilterBtn").addEventListener("click", () => {
    Object.assign(state.filters, { roomId: "", month: currentMonthStr(), date: "", status: "all", q: "", page: 1 });
    $("filterRoom").value = "";
    $("filterMonth").value = state.filters.month;
    $("filterStatus").value = "all";
    $("filterSearch").value = "";
    state.selectedMissedDate = null;
    syncCalendarStatusBar();
    refreshJournalWorkspace();
  });
  $("pageSizeSelect").addEventListener("change", () => {
    state.filters.pageSize = Number($("pageSizeSelect").value);
    state.filters.page = 1;
    loadLogs();
  });

  $("batchPrintBtn").addEventListener("click", () => navigateTo("#print"));
  $("triggerBatchPdfBtn").addEventListener("click", () => {
    const qs = new URLSearchParams();
    if (state.filters.roomId) qs.set("room_id", state.filters.roomId);
    if (state.filters.month) qs.set("month", state.filters.month);
    qs.set("status", state.filters.status);
    if (state.filters.q.trim()) qs.set("q", state.filters.q.trim());
    qs.set("order", "asc");
    showToast("正在生成批量 A4 PDF，请留意浏览器下载...", "info");
    window.location.href = `/api/logs/batch-export.pdf?${qs.toString()}`;
  });
  $("triggerBatchPrintBtn").addEventListener("click", () => {
    document.body.dataset.printMode = "batch";
    window.print();
  });
  $("batchPrintBackBtn").addEventListener("click", () => navigateTo("#journal"));
  $("exportCsvBtn").addEventListener("click", () => {
    const qs = new URLSearchParams();
    if (state.filters.roomId) qs.set("room_id", state.filters.roomId);
    if (state.filters.month) qs.set("month", state.filters.month);
    qs.set("status", state.filters.status);
    if (state.filters.q.trim()) qs.set("q", state.filters.q.trim());
    window.location.href = `/api/logs/export.csv?${qs.toString()}`;
  });
}

function wireDetailAndLightboxEvents() {
  $("detailBackBtn").addEventListener("click", () => navigateTo("#journal"));
  $("detailEditBtn").addEventListener("click", () => {
    if (state.currentDetail) navigateTo(`#edit/${state.currentDetail.id}`);
  });
  $("detailPdfBtn").addEventListener("click", () => {
    if (!state.currentDetail) return;
    showToast("正在生成标准 A4 PDF，请留意浏览器下载...", "info");
    window.location.href = `/api/logs/${state.currentDetail.id}/export.pdf`;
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
  $("resolveForm").addEventListener("submit", submitResolveForm);

  $("lightboxPrevBtn").addEventListener("click", () => stepLightbox(-1));
  $("lightboxNextBtn").addEventListener("click", () => stepLightbox(1));
  $("lightboxStage").addEventListener("touchstart", (e) => {
    state.lightbox.touchStartX = e.changedTouches[0]?.clientX || 0;
  });
  $("lightboxStage").addEventListener("touchend", (e) => {
    const dx = (e.changedTouches[0]?.clientX || 0) - state.lightbox.touchStartX;
    if (Math.abs(dx) > 40) stepLightbox(dx > 0 ? -1 : 1);
  });
}

function wireEditorEvents() {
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
}

function wireAdminEvents() {
  $("openCreateRoomBtn").addEventListener("click", () => openRoomModal(null));
  $("roomForm").addEventListener("submit", submitRoomForm);
  $("openCreateUserBtn").addEventListener("click", () => openUserModal(null));
  $("userForm").addEventListener("submit", submitUserForm);
  $("resetPwdForm").addEventListener("submit", submitResetPwdForm);
}

async function initApp() {
  initTheme();
  mountCheckControls();
  initSidebarTooltip();
  initModalKeyboard();
  initFloatingMenuGlobalDismiss();
  wireAuthAndShellEvents();
  wireJournalFilterEvents();
  wireDetailAndLightboxEvents();
  wireEditorEvents();
  wireAdminEvents();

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
