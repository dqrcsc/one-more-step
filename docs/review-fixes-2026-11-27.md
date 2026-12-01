# 收藏、OTP、BLE 与 OTA 修复：2026-12-01 复验

初始实现：2026-11-27，原基点 `7cdd5d5354f9be6ae838ba34b192b334af3968ef`。本次审查与复验：2026-12-01，基于已发布耳机修复 `0081db592aeb8ed70e3451b131b9f9d39fdb4618`（仓库 v4.1.2）。用户已授权将剩余修复推送 GitHub；本轮不升级日常 Mac 服务、不安装 APK、不重启相关进程、不进行真机测试，自动切换保持关闭。

## 修复结果

| 问题 | 修改 | 证据 |
| --- | --- | --- |
| P1 旧收藏预留升级后被当成内容冲突 | 同时验证旧/新摘要，匹配旧摘要恢复预留路径；文件核对/写入成功后才升级摘要 | 旧 SQLite 已完成/未完成预留恢复、迁移后变更时间戳幂等、真实内容冲突与用户改文保护 |
| P2 非法收藏条目仍阻塞队列 | RPC 入口在文件/数据库写入之前验证结构、字段类型、日期、Base64及图像大小；确定性错误 -32602，IO 错误仍可重试 | null、空对象、错误 ID/日期/正文/标题/kind/slug/图像参数全部拒绝且不建预留；真实 RPC 错误码验证；磁盘路径故障未误分类 |
| P2 不同品牌同码同模板误去重 | 明确不同品牌先排除重复，再做突发/后缀去重 | Android/Mac 分别覆盖 1 秒与 180 秒间隔的异品牌同模板；截断同源消息仍去重 |
| P2 旧通知候选挡住新验证码 | 最新 MessagingStyle 优先；重复候选只 continue；同 key 缓存包含验证码与品牌，成功接收后才更新 | 生产策略函数测试旧 bigText+新 text、最新消息优先、同 key 异品牌、候选被拒后继续与重复抑制 |
| BLE 多 central 数据目标错误 | 发现读取不改活跃目标；只有 pipe 订阅切换会话；拒绝其他 central 写入；忽略旧断开和 info 订阅事件；重试按代次失效 | 用生产 OmsBluetoothBridge 类配假 CoreBluetooth/IPC/时钟，原实现复现错投；修复后跨 central、背压、超限、重连均通过 |
| OTA 多余回退 | LAN 只尝试一次后由 transport 回退 GitHub；HTTPS 网络异常最多回退一次；存储/校验/取消异常不重试；复制及提交前检查取消；自动检查迟到回调不覆盖下载进度 | 原实现 4 个新增 OTA 用例中 3 个失败；修复后代理失败、HTTP 503、LAN中途断流、内容篡改、真实 Job.cancel、存储失败不回退、未验签包不提交均通过 |

## 验证

- 三个 workspace `bun run typecheck`：通过。
- `OMS_TEST_ISOLATION=1 OMS_DISABLE_OSASCRIPT=1 bun test mac-host shared-protocol`：**233 pass、0 fail、2196 assertions、48 files**。
- `ANDROID_HOME=/Users/dqrcsc/Library/Android/sdk bun run test:android`：**244 tests、48 suites、0 failures/errors/skipped**。
- 真实 Swift 蓝牙桥接编译到临时目录：通过，未启动该二进制。
- `git diff --check`：通过。
- 独立微信模块回归：**723 pass、0 fail**。首次沙箱内执行因临时 localhost 监听受限失败，允许本机监听后全套通过，没有改动微信业务代码。

测试使用临时数据库、合成消息与拦截器模拟 HTTP。BLE 用例从生产 Swift 文件提取实际桥接类，仅替换外设/IPC/时钟依赖，无真实蓝牙活动。测试用例不是真实手机验收。

## 本次审查与补充修复

### 规范审查

未发现阻断性的代码规范问题。原文版本、基点和测试数量属于历史记录，已以上述本次结果替换；取消测试原来只主动抛出异常，现补充实际协程 `Job.cancel()` 用例，验证下载取消后无回退且清理残片。

### 需求审查

发现并修复 1 项 P2：原 OTA 在整个下载与写盘过程捕获 `IOException`，会把存储错误也当成网络故障。新增缓存目录被文件阻塞的回归，旧实现复现失败；现在仅请求执行、HTTP 错误和响应流读取错误包装为 `OtaDownloadNetworkException`，两个回退入口只捕获此类型。磁盘错误不再转直连或 GitHub。

### 回归发现

Mac 全量测试曾触发既有耳机截止时间用例的不稳定断言：要求真实墙钟在 10ms 内计算完毕，机器繁忙时可超出。现只在同步创建请求期间固定 `Date.now()`，恢复后继续用真实计时器验证超时取消及迟到结果拒绝；不改业务超时策略。修改后全量 233 项通过。

## 边界与仍待验收

- 旧摘要兼容依赖原始待发 payload（含原始 createdAtMs）来证明同一请求；匹配后迁移，新摘要才允许后续时间戳变化。不猜测缺失的历史输入，不覆盖真实内容冲突。不恢复已经被旧版本永久移除的手机待发条目。
- 永久拒绝仍沿用现有队列清理行为；独立失败记录列表/重试 UI 不在本轮新增范围。
- OTP 策略已自动验证；HyperOS 实际通知字段、锁屏与解锁重复通知、多个验证码连续到达仍待真机。
- BLE 模拟验证不证明 CoreBluetooth/厂商设备长期稳定；仍待物理背压、断连重订阅及长时间使用验收。
- OTA 保留 SHA-256、包名、版本和签名验证。单元测试使用伪 APK，确认其不被提交为可安装缓存；真实签名 APK 的安装器、权限往返与代理网络仍待真机。
- OTA 取消在读取进度点和提交前生效；阻塞中的网络读取仍受原有连接/读取超时限制，本轮没有增加安装包下载取消按钮。
- 迟到自动检查的状态保护已代码核对，完整 Android 前后台交错操作仍待验收。

## 变更文件导航

- `mac-host/src/memory/mobile-memory-mirror.ts`：参数校验、旧摘要恢复。
- `mac-host/src/inbox/inbox-manager.ts`、`android-app/app/src/main/java/com/oms/client/otp/`：双端验证码与通知候选。
- `mac-host/bluetooth-bridge/main.swift`：单活跃管道所有权及队列计时器。
- `android-app/app/src/main/java/com/oms/client/transport/VerifiedOtaInstaller.kt`、`OmsTransportClient.kt`：OTA 回退与进度保护。
- 新增测试：`review-1127-regression.test.ts`、`bluetooth-queue.test.ts` 与 Swift fixtures、`NotificationOtpPolicyTest.kt`、`VerifiedOtaInstallerRetryTest.kt`；扩展 `OtpDeduplicationTest.kt`。
