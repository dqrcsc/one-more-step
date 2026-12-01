# v3.6.7 Review Fixes Implementation Plan

> 历史设计/实施记录。2026-12-01 用户已授权审查、补修、回归并推送 GitHub，覆盖下文原“未发布”边界；自动切换仍关闭，真机测试与本地部署不在本轮范围。本次结果见 `docs/review-fixes-2026-11-27.md`。

**Goal:** 修复 11 月 27 日诊断发现的收藏、OTP、BLE 与 OTA 边界问题。
**Architecture:** 保持现有协议与界面，双读旧摘要并验证后迁移；提取必须模拟的 BLE 所有权策略。采用本会话顺序实施，独立模块逐项回归。
**Tech Stack:** Bun/TypeScript/SQLite、Kotlin/JUnit/Robolectric、Swift/CoreBluetooth。
**Spec:** docs/plans/2026-11-27-review-fixes-design.md

## Global Constraints

不批量删除文件，不重启日常服务，不操作真机，不发布，不降级加密或安装校验。

### 1. 收藏兼容与参数验证
- [x] 在 mac-host/tests/review-1127-regression.test.ts 写旧 SQLite 预留与已完成记录测试；错误 itemId、日期、正文、图像必须 -32602，且不写预留。
- [x] `bun test mac-host/tests/review-1127-regression.test.ts` 确认失败。
- [x] 修改 mobile-memory-mirror.ts：验证输入、复算旧摘要、成功写入后更新摘要；覆盖真实冲突和用户修改文件保护。
- [x] 同命令确认通过，并检查 Android ChatSyncQueue 的永久错误/可重试错误分支。

### 2. OTP
- [x] 扩展 OtpDeduplicationTest.kt 和 Mac regression，覆盖异品牌同码同模板。
- [x] 新建通知候选策略测试，使用生产策略函数模拟同 key 旧 bigText 与新 MessagingStyle/text；完整 Android 服务/厂商通知留待真机验收。
- [x] 修改两端品牌比较、通知候选顺序和重复候选处理，再运行 `bun run test:android` 与 Mac regression。

### 3. BLE
- [x] 为 active central + 队列加入实际 Swift 模拟测试，验证 B 读取不会重定向 A 积压帧。
- [x] 修改 bluetooth-bridge 中会话所有权、订阅替换、退出、计时器和队列清理；避免旧事件影响新会话。
- [x] 编译并执行测试，编译桥接到临时目录，不运行实体蓝牙桥。

### 4. OTA
- [x] 新增 VerifiedOtaInstaller Robolectric/OkHttp interceptor 测试，记录请求次数、网络失败、损坏内容和取消结果。
- [x] 修改 installer 与 transport fallback：LAN 只尝试一次，HTTPS 网络失败只回退一次，取消与校验失败不回退。
- [x] 运行针对性测试，确保所有失败均不产出可安装缓存。

### 5. 总体验证与记录
- [x] `bun run typecheck`、`OMS_TEST_ISOLATION=1 OMS_DISABLE_OSASCRIPT=1 bun test mac-host shared-protocol`。
- [x] `ANDROID_HOME=/Users/dqrcsc/Library/Android/sdk bun run test:android`。
- [x] Swift bridge compile、`git diff --check`，记录变更与真机待验收内容。
