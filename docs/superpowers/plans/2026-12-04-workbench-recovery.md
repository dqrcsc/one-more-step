# Mac 工作台交互恢复 Implementation Plan

按已确认的四轮设计在当前会话依次执行。设计见 [工作台交互恢复](../../plans/2026-12-04-workbench-recovery-design.md)。前端沿用原生 JS，后端沿用 Bun，Mac 宿主使用 Swift/WebKit。

1. 在 mac-host/src/workbench/ui/scripts 的 api.js、app.js、views/settings.js 和 views/overview.js 验证 HTTP 500、业务失败和 LAN_WS。统一失败处理，设置只发修改项，状态使用 diagnostics 和 status。
2. 在 views/overview.js 和 views/inbox.js 对齐动作表。用模拟处理器断言每个按钮仅调用一次并检查参数，拨号断言 dialOnly 为 true。
3. 修复 views 下各内容页。键入 abc 后检查光标和内容，比较两张图的响应，断言待办、文档、文章和会话的已知值，验证失败保留草稿和选择。
4. 修改 app.js 和 mac-host/mac-hud/main.swift。验证命令面板方向键、回车、Esc 和重开、隐藏、镜像卸载。运行 swiftc -typecheck mac-host/mac-hud/main.swift 及 bun test mac-host/tests/workbench，使用独立临时浏览器配置运行交互回归。
