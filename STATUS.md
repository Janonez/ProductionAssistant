# ProductionAssistant 状态

## 当前状态

- **版本与主线**：正式版为 `1.8.1`（见 [PLAN.md](PLAN.md)）；`main` 最新为 `78e14e3`（PR #102，统一生产消息页面外壳并替换步骤条）。
- **当前分支**：`codex/weld-shadcn`（基于 `78e14e3`，含未提交修改），当前同时完成两件事：
  1. **每日焊接 shadcn 化**：[DailyWeldPage.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/daily-weld/DailyWeldPage.tsx) 迁移至 `PageShell` 与 shadcn/ui 组件，删除旧 `daily-weld.css` / `NumericInput.tsx`，[routeTable.ts](src/ProductionAssistant.App/Assets/Prototype/src/routes/routeTable.ts) 将 `dailyWeld` 设为 `'shell'` 布局，[StdioHost.cs](src/ProductionAssistant.Sidecar/StdioHost.cs) 白名单加入 `"weld.check"`。
  2. **七个路由页面改为静态导入**：[App.tsx](src/ProductionAssistant.App/Assets/Prototype/src/app/App.tsx) 移除路由级 `Suspense` / `PageLoading` 及集团填报预热，仅保留日期弹层动态导入；[DatabaseViewerPage.tsx](src/ProductionAssistant.App/Assets/Prototype/src/features/database-viewer/DatabaseViewerPage.tsx) 将默认 UTC 日期取值移至首次挂载。
- **验证现状**：完整 `pwsh -NoProfile -File .\scripts\verify.ps1`（不带 `-SyncRelease`）已通过并发布至 `deployments\development`：前端 52 文件（481 通过 / 1 既有符号链接跳过）、Desktop 122/122、.NET 409/409、Release 构建（1 既有 `PRI249` 警告）与浏览器 UI 检查均通过；Development Renderer Build ID 为 `4249905d-c5bf-894d-bf4b-610898dc2b41`（112 文件）。待人工在 Electron Development 验收新界面与启动表现。
- **工作区入口**：根目录已补齐 `GEMINI.md`（`@./AGENTS.md`），与 `CLAUDE.md`（`@AGENTS.md`）统一指向 `AGENTS.md`。

## 下次入口

1. **完成 `codex/weld-shadcn` 验收与合并**：
   - 启动 Electron Development（`npm.cmd --prefix src\ProductionAssistant.Desktop start -- --environment Development`），检查 `desktop.log` 是否出现新的 `resource-slow`，并验收每日焊接浅/深色布局、校验交互与 `"weld.check"`。
   - 待用户验收回复「通过」且 PR 的 CI `verify` 为 pass 后，squash 合并回 `main`，回 `main` 拉取并复验，随后按规则备份哈希并清理本地 `codex/weld-shadcn` 分支。
2. **推进后续业务线（二选一按需求排期）**：
   - **前端 shadcn 统一**：按 [frontend-ui-standards.md](docs/frontend-ui-standards.md) 逐步迁移其余路由页（`DatabaseViewerPage`、`PlanPdfPage`、`ProductionMeetingPage`、`ReportCenterPage`、`AutomationPage`）及表单/表格/弹窗。
   - **集团填报真实验收与后续链路**：先在 Development 人工验证真实企业微信扫码与权限检测，再规划新配置下的真实取数、写入与 Windows 计划任务调度。

## 待人工验收与待决策

- **待验收（Electron Development）**：`codex/weld-shadcn` 的每日焊接新界面与静态路由导入后的冷启动/慢资源表现；PR #95/#98/#99/#100 遗留的真人企业微信扫码登录、到期换号、真实腾讯文档权限检测与只读/拒绝反馈。
- **待确认清理（只报告、未操作）**：额外 worktree `D:/zhang/工作/ChatGPT/ProductionAssistant-hotfix-frame-detached`（`codex/hotfix-frame-detached`）、4 条本地 `git stash`、`deployments/` 下多份历史 `production-backup-*` 备份。
- **长期约束**：稳定版更新（`-SyncRelease`）、版本标签与 Release 仍待专项确认；不修改第三方参考目录 `tools/ui-main/`。

## 归档

> 2026-12-01 整理前完整 497 行交接记录已本地备份于 `artifacts/2026-12-01-pre-adopt/STATUS.md`（历史提交见 `git show 78e14e3:STATUS.md`）。

- `2026-11-20` PR #102（`78e14e3`）：统一生产消息页面外壳并替换步骤条；PR #101（`d7c74fd`）：统一业务页面主要操作按钮样式。
- `2026-11-19` PR #100（`538fd8a`）：企业微信扫码登录 Dialog 与连接提示优化；PR #99（`d72f61e`）：腾讯文档连接摘要 Sidecar 持久化。
- `2026-11-18` PR #98（`bfbeaa2`）：集团填报业务配置与执行规则持久化（`group-submission-configuration.json`）；PR #97（`c0d8dbc`）：Electron 首屏加速与简化集团填报设置；PR #96（`3e0a8e1`）：减少页面切换加载骨架。
- `2026-11-17` PR #95（`91ca643`）：接通集团填报文档登录与填写位置权限检查（详见 [tencent-permission-check.md](docs/tencent-permission-check.md)）。
- `2026-11-16` PR #94（`aa3d8de`）：集团填报网页配置 UI 统一（详见 [group-submission-web-ui.md](docs/group-submission-web-ui.md)）；PR #93（`44d3144`）：修复 React 测试超时污染；PR #92（`16e5141`）：Electron Development 启动架构整改（详见 [electron-startup-architecture.md](docs/electron-startup-architecture.md)）。
- `2026-11-13` 及以前：集团填报设置基线、全局 Breadcrumb、T1/T1-A、UI-1a/1b 与 DX-1 均已合并，细节见 git log 与 `docs/`。
