import { apiGet, getWorkbenchSummary, apiPost, deviceStatus, callInboxAction, escapeHtml, formatRelativeTime } from "../api.js";

export function stopInlineMirror() {
  const box = document.getElementById("overviewMirrorBox");
  if (!box) return;
  const frame = box.querySelector("iframe");
  if (frame) {
    try { frame.contentWindow?.hostDeactivate?.(); } catch {}
    frame.remove();
  }
  box.classList.add("hidden");
  document.querySelector('[data-ov="toggle-mirror"]').textContent = "展开预览";
}

let draftTitle = "";
let draftText = "";

let pendingScreenWait;

export function cancelScreenWait() {
  pendingScreenWait?.notice?.remove();
  pendingScreenWait = null;
}

async function runOnScreen(ctx, payload, label) {
  if (pendingScreenWait) throw new Error("已有指令在等待手机，请先完成或取消");
  const wait = {
    deadline: Date.now() + 30000,
    unlockAttempted: false,
    unlockFallbackMsg: "",
    postUnlockChecks: 0,
  };
  pendingScreenWait = wait;
  const showNotice = (text) => {
    if (!wait.notice) {
      const notice = document.createElement("div");
      notice.className = "toast";
      notice.setAttribute("role", "status");
      const cancel = document.createElement("button");
      cancel.className = "btn btn-sm";
      cancel.textContent = "取消";
      cancel.onclick = cancelScreenWait;
      wait.notice = notice;
      wait.cancel = cancel;
      document.getElementById("toastHost")?.appendChild(notice);
    }
    wait.notice.textContent = text;
    wait.notice.appendChild(wait.cancel);
  };
  try {
    while (pendingScreenWait === wait && ctx.isCurrent()) {
      if (Date.now() >= wait.deadline) throw new Error("等待手机解锁超时，未发送指令");
      const state = await apiGet("/api/workbench/diagnostics/phone-screen");
      if (pendingScreenWait !== wait || !ctx.isCurrent() || document.hidden) break;
      if (Date.now() >= wait.deadline) throw new Error("等待手机解锁超时，未发送指令");
      if (typeof state.locked !== "boolean" || typeof state.interactive !== "boolean") throw new Error("屏幕状态不完整，未发送指令");
      if (!state.route || (wait.route && wait.route !== state.route)) throw new Error("手机连接已变化，请重新操作");
      wait.route = state.route;
      if (!state.locked && state.interactive) {
        cancelScreenWait();
        const response = await callInboxAction({ ...payload, screenRoute: state.route });
        const result = response.result;
        if (!result || typeof result !== "object") throw new Error("未收到手机执行回执，请核对结果");
        if (result.screenLocked || result?.status?.screenLocked || result?.status?.screenInteractive === false) {
          throw new Error("手机已锁屏或熄屏，无法确认执行结果，请核对后重试");
        }
        return response;
      }

      // Automatically wake & unlock the phone once before prompting for manual unlock
      if (!wait.unlockAttempted) {
        wait.unlockAttempted = true;
        showNotice("手机未亮屏解锁，正在自动亮屏解锁并执行「" + label + "」 ");
        try {
          const unlockDeadline = Math.min(wait.deadline, Date.now() + 15000);
          const unlockRes = await callInboxAction({
            action: "phone_control",
            params: { action: "unlock_screen", deadlineMs: unlockDeadline },
            screenRoute: state.route,
          });
          if (pendingScreenWait !== wait || !ctx.isCurrent() || document.hidden) break;
          const u = unlockRes?.result;
          if (u && u.unlocked === true && u.screenLocked !== true && u.screenInteractive !== false) {
            // Re-probe live screen state right away (short settle pause on real devices if needed)
            continue;
          }
          wait.unlockFallbackMsg = u?.error || u?.hint || "自动亮屏解锁未完成";
        } catch (err) {
          if (pendingScreenWait !== wait || !ctx.isCurrent() || document.hidden) break;
          const msg = String(err?.message || "");
          if (/连接已变化|手机未连接|ERR_SESSION_REVOKED|ERR_USER_INTERRUPTED|ERR_GUI_DEADLINE/i.test(msg)) {
            throw err;
          }
          wait.unlockFallbackMsg = msg || "自动亮屏解锁未完成";
        }
        showNotice(
          (wait.unlockFallbackMsg ? wait.unlockFallbackMsg + "；" : "") +
            "请在手机上亮屏并解锁，30 秒内将继续「" + label + "」 "
        );
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }

      if (!wait.unlockFallbackMsg) {
        wait.postUnlockChecks += 1;
        if (wait.postUnlockChecks <= 2) {
          showNotice("手机已解锁，正在等待屏幕就绪以继续「" + label + "」 ");
          await new Promise(resolve => setTimeout(resolve, 250));
          continue;
        }
        wait.unlockFallbackMsg = "自动解锁后手机仍处于锁屏状态";
      }

      showNotice(
        wait.unlockFallbackMsg + "；请在手机上亮屏并解锁，30 秒内将继续「" + label + "」 "
      );
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new DOMException("等待已取消", "AbortError");
  } finally {
    if (pendingScreenWait === wait) cancelScreenWait();
  }
}

export function overviewStatus(inbox, diagnostics) {
  const { phone, label, online, battery, airpods, owner } = deviceStatus(inbox, diagnostics);
  const st = phone || {};
  const macCtl = diagnostics?.macControl || {};
  const stayAwake = diagnostics?.stayAwake || inbox?.status?.stayAwakeStatus || {};
  return `
      <div class="grid-4">
        <div class="stat-card">
          <div class="stat-label">手机连接通道</div>
          <div class="stat-value" style="color:${online ? "var(--green)" : "var(--text-muted)"}">${escapeHtml(label)}</div>
          <div class="stat-sub">${escapeHtml(st.deviceModel || (online ? "已连接" : "暂无设备信息"))}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">电量与前台应用</div>
          <div class="stat-value">${escapeHtml(battery)}</div>
          <div class="stat-sub">${escapeHtml(st.foregroundAppLabel || st.wifiSsid || "状态同步中")}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">AirPods 音频路由</div>
          <div class="stat-value">${escapeHtml(owner)}</div>
          <div class="stat-sub">${airpods.autoSwitchEnabled == null ? "模式未知" : airpods.autoSwitchEnabled ? "自动无感切换已开启" : "手动切换模式"}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Mac 遥控与防休眠</div>
          <div class="stat-value">${macCtl.accessibilityTrusted == null ? "权限未知" : macCtl.accessibilityTrusted ? "权限正常" : "需检查权限"}</div>
          <div class="stat-sub">${escapeHtml(!stayAwake.policy ? "策略未知" : stayAwake.policy === "auto_away" ? "智能离席守卫" : stayAwake.policy === "always" ? "常开防休眠" : "防休眠已关闭")}</div>
        </div>
      </div>`;
}

function overviewTagLabel(item) {
  if (item.intentTag === "sms_otp") return { text: "验证码", cls: "chip-blue" };
  if (item.intentTag === "ui_bug") return { text: "UI 报错", cls: "chip-red" };
  if (item.intentTag === "pkb_vault") return { text: "知识库", cls: "chip-purple" };
  if (item.intentTag === "voice_idea") return { text: "灵感", cls: "chip-amber" };
  const title = String(item.title || "");
  const hasShot = title.includes("截屏") || /screenshot/i.test(title) ||
    (Array.isArray(item.files) && item.files.some((f) => String(f.mimeType || "").startsWith("image/") && /screenshot|截屏/i.test(String(f.fileName || ""))));
  if (item.intentTag === "default_inbox" && hasShot) return { text: "截屏", cls: "" };
  return { text: "收件箱", cls: "" };
}

function renderOverviewAgentsBody(runningAgents) {
  const list = Array.isArray(runningAgents) ? runningAgents : [];
  if (!list.length) {
    return `<div class="empty-state" style="padding:18px 10px;">当前没有运行中的智能体任务 · 全部待命</div>`;
  }
  return `<div class="list-stack">
    ${list.slice(0, 4).map((s) => `
      <div class="list-item selectable" style="padding:9px 12px;" data-action="nav" data-route="agents">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div class="btn-group" style="min-width:0;flex:1;">
            <span class="chip chip-green"><span class="pulse-dot"></span>运行中</span>
            <span class="chip chip-blue">${escapeHtml(s.backend)}</span>
            <strong style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.title || s.sessionId)}</strong>
          </div>
          <span class="muted tabular" style="font-size:11px;flex-shrink:0;">${escapeHtml(formatRelativeTime(s.updatedAtMs))}</span>
        </div>
        ${s.lastSummary ? `<div class="session-summary-line" style="font-size:11.5px;margin-top:3px;">${escapeHtml(s.lastSummary)}</div>` : ""}
      </div>
    `).join("")}
  </div>`;
}

function renderOverviewInboxBody(pendingItems) {
  const list = Array.isArray(pendingItems) ? pendingItems : [];
  if (!list.length) {
    return `<div class="empty-state" style="padding:18px 10px;">收件箱已清空，暂无未处理投递</div>`;
  }
  return `<div class="list-stack">
    ${list.slice(0, 5).map((item) => {
      const badge = overviewTagLabel(item);
      const files = Array.isArray(item.files) ? item.files : [];
      const firstImg = files.find((f) => String(f.mimeType || "").startsWith("image/"));
      const preview = item.otpCode
        ? `验证码 ${item.otpCode}`
        : item.title || item.textContent || item.voiceTranscript || files[0]?.fileName || "新投递";
      return `
        <div class="form-row" style="padding:7px 0;gap:10px;">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="chip ${badge.cls}" style="font-size:10.5px;padding:1px 6px;">${escapeHtml(badge.text)}</span>
              <span style="font-size:12.5px;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(String(preview).slice(0, 64))}</span>
            </div>
            <div class="muted tabular" style="font-size:11px;margin-top:2px;">${escapeHtml(formatRelativeTime(item.createdAtMs))}</div>
          </div>
          <div class="btn-group" style="flex-shrink:0;">
            ${item.otpCode ? `<button class="btn btn-sm" data-ov="quick-copy-otp" data-item-id="${escapeHtml(item.itemId)}" data-otp="${escapeHtml(item.otpCode)}">复制码</button>` : ""}
            ${!item.otpCode && firstImg ? `<button class="btn btn-secondary btn-sm" data-ov="quick-copy-img" data-item-id="${escapeHtml(item.itemId)}" data-abs-path="${escapeHtml(firstImg.absPath || "")}">复制图</button>` : ""}
            ${!item.otpCode && !firstImg && item.textContent ? `<button class="btn btn-secondary btn-sm" data-ov="quick-copy-text" data-item-id="${escapeHtml(item.itemId)}">复制</button>` : ""}
            <button class="btn btn-ghost btn-sm" data-ov="quick-mark-done" data-item-id="${escapeHtml(item.itemId)}" title="标为已处理">✓</button>
          </div>
        </div>
      `;
    }).join("")}
  </div>`;
}

export async function renderOverviewView(ctx) {
  const summary = await getWorkbenchSummary().catch(() => ({ ok: false }));
  if (!ctx.isCurrent()) return;
  let pendingItems = Array.isArray(summary.recentPendingInbox) ? summary.recentPendingInbox : [];
  let runningAgents = Array.isArray(summary.runningAgents) ? summary.runningAgents : [];
  let unreadCount = Number(summary.unread || pendingItems.length || 0);
  const contacts = summary.contacts || {};
  const contactEntries = Object.entries(contacts);
  const html = `
    <div class="view-stack">
      <div id="ovStatus">${overviewStatus(null, summary.diagnostics)}</div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">正在运行的智能体<span id="ovAgentsCountText">${runningAgents.length > 0 ? `（${runningAgents.length}）` : ""}</span></div>
              <div class="card-desc">Codex / Antigravity / WorkBuddy / OpenCode 实时状态</div>
            </div>
            <button class="btn btn-ghost btn-sm" data-action="nav" data-route="agents">全部会话</button>
          </div>
          <div id="ovAgentsBody">${renderOverviewAgentsBody(runningAgents)}</div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">待处理收件箱<span id="ovPendingCountText">${unreadCount > 0 ? `（${unreadCount}）` : ""}</span></div>
              <div class="card-desc">手机推来的验证码、截屏与备忘，一键复制或完成</div>
            </div>
            <div class="btn-group">
              ${unreadCount > 0 ? `<button class="btn btn-secondary btn-sm" id="ovMarkAllBtn" data-ov="quick-mark-all-done">全部已处理</button>` : `<button class="btn btn-secondary btn-sm hidden" id="ovMarkAllBtn" data-ov="quick-mark-all-done">全部已处理</button>`}
              <button class="btn btn-ghost btn-sm" data-action="nav" data-route="inbox">收件箱</button>
            </div>
          </div>
          <div id="ovInboxBody">${renderOverviewInboxBody(pendingItems)}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">手机实时控制与同屏</div>
            <div class="card-desc">一键切换耳机归属、开启实时同屏、截屏回传或发送系统指令</div>
          </div>
          <div class="btn-group">
            <button class="btn btn-sm" data-ov="airpods-mac">耳机切到 Mac</button>
            <button class="btn btn-secondary btn-sm" data-ov="airpods-phone">耳机切到手机</button>
            <button class="btn btn-secondary btn-sm" data-ov="toggle-mirror">展开预览</button>
            <button class="btn btn-secondary btn-sm" data-action="nav" data-route="mirror">打开手机镜像</button>
          </div>
        </div>

        <div id="overviewMirrorBox" class="hidden" style="margin-bottom:14px;"></div>

        <div class="btn-group" style="margin-bottom:10px;">
          <button class="btn btn-secondary btn-sm" data-ov="ctrl" data-ctrl-action="refresh">刷新手机状态</button>
          <button class="btn btn-secondary btn-sm" data-ov="screenshot">立即截屏回传</button>
          <button class="btn btn-secondary btn-sm" data-ov="pull-clip">读手机剪贴板</button>
          <button class="btn btn-secondary btn-sm" data-ov="find-phone">响铃找手机</button>
          <button class="btn btn-secondary btn-sm" data-ov="speak">语音播报</button>
          <button class="btn btn-secondary btn-sm" data-ov="open-url">手机开网址</button>
        </div>

        <details class="extra-controls">
          <summary>更多操作 · 系统导航、音量、启动应用与升级</summary>
          <div class="btn-group">
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="system_action" data-target="home">桌面</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="system_action" data-target="back">返回</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="system_action" data-target="recents">多任务</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="system_action" data-target="lock_screen">锁屏</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="set_volume" data-dir="down">音量 -</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="set_volume" data-dir="up">音量 +</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="set_volume" data-dir="mute">静音</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="launch_app" data-app="wechat">微信</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="launch_app" data-app="lark">飞书</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="launch_app" data-app="camera">相机</button>
            <button class="btn btn-ghost btn-sm" data-ov="ctrl" data-ctrl-action="launch_app" data-app="settings">设置</button>
            <button class="btn btn-secondary btn-sm" data-ov="ota">推送 APK 升级</button>
          </div>
        </details>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">反向推送到手机</div>
              <div class="card-desc">将文本、链接或 Markdown 笔记直接发往手机时间流、微信或剪贴板</div>
            </div>
          </div>
          <div class="list-stack">
            <input class="input" id="ovPushTitle" value="${escapeHtml(draftTitle)}" placeholder="标题（可选）" />
            <textarea class="textarea" id="ovPushText" placeholder="输入文字、链接或 Markdown 内容…">${escapeHtml(draftText)}</textarea>
            <div class="btn-group">
              <button class="btn btn-sm" data-ov="push-phone">推送到手机时间流</button>
              <button class="btn btn-secondary btn-sm" data-ov="push-wechat">推送到手机微信</button>
              <button class="btn btn-secondary btn-sm" data-ov="push-clip">写入手机剪贴板</button>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">快捷拨号与常用入口</div>
              <div class="card-desc">在「设置与诊断 → 手机辅助」中维护常用联系人</div>
            </div>
            <button class="btn btn-ghost btn-sm" data-action="nav" data-route="settings" data-group="phone">管理联系人</button>
          </div>
          ${
            contactEntries.length
              ? `<div class="list-stack">${contactEntries
                  .slice(0, 5)
                  .map(
                    ([name, info]) => `
                  <div class="form-row" style="padding:8px 0;">
                    <div>
                      <div class="form-label">${escapeHtml(name)}</div>
                      <div class="form-hint mono">${escapeHtml(info.number)}${info.sim ? ` · SIM${escapeHtml(info.sim)}` : ""}</div>
                    </div>
                    <button class="btn btn-secondary btn-sm" data-ov="dial" data-number="${escapeHtml(info.number)}" data-sim="${escapeHtml(info.sim || "")}">打开拨号盘</button>
                  </div>`
                  )
                  .join("")}</div>`
              : `<div class="empty-state" style="padding:20px 10px;">${summary.ok ? "暂未配置快捷联系人，点击右上角「管理联系人」添加" : "联系人读取失败，请刷新重试"}</div>`
          }
        </div>
      </div>
    </div>
  `;

  if (!ctx.isCurrent()) return;
  ctx.setContent(html);
  const titleInput = document.getElementById("ovPushTitle");
  const textInput = document.getElementById("ovPushText");
  if (titleInput) titleInput.oninput = () => { draftTitle = titleInput.value; };
  if (textInput) {
    textInput.oninput = () => { draftText = textInput.value; };
    if (typeof textInput.addEventListener === "function") {
      textInput.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          document.querySelector('[data-ov="push-phone"]')?.click();
        }
      });
    }
  }

  const refreshLiveWidgets = async () => {
    const fresh = await getWorkbenchSummary().catch(() => null);
    if (!fresh || !ctx.isCurrent()) return;
    pendingItems = Array.isArray(fresh.recentPendingInbox) ? fresh.recentPendingInbox : [];
    runningAgents = Array.isArray(fresh.runningAgents) ? fresh.runningAgents : [];
    unreadCount = Number(fresh.unread || pendingItems.length || 0);
    const agBody = document.getElementById("ovAgentsBody");
    if (agBody) agBody.innerHTML = renderOverviewAgentsBody(runningAgents);
    const agCount = document.getElementById("ovAgentsCountText");
    if (agCount) agCount.textContent = runningAgents.length > 0 ? `（${runningAgents.length}）` : "";
    const inbBody = document.getElementById("ovInboxBody");
    if (inbBody) inbBody.innerHTML = renderOverviewInboxBody(pendingItems);
    const pendCount = document.getElementById("ovPendingCountText");
    if (pendCount) pendCount.textContent = unreadCount > 0 ? `（${unreadCount}）` : "";
    const markAllBtn = document.getElementById("ovMarkAllBtn");
    if (markAllBtn) markAllBtn.classList.toggle("hidden", unreadCount === 0);
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function" && ctx.onCleanup) {
    const onSse = (e) => {
      const topic = e?.detail?.topic;
      if (topic === "inbox" || topic === "agents" || topic === "status") {
        void refreshLiveWidgets();
      }
    };
    window.addEventListener("oms:workbench-event", onSse);
    ctx.onCleanup(() => window.removeEventListener("oms:workbench-event", onSse));
  }

  ctx.bindClickHandler(async (el) => {
    const onScreen = payload => runOnScreen(ctx, payload, el.textContent?.trim() || "手机操作");
    const phoneControl = params => {
      const payload = { action: "phone_control", params };
      const foreground = ["launch_app", "open_url", "take_screenshot", "dial"].includes(params.action)
        || (params.action === "system_action" && params.target !== "lock_screen");
      return foreground ? onScreen(payload) : callInboxAction(payload);
    };
    const ov = el.dataset.ov;
    if (!ov) return false;
    try {
      if (ov === "quick-copy-otp") {
        const otp = el.dataset.otp || "";
        const itemId = el.dataset.itemId || "";
        await callInboxAction({ action: "copy_mac_clipboard", text: otp });
        if (itemId) await callInboxAction({ action: "mark_processed", itemId, processed: true }).catch(() => {});
        ctx.toast("验证码已复制并标为已处理");
        ctx.refreshStatus?.();
        await refreshLiveWidgets();
      } else if (ov === "quick-copy-img") {
        const itemId = el.dataset.itemId || "";
        const absPath = el.dataset.absPath || "";
        const r = await callInboxAction({ action: "copy_image_clipboard", itemId, absPath });
        ctx.toast(r.ok ? "图片已复制到剪贴板" : r.error || "复制图片失败", !r.ok);
      } else if (ov === "quick-copy-text") {
        const itemId = el.dataset.itemId || "";
        const found = pendingItems.find((x) => x.itemId === itemId);
        if (found?.textContent) {
          await callInboxAction({ action: "copy_mac_clipboard", text: found.textContent });
          ctx.toast("已复制到剪贴板");
        }
      } else if (ov === "quick-mark-done") {
        const itemId = el.dataset.itemId || "";
        await callInboxAction({ action: "mark_processed", itemId, processed: true });
        ctx.toast("已标为已处理");
        ctx.refreshStatus?.();
        await refreshLiveWidgets();
      } else if (ov === "quick-mark-all-done") {
        const r = await callInboxAction({ action: "mark_all_processed" });
        ctx.toast(r.ok ? `已将 ${r.markedCount ?? 0} 条标为已处理` : r.error || "操作失败", !r.ok);
        ctx.refreshStatus?.();
        await refreshLiveWidgets();
      } else if (ov === "airpods-mac") {
        const r = await callInboxAction({ action: "airpods_switch_mac" });
        ctx.toast(r.ok ? "AirPods 已切换到 Mac" : r.error || "切换失败", !r.ok);
        ctx.refreshStatus?.();
      } else if (ov === "airpods-phone") {
        const r = await callInboxAction({ action: "airpods_switch_phone" });
        ctx.toast(r.ok ? "AirPods 已切换到手机" : r.error || "切换失败", !r.ok);
        ctx.refreshStatus?.();
      } else if (ov === "toggle-mirror") {
        const box = document.getElementById("overviewMirrorBox");
        if (box.querySelector("iframe")) {
          stopInlineMirror();
        } else {
          box.innerHTML = '<iframe class="mirror-frame" title="手机镜像" src="/mirror?hud=1"></iframe>';
          box.classList.remove("hidden");
          el.textContent = "收起预览";
        }
      } else if (ov === "ctrl") {
        const ctrlAction = el.dataset.ctrlAction;
        if (el.dataset.target === "lock_screen") cancelScreenWait();
        const payload = { action: ctrlAction };
        if (el.dataset.target) payload.target = el.dataset.target;
        if (el.dataset.dir) {
          payload.stream = "music";
          payload.direction = el.dataset.dir;
        }
        if (el.dataset.app) payload.packageOrAlias = el.dataset.app;
        const r = await phoneControl(payload);
        const message = ctrlAction === "refresh" ? "已刷新连接信息"
          : ctrlAction === "launch_app" ? "已向手机发送启动应用请求" : "指令已执行";
        ctx.toast(r.result?.hint || message);
        if (ctrlAction === "refresh") ctx.refreshStatus?.();
      } else if (ov === "screenshot") {
        ctx.toast("正在检查手机屏幕状态…");
        const r = await phoneControl({ action: "take_screenshot", saveToInbox: true });
        ctx.toast(r.result?.inboxItemId ? "截屏已回传至收件箱" : "未收到截屏入箱确认", !r.result?.inboxItemId);
      } else if (ov === "pull-clip") {
        const r = await onScreen({ action: "get_phone_clipboard", copyToMac: true });
        const text = r.result?.text;
        ctx.toast(text ? `已同步手机剪贴板（${text.length} 字）` : "手机剪贴板为空");
      } else if (ov === "find-phone") {
        const r = await phoneControl({ action: "find_phone" });
        ctx.toast(r.ok ? "已触发手机响铃" : r.error || "操作失败", !r.ok);
      } else if (ov === "ota") {
        if (!window.confirm("在手机上启动 APK 更新检查？安装仍需手机确认。")) return true;
        const r = await onScreen({ action: "ota_update" });
        ctx.toast(r.result?.message || "已请求升级，请在手机确认");
      } else if (ov === "speak") {
        const text = window.prompt("请输入要让手机语音播报的内容：");
        if (text && text.trim()) {
          const r = await phoneControl({ action: "tts_speak", text: text.trim() });
          ctx.toast(r.ok ? "已发送播报指令" : r.error || "播报失败", !r.ok);
        }
      } else if (ov === "open-url") {
        const url = window.prompt("请输入要让手机打开的网址：", "https://");
        if (url && url.trim()) {
          const r = await phoneControl({ action: "open_url", url: url.trim() });
          ctx.toast(r.ok ? "已向手机发送打开网址请求" : r.error || "打开失败", !r.ok);
        }
      } else if (ov === "push-phone" || ov === "push-wechat" || ov === "push-clip") {
        const title = document.getElementById("ovPushTitle")?.value?.trim() || "";
        const text = document.getElementById("ovPushText")?.value?.trim() || "";
        if (!text) {
          ctx.toast("请先输入要发送的内容", true);
          return true;
        }
        if (ov === "push-phone") {
          const r = await callInboxAction({ action: "push_to_phone", title, text });
          ctx.toast(r.ok ? "已推送到手机时间流" : r.error || "推送失败", !r.ok);
        } else if (ov === "push-wechat") {
          const r = await apiPost("/api/push", { title, text });
          ctx.toast(r.ok ? "已推送到手机微信" : r.error || "推送失败", !r.ok);
        } else {
          const r = await onScreen({ action: "set_phone_clipboard", text });
          ctx.toast(r.ok ? "已写入手机剪贴板" : r.error || "写入失败", !r.ok);
        }
        if (ov !== "push-clip" && ctx.isCurrent() && textInput.value.trim() === text && titleInput.value.trim() === title) {
          draftTitle = titleInput.value = "";
          draftText = textInput.value = "";
        }
      } else if (ov === "dial") {
        const number = el.dataset.number;
        const sim = el.dataset.sim;
        const r = await phoneControl({ action: "dial", dialOnly: true, number, ...(sim ? { sim } : {}) });
        ctx.toast(r.ok ? `已打开拨号盘，未拨出` : r.error || "打开拨号盘失败", !r.ok);
      }
    } catch (err) {
      if (ctx.isCurrent() && err.name !== "AbortError") ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
