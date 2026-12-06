import { apiGet, apiPost, escapeHtml } from "../api.js";
import { renderMarkdown } from "../components/markdown.js";

const mailState = {
  subTab: "all", // all | urgent | action | digest | noise | drafts | brief
  query: "",
  status: null,
  messages: [],
  drafts: [],
  latestBrief: null,
  selectedMailId: null,
  selectedMailDetail: null,
  selectedDraftId: null,
  busyAction: "",
  confirmSendDraftId: null,
};

const CAT_META = {
  urgent: { label: "紧急", badge: "🔴 紧急", color: "#dc2626" },
  action: { label: "待办", badge: "🟡 待办", color: "#d97706" },
  digest: { label: "资讯", badge: "📘 资讯", color: "#2563eb" },
  noise: { label: "噪音", badge: "🧹 噪音", color: "#6b7280" },
};

function fmtTime(ms) {
  if (!ms) return "";
  try {
    const d = new Date(ms);
    return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(
      d.getHours()
    ).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return "";
  }
}

export async function renderMailView(ctx) {
  let detailSeq = 0;

  async function refreshOverview(preserveSelection = true) {
    const qs = new URLSearchParams();
    if (["urgent", "action", "digest", "noise"].includes(mailState.subTab)) {
      qs.set("category", mailState.subTab);
    }
    if (mailState.query.trim()) {
      qs.set("q", mailState.query.trim());
    }
    const data = await apiGet(`/api/workbench/mail/overview?${qs.toString()}`);
    if (!ctx.isCurrent()) return;
    mailState.status = data.status || null;
    mailState.messages = Array.isArray(data.messages) ? data.messages : [];
    mailState.drafts = Array.isArray(data.drafts) ? data.drafts : [];
    mailState.latestBrief = data.latestBrief || null;

    if (!preserveSelection || !mailState.messages.some((m) => m.id === mailState.selectedMailId)) {
      mailState.selectedMailId = mailState.messages[0]?.id || null;
      mailState.selectedMailDetail = null;
    }
    if (!mailState.drafts.some((d) => d.draftId === mailState.selectedDraftId)) {
      mailState.selectedDraftId = mailState.drafts.find((d) => d.status === "draft")?.draftId || mailState.drafts[0]?.draftId || null;
    }
    draw();
    if (mailState.subTab !== "drafts" && mailState.subTab !== "brief" && mailState.selectedMailId && !mailState.selectedMailDetail) {
      void loadMailDetail(mailState.selectedMailId);
    }
  }

  async function loadMailDetail(mailId) {
    const seq = ++detailSeq;
    try {
      const res = await apiGet(`/api/workbench/mail/message?id=${encodeURIComponent(mailId)}`);
      if (seq === detailSeq && ctx.isCurrent()) {
        mailState.selectedMailDetail = res.mail || null;
        draw();
      }
    } catch {
      // ignore transient error
    }
  }

  function renderRightPane() {
    if (mailState.subTab === "brief") {
      if (!mailState.latestBrief) {
        return `
          <div class="empty-state">
            <div style="font-size:14px;font-weight:600;margin-bottom:6px;">尚未生成今日简报</div>
            <div class="muted" style="margin-bottom:12px;">点击上方「生成简报」或「简报 + 语音播报」立即汇总邮件要点。</div>
            <button class="btn btn-sm" data-mail="brief-push">生成简报并推手机</button>
          </div>`;
      }
      const b = mailState.latestBrief;
      return `
        <div class="card-header" style="margin-bottom:12px;">
          <div>
            <div style="font-weight:650;font-size:15px;">最近简报 · ${escapeHtml(b.slotKey || "")}</div>
            <div class="muted" style="font-size:12px;">${fmtTime(b.generatedAtMs)} · 手机推送: ${b.pushedToPhone ? "已推" : "未推"} · 语音: ${b.ttsPlayed ? "已播报" : "未播报"}</div>
          </div>
          <div class="btn-group">
            <button class="btn btn-secondary btn-sm" data-mail="brief-push">重新推手机</button>
            <button class="btn btn-sm" data-mail="brief-tts">通勤语音播报</button>
          </div>
        </div>
        <div class="markdown-body">${renderMarkdown(b.markdown || "")}</div>
        ${
          b.ttsScript
            ? `<div style="margin-top:16px;padding:12px;border-radius:10px;background:var(--surface-2);border:1px solid var(--border-subtle);">
                 <div class="muted" style="font-size:11.5px;margin-bottom:4px;">🎙️ 语音播报稿</div>
                 <div style="font-size:13px;line-height:1.6;">${escapeHtml(b.ttsScript)}</div>
               </div>`
            : ""
        }`;
    }

    if (mailState.subTab === "drafts") {
      const draft = mailState.drafts.find((d) => d.draftId === mailState.selectedDraftId);
      if (!draft) {
        return `<div class="empty-state">暂无待发送草稿。你可以在任意邮件详情页点击「AI 起草回复」。</div>`;
      }
      const isPending = draft.status === "draft";
      const confirming = mailState.confirmSendDraftId === draft.draftId;
      return `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="card-header">
            <div>
              <div style="font-weight:650;font-size:15px;">${escapeHtml(draft.subject)}</div>
              <div class="muted" style="font-size:12px;">收件人：${escapeHtml((draft.to || []).join(", "))} · 状态：${escapeHtml(draft.status)} · ${fmtTime(draft.updatedAtMs)}</div>
            </div>
            <span class="pill">${escapeHtml(draft.draftId)}</span>
          </div>
          <textarea id="mailDraftEditor" class="input" rows="10" style="width:100%;font-family:inherit;line-height:1.6;" ${isPending ? "" : "readonly"}>${escapeHtml(draft.bodyText || "")}</textarea>
          ${
            isPending
              ? `<div class="btn-group" style="justify-content:space-between;flex-wrap:wrap;">
                   <div class="btn-group">
                     <button class="btn btn-secondary btn-sm" data-mail="save-draft" data-id="${escapeHtml(draft.draftId)}">保存修改</button>
                     <button class="btn btn-ghost btn-sm" data-mail="discard-draft" data-id="${escapeHtml(draft.draftId)}">丢弃草稿</button>
                   </div>
                   <div class="btn-group">
                     ${
                       confirming
                         ? `<button class="btn btn-sm" style="background:#dc2626;color:#fff;" data-mail="confirm-send-draft" data-id="${escapeHtml(draft.draftId)}">确认立即通过 SMTP 发送</button>
                            <button class="btn btn-ghost btn-sm" data-mail="cancel-send">取消</button>`
                         : `<button class="btn btn-sm" data-mail="arm-send-draft" data-id="${escapeHtml(draft.draftId)}">审批并发送…</button>`
                     }
                   </div>
                 </div>`
              : `<div class="muted" style="font-size:12px;">该草稿状态为「${escapeHtml(draft.status)}」${draft.sentMessageId ? `（Message-ID: ${escapeHtml(draft.sentMessageId)}）` : ""}。</div>`
          }
        </div>`;
    }

    const detail = mailState.selectedMailDetail;
    const summaryRow = mailState.messages.find((m) => m.id === mailState.selectedMailId);
    const mail = detail || summaryRow;
    if (!mail) {
      return `<div class="empty-state">左侧选择一封邮件查看 AI 摘要、正文与回复草稿。</div>`;
    }
    const meta = CAT_META[mail.category] || CAT_META.digest;
    const actionsHtml =
      Array.isArray(mail.actionItems) && mail.actionItems.length > 0
        ? `<div style="margin-top:8px;">
             <div class="muted" style="font-size:11.5px;margin-bottom:4px;">📌 已提取待办（同步至秘书记忆）</div>
             <ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.6;">
               ${mail.actionItems
                 .map((a) => `<li>${escapeHtml(a.title)}${a.dueHint ? ` <span class="pill">${escapeHtml(a.dueHint)}</span>` : ""}</li>`)
                 .join("")}
             </ul>
           </div>`
        : "";
    const attachmentsHtml =
      Array.isArray(mail.attachments) && mail.attachments.length > 0
        ? `<div class="muted" style="font-size:12px;margin-top:8px;">📎 附件：${mail.attachments
            .map((a) => `${escapeHtml(a.filename)} (${Math.max(1, Math.round((a.size || 0) / 1024))} KB)`)
            .join(" · ")}</div>`
        : "";

    return `
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div class="card-header" style="align-items:flex-start;gap:12px;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="pill" style="color:${meta.color};font-weight:600;">${meta.badge}</span>
              ${mail.needsReply ? `<span class="pill">需回复</span>` : ""}
              ${mail.isReadRemote ? `<span class="pill">已读</span>` : `<span class="pill">未读</span>`}
            </div>
            <h2 style="font-size:16px;font-weight:650;margin:8px 0 4px;">${escapeHtml(mail.subject)}</h2>
            <div class="muted" style="font-size:12px;">
              发件人：${escapeHtml(mail.fromName ? `${mail.fromName} <${mail.fromEmail}>` : mail.fromEmail)} · 收件账号：${escapeHtml(mail.accountEmail || "")} · ${fmtTime(mail.dateMs)}
            </div>
          </div>
          <div class="btn-group" style="flex-shrink:0;">
            ${!mail.isReadRemote ? `<button class="btn btn-secondary btn-sm" data-mail="mark-read" data-id="${escapeHtml(mail.id)}">标为已读</button>` : ""}
            <button class="btn btn-secondary btn-sm" data-mail="archive-one" data-id="${escapeHtml(mail.id)}">移入归档</button>
          </div>
        </div>

        <div style="padding:12px;border-radius:10px;background:var(--surface-2);border:1px solid var(--border-subtle);">
          <div class="muted" style="font-size:11.5px;margin-bottom:4px;">✨ 秘书一句话结论</div>
          <div style="font-size:13.5px;font-weight:600;line-height:1.55;">${escapeHtml(mail.oneLineSummary)}</div>
          ${actionsHtml}
          ${attachmentsHtml}
        </div>

        <div style="padding:12px;border-radius:10px;border:1px solid var(--border-subtle);background:var(--surface-1);">
          <div class="muted" style="font-size:11.5px;margin-bottom:6px;">起草回复（仅存草稿，确认后才外发）</div>
          <div style="display:flex;gap:8px;">
            <input id="mailDraftIntent" class="input" type="text" placeholder="可选：输入回复要点（如：周三上午10点可以，准时参加）" style="flex:1;" />
            <button class="btn btn-sm" data-mail="create-draft" data-id="${escapeHtml(mail.id)}">AI 起草回复</button>
          </div>
        </div>

        <div style="padding:14px;border-radius:10px;border:1px solid var(--border-subtle);background:var(--surface-1);white-space:pre-wrap;font-size:13px;line-height:1.65;max-height:420px;overflow:auto;">${escapeHtml(
          detail?.textBody || mail.snippet || "（正在加载正文…）"
        )}</div>
      </div>`;
  }

  function draw() {
    const st = mailState.status;
    const counts = st?.counts || { totalActive: 0, urgent: 0, action: 0, digest: 0, noise: 0, pendingDrafts: 0 };
    const accounts = Array.isArray(st?.accounts) ? st.accounts : [];
    const cfg = st?.config || {};

    if (accounts.length === 0) {
      ctx.setContent(`
        <div class="view-stack">
          <div class="card empty-state">
            <div style="font-size:16px;font-weight:650;margin-bottom:6px;">尚未接入邮箱账号</div>
            <div class="muted" style="margin-bottom:14px;">在终端运行 <code>oms mail add --email 你的邮箱@163.com --stdin</code> 加密接入 163 / 126 / QQ 邮箱授权码后即可自动接管。</div>
            <button class="btn btn-secondary btn-sm" data-mail="refresh">重新检测</button>
          </div>
        </div>`);
      return;
    }

    const tabs = [
      { id: "all", label: `全部 (${counts.totalActive})` },
      { id: "urgent", label: `🔴 紧急 (${counts.urgent})` },
      { id: "action", label: `🟡 待办 (${counts.action})` },
      { id: "digest", label: `📘 资讯 (${counts.digest})` },
      { id: "noise", label: `🧹 噪音 (${counts.noise})` },
      { id: "drafts", label: `✍️ 草稿 (${counts.pendingDrafts})` },
      { id: "brief", label: "📬 简报" },
    ];

    const leftListHtml =
      mailState.subTab === "drafts"
        ? mailState.drafts.length === 0
          ? `<div class="empty-state">暂无草稿</div>`
          : mailState.drafts
              .map(
                (d) => `
              <div class="list-item selectable ${mailState.selectedDraftId === d.draftId ? "selected" : ""}" data-mail="select-draft" data-id="${escapeHtml(d.draftId)}">
                <div style="font-weight:600;font-size:13px;">${escapeHtml(d.subject)}</div>
                <div class="muted" style="font-size:11.5px;margin-top:4px;">${escapeHtml((d.to || []).join(", "))} · ${escapeHtml(d.status)} · ${fmtTime(d.updatedAtMs)}</div>
              </div>`
              )
              .join("")
        : mailState.messages.length === 0
          ? `<div class="empty-state">当前分类下没有邮件</div>`
          : mailState.messages
              .map((m) => {
                const meta = CAT_META[m.category] || CAT_META.digest;
                return `
                  <div class="list-item selectable ${mailState.selectedMailId === m.id ? "selected" : ""}" data-mail="select-mail" data-id="${escapeHtml(m.id)}">
                    <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
                      <span style="font-size:11px;font-weight:600;color:${meta.color};">${meta.badge}${m.needsReply ? " · 需回复" : ""}</span>
                      <span class="muted" style="font-size:11px;">${fmtTime(m.dateMs)}</span>
                    </div>
                    <div style="font-weight:${m.isReadRemote ? "500" : "650"};font-size:13px;margin-top:4px;line-height:1.4;">${escapeHtml(m.oneLineSummary || m.subject)}</div>
                    <div class="muted" style="font-size:11.5px;margin-top:3px;">${escapeHtml(m.fromName || m.fromEmail)} · ${escapeHtml(m.subject)}</div>
                  </div>`;
              })
              .join("");

    ctx.setContent(`
      <div class="view-stack">
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap;gap:10px;">
            <div>
              <div style="font-weight:650;font-size:14.5px;">已接管 ${accounts.length} 个邮箱：${accounts.map((a) => escapeHtml(a.email)).join("、")}</div>
              <div class="muted" style="font-size:12px;margin-top:2px;">
                定时简报：${escapeHtml((cfg.briefSchedule || ["08:30", "18:30"]).join(" / "))} · 语音播报：${cfg.briefTtsEnabled ? "已开启" : "关闭"} · 轮询间隔：${cfg.pollIntervalMinutes || 10} 分钟
              </div>
            </div>
            <div class="btn-group" style="flex-wrap:wrap;">
              <button class="btn btn-secondary btn-sm" data-mail="sync" ${mailState.busyAction ? "disabled" : ""}>${mailState.busyAction === "sync" ? "同步中…" : "立即同步"}</button>
              <button class="btn btn-secondary btn-sm" data-mail="brief-push" ${mailState.busyAction ? "disabled" : ""}>生成简报推手机</button>
              <button class="btn btn-sm" data-mail="brief-tts" ${mailState.busyAction ? "disabled" : ""}>简报 + 通勤播报</button>
              <button class="btn btn-ghost btn-sm" data-mail="archive-noise" ${counts.noise === 0 || mailState.busyAction ? "disabled" : ""}>一键清噪 (${counts.noise})</button>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px;">
            <div class="btn-group" style="flex-wrap:wrap;">
              ${tabs
                .map(
                  (t) =>
                    `<button class="btn btn-sm ${mailState.subTab === t.id ? "" : "btn-ghost"}" data-mail="tab" data-tab="${t.id}">${t.label}</button>`
                )
                .join("")}
            </div>
            <div style="margin-left:auto;display:flex;gap:6px;">
              <input id="mailSearchInput" class="input" type="text" placeholder="搜索主题/发件人/摘要…" value="${escapeHtml(mailState.query)}" style="width:200px;" />
              <button class="btn btn-secondary btn-sm" data-mail="search">搜索</button>
            </div>
          </div>
        </div>

        <div class="split-layout" style="display:grid;grid-template-columns:minmax(280px, 360px) 1fr;gap:14px;align-items:start;">
          <div class="card" style="padding:10px;max-height:680px;overflow:auto;">
            ${leftListHtml}
          </div>
          <div class="card" style="min-height:420px;">
            ${renderRightPane()}
          </div>
        </div>
      </div>`);
  }

  ctx.bindClickHandler(async (target) => {
    const el = target.closest("[data-mail]");
    if (!el) return false;
    const action = el.dataset.mail;

    if (action === "refresh") {
      await refreshOverview(true);
      return true;
    }
    if (action === "tab") {
      mailState.subTab = el.dataset.tab || "all";
      mailState.confirmSendDraftId = null;
      await refreshOverview(false);
      return true;
    }
    if (action === "search") {
      const inp = document.getElementById("mailSearchInput");
      mailState.query = inp ? inp.value.trim() : "";
      await refreshOverview(false);
      return true;
    }
    if (action === "select-mail") {
      mailState.selectedMailId = el.dataset.id;
      mailState.selectedMailDetail = null;
      draw();
      await loadMailDetail(mailState.selectedMailId);
      return true;
    }
    if (action === "select-draft") {
      mailState.selectedDraftId = el.dataset.id;
      mailState.confirmSendDraftId = null;
      draw();
      return true;
    }
    if (action === "sync") {
      mailState.busyAction = "sync";
      draw();
      try {
        const res = await apiPost("/api/workbench/mail/sync", {});
        const inserted = (res.results || []).reduce((acc, r) => acc + (r.inserted || 0), 0);
        ctx.toast(`邮箱同步完成：新增 ${inserted} 封邮件`);
      } catch (e) {
        ctx.toast(`同步失败：${e.message}`, true);
      } finally {
        mailState.busyAction = "";
        await refreshOverview(true);
      }
      return true;
    }
    if (action === "brief-push" || action === "brief-tts") {
      mailState.busyAction = action;
      draw();
      try {
        const speakTts = action === "brief-tts";
        const res = await apiPost("/api/workbench/mail/brief", {
          hours: 24,
          syncFirst: false,
          pushToPhone: true,
          speakTts,
        });
        mailState.latestBrief = res.brief || null;
        mailState.subTab = "brief";
        ctx.toast(speakTts ? "简报已推送手机并触发通勤语音播报" : "简报已生成并推送手机");
      } catch (e) {
        ctx.toast(`简报生成失败：${e.message}`, true);
      } finally {
        mailState.busyAction = "";
        await refreshOverview(true);
      }
      return true;
    }
    if (action === "archive-noise") {
      mailState.busyAction = "archive";
      draw();
      try {
        const res = await apiPost("/api/workbench/mail/archive-noise", { dryRun: false });
        ctx.toast(`已将 ${res.archivedCount || 0} 封广告噪音标为已读并移入 OMS-Archive`);
      } catch (e) {
        ctx.toast(`归档失败：${e.message}`, true);
      } finally {
        mailState.busyAction = "";
        await refreshOverview(false);
      }
      return true;
    }
    if (action === "archive-one") {
      const id = el.dataset.id;
      try {
        await apiPost("/api/workbench/mail/archive-noise", { mailIds: [id], dryRun: false });
        ctx.toast("已移入 OMS-Archive 归档文件夹");
        await refreshOverview(false);
      } catch (e) {
        ctx.toast(`归档失败：${e.message}`, true);
      }
      return true;
    }
    if (action === "mark-read") {
      const id = el.dataset.id;
      try {
        await apiPost("/api/workbench/mail/mark-read", { mailIds: [id] });
        ctx.toast("已同步标为已读");
        await refreshOverview(true);
        if (mailState.selectedMailId) await loadMailDetail(mailState.selectedMailId);
      } catch (e) {
        ctx.toast(`标已读失败：${e.message}`, true);
      }
      return true;
    }
    if (action === "create-draft") {
      const id = el.dataset.id;
      const inp = document.getElementById("mailDraftIntent");
      const instruction = inp ? inp.value.trim() : "";
      try {
        const res = await apiPost("/api/workbench/mail/draft", { mailId: id, instruction });
        mailState.selectedDraftId = res.draft?.draftId || null;
        mailState.subTab = "drafts";
        ctx.toast("已生成回复草稿，请审阅确认后再发送");
        await refreshOverview(true);
      } catch (e) {
        ctx.toast(`起草失败：${e.message}`, true);
      }
      return true;
    }
    if (action === "save-draft") {
      const id = el.dataset.id;
      const editor = document.getElementById("mailDraftEditor");
      try {
        await apiPost("/api/workbench/mail/draft/update", { draftId: id, bodyText: editor ? editor.value : "" });
        ctx.toast("草稿已保存");
        await refreshOverview(true);
      } catch (e) {
        ctx.toast(`保存失败：${e.message}`, true);
      }
      return true;
    }
    if (action === "discard-draft") {
      const id = el.dataset.id;
      try {
        await apiPost("/api/workbench/mail/draft/discard", { draftId: id });
        mailState.confirmSendDraftId = null;
        ctx.toast("草稿已丢弃");
        await refreshOverview(false);
      } catch (e) {
        ctx.toast(`丢弃失败：${e.message}`, true);
      }
      return true;
    }
    if (action === "arm-send-draft") {
      mailState.confirmSendDraftId = el.dataset.id;
      draw();
      return true;
    }
    if (action === "cancel-send") {
      mailState.confirmSendDraftId = null;
      draw();
      return true;
    }
    if (action === "confirm-send-draft") {
      const id = el.dataset.id;
      const editor = document.getElementById("mailDraftEditor");
      try {
        if (editor) {
          await apiPost("/api/workbench/mail/draft/update", { draftId: id, bodyText: editor.value });
        }
        await apiPost("/api/workbench/mail/draft/send", { draftId: id, confirmed: true });
        mailState.confirmSendDraftId = null;
        ctx.toast("邮件已通过 SMTP 正式发送");
        await refreshOverview(true);
      } catch (e) {
        ctx.toast(`发送失败：${e.message}`, true);
      }
      return true;
    }
    return false;
  });

  await refreshOverview(true);
}
