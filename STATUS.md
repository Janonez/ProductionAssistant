# ProductionAssistant 状态

## 当前状态

- **版本与主线**：正式版为 `1.8.1`（见 [PLAN.md](PLAN.md)）；`main` 最新为 `56b5847`（PR #103，统一每日焊接页面为 shadcn 组件并将 7 个路由页面改为静态导入，合并后完整 `verify.ps1` 通过，Development Renderer Build ID `4249905d-c5bf-894d-bf4b-610898dc2b41`）。
- **集团填报现状**：网页配置、企业微信扫码登录、连接摘要持久化、业务配置与执行规则持久化已合入 `main`（PR #94/#95/#98/#99/#100）；位置选格仍为本地预览 Mock（[SubmissionSettings.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/SubmissionSettings.tsx)），概览页取数/写入与新规则调度未接入（[SubmissionWorkbench.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/SubmissionWorkbench.tsx)）。
- **最新真人验收发现（2026-12-02）**：
  - 集团填报文档连接状态长期保留「13 天前确认」的旧「已连接」状态，不会自动刷新；
  - 用户手动打开文档后页面实际已处于未登录状态，但打开文档后界面状态仍未更新，只有手动点击「重新检测」才刷新。
- **工作区入口**：根目录与上级工作区均已补齐 `GEMINI.md`（`@./AGENTS.md`），与 `CLAUDE.md` 统一指向 `AGENTS.md`。

## 下次入口

1. **优先：重审并设计集团填报登录状态检测与刷新逻辑**
   - 先只读核对连接摘要恢复（[tencent-permission-check.md](docs/tencent-permission-check.md)、`TencentConnectionSummaryStore`、`SubmissionConnection`）与「打开文档（`sessionOpen`）」链路，明确为何旧摘要（如 13 天前确认）和手动打开文档后不会触发状态更新。
   - 给出重新设计方案（例如：摘要超期/超过预计到期时间后的轻量后台复核、打开文档时或关闭后的状态回传、明确区分「已过期/待复核」与「实时已连接」等），与用户确认后再实施。
2. **随后按依赖推进集团填报垂直切片**
   - **切片 A**：真实位置选格（替换 `createPositionPreview` Mock，接入 [BusinessPositionField.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/BusinessPositionField.tsx)）。
   - **切片 B**：概览页真实 Teable 取数与目标格只读权限预检（[SubmissionWorkbench.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/SubmissionWorkbench.tsx)）。
   - **切片 C**：手动确认写入与刷新回读确认。
   - **切片 D**：新执行规则的 Windows 计划任务调度与钉钉通知。

## 待人工验收与待决策

- **待决策**：集团填报登录状态自动刷新/超期复核策略与「打开文档」状态同步设计；其余 5 个业务页（`DatabaseViewerPage` 等）的重构方案暂缓待定。
- **待验收（Electron Development）**：企业微信真人扫码确认顺序、到期/换号与只读/拒绝反馈。
- **待确认清理（只报告、未操作）**：额外 worktree `D:/zhang/工作/ChatGPT/ProductionAssistant-hotfix-frame-detached`（`codex/hotfix-frame-detached`）、4 条本地 `git stash`、`deployments/` 下历史 `production-backup-*` 备份。
- **长期约束**：稳定版更新（`-SyncRelease`）、版本标签与 Release 仍待专项确认；不修改第三方参考目录 `tools/ui-main/`。

## 归档

> 2026-12-01 整理前完整 497 行交接记录已备份于 `D:\zhang\工作\ChatGPT\_archive\2026-12-01-pre-adopt\ProductionAssistant\STATUS.md`（与本地 `artifacts/2026-12-01-pre-adopt/STATUS.md`）。

- `2026-12-02` PR #103（`56b5847`）：统一每日焊接页面为 shadcn 组件并将 7 个路由页面改为静态导入，整理 `STATUS.md` 并补齐 `GEMINI.md`。
- `2026-11-20` PR #102（`78e14e3`）：统一生产消息页面外壳并替换步骤条；PR #101（`d7c74fd`）：统一业务页面主要操作按钮样式。
- `2026-11-19` PR #100（`538fd8a`）：企业微信扫码登录 Dialog 与连接提示优化；PR #99（`d72f61e`）：腾讯文档连接摘要 Sidecar 持久化。
- `2026-11-18` PR #98（`bfbeaa2`）：集团填报业务配置与执行规则持久化（`group-submission-configuration.json`）；PR #97（`c0d8dbc`）：Electron 首屏加速与简化集团填报设置；PR #96（`3e0a8e1`）：减少页面切换加载骨架。
- `2026-11-17` PR #95（`91ca643`）：接通集团填报文档登录与填写位置权限检查（详见 [tencent-permission-check.md](docs/tencent-permission-check.md)）。
- `2026-11-16` PR #94（`aa3d8de`）：集团填报网页配置 UI 统一（详见 [group-submission-web-ui.md](docs/group-submission-web-ui.md)）；PR #93（`44d3144`）：修复 React 测试超时污染；PR #92（`16e5141`）：Electron Development 启动架构整改（详见 [electron-startup-architecture.md](docs/electron-startup-architecture.md)）。
- `2026-11-13` 及以前：集团填报设置基线、全局 Breadcrumb、T1/T1-A、UI-1a/1b 与 DX-1 均已合并，细节见 git log 与 `docs/`。
