import { apiGet, apiPost, escapeHtml } from "../api.js";

const GROUPS = [
  { id: "connection", label: "连接与诊断" },
  { id: "awake", label: "防休眠与离席" },
  { id: "sync", label: "同步与自动化" },
  { id: "audio", label: "AirPods 与音频" },
  { id: "phone", label: "手机辅助与安全" },
  { id: "integrations", label: "扩展集成" },
];

let activeGroup = "connection";
let lastDoctorResult = null;


function toggleRow(id, label, hint, checked) {
  return `
    <div class="form-row">
      <div>
        <div class="form-label">${escapeHtml(label)}</div>
        <div class="form-hint">${escapeHtml(hint)}</div>
      </div>
      <div class="form-control">
        <label class="switch">
          <input type="checkbox" id="${id}" ${checked ? "checked" : ""} />
          <span class="switch-track"></span>
        </label>
      </div>
    </div>
  `;
}

export async function renderSettingsView(ctx, params = {}) {
  const [setRes, diagRes] = await Promise.all([
    apiGet("/api/workbench/settings"),
    apiGet("/api/workbench/diagnostics").catch(() => ({ ok: false, diagnostics: {} })),
  ]);
  const s = setRes.settings;
  if (!setRes.ok || typeof s?.autoSwitchAirpods !== "boolean") throw new Error("未能读取完整设置，请重试");
  if (!ctx.isCurrent()) return;
  if (GROUPS.some((g) => g.id === params.group)) {
    activeGroup = params.group;
    delete params.group;
  }
  const d = diagRes.diagnostics || {};
  async function save(patch) {
    if (patch.dingtalk) {
      patch.dingtalk = Object.fromEntries(Object.entries(patch.dingtalk).filter(([key, value]) => value !== s.dingtalk?.[key]));
      if (!Object.keys(patch.dingtalk).length) delete patch.dingtalk;
    }
    const changed = Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== s[key]));
    if (!Object.keys(changed).length) throw new Error("没有需要保存的修改");
    const result = await apiPost("/api/workbench/settings", changed);
    if (!result.settings || Object.keys(changed).some((key) =>
      typeof changed[key] === "boolean" && result.settings[key] !== changed[key])) {
      throw new Error("保存结果与设置不符，请刷新核对");
    }
    return result;
  }

  const renderGroupBody = () => {
    if (activeGroup === "connection") {
      const wan = d.wanRelay || {};
      const cd = d.connectionDiagnostics || {};
      return `
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">三通道连接状态与一键诊断</div>
              <div class="card-desc">实时监测 LAN 直连、BLE 近场蓝牙与 WAN 跨网中继健康度</div>
            </div>
            <div class="btn-group">
              <button class="btn btn-sm" data-st="run-doctor">运行 WAN Doctor</button>
              <a class="btn btn-secondary btn-sm" href="/install" target="_blank" rel="noopener">无线安装/配对</a>
            </div>
          </div>
          <div class="grid-3" style="margin-bottom:14px;">
            <div class="stat-card">
              <div class="stat-label">当前活跃通道</div>
              <div class="stat-value" style="font-size:15px;">${escapeHtml(d.activeTier || "状态未知")}</div>
              <div class="stat-sub mono">LAN 端口 :${escapeHtml(s.lanPort || 19527)}</div>
            </div>
            <div class="stat-card">
              <div class="stat-label">WAN 中继状态</div>
              <div class="stat-value" style="font-size:15px;">${!diagRes.ok ? "读取失败" : wan.connected ? "已连通" : wan.enabled ? "连接中/未通" : "未启用"}</div>
              <div class="stat-sub">${escapeHtml(wan.lastError || (wan.wssUrl ? "已配置中继地址" : "未配置 WSS 地址"))}</div>
            </div>
            <div class="stat-card">
              <div class="stat-label">最近通道诊断</div>
              <div class="stat-value" style="font-size:15px;">${escapeHtml(cd.preferredTier || d.activeTier || "--")}</div>
              <div class="stat-sub">${escapeHtml(cd.summary || "多通道自动择优")}</div>
            </div>
          </div>

          ${
            lastDoctorResult
              ? `<pre class="mono" style="font-size:11.5px;background:var(--bg-surface-2);padding:10px 12px;border-radius:8px;overflow-x:auto;margin-bottom:14px;">${escapeHtml(JSON.stringify(lastDoctorResult, null, 2))}</pre>`
              : ""
          }

          <div class="form-row">
            <div>
              <div class="form-label">WAN Relay WSS 地址</div>
              <div class="form-hint">跨网中继服务器 WebSocket 地址（如 wss://relay.example.com/ws）</div>
            </div>
            <div class="form-control" style="min-width:290px;">
              <input class="input mono" id="stWanUrl" value="${escapeHtml(s.wanRelayWssUrl || "")}" placeholder="wss://..." />
            </div>
          </div>
          <div class="form-row">
            <div>
              <div class="form-label">WAN Relay Auth Token</div>
              <div class="form-hint">${s.wanRelayAuthTokenConfigured ? "已配置 Token（留空保持不变，输入新值将覆盖）" : "未配置 Token"}</div>
            </div>
            <div class="form-control" style="min-width:290px;">
              <input class="input mono" type="password" id="stWanToken" placeholder="${s.wanRelayAuthTokenConfigured ? "••••••••（留空不变）" : "输入 Auth Token"}" />
            </div>
          </div>
          <div style="margin-top:12px;display:flex;justify-content:flex-end;">
            <button class="btn btn-sm" data-st="save-connection">保存连接配置</button>
          </div>
        </div>
      `;
    }

    if (activeGroup === "awake") {
      const aw = s.stayAwakeStatus || {};
      return `
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">防休眠与智能离席守卫</div>
              <div class="card-desc">控制 Mac 闲置防休眠策略（使用 caffeinate -i，绝不阻止主动合盖或手动睡眠）</div>
            </div>
            <span class="chip ${aw.holdingAssertion ? "chip-green" : ""}">${aw.holdingAssertion ? "断言生效中" : "未持有断言"}</span>
          </div>
          <div class="form-row">
            <div>
              <div class="form-label">防休眠策略</div>
              <div class="form-hint">${escapeHtml(aw.reason || aw.mode || "")}</div>
            </div>
            <div class="form-control">
              <select class="select" id="stAwakePolicy">
                <option value="auto_away" ${s.stayAwakePolicy === "auto_away" ? "selected" : ""}>智能离席守卫（推荐）</option>
                <option value="always" ${s.stayAwakePolicy === "always" ? "selected" : ""}>始终防闲置休眠</option>
                <option value="off" ${s.stayAwakePolicy === "off" ? "selected" : ""}>关闭</option>
              </select>
            </div>
          </div>
          <div style="margin-top:12px;display:flex;justify-content:flex-end;">
            <button class="btn btn-sm" data-st="save-awake">应用防休眠策略</button>
          </div>
        </div>
      `;
    }

    if (activeGroup === "sync") {
      return `
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">同步与自动化偏好</div>
              <div class="card-desc">控制手机到 Mac 的实时剪贴板、验证码、图片预览与桥接服务</div>
            </div>
            <button class="btn btn-sm" data-st="save-sync">保存偏好</button>
          </div>
          ${toggleRow("stAutoClip", "自动同步纯文本到 Mac 剪贴板", "手机发送文本/灵感时自动写入 Mac 系统剪贴板", s.autoCopyTextToClipboard !== false)}
          ${toggleRow("stAutoPreview", "收到图片自动弹窗预览", "手机发图或截屏回传时自动弹出预览提醒", s.autoPreviewImageOnMac !== false)}
          ${toggleRow("stAutoOtp", "自动同步手机验证码到 Mac", "拦截短信/通知验证码后立即同步并一键复制", s.autoSyncOtpToMac !== false)}
          ${toggleRow("stAutoWxPhone", "微信伴读自动入手机时间流", "尺素完成新文章初筛或早报后静默同步到手机端", s.autoSyncWeChatToPhone !== false)}
          ${toggleRow("stEnableBt", "启用蓝牙近场桥接 (oms-bt-bridge)", "支持 BLE 近场感知、离线通道与 AirPods 无感切换（重启生效）", s.enableBluetoothBridge !== false)}
          ${toggleRow("stEnableWx", "启用微信尺素桥接服务", "自动守护本地微信伴读与定时早报服务", s.enableWeChatBridge !== false)}
        </div>
      `;
    }

    if (activeGroup === "audio") {
      const voices = Object.entries(s.ttsVoiceCatalog || {});
      return `
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">AirPods 自动切换与神经 TTS 音色</div>
              <div class="card-desc">精细配置耳机媒体门控切换与通勤语音播报音色</div>
            </div>
            <button class="btn btn-sm" data-st="save-audio">保存音频设置</button>
          </div>
          ${toggleRow("stAutoAirpods", "AirPods 自动切换归属", "检测到 Mac 或手机持续媒体播放后自动接管耳机（含 320ms 媒体门控防误抢占）", s.autoSwitchAirpods)}
          ${toggleRow("stPauseOther", "切换耳机时自动暂停对端播放", "防止 Mac 与手机声音同时输出造成干扰", s.pauseOtherOnAirpodsSwitch !== false)}
          <div class="form-row">
            <div>
              <div class="form-label">指定 AirPods 蓝牙 MAC 地址</div>
              <div class="form-hint">留空则自动识别已配对的 AirPods</div>
            </div>
            <div class="form-control" style="min-width:240px;">
              <input class="input mono" id="stAirpodsMac" value="${escapeHtml(s.preferredAirpodsMac || "")}" placeholder="AA:BB:CC:DD:EE:FF" />
            </div>
          </div>
          <div class="form-row">
            <div>
              <div class="form-label">默认神经 TTS 播报音色</div>
              <div class="form-hint">用于微信伴读、今日简报及手机语音播报</div>
            </div>
            <div class="form-control" style="min-width:290px;">
              <select class="select" id="stTtsVoice">
                ${voices
                  .map(
                    ([alias, meta]) =>
                      `<option value="${escapeHtml(alias)}" ${alias === s.preferredTtsVoice ? "selected" : ""}>${escapeHtml(meta.label || alias)}</option>`
                  )
                  .join("")}
              </select>
            </div>
          </div>
        </div>
      `;
    }

    if (activeGroup === "phone") {
      const contacts = Object.entries(s.contacts || {});
      const macCtl = s.macControlStatus || {};
      return `
        <div class="list-stack">
          <div class="card">
            <div class="card-header">
              <div>
                <div class="card-title">Mac 遥控权限与手机安全设置</div>
                <div class="card-desc">查看辅助功能授权态并配置默认 SIM 卡槽与远程解锁凭据</div>
              </div>
              <button class="btn btn-sm" data-st="save-phone">保存设置</button>
            </div>
            <div class="form-row">
              <div>
                <div class="form-label">Mac 遥控辅助功能权限（TCC）</div>
                <div class="form-hint">控制手机触控板、飞鼠激光笔与语音直输上屏 Mac</div>
              </div>
              <div class="form-control">
                <span class="chip ${macCtl.accessibilityTrusted ? "chip-green" : "chip-amber"}">${macCtl.accessibilityTrusted == null ? "权限未知，请稍后刷新" : macCtl.accessibilityTrusted ? "已授权正常" : "未授权 / 需在系统设置中开启"}</span>
              </div>
            </div>
            <div class="form-row">
              <div>
                <div class="form-label">默认拨号 SIM 卡槽</div>
                <div class="form-hint">快捷拨号未指定卡槽时使用</div>
              </div>
              <div class="form-control">
                <select class="select" id="stSimSlot" style="width:150px;">
                  <option value="" ${!s.preferredSimSlot ? "selected" : ""}>系统默认</option>
                  <option value="1" ${s.preferredSimSlot === "1" ? "selected" : ""}>SIM 卡 1</option>
                  <option value="2" ${s.preferredSimSlot === "2" ? "selected" : ""}>SIM 卡 2</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <div>
                <div class="form-label">手机远程解锁图案（九宫格 1~9）</div>
                <div class="form-hint">${s.unlockPatternConfigured ? "已安全保存（留空不变，输入新序列如 14789 将更新）" : "未配置（配置后 Mac 操控锁屏手机将自动亮屏并绘制图案解锁）"}</div>
              </div>
              <div class="form-control" style="min-width:240px;">
                <input class="input mono" type="password" id="stUnlockPattern" placeholder="${s.unlockPatternConfigured ? "••••（留空不变）" : "如 14789"}" />
              </div>
            </div>
            <div class="form-row">
              <div>
                <div class="form-label">手机远程解锁 PIN</div>
                <div class="form-hint">${s.unlockPinConfigured ? "已安全保存（留空不变，输入新值将更新）" : "未配置"}</div>
              </div>
              <div class="form-control" style="min-width:240px;">
                <input class="input mono" type="password" id="stUnlockPin" placeholder="${s.unlockPinConfigured ? "••••（留空不变）" : "输入数字 PIN"}" />
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <div>
                <div class="card-title">快捷通讯录（${contacts.length}）</div>
                <div class="card-desc">用于总览页与语音指令一键拨号</div>
              </div>
            </div>
            <div class="grid-4" style="margin-bottom:12px;">
              <input class="input" id="stContactName" placeholder="称呼（如 妈妈）" />
              <input class="input mono" id="stContactNumber" placeholder="手机号" />
              <input class="input" id="stContactSim" placeholder="SIM 1/2（可选）" />
              <button class="btn btn-sm" data-st="add-contact">添加联系人</button>
            </div>
            <table class="data-table">
              <thead><tr><th>称呼</th><th>号码</th><th>SIM</th><th>操作</th></tr></thead>
              <tbody>
                ${
                  contacts.length
                    ? contacts
                        .map(
                          ([name, info]) => `
                      <tr>
                        <td><strong>${escapeHtml(name)}</strong></td>
                        <td class="mono">${escapeHtml(info.number)}</td>
                        <td>${escapeHtml(info.sim || "默认")}</td>
                        <td><button class="btn btn-danger btn-sm" data-st="del-contact" data-name="${escapeHtml(name)}">删除</button></td>
                      </tr>`
                        )
                        .join("")
                    : `<tr><td colspan="4" class="empty-state">暂无联系人</td></tr>`
                }
              </tbody>
            </table>
          </div>
        </div>
      `;
    }

    const dt = s.dingtalk || {};
    return `
      <div class="list-stack">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">钉钉自定义机器人 Webhook</div>
              <div class="card-desc">配置重要告警或审批通知的钉钉群推送（支持 HMAC-SHA256 加签）</div>
            </div>
            <button class="btn btn-sm" data-st="save-dingtalk">保存钉钉配置</button>
          </div>
          ${toggleRow("stDtEnabled", "启用钉钉机器人推送", "开启后支持向指定钉钉群推送通知", Boolean(dt.enabled))}
          <div class="form-row">
            <div>
              <div class="form-label">Webhook URL</div>
              <div class="form-hint">钉钉群自定义机器人地址</div>
            </div>
            <div class="form-control" style="min-width:290px;">
              <input class="input mono" id="stDtWebhook" value="${escapeHtml(dt.webhookUrl || "")}" placeholder="https://oapi.dingtalk.com/robot/send?..." />
            </div>
          </div>
          <div class="form-row">
            <div>
              <div class="form-label">加签 Secret</div>
              <div class="form-hint">${dt.secretConfigured ? "已配置加签密钥（留空不变）" : "未配置（可选）"}</div>
            </div>
            <div class="form-control" style="min-width:290px;">
              <input class="input mono" type="password" id="stDtSecret" placeholder="${dt.secretConfigured ? "••••••••（留空不变）" : "SEC..."}" />
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">微信尺素模型与抓取配置</div>
              <div class="card-desc">管理尺素 AI 模型、公众号抓取策略与定时任务参数</div>
            </div>
            <a class="btn btn-secondary btn-sm" href="/wechat/config" target="_blank" rel="noopener">打开独立尺素配置页</a>
          </div>
          <div class="muted" style="font-size:12.5px;">尺素运行状态：${s.wechatStatus?.running ? "运行中" : "未运行"} · 凭证配置：${s.wechatStatus?.configured ? "已配置" : "未配置"}</div>
        </div>
      </div>
    `;
  };

  const draw = () => ctx.setContent(`
    <div class="view-stack">
      <div class="settings-layout">
        <nav class="settings-nav" aria-label="设置分组">
          ${GROUPS.map(
            (g) => `<button class="settings-nav-btn ${activeGroup === g.id ? "active" : ""}" data-st="group" data-group="${g.id}">${escapeHtml(g.label)}</button>`
          ).join("")}
        </nav>
        <div>${renderGroupBody()}</div>
      </div>
    </div>
  `);
  draw();

  ctx.bindClickHandler(async (el) => {
    const st = el.dataset.st;
    if (!st) return false;
    try {
      if (st === "group") {
        if (activeGroup === el.dataset.group) return true;
        activeGroup = el.dataset.group || "connection";
        draw();
      } else if (st === "run-doctor") {
        ctx.toast("正在执行 WAN Doctor 诊断…");
        const r = await apiPost("/api/workbench/diagnostics/wan-doctor", {});
        lastDoctorResult = r.doctor || r;
        ctx.toast(r.ok ? "诊断完成" : r.error || "诊断失败", !r.ok);
        ctx.refresh();
      } else if (st === "save-connection") {
        const wanRelayWssUrl = document.getElementById("stWanUrl")?.value?.trim() || "";
        const wanRelayAuthToken = document.getElementById("stWanToken")?.value?.trim() || "";
        const r = await save({
          wanRelayWssUrl,
          ...(wanRelayAuthToken ? { wanRelayAuthToken } : {}),
        });
        ctx.toast(r.ok ? "连接配置已保存" : r.error || "保存失败", !r.ok);
        ctx.refresh();
      } else if (st === "save-awake") {
        const stayAwakePolicy = document.getElementById("stAwakePolicy")?.value || "auto_away";
        const r = await save({ stayAwakePolicy });
        ctx.toast(r.ok ? "防休眠策略已更新" : r.error || "更新失败", !r.ok);
        ctx.refresh();
      } else if (st === "save-sync") {
        const r = await save({
          autoCopyTextToClipboard: Boolean(document.getElementById("stAutoClip")?.checked),
          autoPreviewImageOnMac: Boolean(document.getElementById("stAutoPreview")?.checked),
          autoSyncOtpToMac: Boolean(document.getElementById("stAutoOtp")?.checked),
          autoSyncWeChatToPhone: Boolean(document.getElementById("stAutoWxPhone")?.checked),
          enableBluetoothBridge: Boolean(document.getElementById("stEnableBt")?.checked),
          enableWeChatBridge: Boolean(document.getElementById("stEnableWx")?.checked),
        });
        ctx.toast(r.ok ? "同步偏好已保存" : r.error || "保存失败", !r.ok);
        ctx.refresh();
      } else if (st === "save-audio") {
        const r = await save({
          autoSwitchAirpods: Boolean(document.getElementById("stAutoAirpods")?.checked),
          pauseOtherOnAirpodsSwitch: Boolean(document.getElementById("stPauseOther")?.checked),
          preferredAirpodsMac: document.getElementById("stAirpodsMac")?.value?.trim() || "",
          preferredTtsVoice: document.getElementById("stTtsVoice")?.value || s.preferredTtsVoice,
        });
        ctx.toast(r.ok ? "音频与 TTS 设置已保存" : r.error || "保存失败", !r.ok);
        ctx.refresh();
      } else if (st === "save-phone") {
        const pattern = document.getElementById("stUnlockPattern")?.value?.trim() || "";
        const pin = document.getElementById("stUnlockPin")?.value?.trim() || "";
        const r = await save({
          preferredSimSlot: document.getElementById("stSimSlot")?.value || "",
          ...(pattern ? { unlockPattern: pattern } : {}),
          ...(pin ? { unlockPin: pin } : {}),
        });
        ctx.toast(r.ok ? "手机辅助设置已保存" : r.error || "保存失败", !r.ok);
        ctx.refresh();
      } else if (st === "add-contact") {
        const name = document.getElementById("stContactName")?.value?.trim();
        const number = document.getElementById("stContactNumber")?.value?.trim();
        const sim = document.getElementById("stContactSim")?.value?.trim();
        if (!name || !number) {
          ctx.toast("请输入称呼和手机号", true);
          return true;
        }
        const nextContacts = { ...(s.contacts || {}), [name]: { number, ...(sim ? { sim } : {}) } };
        const r = await save({ contacts: nextContacts });
        ctx.toast(r.ok ? `已添加联系人「${name}」` : r.error || "添加失败", !r.ok);
        ctx.refresh();
      } else if (st === "del-contact") {
        const name = el.dataset.name;
        if (!window.confirm(`删除联系人「${name}」？`)) return true;
        const nextContacts = { ...(s.contacts || {}) };
        delete nextContacts[name];
        const r = await save({ contacts: nextContacts });
        ctx.toast(r.ok ? `已删除联系人「${name}」` : r.error || "删除失败", !r.ok);
        ctx.refresh();
      } else if (st === "save-dingtalk") {
        const secret = document.getElementById("stDtSecret")?.value?.trim() || "";
        const r = await save({
          dingtalk: {
            enabled: Boolean(document.getElementById("stDtEnabled")?.checked),
            webhookUrl: document.getElementById("stDtWebhook")?.value?.trim() || "",
            ...(secret ? { secret } : {}),
          },
        });
        ctx.toast(r.ok ? "钉钉配置已保存" : r.error || "保存失败", !r.ok);
        ctx.refresh();
      }
    } catch (err) {
      ctx.toast(err.message || "保存失败", true);
    }
    return true;
  });
}
