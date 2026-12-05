# ProductionAssistant 状态

## 当前状态

- **版本与主线**：正式版为 `1.8.1`（见 [PLAN.md](PLAN.md)）；`main` 已合入 PR #104–#108 与 PR #109（交接文档同步）。
- **数据层重构进度（当前分支 `codex/data-layer-slice2-provider-foundation`，含切片 2–4 改动，切片 4 待提交/验收）**：
  - **切片 1**（只读审计与 Teable API 实测）已完成，基线见 [metis-data-layer-phase0-baseline.md](docs/metis-data-layer-phase0-baseline.md)。
  - **切片 2**（拆断校验连坐 + `IDataProvider` 底座）已完成：新增 `IDataProvider` / `DataProviderRegistry` / `DataCatalog`、[TeableDataProvider.cs](src/ProductionAssistant.Infrastructure/Services/Data/TeableDataProvider.cs)、[DataConnectionStore.cs](src/ProductionAssistant.Infrastructure/Services/Data/DataConnectionStore.cs)，拆断连接保存连坐校验。
  - **切片 3**（`BusinessDataDefinition` 持久化与参数化查询引擎）已完成：新增 [BusinessDataDefinitionStore.cs](src/ProductionAssistant.Infrastructure/Services/Data/BusinessDataDefinitionStore.cs)（`business-data-definitions.json`）、[BusinessDataDefinitionService.cs](src/ProductionAssistant.Infrastructure/Services/Data/BusinessDataDefinitionService.cs) 与 [DataQueryService.cs](src/ProductionAssistant.Infrastructure/Services/Data/DataQueryService.cs)，打通自然日下推、自动分页兜底与前 20 条样本预览。
  - **切片 4**（连接 L1 校验 + 侧边栏「数据管理 → 数据查询」速查工作台）已完成代码、前后端单测、`dist` 重建及真实 Teable 只读 Sidecar 验收（Electron 窗口人工视觉待验收）：按用户反馈将“数据表查数”从设置移出，设置弹窗保持 4 个精简分类（仅在“连接”新增 L1“测试连接”按钮）；侧边栏“数据管理 → 数据查询”（[DatabaseViewerPage.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/database-viewer/DatabaseViewerPage.tsx)、[RecordLookupCard.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/database-viewer/RecordLookupCard.tsx)，`shell` 布局）基于 [TeableClient.cs](src/ProductionAssistant.Infrastructure/Services/TeableClient.cs) / [TeableDataProvider.cs](src/ProductionAssistant.Infrastructure/Services/Data/TeableDataProvider.cs)、[DataTableVisibilityStore.cs](src/ProductionAssistant.Infrastructure/Services/Data/DataTableVisibilityStore.cs)、[OperationDispatcher.Data.cs](src/ProductionAssistant.Bridge/OperationDispatcher.Data.cs) 与 [StdioHost.cs](src/ProductionAssistant.Sidecar/StdioHost.cs) 6 个 `data.*` 操作（含 `data.quickLookup`），提供「按关键词查（支持跨全部表或单表）」与「按日期查（今天/昨天 + 官方 shadcn `Popover + Calendar` 控件，自动只扫含日期列的表）」，结果以信息卡片展示，支持单击字段直接复制字段值与`复制整条`换行键值对复制。
- **集团填报现状**：网页配置、企业微信扫码登录、连接摘要持久化、登录状态统一判定、业务配置与执行规则持久化及位置录制（切片 A1–A4）已合入 `main` 并通过 Electron Development 真机验收；概览页取数/写入/新规则调度（B–D）尚未接入（[SubmissionWorkbench.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/SubmissionWorkbench.tsx)）。
- **工作区入口**：根目录与上级工作区均已补齐 `GEMINI.md`（`@./AGENTS.md`），与 `CLAUDE.md` 统一指向 `AGENTS.md`。

## 下次入口

1. **数据层重构 · 切片 5（集团填报真实接入与全链路回归收尾，优先）**
   - 直接从全局可见数据表目录中选 **表 + 字段**（不经过“业务指标定义”中间层），改造 `SubmissionSettingsAdapter.listDataSources()` 移除 Mock、接入缺失/改名容错，并在 Teable 测试副本表完成改名/删列抗压验证及全量 `verify.ps1`。
2. **按依赖推进集团填报后续垂直切片**（方案见 [group-submission-position-engine.md](docs/group-submission-position-engine.md)）
   - **切片 B–D**：概览页真实取数与预检、手动确认写入与冲突暂停、计划任务调度与通知。

## 待人工验收与待决策

- **待决策**：其余老业务页（如 `ReportCenterPage`、`PlanPdfPage` 等）的重构方案暂缓待定；`DatabaseViewerPage` 已迁移至 shadcn `shell` 布局的「数据查询」。
- **待验收（Electron Development）**：切片 4 设置“连接 L1 测试连接”、侧边栏“数据管理 → 数据查询”（按关键词跨表/单表检索、按日期“今天/昨天”及 shadcn `Popover + Calendar` 检索、单击复制单字段值与`复制整条`换行键值对复制、深/浅色样式）；打开文档与任务核验时的登录失效同步（先账号后权限、不新增主动/定时检测）；企业微信真人扫码确认顺序、到期/换号与只读/拒绝反馈。
- **待确认清理（只报告、未操作）**：额外 worktree `D:/zhang/工作/ChatGPT/ProductionAssistant-hotfix-frame-detached`（`codex/hotfix-frame-detached`）、4 条本地 `git stash`、`deployments/` 下历史 `production-backup-*` 备份。
- **长期约束**：稳定版更新（`-SyncRelease`）、版本标签与 Release 仍待专项确认；不修改第三方参考目录 `tools/ui-main/`。

## 归档

> 2026-12-01 整理前完整 497 行交接记录已备份于 `D:\zhang\工作\ChatGPT\_archive\2026-12-01-pre-adopt\ProductionAssistant\STATUS.md`（与本地 `artifacts/2026-12-01-pre-adopt/STATUS.md`）。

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
