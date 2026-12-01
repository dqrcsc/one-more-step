import { apiGet, apiPost, callInboxAction, escapeHtml } from "../api.js";

let inlineMirrorOpen = false;

export async function renderOverviewView(ctx) {
  const [inboxRes, diagRes, settingsRes] = await Promise.all([
    apiGet("/api/inbox").catch(() => ({ ok: false })),
    apiGet("/api/workbench/diagnostics").catch(() => ({ ok: false })),
    apiGet("/api/workbench/settings").catch(() => ({ ok: false })),
  ]);

  const st = inboxRes.phoneStatus || {};
  const tier = inboxRes.activeTier || diagRes.diagnostics?.activeTier || "DISCONNECTED";
  const online = tier !== "DISCONNECTED";
  const airpods = diagRes.diagnostics?.airpods || {};
  const macCtl = settingsRes.settings?.macControlStatus || diagRes.diagnostics?.macControl || {};
  const stayAwake = diagRes.diagnostics?.stayAwake || settingsRes.settings?.stayAwakeStatus || {};
  const contacts = settingsRes.settings?.contacts || {};
  const contactEntries = Object.entries(contacts);

  const batteryText = typeof st.batteryLevel === "number" ? `${st.batteryLevel}%${st.isCharging ? " ⚡" : ""}` : "--";
  const tierLabel =
    tier === "LAN_DIRECT" ? "局域网直连" : tier === "BT_RFCOMM" ? "蓝牙近场" : tier === "WAN_RELAY" ? "跨网中继" : "未连接";

  const html = `
    <div class="view-stack">
      <div class="grid-4">
        <div class="stat-card">
          <div class="stat-label">手机连接通道</div>
          <div class="stat-value" style="color:${online ? "var(--green)" : "var(--text-muted)"}">${escapeHtml(tierLabel)}</div>
          <div class="stat-sub">${escapeHtml(st.deviceModel || "等待手机上线")}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">电量与前台应用</div>
          <div class="stat-value">${escapeHtml(batteryText)}</div>
          <div class="stat-sub">${escapeHtml(st.foregroundApp || st.wifiSsid || "状态同步中")}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">AirPods 音频路由</div>
          <div class="stat-value">${escapeHtml(airpods.connectedOnMac ? "Mac 接管" : airpods.connectedOnPhone ? "手机接管" : "待命")}</div>
          <div class="stat-sub">${airpods.autoSwitchEnabled ? "自动无感切换已开启" : "手动切换模式"}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Mac 遥控与防休眠</div>
          <div class="stat-value">${macCtl.accessibilityTrusted ? "权限正常" : "需检查权限"}</div>
          <div class="stat-sub">${escapeHtml(stayAwake.policy === "auto_away" ? "智能离席守卫" : stayAwake.policy === "always" ? "常开防休眠" : "防休眠已关闭")}</div>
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
            <button class="btn btn-secondary btn-sm" data-ov="toggle-mirror">${inlineMirrorOpen ? "收起同屏" : "展开实时同屏"}</button>
            <a class="btn btn-secondary btn-sm" href="/mirror" target="_blank" rel="noopener">独立同屏窗</a>
          </div>
        </div>

        <div id="overviewMirrorBox" class="${inlineMirrorOpen ? "" : "hidden"}" style="margin-bottom:14px;">
          <iframe class="mirror-frame" src="${inlineMirrorOpen ? "/mirror?embed=1" : "about:blank"}"></iframe>
        </div>

        <div class="btn-group" style="margin-bottom:10px;">
          <button class="btn btn-secondary btn-sm" data-ov="ctrl" data-ctrl-action="refresh">刷新手机状态</button>
          <button class="btn btn-secondary btn-sm" data-ov="screenshot">立即截屏回传</button>
          <button class="btn btn-secondary btn-sm" data-ov="pull-clip">读手机剪贴板</button>
          <button class="btn btn-secondary btn-sm" data-ov="find-phone">响铃找手机</button>
          <button class="btn btn-secondary btn-sm" data-ov="ota">推送 APK 升级</button>
          <button class="btn btn-secondary btn-sm" data-ov="speak">语音播报</button>
          <button class="btn btn-secondary btn-sm" data-ov="open-url">手机开网址</button>
        </div>

        <div class="btn-group">
          <span class="muted" style="font-size:12px;">快捷操控：</span>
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
        </div>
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
            <input class="input" id="ovPushTitle" placeholder="标题（可选）" />
            <textarea class="textarea" id="ovPushText" placeholder="输入文字、链接或 Markdown 内容…"></textarea>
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
            <button class="btn btn-ghost btn-sm" data-action="nav" data-route="settings">管理联系人</button>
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
                    <button class="btn btn-secondary btn-sm" data-ov="dial" data-number="${escapeHtml(info.number)}" data-sim="${escapeHtml(info.sim || "")}">拨打</button>
                  </div>`
                  )
                  .join("")}</div>`
              : `<div class="empty-state" style="padding:20px 10px;">暂未配置快捷联系人，点击右上角「管理联系人」添加</div>`
          }
        </div>
      </div>
    </div>
  `;

  ctx.setContent(html);
  ctx.bindClickHandler(async (el) => {
    const ov = el.dataset.ov;
    if (!ov) return false;
    try {
      if (ov === "airpods-mac") {
        const r = await callInboxAction({ action: "switch_airpods_to_mac" });
        ctx.toast(r.ok ? "AirPods 已切换到 Mac" : r.error || "切换失败", !r.ok);
        ctx.refresh();
      } else if (ov === "airpods-phone") {
        const r = await callInboxAction({ action: "switch_airpods_to_phone" });
        ctx.toast(r.ok ? "AirPods 已切换到手机" : r.error || "切换失败", !r.ok);
        ctx.refresh();
      } else if (ov === "toggle-mirror") {
        inlineMirrorOpen = !inlineMirrorOpen;
        ctx.refresh();
      } else if (ov === "ctrl") {
        const ctrlAction = el.dataset.ctrlAction;
        const payload = { action: "control_phone", ctrlAction };
        if (el.dataset.target) payload.target = el.dataset.target;
        if (el.dataset.dir) {
          payload.stream = "music";
          payload.direction = el.dataset.dir;
        }
        if (el.dataset.app) payload.packageOrAlias = el.dataset.app;
        const r = await callInboxAction(payload);
        ctx.toast(r.ok ? "指令已发送" : r.error || "执行失败", !r.ok);
        if (ctrlAction === "refresh") ctx.refresh();
      } else if (ov === "screenshot") {
        ctx.toast("正在请求手机截屏…");
        const r = await callInboxAction({ action: "take_screenshot" });
        ctx.toast(r.ok ? "截屏已回传至收件箱" : r.error || "截屏失败", !r.ok);
      } else if (ov === "pull-clip") {
        const r = await callInboxAction({ action: "pull_phone_clipboard" });
        if (r.ok && r.text) {
          await navigator.clipboard?.writeText(r.text).catch(() => {});
          ctx.toast(`已同步手机剪贴板（${r.text.length} 字）`);
        } else {
          ctx.toast(r.error || "手机剪贴板为空", !r.ok);
        }
      } else if (ov === "find-phone") {
        const r = await callInboxAction({ action: "find_phone" });
        ctx.toast(r.ok ? "已触发手机响铃" : r.error || "操作失败", !r.ok);
      } else if (ov === "ota") {
        const r = await callInboxAction({ action: "trigger_ota" });
        ctx.toast(r.ok ? "已推送 APK 更新通知" : r.error || "推送失败", !r.ok);
      } else if (ov === "speak") {
        const text = window.prompt("请输入要让手机语音播报的内容：");
        if (text && text.trim()) {
          const r = await callInboxAction({ action: "control_phone", ctrlAction: "speak", text: text.trim() });
          ctx.toast(r.ok ? "已发送播报指令" : r.error || "播报失败", !r.ok);
        }
      } else if (ov === "open-url") {
        const url = window.prompt("请输入要让手机打开的网址：", "https://");
        if (url && url.trim()) {
          const r = await callInboxAction({ action: "control_phone", ctrlAction: "open_url", url: url.trim() });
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
          const r = await callInboxAction({ action: "sync_phone_clipboard", text });
          ctx.toast(r.ok ? "已写入手机剪贴板" : r.error || "写入失败", !r.ok);
        }
      } else if (ov === "dial") {
        const number = el.dataset.number;
        const sim = el.dataset.sim;
        const r = await callInboxAction({ action: "control_phone", ctrlAction: "dial", number, ...(sim ? { sim } : {}) });
        ctx.toast(r.ok ? `正在拨打 ${number}` : r.error || "拨号失败", !r.ok);
      }
    } catch (err) {
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
