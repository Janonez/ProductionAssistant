# ProductionAssistant 计划

## 目标

维护面向生产业务的 Windows 桌面工具。项目功能和运行方式以 [README.md](README.md) 为准，开发、合并和发布流程以 [AGENTS.md](AGENTS.md) 为准。

## 方案

- Core 承载纯业务，Infrastructure 处理外部系统，Bridge 提供请求分发和会话管理。
- 当前架构为纯 **Electron Desktop + React + TypeScript + Tailwind CSS v4 + shadcn/ui + 统一 Bridge + .NET 8 WinExe Sidecar**：Electron 通过标准输入输出连接 Sidecar，React 前端通过统一桥接与宿主通信；宿主迁移依据见 [Electron 宿主设计](docs/electron-host-design.md)。
- 历史过渡宿主 WinUI 3 / WebView2 已于 PR #113 彻底剔除，不再维护双宿主策略。
- 全站界面遵循纯 Apple HIG 与 `shadcn/ui` 组件体系（详见 [前端设计与组件复用规范](docs/frontend-ui-standards.md)），并保留统一 query 路由与既有业务逻辑所有权。

## 当前阶段与专项方案

- **Apple HIG 全站统一与纯 Electron 架构**：已全部完成并合入 `main`，详见 [apple-hig-ui-refactor-plan.md](docs/apple-hig-ui-refactor-plan.md)。
- **集团填报全链路（设置、读写内核、工作台、调度与飞书通知）**：已全部完成并合入 `main`，详见 [group-submission-refactor-plan.md](docs/group-submission-refactor-plan.md)。
- **数据层重构**：切片 1–5 已完成并验收，老业务模块（日报、入库填报、生产消息、每日焊接、`ReportCenterPage`、`PlanPdfPage`）按用户需求与优先级逐步推进，详见 [metis-data-layer-phase0-baseline.md](docs/metis-data-layer-phase0-baseline.md)。

当前进度与下次入口只在 [STATUS.md](STATUS.md) 维护。

## 阶段范围

- 已实现能力和当前工作入口记录在 [STATUS.md](STATUS.md)，实现历史查 git log。
- 后续开发按用户下达的单项需求推进，每项需求先确认仓库状态，再按项目流程实施和验证。
- 设计文档中的决定不自动授权后续实现、删除、部署、版本标签或发布。
- 当前迁移保持既有业务逻辑与配置所有权，不更新本机稳定版 1.8.1；新业务另行立项并逐项授权。

## 决策记录

独立待办 **DX-2：Electron 冷启动性能调查**：

- 已观测 app-ready → window-created 约 3392ms 的间隔，尚需独立分析构造、主线程与系统环境等具体瓶颈；没有可靠的变更前后基线，不归因于标题栏改造。
- 按用户最新反馈，首次交互掉帧已不再稳定复现，现有 Performance 记录未显示明显持续的严重长任务；不声称已彻底修复，不添加无证据的预热、等待器或优化。
- DX-2 与业务功能独立，不顺带实施无证据的性能优化。

架构决策集中维护在对应设计文档，不在此复制。待用户决定的当前问题写入 [STATUS.md](STATUS.md)。
