import { apiGet, apiPost, deviceStatus, callInboxAction, escapeHtml } from "../api.js";

export function stopInlineMirror() {
  const box = document.getElementById("overviewMirrorBox");
  if (!box) return;
  const frame = box.querySelector("iframe");
  if (frame) {
    try { frame.contentWindow?.hostDeactivate?.(); } catch {}
    frame.remove();
  }
  box.classList.add("hidden");
  document.querySelector('[data-ov="toggle-mirror"]').textContent = "展开实时同屏";
}

let draftTitle = "";
let draftText = "";

function phoneControl(params) {
  return callInboxAction({ action: "phone_control", params });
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

export async function renderOverviewView(ctx) {
  const [inboxRes, diagRes, settingsRes] = await Promise.all([
    apiGet("/api/inbox").catch(() => ({ ok: false })),
    apiGet("/api/workbench/diagnostics").catch(() => ({ ok: false })),
    apiGet("/api/workbench/settings").catch(() => ({ ok: false })),
  ]);

  const contacts = settingsRes.settings?.contacts || {};
  const contactEntries = Object.entries(contacts);
  const html = `
    <div class="view-stack">
      <div id="ovStatus">${overviewStatus(inboxRes, diagRes.diagnostics)}</div>
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">手机实时控制与同屏</div>
            <div class="card-desc">一键切换耳机归属、开启实时同屏、截屏回传或发送系统指令</div>
          </div>
          <div class="btn-group">
            <button class="btn btn-sm" data-ov="airpods-mac">耳机切到 Mac</button>
            <button class="btn btn-secondary btn-sm" data-ov="airpods-phone">耳机切到手机</button>
            <button class="btn btn-secondary btn-sm" data-ov="toggle-mirror">展开实时同屏</button>
            <a class="btn btn-secondary btn-sm" href="/mirror" target="_blank" rel="noopener">独立同屏窗</a>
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
              : `<div class="empty-state" style="padding:20px 10px;">${settingsRes.ok ? "暂未配置快捷联系人，点击右上角「管理联系人」添加" : "联系人读取失败，请刷新重试"}</div>`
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
  if (textInput) textInput.oninput = () => { draftText = textInput.value; };
  ctx.bindClickHandler(async (el) => {
    const ov = el.dataset.ov;
    if (!ov) return false;
    try {
      if (ov === "airpods-mac") {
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
          el.textContent = "收起同屏";
        }
      } else if (ov === "ctrl") {
        const ctrlAction = el.dataset.ctrlAction;
        const payload = { action: ctrlAction };
        if (el.dataset.target) payload.target = el.dataset.target;
        if (el.dataset.dir) {
          payload.stream = "music";
          payload.direction = el.dataset.dir;
        }
        if (el.dataset.app) payload.packageOrAlias = el.dataset.app;
        const r = await phoneControl(payload);
        ctx.toast(r.result?.hint || (ctrlAction === "refresh" ? "已更新手机状态" : "指令已执行"));
        if (ctrlAction === "refresh") ctx.refreshStatus?.();
      } else if (ov === "screenshot") {
        ctx.toast("正在请求手机截屏…");
        const r = await phoneControl({ action: "take_screenshot", saveToInbox: true });
        ctx.toast(r.result?.inboxItemId ? "截屏已回传至收件箱" : "未收到截屏入箱确认", !r.result?.inboxItemId);
      } else if (ov === "pull-clip") {
        const r = await callInboxAction({ action: "get_phone_clipboard", copyToMac: true });
        const text = r.result?.text;
        ctx.toast(text ? `已同步手机剪贴板（${text.length} 字）` : "手机剪贴板为空");
      } else if (ov === "find-phone") {
        const r = await phoneControl({ action: "find_phone" });
        ctx.toast(r.ok ? "已触发手机响铃" : r.error || "操作失败", !r.ok);
      } else if (ov === "ota") {
        if (!window.confirm("在手机上启动 APK 更新检查？安装仍需手机确认。")) return true;
        const r = await callInboxAction({ action: "ota_update" });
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
          ctx.toast(r.ok ? "已在手机打开网址" : r.error || "打开失败", !r.ok);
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
          const r = await callInboxAction({ action: "set_phone_clipboard", text });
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
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
