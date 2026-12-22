/**
 * Inspection log editor: check toggles with abnormal remark guidance, local draft,
 * per-room latest readings hints, client-side compression + watermark, and sequential upload.
 */

import { apiFetch, getSelectedEditorRoomName, loadRooms, populateEditorRoomSelect } from "./api.js";
import {
  $,
  ALL_CHECKS,
  CHECK_BY_KEY,
  CHECK_GROUPS,
  MAX_PHOTOS_PER_LOG,
  computeWeekdayZh,
  currentTimeStr,
  draftStorageKey,
  escapeHtml,
  getRoomById,
  navigateTo,
  reqSeq,
  roomStorageKey,
  state,
  timers,
  todayDateStr,
} from "./state.js";
import { openLightbox, revokeNewPhotoUrls, setActiveView, showToast } from "./ui.js";

export function mountCheckControls() {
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
      setCheckValue(btn.getAttribute("data-check-key"), btn.getAttribute("data-check-val"), true);
      saveDraftDebounced();
    });
  });

  document.querySelectorAll("input[data-note-for]").forEach((input) => {
    input.addEventListener("input", () => syncNoteGuidance(input.getAttribute("data-note-for"), false));
  });
}

export function syncNoteGuidance(key, focusIfEmpty = false) {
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

export function setCheckValue(key, val, userInitiated = false) {
  state.checkValues[key] = val;
  document.querySelectorAll(`.jf-choice-btn[data-check-key="${key}"]`).forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-check-val") === val ? "true" : "false");
  });
  syncNoteGuidance(key, userInitiated);
}

export function setAllChecksNormal() {
  for (const item of ALL_CHECKS) {
    setCheckValue(item.key, item.ok, false);
  }
}

export function saveDraftDebounced() {
  if (state.editingLogId !== null) return;
  clearTimeout(timers.draft);
  timers.draft = setTimeout(() => {
    try {
      localStorage.setItem(draftStorageKey(), JSON.stringify(collectFormPayload()));
    } catch {
      // ignore quota errors
    }
  }, 350);
}

export function clearDraft() {
  localStorage.removeItem(draftStorageKey());
  $("draftBanner").hidden = true;
}

function clearLatestReadingHints() {
  ["fEnvTempMsg", "fEnvHumidityMsg", "fVoltageMsg", "fCurrentMsg", "fMeterMsg"].forEach((id) => {
    if ($(id)) $(id).textContent = "";
  });
}

export async function loadLatestReadingHints(roomId = null) {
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

export async function checkDateDuplication(dateStr, roomId = null) {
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
    if (seq === reqSeq.checkDate) $("sameDateBanner").hidden = true;
  }
}

export function resetFormDefaults(presetDate = null) {
  const prevRoomVal = $("fRoom").value;
  $("inspectionForm").reset();
  if (prevRoomVal) $("fRoom").value = prevRoomVal;
  $("fDate").value = presetDate || todayDateStr();
  $("fTime").value = currentTimeStr();
  $("fShift").value = "日常巡检";
  $("fDutyOfficer").value = state.user?.display_name || "";
  setAllChecksNormal();
}

export function updateFormWeekday() {
  const w = computeWeekdayZh($("fDate").value);
  $("formWeekdayLabel").textContent = w ? `自动识别：${w}` : "请选择巡检日期";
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

export function collectFormPayload() {
  const form = $("inspectionForm");
  const payload = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    payload[el.name] = el.name === "room_id" ? (el.value ? Number(el.value) : null) : el.value.trim();
  }
  for (const item of ALL_CHECKS) {
    payload[item.key] = state.checkValues[item.key] || item.ok;
  }
  return payload;
}

function resetEditorMessages() {
  $("sameDateBanner").hidden = true;
  $("draftBanner").hidden = true;
  $("uploadProgressWrap").hidden = true;
  ["fDate", "fTime", "fRoom"].forEach((id) => $(id).removeAttribute("aria-invalid"));
  ["fDateMsg", "fTimeMsg"].forEach((id) => {
    $(id).textContent = "";
    $(id).removeAttribute("data-error");
  });
  $("fRoomMsg").textContent = "选择本次巡检的机房位置";
  $("fRoomMsg").removeAttribute("data-error");
}

export async function openEditorView(logId = null, presetDate = null) {
  if (!state.rooms.length) await loadRooms();
  revokeNewPhotoUrls();
  state.editingLogId = logId;
  state.editorPhotos = [];
  state.deletedPhotoIds = [];
  state.existingDateLogId = null;
  resetEditorMessages();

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
          populateFormFromData(JSON.parse(rawDraft), true);
          $("draftBanner").hidden = false;
        } catch {
          localStorage.removeItem(draftStorageKey());
        }
      }
    }
    if (!$("fRoom").value) populateEditorRoomSelect(filterRoom || savedRoom);
    updateFormWeekday();
    renderEditorPhotos();
    setActiveView("editor", `巡检管理 / <strong>${presetDate ? `补录 ${escapeHtml(presetDate)}` : "新增巡检"}</strong>`);
    const curRoomId = $("fRoom").value;
    checkDateDuplication($("fDate").value, curRoomId);
    loadLatestReadingHints(curRoomId);
    return;
  }

  clearLatestReadingHints();
  try {
    const detail = await apiFetch(`/api/logs/${logId}`);
    if (!detail.can_edit) {
      navigateTo(`#log/${logId}`, true);
      return;
    }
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

// ===========================================================================
// Client-Side Image Compression + Watermark + Sequential Upload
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
  if (!bitmap) return file;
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

    if (watermarkText) {
      const fontSize = Math.max(15, Math.round(Math.min(targetW, targetH) * 0.026));
      const padX = Math.round(fontSize * 0.75);
      const padY = Math.round(fontSize * 0.45);
      const margin = Math.round(fontSize * 0.9);
      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
      const boxW = Math.min(targetW - margin * 2, ctx.measureText(watermarkText).width + padX * 2);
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

export async function handleSelectedPhotoFiles(fileList) {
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
      state.editorPhotos.push({
        kind: "new",
        file: compressed,
        previewUrl: URL.createObjectURL(compressed),
        caption: "",
        original_name: compressed.name,
        failed: false,
        errorMsg: "",
      });
    } catch (err) {
      showToast(err.message, "destructive");
    }
  }
  renderEditorPhotos();
}

export function renderEditorPhotos() {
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
        if (removed.kind === "existing") state.deletedPhotoIds.push(removed.id);
        else if (removed.previewUrl) URL.revokeObjectURL(removed.previewUrl);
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
    img.addEventListener("click", () => openLightbox(state.editorPhotos, Number(img.getAttribute("data-editor-preview"))));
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

function validateInspectionPayload(payload) {
  if (!payload.room_id) {
    $("fRoom").setAttribute("aria-invalid", "true");
    $("fRoomMsg").textContent = "请选择本次巡检的机房位置";
    $("fRoomMsg").setAttribute("data-error", "true");
    $("fRoom").focus();
    return false;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.inspection_date)) {
    $("fDate").setAttribute("aria-invalid", "true");
    $("fDateMsg").textContent = "请选择有效的巡检日期";
    $("fDateMsg").setAttribute("data-error", "true");
    $("fDate").focus();
    return false;
  }
  $("fTime").removeAttribute("aria-invalid");
  $("fTimeMsg").textContent = "";
  $("fTimeMsg").removeAttribute("data-error");
  if (!/^\d{2}:\d{2}$/.test(payload.inspection_time)) {
    $("fTime").setAttribute("aria-invalid", "true");
    $("fTimeMsg").textContent = "请选择有效的巡检时间";
    $("fTimeMsg").setAttribute("data-error", "true");
    $("fTime").focus();
    return false;
  }
  return true;
}

async function syncExistingPhotos() {
  while (state.deletedPhotoIds.length > 0) {
    await apiFetch(`/api/photos/${state.deletedPhotoIds[0]}`, { method: "DELETE" });
    state.deletedPhotoIds.shift();
  }
  for (const p of state.editorPhotos) {
    if (p.kind === "existing" && p.caption.trim() !== (p.origCaption || "").trim()) {
      await apiFetch(`/api/photos/${p.id}`, { method: "PATCH", body: { caption: p.caption.trim() } });
      p.origCaption = p.caption.trim();
    }
  }
}

async function uploadQueuedPhotos(logId) {
  const newPhotos = state.editorPhotos.filter((p) => p.kind === "new");
  if (!newPhotos.length) return 0;

  let failedCount = 0;
  updateUploadProgress(0, newPhotos.length);
  for (let i = 0; i < newPhotos.length; i++) {
    const np = newPhotos[i];
    try {
      const fd = new FormData();
      fd.append("files", np.file, np.file.name);
      fd.append("captions", np.caption.trim());
      const res = await apiFetch(`/api/logs/${logId}/photos`, { method: "POST", body: fd });
      const created = res.photos?.[0];
      if (created) {
        if (np.previewUrl) URL.revokeObjectURL(np.previewUrl);
        Object.assign(np, {
          kind: "existing",
          id: created.id,
          previewUrl: created.thumb_url,
          file_url: created.file_url,
          origCaption: created.caption || "",
          failed: false,
          errorMsg: "",
        });
        delete np.file;
      }
    } catch (err) {
      np.failed = true;
      np.errorMsg = err?.message || "上传失败";
      failedCount++;
    }
    updateUploadProgress(i + 1, newPhotos.length);
  }
  return failedCount;
}

export async function submitInspectionForm(event) {
  event.preventDefault();
  const payload = collectFormPayload();
  if (!validateInspectionPayload(payload)) return;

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
    const wasCreate = state.editingLogId === null;
    let savedLog;
    if (wasCreate) {
      if (payload.room_id) localStorage.setItem(roomStorageKey(), String(payload.room_id));
      savedLog = await apiFetch("/api/logs", { method: "POST", body: payload });
      state.editingLogId = savedLog.id;
      $("editorTitle").textContent = `编辑巡检日志 #${savedLog.id}`;
      $("saveLogBtn").textContent = "保存修改";
      clearDraft();
    } else {
      savedLog = await apiFetch(`/api/logs/${state.editingLogId}`, { method: "PUT", body: payload });
    }

    await syncExistingPhotos();
    const failedCount = await uploadQueuedPhotos(savedLog.id);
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
