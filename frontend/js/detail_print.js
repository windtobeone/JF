/**
 * Paper-faithful 《机房日志》 detail sheet, abnormal resolution modal handler,
 * and monthly batch A4 print preview.
 */

import { apiFetch } from "./api.js";
import { $, escapeHtml, formatDateZh, getRoomById, navigateTo, state } from "./state.js";
import { closeModal, openLightbox, openModal, setActiveView, showToast } from "./ui.js";

export async function openDetailView(logId) {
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

function renderPaperCheckboxSvg(checked) {
  const mark = checked
    ? `<polyline points="3.1,7.3 5.9,10.2 11.1,4.0" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" />`
    : "";
  return `<svg class="jf-paper-chk" viewBox="0 0 14 14" width="13" height="13" aria-hidden="true"><rect x="1.2" y="1.2" width="11.6" height="11.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="${checked ? "1.35" : "1.2"}" />${mark}</svg>`;
}

function renderPaperCheckCell(val, okVal, okText, badText) {
  const isOk = val === okVal;
  return `
    <span class="jf-check-state">
      <span class="jf-check-opt" data-selected="${isOk}" data-tone="ok">${renderPaperCheckboxSvg(isOk)}<span>${okText}</span></span>
      <span class="jf-check-opt" data-selected="${!isOk}" data-tone="bad">${renderPaperCheckboxSvg(!isOk)}<span>${badText}</span></span>
    </span>
  `;
}

function renderPaperRow(groupCell, label, val, okVal, okText, badText, note) {
  const bad = val !== okVal;
  return `
    <tr class="${bad ? "jf-paper-row-bad" : ""}">
      ${groupCell}
      <td class="jf-paper-sub-cell">${label}</td>
      <td class="jf-paper-val-cell">${renderPaperCheckCell(val, okVal, okText, badText)}</td>
      <td>${escapeHtml(note || "")}</td>
    </tr>
  `;
}

function buildMobileCheckItem([label, val, okVal, okText, badText, note]) {
  const isOk = val === okVal;
  return `
    <div class="jf-m-check-item" data-bad="${!isOk}">
      <div class="jf-m-check-top">
        <span class="jf-m-check-label">${label}</span>
        <span class="hig-badge" data-variant="${isOk ? "success" : "destructive"}">${isOk ? okText : badText}</span>
      </div>
      ${note ? `<div class="jf-m-check-note">备注：${escapeHtml(note)}</div>` : ""}
    </div>
  `;
}

function buildMobileMetricsBlock(pairs, note) {
  return `
    <div class="jf-m-metrics-block">
      <div class="jf-m-metrics-grid">
        ${pairs
          .map(
            ([label, val]) => `
              <div class="jf-m-metric">
                <span class="hig-caption">${label}</span>
                <strong class="jf-m-metric-val hig-tabular-nums">${escapeHtml(val || "-")}</strong>
              </div>
            `
          )
          .join("")}
      </div>
      ${note ? `<div class="jf-m-check-note">备注：${escapeHtml(note)}</div>` : ""}
    </div>
  `;
}

function buildMobileGroup(title, bodyHtml, badCount) {
  const badgeHtml =
    badCount > 0
      ? `<span class="hig-badge" data-variant="destructive">${badCount} 项异常</span>`
      : `<span class="hig-caption">全部正常</span>`;
  return `
    <section class="jf-m-group">
      <div class="jf-m-group-head">
        <h3 class="jf-m-group-title">${title}</h3>
        ${badgeHtml}
      </div>
      <div class="jf-m-group-body">${bodyHtml}</div>
    </section>
  `;
}

function buildMobilePaperListHtml(d) {
  const envChecks = [
    ["机房清洁情况", d.env_clean, "clean", "干净", "不干净", d.env_clean_note],
    ["重要报警信息", d.env_alarm, "none", "无", "有", d.env_alarm_note],
  ];
  const facilityChecks = [
    ["空调运行状态", d.ac_status, "normal", "正常", "不正常", d.ac_note],
    ["UPS 运行", d.ups_status, "normal", "正常", "不正常", d.ups_note],
    ["消防系统运行情况", d.fire_status, "normal", "正常", "不正常", d.fire_note],
    ["配电箱状态", d.pdu_status, "normal", "正常", "不正常", d.pdu_note],
    ["监控系统运行情况", d.monitor_status, "normal", "正常", "不正常", d.monitor_note],
  ];
  const serverChecks = [
    ["设备运行状态", d.server_status, "normal", "正常", "不正常", d.server_status_note],
    ["设备清洁", d.server_clean, "clean", "干净", "不干净", d.server_clean_note],
    ["设备告警信息", d.server_alarm, "none", "无", "有", d.server_alarm_note],
  ];
  const storageChecks = [
    ["设备运行状态", d.storage_status, "normal", "正常", "不正常", d.storage_status_note],
    ["设备清洁", d.storage_clean, "clean", "干净", "不干净", d.storage_clean_note],
    ["设备告警信息", d.storage_alarm, "none", "无", "有", d.storage_alarm_note],
  ];
  const networkChecks = [
    ["设备运行状态", d.network_status, "normal", "正常", "不正常", d.network_status_note],
    ["设备清洁", d.network_clean, "clean", "干净", "不干净", d.network_clean_note],
    ["设备告警信息", d.network_alarm, "none", "无", "有", d.network_alarm_note],
  ];
  const countBad = (items) => items.filter(([, val, okVal]) => val !== okVal).length;
  const envBody =
    buildMobileMetricsBlock(
      [
        ["机房温度", d.env_temp],
        ["机房湿度", d.env_humidity],
      ],
      d.env_state_note
    ) +
    envChecks.map(buildMobileCheckItem).join("") +
    buildMobileMetricsBlock(
      [
        ["供电电压", d.power_voltage],
        ["供电电流", d.power_current],
        ["电表值", d.power_meter],
      ],
      d.power_note
    );

  return `
    <div class="jf-paper-mobile-list">
      ${buildMobileGroup("一、机房环境", envBody, countBad(envChecks))}
      ${buildMobileGroup("二、保障设备运行情况", facilityChecks.map(buildMobileCheckItem).join(""), countBad(facilityChecks))}
      ${buildMobileGroup("三、服务器运行情况", serverChecks.map(buildMobileCheckItem).join(""), countBad(serverChecks))}
      ${buildMobileGroup("四、存储设备运行情况", storageChecks.map(buildMobileCheckItem).join(""), countBad(storageChecks))}
      ${buildMobileGroup("五、网络与安全系统运行情况", networkChecks.map(buildMobileCheckItem).join(""), countBad(networkChecks))}
    </div>
  `;
}

function buildResolutionSectionHtml(d, isBatch) {
  if (d.abnormal_count <= 0) return "";
  const isResolved = d.resolution_status === "resolved";
  const metaText = isResolved
    ? `已闭环 · 处理人：${escapeHtml(d.resolved_by_name || "值班员")} · ${(d.resolved_at || "").replace("T", " ")}`
    : `包含 ${d.abnormal_count} 项异常（${escapeHtml((d.abnormal_items || []).join("、"))}），当前处于待闭环跟进状态`;
  return `
    <div class="jf-resolution-box jf-no-print" data-status="${isResolved ? "resolved" : "pending"}">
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

function buildPhotosSectionHtml(d, isBatch) {
  if (!d.photos || !d.photos.length) {
    return !isBatch ? `<div class="hig-card-subtle hig-caption jf-no-print">本次巡检未上传现场照片。</div>` : "";
  }
  return `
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
  `;
}

function buildEmbeddedEventsHtml(d) {
  const eventsRaw = (d.important_events || "").trim();
  const lines = [`<div class="jf-paper-events-label">重要事件记载：</div>`];
  if (eventsRaw) {
    lines.push(`<div class="jf-paper-events-body">${escapeHtml(eventsRaw)}</div>`);
  }
  if (d.abnormal_count > 0) {
    if (d.resolution_status === "resolved") {
      const who = escapeHtml(d.resolved_by_name || "值班员");
      const when = escapeHtml((d.resolved_at || "").replace("T", " ").slice(0, 16));
      const note = d.resolution_note ? ` — ${escapeHtml(d.resolution_note)}` : "";
      lines.push(`<div class="jf-paper-events-res">【异常已闭环】处理人：${who}（${when}）${note}</div>`);
    } else if (d.resolution_note) {
      lines.push(`<div class="jf-paper-events-res">【异常跟进】${escapeHtml(d.resolution_note)}</div>`);
    }
  }
  return lines.join("");
}

export function buildPaperSheetHtml(d, { isBatch = false } = {}) {
  const hasPhotos = Boolean(d.photos && d.photos.length);
  return `
    <div class="jf-paper-header">
      <h1 class="jf-paper-title">机房日志</h1>
      <div class="jf-paper-meta hig-tabular-nums">
        <span>机房：<strong>${escapeHtml(d.room_name)}</strong></span>
        <span><strong>${escapeHtml(formatDateZh(d.inspection_date))}</strong></span>
        <span><strong>${escapeHtml(d.weekday)}</strong></span>
        <span>天气：<strong>${escapeHtml(d.weather || "")}</strong></span>
        <span>温度：<strong>${escapeHtml(d.outdoor_temp || "")}</strong></span>
      </div>
    </div>

    ${buildResolutionSectionHtml(d, isBatch)}

    <div class="jf-paper-table-wrap">
      <table class="jf-paper-table">
        <colgroup>
          <col class="jf-col-group" />
          <col class="jf-col-sub" />
          <col class="jf-col-val" />
          <col class="jf-col-note" />
        </colgroup>
        <thead>
          <tr><th>检查项目</th><th colspan="2">情况收集</th><th>备注</th></tr>
        </thead>
        <tbody>
          <tr>
            <td class="jf-paper-group-cell" rowspan="4">机房环境</td>
            <td class="jf-paper-sub-cell">机房环境状态</td>
            <td class="jf-paper-val-cell hig-tabular-nums">
              <span class="jf-paper-inline-2">
                <span>温度：<strong>${escapeHtml(d.env_temp || "")}</strong></span>
                <span>湿度：<strong>${escapeHtml(d.env_humidity || "")}</strong></span>
              </span>
            </td>
            <td>${escapeHtml(d.env_state_note)}</td>
          </tr>
          ${renderPaperRow("", "机房清洁情况", d.env_clean, "clean", "干净", "不干净", d.env_clean_note)}
          ${renderPaperRow("", "重要报警信息", d.env_alarm, "none", "无", "有", d.env_alarm_note)}
          <tr>
            <td colspan="2" class="hig-tabular-nums">
              <span class="jf-paper-inline-3">
                <span>供电电压：<strong>${escapeHtml(d.power_voltage || "")}</strong></span>
                <span>供电电流：<strong>${escapeHtml(d.power_current || "")}</strong></span>
                <span>电表值：<strong>${escapeHtml(d.power_meter || "")}</strong></span>
              </span>
            </td>
            <td>${escapeHtml(d.power_note)}</td>
          </tr>

          ${renderPaperRow('<td class="jf-paper-group-cell" rowspan="5">保障设备<br/>运行情况</td>', "空调运行状态", d.ac_status, "normal", "正常", "不正常", d.ac_note)}
          ${renderPaperRow("", "UPS 运行", d.ups_status, "normal", "正常", "不正常", d.ups_note)}
          ${renderPaperRow("", "消防系统运行情况", d.fire_status, "normal", "正常", "不正常", d.fire_note)}
          ${renderPaperRow("", "配电箱状态", d.pdu_status, "normal", "正常", "不正常", d.pdu_note)}
          ${renderPaperRow("", "监控系统运行情况", d.monitor_status, "normal", "正常", "不正常", d.monitor_note)}

          ${renderPaperRow('<td class="jf-paper-group-cell" rowspan="3">服务器<br/>运行情况</td>', "设备运行状态", d.server_status, "normal", "正常", "不正常", d.server_status_note)}
          ${renderPaperRow("", "设备清洁", d.server_clean, "clean", "干净", "不干净", d.server_clean_note)}
          ${renderPaperRow("", "设备告警信息", d.server_alarm, "none", "无", "有", d.server_alarm_note)}

          ${renderPaperRow('<td class="jf-paper-group-cell" rowspan="3">存储设备<br/>运行情况</td>', "设备运行状态", d.storage_status, "normal", "正常", "不正常", d.storage_status_note)}
          ${renderPaperRow("", "设备清洁", d.storage_clean, "clean", "干净", "不干净", d.storage_clean_note)}
          ${renderPaperRow("", "设备告警信息", d.storage_alarm, "none", "无", "有", d.storage_alarm_note)}

          ${renderPaperRow('<td class="jf-paper-group-cell" rowspan="3">网络与安全系统<br/>运行情况</td>', "设备运行状态", d.network_status, "normal", "正常", "不正常", d.network_status_note)}
          ${renderPaperRow("", "设备清洁", d.network_clean, "clean", "干净", "不干净", d.network_clean_note)}
          ${renderPaperRow("", "设备告警信息", d.network_alarm, "none", "无", "有", d.network_alarm_note)}

          <tr>
            <td colspan="4" class="jf-paper-events-cell" data-has-photos="${hasPhotos}">
              ${buildEmbeddedEventsHtml(d)}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    ${buildMobilePaperListHtml(d)}

    <div class="jf-mobile-events-wrap">
      <h2 class="hig-card-title" style="margin-bottom: var(--hig-space-2);">重要事件记载</h2>
      <div class="jf-paper-events">${escapeHtml(d.important_events || "无重要异常事件。")}</div>
    </div>

    <div class="jf-paper-sign">
      <span class="hig-body">值班人员：<strong class="jf-paper-sign-line">${escapeHtml(d.duty_officer)}</strong></span>
    </div>

    ${buildPhotosSectionHtml(d, isBatch)}
  `;
}

export function renderDetailPaper(d) {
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

export async function submitResolveForm(event) {
  event.preventDefault();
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
}

export async function openBatchPrintView() {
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
    $("batchPrintTitle").textContent = `${scopeLabel} · 批量 A4 PDF / 打印预览`;
    $("batchPrintSubtitle").textContent = `共 ${items.length} 篇《机房日志》（按日期正序排列，支持导出标准 A4 PDF 或电脑端直接打印）`;
    if ($("triggerBatchPdfBtn")) $("triggerBatchPdfBtn").disabled = items.length === 0;
    if ($("triggerBatchPrintBtn")) $("triggerBatchPrintBtn").disabled = items.length === 0;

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
