#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";
import { OmsIpcClient } from "../daemon/ipc-client.js";

function loadPackageVersion(): string {
  try {
    const pkgPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../package.json");
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return parsed.version || "1.6.2";
  } catch {
    return "1.6.2";
  }
}

const OMS_MCP_VERSION = loadPackageVersion();

/**
 * Module 07: Standard MCP Server (`one-more-step-mcp`) over stdio
 * Exposes 14 Tools & 4 Resources to Codex, Antigravity, OpenCode, and Claude Code.
 */

export interface OmsMcpToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface OmsMcpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  annotations: OmsMcpToolAnnotations;
}

const SUPPORTED_MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_MCP_PROTOCOL_VERSION = "2025-03-26";

export const OMS_MCP_TOOLS: OmsMcpToolDefinition[] = [
  {
    name: "phone_browser_verify",
    description: "请求用户在手机浏览器选择 2–4 页并批准共享。request 需 requestId、question，可选 target。用同一 MCP 会话 get 轮询 taskId。search 按 pageId、snapshotId 检索获准的表格或正文，source 还需 quoteId。showSource 请求用户在手机定位引用。cancel 取消任务。",
    inputSchema: {
      type: "object",
      properties: {
        operation: { type: "string", enum: ["capabilities", "request", "get", "search", "source", "showSource", "cancel"] },
        requestId: { type: "string" }, question: { type: "string", maxLength: 1000 },
        target: { type: "string", enum: ["ON_DEVICE", "CLOUD_PROVIDER"] },
        taskId: { type: "string" }, pageId: { type: "string" }, snapshotId: { type: "string" },
        quoteId: { type: "string" }, query: { type: "string" },
        mode: { type: "string", enum: ["TABLE", "KEYWORD", "LINKS"] },
        cursor: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 50 },
      }, required: ["operation"],
    },
    annotations: { title: "手机多标签只读查证", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "phone_browser_explore",
    description: "在手机青简浏览器（OmsBrowser）中执行单任务域名白名单授权的 L2/L3 自主探索。支持 capabilities 探测、request 申请域名/步数/TTL 授权、get 查询授权状态、observe 采集含 Shadow DOM/同源 iframe/SoM 的 L-Interact 快照、act 执行受控 DOM 动作（敏感提交/登录墙/验证码自动暂停交还用户确认）、read 检索/读取页面正文、cancel 撤回并结束任务。",
    inputSchema: {
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: ["capabilities", "request", "get", "observe", "act", "read", "cancel"],
        },
        requestId: { type: "string" },
        taskId: { type: "string" },
        goal: { type: "string", maxLength: 1000 },
        question: { type: "string", maxLength: 1000 },
        allowedHosts: { type: "array", items: { type: "string" } },
        targetUrl: { type: "string" },
        pageId: { type: "string" },
        snapshotId: { type: "string" },
        snapshotRevision: { type: "integer", minimum: 0 },
        capabilityLevel: {
          type: "string",
          enum: ["L1_SCOPED_READ", "L2_SCOPED_INTERACT", "L3_PREFILL_ONLY"],
        },
        maxSteps: { type: "integer", minimum: 1, maximum: 15 },
        ttlMs: { type: "integer", minimum: 10000, maximum: 900000 },
        action: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["CLICK", "FILL", "SELECT", "SCROLL"] },
            elementId: { type: "string" },
            value: { type: "string" },
            direction: { type: "string", enum: ["UP", "DOWN", "LEFT", "RIGHT"] },
            deltaY: { type: "integer" },
            label: { type: "string" },
          },
        },
        query: { type: "string" },
        mode: { type: "string", enum: ["TABLE", "KEYWORD", "LINKS"] },
        includeScreenshot: { type: "boolean" },
        cursor: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["operation"],
    },
    annotations: {
      title: "手机浏览器域内自主探索",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "phone_browser_handoff",
    description: "将 http/https 链接从 Mac 推送至手机青简浏览器（com.oms.browser）中打开，支持附带标题与后台打开选项。",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "要在手机青简浏览器打开的 http/https URL" },
        title: { type: "string", description: "可选页面标题备注" },
        openInBackground: { type: "boolean", description: "是否优先后台新建标签打开" },
      },
      required: ["url"],
    },
    annotations: {
      title: "推送链接到手机浏览器",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: "phone_browser_download_to_mac",
    description: "通过手机浏览器的按站代理下载文件到 Mac Inbox。公共资源可直接下载；附件需要登录时，在手机上确认使用对应页面的登录态，再用 sessionApproval 重试。文件上限 25 MiB。",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "要下载并回传至 Mac 的 http/https 文件链接" },
        filename: { type: "string", description: "可选目标文件名（不含路径分隔符）" },
        sessionApproval: { type: "string", description: "需要手机确认登录态时，使用首次返回的凭据和原 URL、文件名重试。" },
      },
      required: ["url"],
    },
    annotations: {
      title: "手机浏览器代理下载至 Mac",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "phone_inbox_latest",
    description:
      "获取用户刚刚从小米手机主动投递或自动同步到 Mac 的最新验证码 (sms_otp)、图片、截图、文档、链接或语音闪念。支持按意图标签过滤 (default_inbox | pkb_vault | voice_idea | ui_bug | sms_otp)。",
    inputSchema: {
      type: "object",
      properties: {
        tag: {
          type: "string",
          enum: ["all", "default_inbox", "pkb_vault", "voice_idea", "ui_bug", "sms_otp"],
          default: "all",
          description: "按投递意图标签过滤 (sms_otp 为手机实时同步的验证码)",
        },
        limit: {
          type: "number",
          default: 5,
          description: "返回最近 N 条投递记录",
        },
        onlyUnprocessed: {
          type: "boolean",
          default: false,
          description: "是否仅返回尚未处理的记录",
        },
        markAsProcessed: {
          type: "boolean",
          default: false,
          description: "读取后是否自动标记为已处理",
        },
      },
    },
    annotations: {
      title: "查询手机投递收件箱",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "phone_media_recent",
    description:
      "主动列出小米手机相册或截图目录中最近生成的截图、相机照片或视频元数据（无需用户在手机上手动发送）。",
    inputSchema: {
      type: "object",
      properties: {
        mediaType: {
          type: "string",
          enum: ["screenshot", "camera", "all_images", "video"],
          default: "screenshot",
        },
        limit: { type: "number", default: 10 },
        sinceMinutesAgo: {
          type: "number",
          description: "可选：仅查询最近 N 分钟内拍摄或截屏的媒体",
        },
      },
    },
    annotations: {
      title: "列出手机近期相册与截图",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "phone_file_pull",
    description:
      "将小米手机受权目录（screenshots / camera / download）中的指定图片或文件拉取到 Mac 本地，并返回 Mac 本地绝对路径供 read_file 读取。",
    inputSchema: {
      type: "object",
      properties: {
        sourceUriOrPath: {
          type: "string",
          description:
            "phone_media_recent 返回的 remotePath (content://...) 或受权目录相对路径 (如 'download/paper.pdf')",
        },
        saveToDir: {
          type: "string",
          description: "可选：保存到 Mac 的目标目录，默认保存在 ~/.one_more_step/inbox/pulled_cache/",
        },
        compressImage: {
          type: "boolean",
          default: false,
          description: "是否将大图压缩为 WebP 以加速跨网传输",
        },
      },
      required: ["sourceUriOrPath"],
    },
    annotations: {
      title: "拉取手机文件到 Mac",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "phone_file_push",
    description:
      "将 Mac 上的报告、Markdown 总结、代码片段或文件直接推送到小米手机的 OneMoreStep 时间流中，支持开启『通勤随身听 TTS 朗读』。",
    inputSchema: {
      type: "object",
      properties: {
        localFilePath: {
          type: "string",
          description: "可选：要推送的 Mac 本地文件绝对路径",
        },
        markdownOrText: {
          type: "string",
          description: "可选：直接推送的 Markdown 或文本内容",
        },
        title: {
          type: "string",
          description: "在手机时间流中显示的卡片标题",
        },
        enableCommuteTts: {
          type: "boolean",
          default: false,
          description: "是否在手机端高亮展示『🎧 TTS 通勤朗读』模式",
        },
      },
    },
    annotations: {
      title: "推送内容到手机时间流",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "phone_clipboard_sync",
    description: "读取小米手机当前剪贴板内容，或将 Mac 生成的文本/口令/链接直接写入手机剪贴板。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["get_phone_clipboard", "set_phone_clipboard"],
        },
        textToSet: {
          type: "string",
          description: "当 action 为 set_phone_clipboard 时写入手机剪贴板的文本",
        },
        includeRecentOtp: {
          type: "boolean",
          default: false,
        },
      },
      required: ["action"],
    },
    annotations: {
      title: "双向同步手机剪贴板",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "phone_alarm_set",
    description: "在小米手机原生系统时钟 App 中直接静默创建闹钟。",
    inputSchema: {
      type: "object",
      properties: {
        hour: {
          type: "number",
          minimum: 0,
          maximum: 23,
          description: "24小时制小时 (0-23)",
        },
        minute: {
          type: "number",
          minimum: 0,
          maximum: 59,
          description: "分钟 (0-59)",
        },
        label: {
          type: "string",
          description: "闹钟备注标签，如『看构建结果』或『早起开会』",
        },
        daysOfWeek: {
          type: "array",
          items: { type: "number", minimum: 1, maximum: 7 },
          description: "可选：重复星期 (1=周一 ... 7=周日)",
        },
        vibrate: { type: "boolean", default: true },
      },
      required: ["hour", "minute"],
    },
    annotations: {
      title: "设置手机原生系统闹钟",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "phone_calendar_manage",
    description:
      "查询小米手机系统日历中的日程（自动展开重复会议以防排期冲突），或直接向手机系统日历写入新日程与提前提醒。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list_events", "add_event", "delete_event"],
        },
        startIso: {
          type: "string",
          description: "ISO 8601 起始时间，如 '2026-10-22T09:00:00+08:00'",
        },
        endIso: {
          type: "string",
          description: "ISO 8601 结束时间",
        },
        title: { type: "string", description: "add_event 时的日程标题" },
        description: { type: "string", description: "add_event 时的日程备注" },
        reminderMinutesBefore: {
          type: "number",
          default: 15,
          description: "提前多少分钟触发手机原生日历响铃提醒",
        },
        eventId: { type: "number", description: "delete_event 时要删除的日程 ID" },
      },
      required: ["action"],
    },
    annotations: {
      title: "查询或管理手机系统日历",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "phone_notify",
    description:
      "向小米手机发送分级通知提醒 (silent=静默记入时间流; normal=常规通知; urgent=突破勿扰+锁屏全屏高亮+强震动+闹钟声道强制 Neural TTS 真人语音播报)。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        body: { type: "string" },
        level: {
          type: "string",
          enum: ["silent", "normal", "urgent"],
          default: "normal",
        },
        ttsSpeak: {
          type: "boolean",
          default: false,
          description:
            "是否让手机直接用真人语音播报通知内容（level=urgent 默认强制扬声器+闹钟声道并在播完自动恢复原音量；常规提醒默认 alarm_respect_headset：戴耳机时走耳机私密播报，未戴耳机时走闹钟声道穿透静音并自动恢复音量）",
        },
        audioPolicy: {
          type: "string",
          enum: ["force_speaker_alarm", "alarm_respect_headset", "media_commute"],
          description:
            "可选：三级语音路由策略（force_speaker_alarm=强制扬声器+闹钟声道；alarm_respect_headset=尊重耳机私密播报、无耳机走闹钟声道穿透静音；media_commute=纯媒体流）",
        },
        forceSpeakerAlarmStream: {
          type: "boolean",
          description: "可选：true 时即使佩戴耳机也强制通过手机内置扬声器+闹钟声道外放",
        },
        useAlarmStream: {
          type: "boolean",
          default: true,
          description: "ttsSpeak 时是否允许在无耳机时走闹钟声道穿透静音（设为 false 则强制走 media_commute 媒体流）",
        },
        voice: {
          type: "string",
          description:
            "可选：Microsoft Edge Neural TTS 音色别名（xiaoyi=甜美元气女声、xiaoxiao=温柔知性女声、yunxia=动漫元气少年音、yunxi=阳光青年男声、yunjian=沉稳磁性男声、xiaobei=东北话幽默女声、xiaoni=陕西话亲切女声、hsiaochen=台湾腔甜美女声、hiugaai=粤语自然女声）",
        },
        repeat: {
          type: "number",
          minimum: 1,
          maximum: 20,
          default: 1,
          description: "可选：语音重复播报次数（1~20 次）",
        },
        syncDingtalk: {
          type: "boolean",
          default: false,
          description: "是否同时抄送一份到钉钉机器人",
        },
      },
      required: ["title", "body"],
    },
    annotations: {
      title: "发送手机分级通知与语音播报",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "phone_request_approval",
    description:
      "当长耗时任务遇到关键决策点、高风险操作、或用户离开座位需要远程拍板时，向小米手机推送交互式审批卡片并阻塞等待用户点击决策。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "审批标题" },
        summary: { type: "string", description: "背景说明" },
        diffOrContext: { type: "string", description: "可选：代码 Diff 或上下文摘要" },
        options: {
          type: "array",
          items: { type: "string" },
          default: ["批准继续", "拒绝并中止"],
        },
        timeoutSec: { type: "number", default: 1800 },
      },
      required: ["title", "summary"],
    },
    annotations: {
      title: "发起手机远程交互审批",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "phone_presence_status",
    description:
      "查询小米手机实时全维状态：空间在场状态 (AT_DESK vs AWAY)、传输通道 (LAN_WS / BT_RFCOMM / WAN_WEBRTC)、电池电量/充电/温度、屏幕亮灭与锁屏状态、当前前台应用名称与包名、局域网 IP / Wi-Fi 信号强度、音量与响铃模式、存储与内存余量、以及小米满血权限健康度。",
    inputSchema: {
      type: "object",
      properties: {
        force: {
          type: "boolean",
          default: false,
          description: "是否强制向手机发起实时状态刷新",
        },
      },
    },
    annotations: {
      title: "查询手机在场与全维遥测状态",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "phone_device_control",
    description:
      "远程操控小米手机系统能力：响铃/真人语音找手机 (find_phone)、Neural TTS 真人语音播报与停止 (tts_speak / stop_tts / tts_voices)、调节媒体/铃声/闹钟音量或静音 (set_volume)、震动 (vibrate)、立即抓取屏幕截图并存入收件箱 (take_screenshot)、打开指定网址 (open_url)、启动常用 App (launch_app: wechat/lark/dingtalk/camera/settings/phone 等)、远程点亮屏幕并绘制 3x3 图案解锁手机 (unlock_screen)、自动解锁并拨打电话/选卡外呼 (call_phone / dial)、挂断电话 (hangup_call)、或执行系统级按键 (system_action: home/back/recents/lock_screen/notifications)。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "status",
            "find_phone",
            "tts_speak",
            "tts_voices",
            "stop_tts",
            "set_volume",
            "vibrate",
            "take_screenshot",
            "open_url",
            "launch_app",
            "unlock_screen",
            "call_phone",
            "dial",
            "hangup_call",
            "system_action",
          ],
          description: "要执行的远程控制动作",
        },
        text: {
          type: "string",
          description: "find_phone 或 tts_speak 时播报的语音文本",
        },
        voice: {
          type: "string",
          description:
            "find_phone 或 tts_speak 时的 Neural TTS 音色别名（xiaoyi=甜美元气女声[默认]、xiaoxiao=温柔知性女声、yunxia=动漫元气少年音、yunxi=阳光青年男声、yunjian=沉稳磁性男声、xiaobei=东北话幽默女声、xiaoni=陕西话亲切女声、hsiaochen=台湾腔甜美女声、hiugaai=粤语自然女声）",
        },
        repeat: {
          type: "number",
          minimum: 1,
          maximum: 20,
          description:
            "find_phone 或 tts_speak 时的语音循环播报次数（1~20 次；find_phone 默认 2 次，tts_speak 默认 1 次）",
        },
        saveVoice: {
          type: "boolean",
          default: false,
          description: "是否将本次指定的 voice 设为默认语音音色",
        },
        audioPolicy: {
          type: "string",
          enum: ["force_speaker_alarm", "alarm_respect_headset", "media_commute"],
          description:
            "可选：三级语音路由策略（find_phone 默认 force_speaker_alarm 强制扬声器外放；tts_speak 默认 alarm_respect_headset 戴耳机走耳机、未戴耳机走闹钟声道穿透静音并自动恢复原音量）",
        },
        forceSpeakerAlarmStream: {
          type: "boolean",
          description: "可选：tts_speak 时设为 true 可强制使用手机内置扬声器+闹钟声道外放",
        },
        useAlarmStream: {
          type: "boolean",
          default: true,
          description: "tts_speak 时设为 false 可切换为 media_commute 纯媒体流（不触碰闹钟声道）",
        },
        stream: {
          type: "string",
          enum: ["music", "ring", "alarm", "notification"],
          default: "music",
          description: "set_volume 时调节的音频声道",
        },
        direction: {
          type: "string",
          enum: ["up", "down", "mute", "unmute"],
          description: "set_volume 时的增减或静音方向",
        },
        volumePct: {
          type: "number",
          minimum: 0,
          maximum: 100,
          description: "set_volume 时直接设定的目标音量百分比 (0-100)",
        },
        url: {
          type: "string",
          description: "open_url 时在手机浏览器打开的链接",
        },
        packageOrAlias: {
          type: "string",
          description: "launch_app 时的应用别名 (wechat/lark/dingtalk/camera/settings/phone) 或包名",
        },
        pattern: {
          type: "string",
          description:
            "unlock_screen 时的 3x3 图案密码点位序列（1~9 从左上到右下，如 '14789' 或 '1-4-7-8-9'；若已在 Mac 本地保存默认图案可省略）",
        },
        pin: {
          type: "string",
          description: "unlock_screen 时的可选数字 PIN 密码",
        },
        bounds: {
          type: "string",
          description:
            "unlock_screen 时的可选九宫格自定义矩形区域 'left,top,right,bottom'（像素或 0~1 比例）",
        },
        savePattern: {
          type: "boolean",
          default: false,
          description: "是否将本次传入的 pattern 安全保存到 Mac 本地配置中，供后续免输调用",
        },
        number: {
          type: "string",
          description: "call_phone / dial 时要拨打的电话号码（如 '10000' 或 '13800138000'）",
        },
        simSlot: {
          type: "string",
          description:
            "call_phone 时双卡手机优先使用的 SIM 卡槽或运营商关键字（如 '1'、'2'、'电信'、'联通'、'移动'，默认 SIM 1）",
        },
        dialOnly: {
          type: "boolean",
          default: false,
          description: "call_phone 时是否仅打开拨号盘填入号码而不自动按拨出键",
        },
        speaker: {
          type: "boolean",
          default: false,
          description: "call_phone 时拨通后是否自动开启免提扬声器（当指定 say 语音通话播报时默认开启）",
        },
        say: {
          type: "string",
          description:
            "call_phone 时可选的电话接通后自动播报话术：手机会自动监测对方接听（通话计时器 00:00/00:01），接通后用指定 Neural TTS 音色在手机端直接讲出该内容",
        },
        hangupAfter: {
          type: "boolean",
          default: false,
          description: "call_phone 配合 say 使用时，播报完指定话术后是否自动挂断电话",
        },
        waitAnswerSec: {
          type: "number",
          default: 35,
          minimum: 5,
          maximum: 65,
          description: "call_phone 配合 say 使用时，最长等待对方接听的秒数（超时未接听会自动挂断）",
        },
        target: {
          type: "string",
          enum: ["home", "back", "recents", "lock_screen", "notifications", "quick_settings"],
          description: "system_action 时的系统导航动作",
        },
      },
      required: ["action"],
    },
    annotations: {
      title: "远程控制手机系统与通话",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "phone_gui_observe",
    description:
      "获取小米手机当前前台 App 的紧凑无障碍语义控件树（每个可操作元素带 #1, #2 短编号），可选附带静默截屏或带 #ID 视觉角标 (Set-of-Mark) 的标注截图。",
    inputSchema: {
      type: "object",
      properties: {
        includeScreenshot: {
          type: "boolean",
          default: false,
          description: "是否同时拉取当前屏幕截图到本地",
        },
        somAnnotation: {
          type: "boolean",
          default: true,
          description: "截图中是否自动绘制 #1, #2 控件边框与角标",
        },
      },
    },
    annotations: {
      title: "观察手机前台无障碍界面树",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: "phone_gui_action",
    description:
      "在小米手机上执行无障碍 GUI 自动化操作（按 #ID 或坐标点击、输入文本、滑动、启动 App/URL、按返回/桌面键）。支持 requireUserConfirm=true 在提交/发送前停顿等待用户确认。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "click",
            "long_click",
            "input_text",
            "scroll_down",
            "scroll_up",
            "swipe",
            "back",
            "home",
            "launch_app",
            "open_url",
          ],
        },
        observationId: { type: "string", description: "Observation ID from the most recent phone_gui_observe; required for node actions" },
        targetNodeId: {
          type: "string",
          description: "phone_gui_observe 返回的节点短编号，如 '#3'",
        },
        x: { type: "number" },
        y: { type: "number" },
        text: {
          type: "string",
          description: "input_text 时填入的文本，或 launch_app 时的包名，或 open_url 时的链接",
        },
        requireUserConfirm: {
          type: "boolean",
          default: false,
          description: "是否在点击前在手机屏幕上弹窗等待用户点一下确认放行",
        },
      },
      required: ["action"],
    },
    annotations: {
      title: "执行手机无障碍 GUI 动作",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "mail_brief",
    description:
      "生成用户接入邮箱（163/126/QQ）的智能摘要简报（按紧急/待办/资讯/噪音分级），可选先增量同步、推送到手机时间流或开启通勤语音播报。",
    inputSchema: {
      type: "object",
      properties: {
        hours: { type: "number", default: 24, description: "汇总最近 N 小时内的未归档邮件（默认 24）" },
        syncFirst: { type: "boolean", default: false, description: "生成简报前是否先执行一次增量 IMAP 同步" },
        pushToPhone: { type: "boolean", default: false, description: "是否将简报 Markdown 推送至手机时间流" },
        speakTts: { type: "boolean", default: false, description: "是否在手机上以通勤语音播报简报" },
      },
    },
    annotations: {
      title: "生成并推送邮箱智能简报",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "mail_list",
    description:
      "只读查询本地已同步分诊的邮件列表，支持按优先级分类（urgent/action/digest/noise）、未读状态、关键词与时间窗口过滤。",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: ["all", "urgent", "action", "digest", "noise"],
          default: "all",
        },
        onlyUnread: { type: "boolean", default: false },
        includeArchived: { type: "boolean", default: false },
        hours: { type: "number", description: "可选：仅查看最近 N 小时的邮件" },
        query: { type: "string", description: "可选：按主题、发件人或摘要模糊搜索" },
        limit: { type: "number", default: 30 },
      },
    },
    annotations: {
      title: "查询邮箱分诊列表",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "mail_read",
    description: "只读查看单封邮件的完整正文节选、附件清单、AI 一句话摘要、提取的待办及建议回复。",
    inputSchema: {
      type: "object",
      properties: {
        mailId: { type: "string", description: "mail_list 或 mail_brief 返回的邮件 ID（如 mail_xxxxxx）" },
      },
      required: ["mailId"],
    },
    annotations: {
      title: "读取单封邮件详情",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "mail_archive_noise",
    description:
      "可控整理：将识别出的低优广告/营销噪音邮件（或指定 mailIds）批量标为已读并移入 OMS-Archive 归档文件夹（绝不物理删除）；支持 dryRun 预览。",
    inputSchema: {
      type: "object",
      properties: {
        mailIds: { type: "array", items: { type: "string" }, description: "可选：指定要归档的 mailId 列表；省略则处理全部未归档 noise 邮件" },
        dryRun: { type: "boolean", default: false, description: "为 true 时仅预览将被归档的邮件列表，不改动邮箱" },
        limit: { type: "number", default: 100 },
      },
    },
    annotations: {
      title: "一键归档低优噪音邮件",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: "mail_draft_reply",
    description:
      "为指定邮件生成回复草稿并保存在本地草稿箱（绝不自动发送），等待用户预览确认后再通过 mail_send_draft 外发。",
    inputSchema: {
      type: "object",
      properties: {
        mailId: { type: "string", description: "要回复的原邮件 ID" },
        instruction: { type: "string", description: "可选：用户希望表达的核心回复意图" },
        customBody: { type: "string", description: "可选：直接指定草稿正文" },
      },
      required: ["mailId"],
    },
    annotations: {
      title: "起草邮件回复草稿",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "mail_send_draft",
    description:
      "通过 SMTP 正式外发一封已保存的邮件草稿。必须经用户明确确认并传入 confirmed=true 才会执行，防止误发。",
    inputSchema: {
      type: "object",
      properties: {
        draftId: { type: "string", description: "mail_draft_reply 返回的草稿 ID（如 draft_xxxxxx）" },
        confirmed: { type: "boolean", description: "必须为 true（仅在用户明确同意发送该草稿后设置）" },
      },
      required: ["draftId", "confirmed"],
    },
    annotations: {
      title: "确认并发送邮件草稿",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
];

export const OMS_MCP_RESOURCES = [
  {
    uri: "oms://inbox/latest",
    name: "Latest Mobile Submission",
    description: "最新一条从小米手机投递到 Mac 的图文/闪念元数据与文件路径",
    mimeType: "application/json",
  },
  {
    uri: "oms://inbox/pkb_pending",
    name: "Pending Personal Knowledge Base Submissions",
    description: "待归入个人知识库 (pkb_vault / voice_idea) 的手机投递队列",
    mimeType: "application/json",
  },
  {
    uri: "oms://phone/status",
    name: "Xiaomi Phone Presence & Connection Status",
    description: "手机在场状态 (AT_DESK/AWAY)、传输通道与权限状态",
    mimeType: "application/json",
  },
  {
    uri: "oms://context/recent_curated",
    name: "Recent Browser & Chisu Curated Knowledge Context",
    description: "用户近期在伴读浏览器（如 YouTube 视频、技术文章、论文）中浏览并由随行助理一键整理存入个人知识库的摘要与本地文件路径，用于保持跨 AI 上下文一致",
    mimeType: "application/json",
  },
];

export class OmsMcpServer {
  private readonly ipc: OmsIpcClient;
  private readonly verificationSession = crypto.randomUUID();

  private readonly tools: OmsMcpToolDefinition[];

  constructor(customHomeDir?: string, private readonly verificationOnly = false) {
    this.tools = verificationOnly ? OMS_MCP_TOOLS.filter(tool => tool.name === "phone_browser_verify") : OMS_MCP_TOOLS;
    this.ipc = new OmsIpcClient(customHomeDir);
  }

  public async handleRpcRequest(req: {
    jsonrpc: string;
    id?: string | number;
    method: string;
    params?: any;
  }): Promise<any | null> {
    if (req.id === undefined) {
      // Notification (e.g. notifications/initialized)
      return null;
    }

    try {
      switch (req.method) {
        case "initialize": {
          const requestedVersion =
            typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : "";
          const negotiatedVersion = (
            SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]
          ).includes(requestedVersion)
            ? requestedVersion
            : DEFAULT_MCP_PROTOCOL_VERSION;
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              protocolVersion: negotiatedVersion,
              capabilities: {
                tools: {},
                ...(this.verificationOnly ? {} : { resources: {} }),
              },
              serverInfo: {
                name: "one-more-step-mcp",
                version: OMS_MCP_VERSION,
              },
            },
          };
        }

        case "ping":
          return { jsonrpc: "2.0", id: req.id, result: {} };

        case "tools/list":
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: { tools: this.tools },
          };

        case "tools/call": {
          const toolName = req.params?.name;
          if (!this.tools.some((tool) => tool.name === toolName)) throw new Error("Unknown MCP tool");
          const toolArgs = req.params?.arguments ?? {};
          const res = await this.ipc.call(
            toolName,
            toolName === "phone_browser_verify" || toolName === "phone_browser_explore"
              ? { ...toolArgs, session: this.verificationSession }
              : toolArgs
          );
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(res, null, 2),
                },
              ],
            },
          };
        }

        case "resources/list":
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: { resources: this.verificationOnly ? [] : OMS_MCP_RESOURCES },
          };

        case "resources/read": {
          if (this.verificationOnly) return {
            jsonrpc: "2.0", id: req.id, error: { code: -32602, message: "Unknown resource URI" },
          };
          const uri = req.params?.uri;
          let data: unknown;
          if (uri === "oms://inbox/latest") {
            data = await this.ipc.call("phone_inbox_latest", { limit: 1 });
          } else if (uri === "oms://inbox/pkb_pending") {
            const [pkbRes, voiceRes] = await Promise.all([
              this.ipc.call("phone_inbox_latest", {
                tag: "pkb_vault",
                onlyUnprocessed: true,
                limit: 20,
              }),
              this.ipc.call("phone_inbox_latest", {
                tag: "voice_idea",
                onlyUnprocessed: true,
                limit: 20,
              }),
            ]);
            const mergedMap = new Map<string, any>();
            for (const item of [...(pkbRes?.items ?? []), ...(voiceRes?.items ?? [])]) {
              if (item?.itemId) mergedMap.set(item.itemId, item);
            }
            const items = Array.from(mergedMap.values())
              .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0))
              .slice(0, 20);
            data = { count: items.length, items };
          } else if (uri === "oms://phone/status") {
            data = await this.ipc.call("phone_presence_status", {});
          } else if (uri === "oms://context/recent_curated") {
            data = await this.ipc.call("chisu.recent_curated", { limit: 10 });
          } else {
            throw new Error(`Unknown resource URI: ${uri}`);
          }
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: "application/json",
                  text: JSON.stringify(data, null, 2),
                },
              ],
            },
          };
        }

        default:
          return {
            jsonrpc: "2.0",
            id: req.id,
            error: {
              code: -32601,
              message: `Method not found: ${req.method}`,
            },
          };
      }
    } catch (err: any) {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  error: true,
                  code: err?.code ?? -32000,
                  message: err?.message ?? String(err),
                },
                null,
                2
              ),
            },
          ],
        },
      };
    }
  }

  public startStdioLoop(): void {
    let buffer = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", async (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const req = JSON.parse(line);
          const resp = await this.handleRpcRequest(req);
          if (resp) {
            process.stdout.write(JSON.stringify(resp) + "\n");
          }
        } catch {
          // ignore malformed line
        }
      }
    });
  }
}

if (import.meta.main) {
  const server = new OmsMcpServer(process.env.OMS_HOME);
  server.startStdioLoop();
}
