# 集团填报：设置页收尾与填报重构方案

> 定位：承接 [group-submission-position-engine.md](group-submission-position-engine.md)（切片 A1–A4 已全部完成并真机验收），修正原方案“跳过设置页收尾直接进入首页”与“未纳入 iframe 生命周期护栏”的偏差，确立 **帧底座加固（S0）→ 设置页收尾（S1–S3）→ 填报执行内核（B1–B2）→ 首页与历史（C1–C2）→ 自动调度与外部授权（D1–D2）** 的完整重构路线。

---

## 1. 目标与「稳定版零干扰」隔离红线

本轮重构采用 **“测试版全量重构、验收完工后直接整体替换”** 策略：开发与验收全程不影响现有 `1.8.1` 稳定版日常使用，且不背历史配置自动迁移的兼容包袱。

### 1.1 四道隔离红线（开发与验收期严格执行）

| 隔离维度 | 稳定版 `1.8.1`（Production） | 测试版（Development）重构约束 |
|---|---|---|
| **程序与本地数据** | 冻结不动；期间绝不执行 `-SyncRelease`、不改稳定版目录、版本号或 Release | 所有构建、运行与验收严格限定在 `--environment Development`，配置与运行历史均落入开发态 `DataDirectory` |
| **线上腾讯文档** | 照常读写正式集团填报文档 | **只读操作（S0 / S2 / B1）** 可在正式文档核验快照、定位与权限；**一切写入演练（B2 / C1 / C2 / D1）** 必须绑定复制出来的**演练副本链接**，严禁在测试期向正式集团表写数据 |
| **Teable 数据源** | 保持现有业务查询/入库不受影响 | 集团填报只做只读查询，直接读正式库安全；如需验证字段改名/删除触发 `needs_rebind`，仅在复制的测试表上操作 |
| **Windows 计划任务** | 保持现有正式定时任务独立运行 | 阶段 D 联调定时调度时，任务名强制带开发态隔离前缀（如 `ProductionAssistant-Dev-*`）且仅指向演练副本；平时保持关闭，绝不覆盖或停用 `1.8.1` 的正式任务 |

### 1.2 减负约定（不做历史原地兼容）

* **不做 `1.8.1` 旧配置自动迁移**：不编写从旧 `job.config.fields`、`webControls` 控件录制或两点 `teach` 规则到新版 `CellIdentity` 的转换器。新版全链路只读写独立的 `group-submission-configuration.json` 与 `group-submission-runs.json`。
* **旧链路不再叠补丁**：新填报内核不再耦合旧 `OperationDispatcher.TencentSheet.cs` 中的 `TencentNotion`、`client.cjs` 或 `tencentSheet.runs`；等测试版全模块重构完成后，整块旧填报代码随过渡期退场。
* **热修复分支“吸魂不合体”**：不将 `codex/hotfix-frame-detached`（`ac9827c`）直接 `git merge` 回主线（避免回退 PR #104 的登录判定收紧）；在切片 S0 中直接吸收其核心机制至新底座，验收后清理多余 worktree。

---

## 2. 现状基线与旧文档收口

### 2.1 仓库真实进度基线

| 模块 | 当前真实状态 | 本方案处理方式 |
|---|---|---|
| **网页配置与登录** | `SubmissionConnection.tsx`、`TencentLoginDialog.tsx` 与 `TencentConnectionSummaryStore` 已落地；余「打开文档/核验登录失效同步、扫码确认顺序与只读/拒绝反馈」待真机验收 | 纳入切片 S2 顺带闭环验收 |
| **业务配置与数据层** | 数据层切片 1–5 已完成，`BusinessConfiguration.tsx` 已切至真实 Teable 目录级联、`needs_rebind` 重绑态、批量管理录制与 `deleteBusinessIds` 原子删除 | 保持不动，作为设置页已封板基线 |
| **定位引擎与录制（A1–A4）** | `grid-snapshot.cjs`、`position-engine.cjs`、`position-recorder.cjs`、`position-adapter.ts` 与双层高亮/全月范围核对已真机验收 | 归档至 `group-submission-position-engine.md`；在 S0 加固脱帧自愈 |
| **执行规则** | `SubmissionExecutionRules.tsx` 已持久化基础定时字段，但写死「昨日」、缺冲突策略、通知为占位文案，且仍调旧接口 `tencentSheet.runs` | 切片 S1 补齐并切断旧依赖 |
| **iframe 生命周期** | `codex/hotfix-frame-detached`（`ac9827c`）未合入主线；新模块 `grid-snapshot.cjs` / `permissions.cjs` / `position-recorder.cjs` 各自寻帧且缺脱帧自愈 | 切片 S0 统一收敛至 `frame-guard.cjs` |
| **首页工作台与写入** | `SubmissionWorkbench.tsx` 与 `SubmissionHistory.tsx` 尚未接入新内核 | 严格排在阶段 S（设置页收尾）与阶段 B（执行内核）之后 |

### 2.2 `docs/group-submission-position-engine.md` 收口清单（S3 同步执行）

原文档定位调整为 **「通用表格定位引擎规范（已落地归档）」**，需做以下同步：
1. **更新第 6、8、11 节**：对齐 A1–A4 实际实现（5 个只读 Bridge 操作 `positionRecordStart/Status/Action/Cancel` + `positionPreview`、全月范围核对与缺漏日期、双层高亮与右上角核对卡片、`GroupSubmissionConfigurationStore` 持久化）。
2. **剥离越界章节**：将第 5 节后半段的「写入顺序、目标格覆盖授权、飞书机器人」与第 11 节的「→ B / C 概览页取数和写入」移出，改为指向本文档。

---

## 3. 架构边界与核心原则

* **单一配置真相源**：新集团填报全链路只消费 `group-submission-configuration.json` + 网页连接摘要 + `IDataProvider` + `position-engine.cjs` + `permissions.cjs` + `frame-guard.cjs`。
* **先关设置页门，再开首页门**：阶段 S 全部验收前，不修改 `SubmissionWorkbench.tsx` 与 `SubmissionHistory.tsx`。
* **引擎与渠道解耦**：目标格原值冲突时，内核只产出标准化的 `PendingConflictItem` 与原值指纹；第一版通过应用内弹窗/历史页完成授权，后续飞书机器人仅作为 `ISubmissionConflictChannel` 的独立实现挂载。
* **脱帧读写分离铁律**：
  * **只读操作**（快照、定位、权限预检、原值读取）：遇到瞬态脱帧可自动重寻帧并有限重试（共享最多 3 次预算）。
  * **录制轮询**（`tick()`）：遇到瞬态脱帧先重寻帧并补注提示条，不直接判死会话。
  * **写入操作**：输入开始后遇脱帧**绝不自动重放写入**，只允许重寻帧后只读回核对，无法确认则立即标 `WriteStateUncertain` 停写单业务并提示人工核对。

---

## 4. 阶段 S：设置页收尾与帧底座加固（优先实施）

### S0：吸收热修复 `ac9827c` 并统一帧生命周期底座 — 已完成（`codex/s0-frame-guard`，`verify.ps1` 通过）

在 `src/ProductionAssistant.App/Assets/TencentSheet/` 下新增单一公共模块 `frame-guard.cjs`，解决当前多头寻帧、脱帧判死与 `evaluate` 销毁上下文漏判问题：

1. **统一瞬态脱帧判定（`isTransientFrameError`）**
   * 覆盖 `FrameDetached`、`frame (?:has been|was|is) detached`、`Execution context was destroyed`、`Cannot find context with specified id`。
   * 严格保留 `Target page/context closed`、`TimeoutError`、`LoginRequired`、`SessionClosed` 等非脱帧错误原样上抛。
2. **共享预算只读重试（`retryFrameRead`）**
   * 移植 `ac9827c` 的 `AsyncLocalStorage` 嵌套共享预算（外层最多 3 次、嵌套不叠加）。
   * 每次重试前核对 `page.isClosed()` 与 `browser.generation`，若会话已关闭则立刻中止。
3. **无枚举登录扫描（合并 PR #104 与 `ac9827c`）**
   * `site-adapter.cjs` 的 `assertNoLogin` 保留 PR #104 的精准判据（`.login-modal:visible` + `isTencentLoginFrameUrl`），同时改用 `ac9827c` 的 `scope.locator('iframe:visible,frame:visible').all()` + `iframe.contentFrame()` 递归扫描，彻底淘汰 `page.frames()` + `frameElement()`。
   * `resolveControl` 透传 `isTransientFrameError`，不再将脱帧吞为 `ControlUnavailable`。
4. **加固 `grid-snapshot.cjs` 与 `position-recorder.cjs`**
   * `grid-snapshot.cjs` 接入 `browser.generation` 检查，遇瞬态帧销毁立即重寻帧而非空等超时。
   * `position-recorder.cjs` 的 `tick()` 遇瞬态脱帧且页面存活、`generation` 未变时，允许连续自愈（最多 3 次重寻帧并补注提示条），连续超限才终止会话；`clearPreview` 增加脱帧容错与 DOM 属性兜底清理。
5. **脱帧回归测试入库**
   * 移植 `ac9827c` 的 `tests/tencent-sheet/check-frame-detached.cjs` 进主线，并补充「录制中途重建 iframe 不中断」「只读快照读取中途脱帧自愈」用例，接入 `scripts/verify.ps1`。

### S1：执行规则模型补齐与交互收敛 — 已完成（`codex/group-submission-settings`，`verify.ps1` 通过）

改造 `business-configuration.types.ts`、`SubmissionExecutionRules.tsx` 与 `GroupSubmissionConfigurationStore.cs`：

1. **填报数据日期口径（`businessDateMode`）**
   * 新增 `businessDateMode: 'yesterday' | 'today'`，默认 `'yesterday'`（旧 JSON 缺省自动回填）。
   * 页面文案动态联动：「昨日数据没录完时」/「当日数据没录完时」。
2. **目标格已有不同内容策略（`conflictPolicy`）**
   * 新增 `conflictPolicy: 'ask' | 'skip'`，默认 `'ask'`（先问再写；刻意不提供“自动无条件覆盖”）：
     * `ask`：手动填报时弹窗确认；自动填报时该业务暂停并落为「待授权」，其余业务照常写入。
     * `skip`：遇到已有不同内容时直接跳过并记日志。
3. **占位文案与状态去模糊化**
   * `missingData === 'skip'` 下将「通知功能待接入」收口为明确说明（「将记录异常并在软件内提醒；外部推送渠道后续接入」）。
   * 阶段 D 接入真实调度前，开启 `automatic` 时在描述行明确提示「规则已保存，待接入定时调度后生效」。
4. **切断旧 `tencentSheet.runs` 依赖**
   * `SubmissionExecutionRules.tsx` 头部「上次执行」改调新版 `groupSubmission.getRuns`（`limit: 1`）；阶段 S 返回只读空态，阶段 B 写入运行历史后自动点亮。

### S2：位置预览写权限预检与连接收口 — 已提交（`2e3b0c4`，`verify.ps1` 通过，待 Electron Development 真机验收）

将 `permissions.cjs` 接入只读位置预览，避免“设置页全绿、填报时才报单元格受保护”：

* **Worker 侧（`browser.cjs`、`grid-snapshot.cjs`、`permissions.cjs`、`position-recorder.cjs`）**：
  * `browser.cjs` 在 `adoptPage` 挂载只读分块追踪器（监听 `/dop-api/opendoc` 与 `/dop-api/get/sheet` 的 `block_start_col`/`block_end_col` 与表标识），`grid-snapshot.cjs` 结合按表分块覆盖与静默稳定窗等待跨块列加载完备后再返回快照，避免大于 32 列的工作表截断在 `AF` 列，同时防止末尾纯空列或跨表切换死等超时。
  * `permissions.cjs` 的 `current()` 与 `inspect()` 接入 `frame-guard.cjs` 的 `resolveDocumentFrames` 与 `isTransientFrameError`，在切表或子帧重建瞬间自动跳过已销毁帧并从存活文档帧恢复，保持未知绝不伪装为可写或只读。
  * `position-recorder.cjs` 取消单元格上层高亮覆盖层（`highlightLayer` / `resolveCellBox` / `rangeCells`），将右上角「填写范围核对」卡片转正固定展示并透出权限标签；`previewInternal` 在定位出所有目标格（覆盖 `identity` 与 `fixed` 模式）后，汇总 `{ sheetName, address, label }` 调用 `permissions.inspect` 执行单次只读可写性检查（零改选区、零写数据、绝不强刷用户的有头页）。
  * **规避 15 秒缓存过期与 `ManualSessionBusy` 冲突**：目标格未命中保护区（`protection === 'unprotected'`）且 `eligibility === 'eligible'` 即判 `writable`（不依赖易过期/易被脱帧清空的 `getUserRangePrivilege`）；已证实受保护不可写标为 `protected`（`reason: 'protected-read-only'`）；命中保护区且 15 秒缓存缺失/过期标为 `protected`（`reason: 'range-privilege-unverified'`）；认证未确认或预检异常优雅降级为 `unknown`（不阻断位置预览）。
  * `RecordingPreviewItem` 新增 `permission?: { status: 'writable' | 'protected' | 'readonly' | 'unknown'; reason?: string; message?: string }`。
* **前端侧（`business-configuration.types.ts`、`BusinessPositionField.tsx`）**：
  * 修正预览弹窗与加载文案（去掉「高亮单元格」「彩色标注」），在顶部增加写权限预检汇总并在录制确认弹窗与预览弹窗行内展示 `可写入`（`writable`）、`文档只读`（`readonly`）、`区域受保护`/`受保护 · 待核验`（`protected`）与 `写权限未确认`（`unknown`）徽章及说明，允许在存在只读/受保护项时继续「确认保存」位置。
* **待人工真机验收项（Electron Development）**：
  * 外部点击「预览位置」完整识别 31/31 天（不再截断在 `AF` 列），且文档内右上角「填写范围核对」卡片与软件内弹窗同步展示范围与写权限；
  * 打开文档与任务核验时的登录失效同步；企业微信扫码确认顺序、到期/换号反馈；
  * 真实文档下可写、只读、受保护无权与受保护待核验（含等待超过 15 秒后再次预览，确认不强刷有头页、选区零变动）的徽章与卡片展示。

### S3：设置页就绪态契约（Exit Gate）与封板 — 已完成（设置页 `S0–S3` 封板）

在 `groupSubmission.getConfiguration` 和 `groupSubmission.saveConfiguration` 返回的配置对象中新增只读实时聚合字段 `readiness`（由后端根据当前 `document`、`catalog` 与 `businesses` 计算，**不落盘**至 `group-submission-configuration.json`）：

```ts
export type SubmissionReadinessIssue = {
  scope: 'connection' | 'catalog' | 'business' | 'position'
  code:
    | 'DocumentUnconfigured'
    | 'CatalogUnavailable'
    | 'NoBusinesses'
    | 'DataSourceNeedsRebind'
    | 'PositionUnconfigured'
    | 'PositionInvalid'
    | 'PositionVerificationError'
  businessId?: string
  message: string
}

export type SubmissionReadiness = {
  totalBusinesses: number
  runnableBusinesses: number      // 数据源有效且 position.status === 'configured' 且 verification.status !== 'error'
  needsRebindCount: number
  needsPositionCount: number
  verificationErrorCount: number
  issues: SubmissionReadinessIssue[]
}
```

S3 同步更新归档 `docs/group-submission-position-engine.md` 并对齐前端类型、`useSubmissionConfiguration` 校验与测试夹具（不在设置页新增额外看板或大块 Alert）。**设置页阶段（`S0–S3`）已正式封板，下一步按阶段 B（填报执行内核 B1/B2）推进。**

---

## 5. 阶段 B：填报执行内核（后端 + Worker，独立于首页 UI）

### B1：统一预检与取数（`groupSubmission.prepareRun`）— 已完成（`codex/group-submission-execution`，`verify.ps1` 通过）

输入：`{ targetDate?, businessIds?, trigger? }`（未传 `targetDate` 时按 `rules.businessDateMode` 计算本地业务日；`'yesterday'` → 昨日，`'today'` → 当日）。全程只读，零写入：

1. **快速全局阻断**：检查配置与 `readiness`；存在 `DocumentUnconfigured`、`CatalogUnavailable`、`NoBusinesses` 时直接返回 `status: 'blocked'` 与 `blockingError`，**不启动浏览器、不签发 `planToken`**。
2. **有头页隔离与互斥检查**：
   * 处于位置录制活跃态（`recording`）时立即返回 `RecorderBusy`；
   * 复用了用户打开的有头文档窗口时，**严禁调用 `page.reload()`**；若受保护区 15 秒范围权限缓存缺失/过期，标注 `PermissionUnverified` 阻断并提示关闭文档窗口后重试；仅无头后台页可执行一次只读刷新以捕获最新 `getUserRangePrivilege`。
3. **批量业务取数（.NET Sidecar）**：经 `IDataProvider` 按 `targetDate` 执行参数化查询，**按原始数值准备写入文本（不强行固定小数位）**，并严格区分**显式数值 `0`**（有效数值）、**当日无记录/未录完**（`missing_data`）与**数据源待重绑/取数异常**（`blocked`）。
4. **表格只读定位、权限与原值指纹（Node Worker `inspectRunTargets`，受 `retryFrameRead` 保护）**：
   * 核验登录态（`LoginRequired`）→ 按工作表分组**每张表只读取一次完整快照**（`SnapshotIncomplete` 透传阻断）→ `position-engine.locate` + **往返校验**（`fixed` 走 `locateFixedPosition`）→ 单次调用 `permissions.cjs` 实时核验权限（不信任磁盘缓存）→ 读取语义化单元格详情（`rawValue` / `displayText` / `isEmpty` / `hasFormula`）并生成 SHA-256 `originalFingerprint`。
5. **逐项定级与内存 `planToken` 签发（10 分钟 TTL、最多 16 条、绝不落盘）**：

| 预检状态 (`status`) | 判定条件 | 默认执行动作 (`action`) |
|---|---|---|
| `ready_to_write` | 取数有效（含显式 `0`）、定位及往返通过、实时权限 `writable`、无公式、目标格为空 | `write` |
| `already_same` | 同上，且目标格非空并与源值等价（去首尾空格后双方均可解析为有限数且差值 `< 1e-6`，如 `12.5` 与 `12.50`、`0` 与 `0.0`） | `skip_same` |
| `conflict` | 同上，且目标格非空、无公式且与源值不等价 | 按 `rules.conflictPolicy` 置 `ask_overwrite`（`'ask'`）或 `skip_conflict`（`'skip'`） |
| `missing_data` | 有效配置、定位、无公式且可写，但数据源当日缺数 | 按 `rules.missingData` 置 `wait_missing` 或 `skip_missing` |
| `blocked` | 数据源 `needs_rebind`/取数失败、定位或往返失败、`SnapshotIncomplete`、**目标格含公式（`TargetCellHasFormula` 一律禁写）**、或实时权限非 `writable`（`readonly` / `protected` / `unknown` / `PermissionUnverified`，Fail-Closed） | `blocked` |

Sidecar 仅在无 `blockingError` 且存在至少一项 `ready_to_write` 或 `ask_overwrite` 项时，在内存中签发绑定 `configurationRevision` 与 10 分钟过期时间的 `planToken`（否则返回 `planToken = null, expiresAt = null`）。

### B2：受控写入、冲突授权与新版运行历史

新增 3 个 Bridge 操作：`groupSubmission.executeRun`、`groupSubmission.authorizeConflict`、`groupSubmission.getRuns`。

1. **无 `webControls` 原生写入与防线移植**：
   * 不再依赖旧版控件录制，直接基于定位引擎算出的 `(sheet, row, col)` 与文档原生编辑入口执行写入，单业务原子保护、批次隔离。
   * 写入前顺序执行：`登录与文档权限复核` → `locate + 往返校验` → `permissions.cjs 保护区核验` → `重读目标格比对 existingFingerprint` → `输入并提交` → `本地回读`。若重读原值已变，立即转 `conflict_stale` 停写该项。
   * **移植 `ac9827c` 写中脱帧状态机**：`inputStarted` 前脱帧且重读仍等于原指纹允许单格重试 1 次；`inputStarted` 后脱帧**严禁重放输入**，重寻帧切回工作表做离开回读——等于目标值认成功，否则立刻标 `WriteStateUncertain` 停写单业务并提示人工核对。
   * **移植 PR #87 零值与云端保存确认**：必须观察到明确云端保存完成状态，并经 `page.reload()` + 只读快照回读确认数值一致（特别覆盖 `0` 值与空字符串区分），才报告成功；超时未确认则报 `SaveConfirmationPending`，绝不重放输入。
2. **冲突授权抽象（为飞书机器人留口）**：
   * 在 `ProductionAssistant.Core` 定义 `ISubmissionConflictChannel`，持久化 `PendingConflictItem`（`runId`、`businessId`、`businessDate`、`sheet`、`address`、`expectedExistingValue`、`targetValue`、`fingerprint`、`status`）。
   * `authorizeConflict({ runId, businessId, decision: 'overwrite' | 'skip', fingerprint })` 同意覆盖时，写入前必须再次核对目标格当前值仍等于 `fingerprint`；不一致则拒绝覆盖并回传最新原值。
3. **新版运行历史（`group-submission-runs.json`）**：
   * 存放在 `RuntimeEnvironment.DataDirectory`，保留最近 100 次运行记录，含 `runId`、`trigger`、`businessDate`、`startedAt`、`finishedAt`、`overallStatus`（`succeeded` / `partial` / `pending_auth` / `failed`）及逐业务明细。

---

## 6. 后续阶段实施顺序：C1 → D1 → C2 → D2（后置实施）

1. **阶段 C1 · 首页工作台（`SubmissionWorkbench.tsx`）：查看与临时填报 + 当次冲突确认弹窗**：
   * 顶部：业务日期选择器（默认按 `rules.businessDateMode` 选中）、就绪摘要、「刷新取数」与「一键填报」。
   * 存在 `readiness.issues` 时展示清晰 Alert 引导跳转设置页修复；已就绪业务可独立预览和填报。
   * 主列表以 shadcn/ui `Card` + `ItemGroup` 展示各业务待填值、目标位置、原值与状态 Badge，支持单行勾选排除。
   * 遇 `conflict` 项时，先写完所有 `ready_write` 项，再以 `Dialog` 列出原值冲突项逐项「同意覆盖 / 跳过」，也可关闭稍后在填报记录页继续处理。
2. **阶段 D1 · 设置页定时填报与后台调度**：
   * 将 `ExecutionRules` 接入 Sidecar 定时调度与开发态隔离计划任务（`ProductionAssistant-Dev-*`），复用 `prepareRun` + `executeRun`；支持 `missingData === 'wait'` 按 `retryMinutes` 重试至 `retryUntil`，遇冲突且 `conflictPolicy === 'ask'` 自动挂起 `conflict_pending`。
3. **阶段 C2 · 填报记录页（`SubmissionHistory.tsx`）：统一承接手动/定时历史与待授权续处理**：
   * 接入 `groupSubmission.getRuns`，统一展示手动与定时执行的触发方式、业务日期与结果汇总；展开查看逐业务单元格、写入值、人话错误原因，并为所有 `conflict_pending` 项提供「同意覆盖 / 跳过」续处理入口（调用 `groupSubmission.authorizeConflict`）。
4. **阶段 D2 · 飞书远程审批与异常通知**：
   * 作为通知与审批渠道接入，推送冲突审批卡片与缺失数据提醒，回调复用 `authorizeConflict` 的原值指纹复核。

---

## 7. 接口与契约速查

### 7.1 `ExecutionRules` 扩展

```ts
export type ExecutionRules = {
  automatic: boolean
  businessDateMode: 'yesterday' | 'today' // 新增，默认 'yesterday'
  time: string
  weekdays: number[]
  missingData: 'wait' | 'skip'
  retryMinutes: number
  retryUntil: string
  conflictPolicy: 'ask' | 'skip'          // 新增，默认 'ask'
}
```

### 7.2 Bridge 操作清单

| 阶段 | 操作名 | 读写属性 | 说明 |
|---|---|---|---|
| **S1 / S3** | `groupSubmission.getConfiguration` | 只读 | 补充 `rules.businessDateMode`、`rules.conflictPolicy` 与 `readiness` |
| **S1** | `groupSubmission.saveConfiguration` | 写配置 | 保存新增规则字段，保持 `revision` 乐观锁 |
| **S1 / B2** | `groupSubmission.getRuns` | 只读 | 读取 `group-submission-runs.json`，替代设置页旧 `tencentSheet.runs` |
| **S2** | `tencentSheet.positionPreview` | 只读 | 扩展返回每项 `permission`（`writable`/`protected`/`readonly`/`unknown`） |
| **B1** | `groupSubmission.prepareRun` | 只读 | `IDataProvider` 取数 + `locate`/往返校验 + 权限检查 + 原值指纹，签发 `planToken` |
| **B2** | `groupSubmission.executeRun` | 写文档 | 单次消费 `planToken`；闲置有头预览自动关窗切无头；`PRE_INPUT` 指纹比对、原生选格聚焦、`0` 值与 `POST /websocket/save` 云端确认、全批 `RELOAD_VERIFY`、脱帧防重放与写 `group-submission-runs.json` |
| **B2** | `groupSubmission.authorizeConflict` | 写文档 | 执行前（`planToken`）记录冲突覆盖/跳过决定，或执行后（`runId`）对 `conflict_pending` 项安全执行/跳过（含原值指纹复核，禁写公式/阻断项） |

---

## 8. 实施切片与验收路线

| 切片 | 范围 | 核心交付 | 验收标准 |
|---|---|---|---|
| **S0** | 帧生命周期底座 | `frame-guard.cjs`、无枚举 `assertNoLogin`、`grid-snapshot` / `position-recorder` 脱帧自愈、`check-frame-detached.cjs` | **已完成（`codex/s0-frame-guard`，`verify.ps1` 通过）**；合成表格重建 iframe 时录制不中断、只读自愈 |
| **S1** | 设置页 · 执行规则 | `businessDateMode`、`conflictPolicy`、规则持久化、`groupSubmission.getRuns` 空态接线 | **已完成（`codex/group-submission-settings`，`verify.ps1` 通过）**；Vitest + C# 单测通过；设置页零 `tencentSheet.runs` 调用 |
| **S2** | 设置页 · 权限与连接 | `permissions.cjs` 脱帧加固；分块账本+缺块主动加载+`SnapshotIncomplete`；持久化 `position.verification` 单层两行模板（录制保存与「核对位置」直写配置）；连接待验收项闭环 | **已提交（`2e3b0c4`，`verify.ps1` 通过，待真机验收）**；真实文档 Electron Development 验收通过（核对后重启直接保留状态与两行布局、零改选区、零写数据、连接失效同步） |
| **后续专项** | 企微文档域支持 | `doc.weixin.qq.com` 登录、分块网络识别与权限预检独立适配 | 专项立项评估后实施（本切片 S2 仅面向 `docs.qq.com`） |
| **S3** | 设置页 · 封板归档 | `readiness` 只读聚合契约与前后端校验对齐；更新归档 `group-submission-position-engine.md`；设置页正式封板 | **已完成（`codex/group-submission-settings`，`verify.ps1` 全绿）**；xUnit + Vitest + UI 回归全通过；旧热修复 worktree 待确认后清理 |
| **B1** | 内核 · 预检与取数 | `prepareRun` 打通 `IDataProvider` + 定位 + 实时权限（Fail-Closed）+ 语义化公式/原值指纹 + 有头页不强刷 + 内存 `planToken` | **已完成（`codex/group-submission-execution`，`verify.ps1` 通过）**；覆盖 `0` 值/空白/缺数区分、原始数值与 `1e-6` 等价、公式禁写、有头页隔离与 TTL/revision 失效 |
| **B2** | 内核 · 写入与授权 | `write-engine.cjs`、`browser.cjs`（`cloudSaves`）、`GroupSubmissionExecutionService`、`executeRun`、`authorizeConflict`、`GroupSubmissionRunsStore`（`group-submission-runs.json`） | **已封板并合回 `main`**；全量 `verify.ps1` 与真机最小冒烟通过（闲置有头预览自动释放、写 `"0"`、`"0"` → `"12.34"` 整格替换、指纹失配零敲键拦截、49 表含视口外页签只读切页通过，`AI9` 已复原为空白） |
| **C1** | 首页 · 工作台 | 重构 `SubmissionWorkbench.tsx`（查看与临时填报 + 当次冲突确认弹窗） | 前端测试 + Electron Development 演练副本验收通过 |
| **D1** | 调度 · 后台定时 | 设置页定时填报接入 Sidecar 调度（开发态隔离前缀）与缺失数据重试 | 演练副本定时触发、重试超限与冲突挂起验收通过 |
| **C2** | 记录 · 历史与续处理 | 重构 `SubmissionHistory.tsx`（统一承接手动/定时历史与待授权续处理） | 前端测试 + 历史查看与 `authorizeConflict` 续处理验收通过 |
| **D2** | 审批 · 飞书远程推送 | 飞书远程审批卡片与异常推送，回调复用 `authorizeConflict` | 演练副本远程审批写回与告警闭环验收通过 |

---

## 9. 测试版完工后的「直接替换」切流步骤

1. **影子双跑（替换前 3–5 个工作日）**：`1.8.1` 稳定版照常完成正式填报；测试版每天在**演练副本**跑完完整填报，并在**正式文档**上只跑只读 `prepareRun` 核对取数、定位、跨月表名与原值是否 100% 吻合。
2. **备份与停旧调度**：备份现有 `1.8.1` 安装目录与 `Production` 数据目录；**禁用**（暂不删除）`1.8.1` 的旧 Windows 计划任务，杜绝新旧同时写表。
3. **正式发布与首日切流**：发布新版程序；进入「集团填报 → 设置」核对 Teable 连接、绑定正式集团文档链接并完成企业微信扫码，1 分钟重新录完各业务位置并用「核对位置」在列表内核对范围与写权限，再由人工触发首日正式填报并核对云端保存回读结果。
4. **开启新调度与保留回退窗口**：首日人工填报确认无误后开启新版自动填报；旧版 `1.8.1` 备份与禁用任务保留 1–2 周（建议覆盖一次月底跨月换表），确认平稳后再彻底清理。