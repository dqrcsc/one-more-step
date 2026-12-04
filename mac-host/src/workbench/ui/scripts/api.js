export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatTime(ms) {
  if (!ms) return "--";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatRelativeTime(ms) {
  if (!ms) return "--";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return formatTime(ms);
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function request(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.method ? 165000 : 20000);
  try {
    const res = await fetch(url, { credentials: "same-origin", ...options, signal: controller.signal });
    const data = await res.json().catch((error) => {
      if (error.name === "AbortError") throw error;
      throw new Error(`服务响应无法读取（HTTP ${res.status}）`);
    });
    if (!res.ok || !data || data.ok === false || data.deleted === false || data.cancelled === false || (options.method && data.ok !== true) || data.result?.ok === false) {
      throw new Error(data?.error || data?.result?.error || data?.result?.message || data?.message ||
        (res.ok ? "操作未成功，请刷新后核对" : `请求失败（HTTP ${res.status}）`));
    }
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("请求超时，结果未知，请刷新核对");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

let pendingSummary;
export function getWorkbenchSummary() {
  return pendingSummary ??= apiGet("/api/workbench/diagnostics/summary").finally(() => { pendingSummary = null; });
}

export function apiGet(url) {
  return request(url);
}

export function apiPost(url, body = {}, method = "POST") {
  return request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function deviceStatus(inbox, diagnostics) {
  const status = inbox?.status;
  const tier = diagnostics?.activeTier ?? status?.activeTransportTier;
  const label = new Map([
    ["LAN_WS", "局域网直连"], ["BT_RFCOMM", "蓝牙近场"],
    ["WAN_WEBRTC", "跨网在线"], ["DISCONNECTED", "手机未连接"],
  ]).get(tier) || "状态未知";
  const online = tier !== "DISCONNECTED" && label !== "状态未知";
  const phone = online ? diagnostics?.phoneStatus || status?.phoneStatus : null;
  const airpods = diagnostics?.airpods || status?.airpodsStatus || {};
  const owner = { MAC: "Mac 接管", PHONE: "手机接管", NONE: "待命" }[airpods.activeOwner] || "状态未知";
  const battery = Number.isFinite(phone?.batteryPct) ? `${phone.batteryPct}%${phone.isCharging ? " ⚡" : ""}` : "--";
  return { label, online, phone, airpods, owner, battery, tier };
}

export async function callInboxAction(payload) {
  return apiPost("/api/inbox/action", payload, "POST");
}
