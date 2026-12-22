/**
 * Admin modules (Rooms & Users management with HIG 2-inline + floating menu)
 * and Plan B destructive delete execution.
 */

import { apiFetch, loadRooms } from "./api.js";
import { $, escapeHtml, navigateTo, state } from "./state.js";
import {
  closeModal,
  openFloatingMenu,
  openModal,
  promptDeleteRoom,
  setActiveView,
  showToast,
} from "./ui.js";

// ===========================================================================
// Plan B Destructive Delete Execution
// ===========================================================================
export async function executeDeleteTarget() {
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
export async function loadRoomsView() {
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

export function openRoomModal(room = null) {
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

export async function submitRoomForm(event) {
  event.preventDefault();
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
      await apiFetch("/api/rooms", { method: "POST", body: { name, location, sort_order } });
      showToast(`机房「${name}」已创建`, "success");
    } else {
      await apiFetch(`/api/rooms/${state.editingRoomId}`, { method: "PATCH", body: { name, location, sort_order } });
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
}

// ===========================================================================
// Users Management (Admin Only)
// ===========================================================================
export async function loadUsersView() {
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

export function openUserModal(user = null) {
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

export async function submitUserForm(event) {
  event.preventDefault();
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
    const fieldId = msg.includes("账号") ? "uUsernameMsg" : msg.includes("密码") ? "uPasswordMsg" : "uDisplayNameMsg";
    $(fieldId).textContent = msg;
    $(fieldId).setAttribute("data-error", "true");
  } finally {
    btn.removeAttribute("aria-busy");
    btn.disabled = false;
  }
}

export function openResetPwdModal(user) {
  state.resetPwdUserId = user.id;
  $("resetPwdForm").reset();
  $("resetNewPwdMsg").textContent = "";
  $("resetPwdTargetHint").textContent = `正在为「${user.display_name}（${user.username}）」重置密码，重置后其所有设备需重新登录。`;
  openModal("resetPwdBackdrop", $("resetNewPwd"));
}

export async function submitResetPwdForm(event) {
  event.preventDefault();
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
}
