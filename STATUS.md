# ProductionAssistant 状态

## 当前状态

- **版本与主线**：正式版为 `1.8.1`（见 [PLAN.md](PLAN.md)）；`main` 已合入 PR #104–#109 及数据层重构切片 1–5。
- **数据层重构已完成**（切片 1–5，详情见 [metis-data-layer-phase0-baseline.md](docs/metis-data-layer-phase0-baseline.md)）：`IDataProvider` / `TeableDataProvider` 底座、L1 连接测试解耦、`BusinessDataDefinition` 与参数化查询引擎、侧边栏「数据管理 → 数据查询」（含 `data.openConnection` 外部打开 Teable）及集团填报真实目录接入已全部完成并经 Electron Development 真机验收。
- **集团填报现状**：网页配置、企业微信扫码登录、连接摘要持久化、登录状态统一判定、业务配置（纯选表选字段级联、数据查询风格来源摘要与今天/昨天测试取数、列表定位徽章与批量管理录制/`deleteBusinessIds` 原子删除）、执行规则持久化、位置录制（切片 A1–A4 与数据层切片 5）、重构方案落盘（[group-submission-refactor-plan.md](docs/group-submission-refactor-plan.md)）及切片 **S0–S1**（统一 [frame-guard.cjs](src/ProductionAssistant.App/Assets/TencentSheet/frame-guard.cjs) iframe 生命周期护栏、补齐 `businessDateMode` / `conflictPolicy` 与 `groupSubmission.getRuns` 并切断设置页旧 `tencentSheet.runs` 依赖）均已完成；设置页收尾（S2–S3）与概览页取数/写入/新规则调度（B–D）待推进（[SubmissionWorkbench.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/SubmissionWorkbench.tsx)）。
- **工作区入口**：根目录与上级工作区均已补齐 `GEMINI.md`（`@./AGENTS.md`），与 `CLAUDE.md` 统一指向 `AGENTS.md`。

## 下次入口

1. **按 [group-submission-refactor-plan.md](docs/group-submission-refactor-plan.md) 推进集团填报后续切片：S2（位置预览写权限预检与连接收口）→ S3（设置页封板）→ B–D**
   - 下一步进入 **S2**：`positionPreview` 集成 `permissions.cjs` 标出单元格写权限（零改选区、绝不强刷有头页），并顺带闭环连接待验收项；完成 S2–S3 设置页封板后再推进 B–D。
2. **其余老业务模块迁移至新数据层**
   - 按需推进仍依赖旧映射的老模块（日报、入库填报、生产消息、每日焊接、`ReportCenterPage`、`PlanPdfPage`）。

## 待人工验收与待决策

- **待决策**：其余仍依赖旧映射的老业务模块（日报、入库填报、生产消息、每日焊接、`ReportCenterPage`、`PlanPdfPage`）后续迁移节奏待定；`DatabaseViewerPage` 与集团填报业务配置均已完成迁移并验收。
- **待验收（Electron Development）**：打开文档与任务核验时的登录失效同步；企业微信真人扫码确认顺序、到期/换号与只读/拒绝反馈。
- **待确认清理（只报告、未操作）**：额外 worktree `D:/zhang/工作/ChatGPT/ProductionAssistant-hotfix-frame-detached`（`codex/hotfix-frame-detached`）、4 条本地 `git stash`、`deployments/` 下历史 `production-backup-*` 备份。
- **长期约束**：稳定版更新（`-SyncRelease`）、版本标签与 Release 仍待专项确认；不修改第三方参考目录 `tools/ui-main/`。

## 归档

> 2026-12-01 整理前完整 497 行交接记录已备份于 `D:\zhang\工作\ChatGPT\_archive\2026-12-01-pre-adopt\ProductionAssistant\STATUS.md`（与本地 `artifacts/2026-12-01-pre-adopt/STATUS.md`）。

- `2026-12-05` 集团填报重构切片 S1（`codex/group-submission-settings`，`verify.ps1` 验证通过）：在 [GroupSubmissionConfigurationStore.cs](src/ProductionAssistant.Infrastructure/Services/GroupSubmissionConfigurationStore.cs) 为 `GroupSubmissionRules` 补齐 `BusinessDateMode`（`yesterday`/`today`，默认 `yesterday`）与 `ConflictPolicy`（`ask`/`skip`，默认 `ask`，旧 JSON 缺省自动回填）并新增只读 `GroupSubmissionRunsStore`；在 [PrototypeBridgeProtocol.cs](src/ProductionAssistant.Core/Models/PrototypeBridgeProtocol.cs)、[StdioHost.cs](src/ProductionAssistant.Sidecar/StdioHost.cs) 与 [OperationDispatcher.TencentSheet.cs](src/ProductionAssistant.Bridge/OperationDispatcher.TencentSheet.cs) 注册并实现 `groupSubmission.getRuns`；更新 [business-configuration.types.ts](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/business-configuration.types.ts) 与 [SubmissionExecutionRules.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/SubmissionExecutionRules.tsx)（新增「填报数据日期」及缺失文案联动、「目标格已有不同内容时」先问再写/跳过策略、收口占位与自动调度生效提示，头部「上次执行」改调 `groupSubmission.getRuns` 切断旧 `tencentSheet.runs`），补齐 xUnit 与 Vitest 单测并全量通过 `scripts/verify.ps1`。

- `2026-12-05` 集团填报重构切片 S0（`codex/s0-frame-guard`，`verify.ps1` 全绿通过）：新增统一只读帧生命周期护栏 [frame-guard.cjs](src/ProductionAssistant.App/Assets/TencentSheet/frame-guard.cjs)（`isTransientFrameError`/`isFrameDetached`、`AsyncLocalStorage` 3 次共享重试 `retryFrameRead`、`resolveDocumentFrames`）；升级 [site-adapter.cjs](src/ProductionAssistant.App/Assets/TencentSheet/site-adapter.cjs) 保留 PR #104 登录判据并改用无枚举 `locator` + `ownerDocument.location.href` 递归扫描；加固 [grid-snapshot.cjs](src/ProductionAssistant.App/Assets/TencentSheet/grid-snapshot.cjs) 与 [position-recorder.cjs](src/ProductionAssistant.App/Assets/TencentSheet/position-recorder.cjs)（`checkAlive`/`checkGeneration` 校验、脱帧重寻与 `tick()` 连续 `<= 3` 次自愈补注）；升级 [check-frame-detached.cjs](tests/tencent-sheet/check-frame-detached.cjs) 覆盖 4 组隔离验证，`check-frame-detached.cjs --browser`、`check-position-recorder.cjs`、`check-position-engine.cjs` 及全量 `scripts/verify.ps1`（TencentSheet 7 项、Vitest 476/476 启用用例、Desktop 122/122、xUnit 436/436、Development 发布）全部通过。

- `2026-12-05` 数据层重构切片 1–5（`codex/data-layer-slice2-provider-foundation`，Electron Development 验收通过）：落地 `IDataProvider` / `TeableDataProvider` 底座与连接测试解耦、`BusinessDataDefinition` 与参数化查询引擎、侧边栏「数据管理 → 数据查询」（含 `data.openConnection` 外部打开 Teable），并将集团填报业务配置接入真实目录（纯选表选字段级联、数据查询风格来源摘要与今天/昨天测试取数、列表定位徽章、批量管理录制与 `deleteBusinessIds` 原子批量删除）；详录见 [metis-data-layer-phase0-baseline.md](docs/metis-data-layer-phase0-baseline.md)。

- `2026-12-04` PR #108（`61336b3`）切片 A4（前端位置录制接入、范围核对与真机验收完成）：新增真实适配器 [position-adapter.ts](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/position-adapter.ts) 替换 `createPositionPreview` Mock；升级 [position-recorder.cjs](src/ProductionAssistant.App/Assets/TencentSheet/position-recorder.cjs) 按月推断全量填报范围并渲染两层高亮及右上角范围核对卡片（起止格、相邻/间隔、匹配天数与缺漏日期），并修复点击/拖拽滚动条或画布边缘时误捕获默认选中单元格的问题；重构 [BusinessConfiguration.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/BusinessConfiguration.tsx)、[BusinessConfigDialog.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/BusinessConfigDialog.tsx) 与 [BusinessPositionField.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/BusinessPositionField.tsx) 为极简无底层术语列表、批量勾选添加、同色圆点 + 填报天数证明确认弹窗及单步编辑；更新 [GroupSubmissionConfigurationStore.cs](src/ProductionAssistant.Infrastructure/Services/GroupSubmissionConfigurationStore.cs) 支持新契约、批量更新与旧示例位置标 `invalid`。Electron Development 真机验收通过。
- `2026-12-03` 切片 A3（文档页面录制会话与只读预览高亮）：新增 [position-recorder.cjs](src/ProductionAssistant.App/Assets/TencentSheet/position-recorder.cjs)（只读选区监听、顶部提示条步骤回显、1 秒覆盖与自动前进、`fixed` 两点兜底、多级文档内高亮与摘要芯片、下月/最近日预览选期），经 `runner.cjs`、C# Bridge 与 Sidecar 接入 `tencentSheet.positionRecordStart/Status/Action/Cancel` 与 `positionPreview` 5 个只读操作，新增 [check-position-recorder.cjs](tests/tencent-sheet/check-position-recorder.cjs)（含合成表格真实 Headless Edge DOM 交互测试）及 Sidecar 协议校验测试并接入 `scripts/verify.ps1`。
- `2026-12-03` 切片 A2（纯函数表格定位引擎）：新增 [position-engine.cjs](src/ProductionAssistant.App/Assets/TencentSheet/position-engine.cjs) 与 [check-position-engine.cjs](tests/tencent-sheet/check-position-engine.cjs)（含 434 格往返性质测试及全量错误码/结构突变场景），接入 `scripts/verify.ps1`，并在本机脱敏真实快照 1,271 个数据格完成全量往返验证。
- `2026-12-03` 集团填报填写位置录制方案定稿与切片 A1 可行性验证：落盘通用表格定位引擎方案（[group-submission-position-engine.md](docs/group-submission-position-engine.md)），实现页面层只读表格快照读取（[grid-snapshot.cjs](src/ProductionAssistant.App/Assets/TencentSheet/grid-snapshot.cjs)）及单测，并在真实共享表格完成 Headless 只读快照导出核验（65×67 网格、74 处合并区域、耗时约 38ms，选区零变更、零保存请求）。
- `2026-12-02` PR #104（`0e76822`）：集团填报登录状态统一判定与事件上报，复用 `authentication.cjs` 服务端响应（事件驱动等待，无固定延迟），先账号后权限（认证未知时不采信只读/无权限），`TencentConnectionSummaryStore` 统一事件入口支持受控 `source`/`reasonCode`，收紧腾讯登录弹窗具体元素匹配，不新增主动/定时检测。
- `2026-12-02` PR #103（`56b5847`）：统一每日焊接页面为 shadcn 组件并将 7 个路由页面改为静态导入，整理 `STATUS.md` 并补齐 `GEMINI.md`。
- `2026-11-20` PR #102（`78e14e3`）：统一生产消息页面外壳并替换步骤条；PR #101（`d7c74fd`）：统一业务页面主要操作按钮样式。
- `2026-11-19` PR #100（`538fd8a`）：企业微信扫码登录 Dialog 与连接提示优化；PR #99（`d72f61e`）：腾讯文档连接摘要 Sidecar 持久化。
- `2026-11-18` PR #98（`bfbeaa2`）：集团填报业务配置与执行规则持久化（`group-submission-configuration.json`）；PR #97（`c0d8dbc`）：Electron 首屏加速与简化集团填报设置；PR #96（`3e0a8e1`）：减少页面切换加载骨架。
- `2026-11-17` PR #95（`91ca643`）：接通集团填报文档登录与填写位置权限检查（详见 [tencent-permission-check.md](docs/tencent-permission-check.md)）。
- `2026-11-16` PR #94（`aa3d8de`）：集团填报网页配置 UI 统一（详见 [group-submission-web-ui.md](docs/group-submission-web-ui.md)）；PR #93（`44d3144`）：修复 React 测试超时污染；PR #92（`16e5141`）：Electron Development 启动架构整改（详见 [electron-startup-architecture.md](docs/electron-startup-architecture.md)）。
- `2026-11-13` 及以前：集团填报设置基线、全局 Breadcrumb、T1/T1-A、UI-1a/1b 与 DX-1 均已合并，细节见 git log 与 `docs/`。
