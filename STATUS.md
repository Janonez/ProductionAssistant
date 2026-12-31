# Metis 状态

## 当前状态

- **版本与主线**：正式版为 `1.8.1`（见 [PLAN.md](PLAN.md)）；`main` 已合入纯 Apple HIG + shadcn/ui 全站统一与 WinUI 3 / WebView2 剔除（PR #113）、44px Split View 融合顶栏（PR #115）、独立设置一级页 P1.4 / P1.4.1（PR #116、#120）、集团填报完整链路（S0–S3、B1–B2、C1.1a–C1.3、D1 定时调度/重试引擎、D2 飞书企业自建应用替换钉钉与长连接安全回调，PR #112–#128）、无前台托盘后台常驻与无头通知排空、集团填报与设置页 Apple 原生收口、全局焦点体系、Toast/Skeleton 与 [前端设计与组件复用规范](docs/frontend-ui-standards.md) 视觉与交互规范沉淀（PR #138）、生产消息重构全链路切片 **PM0–PM6**（白名单维持 `M = 96`）、集团填报写入稳定性专项全链路切片 **D3.1–D3.3**（白名单维持 `M = 96`）、**全仓数据库去品牌化 + 更名 Metis 专项（阶段 1 + 阶段 2）**（白名单维持 `M = 96`），以及当前分支的**生产消息无序 Span 解析引擎与词库记忆闭环（Slice 1–4，白名单扩充至 `M = 98`）**。
- **数据层重构**：切片 1–5 已完成并验收（详见 [metis-data-layer-phase0-baseline.md](docs/metis-data-layer-phase0-baseline.md)）。
- **工作区入口**：根目录与上级工作区均已补齐 `GEMINI.md`（`@./AGENTS.md`），与 `CLAUDE.md` 统一指向 `AGENTS.md`。

## 下次入口

1. **老业务模块数据层迁移与生产消息方案调整（按需）**：集团填报写入稳定性专项（D3.1–D3.3）、生产消息重构切片（PM0–PM6）、生产消息 Span 解析引擎 + 词库记忆闭环（PR #162）与冷启动水合屏障修复均已完成；后续按需调整 [production-message-redesign.md](docs/production-message-redesign.md)，并视优先级推进仍依赖旧映射的老模块（日报、入库填报、每日焊接、`ReportCenterPage`、`PlanPdfPage`）。
2. **正式版升级与对外发布（待专项确认）**：决定升级稳定版 `1.8.1` 时，按 [AGENTS.md](AGENTS.md) 流程更新版本号与 `CHANGELOG.md`，经确认后打标签、执行 `-SyncRelease` 并发布 Release。

## 待人工验收与待决策

- **待决策**：老业务模块数据层迁移节奏，以及稳定版更新与 Release 时机。
- **本机保留备份**：`deployments/` 下保留最近 1 份 `production-backup-before-f8e126d-20261113-163201` 与对应用户数据压缩包（其余历史备份、`.vite/`、`artifacts/`、`spikes/` 与旧 `git stash` 已清理）。
- **长期约束**：稳定版更新（`-SyncRelease`）、版本标签与 Release 须经专项确认；不修改第三方参考目录 `tools/ui-main/`。

## 归档

> 2026-12-01 整理前完整 497 行交接记录已备份于 `D:\zhang\工作\ChatGPT\_archive\2026-12-01-pre-adopt\ProductionAssistant\STATUS.md`（与本地 `artifacts/2026-12-01-pre-adopt/STATUS.md`）。

- `2026-12-31`：升级全站字体栈为 `Inter Variable` + `MiSans VF`（移除 `Microsoft YaHei UI` 与 `PaZhComp` 回退，优先本机 `PingFang SC` 并内置 `misans`），并将生产消息录入区（原始消息正文、核对表单元格及项目选择器）字号从 `12px` 调整为 `13px`（行高 `40px`）。

- `2026-12-31`：修复生产消息带草稿冷启动瞬间误报「未识别」的根因缺陷：`validation.ts` 支持 `projectsPending` 延迟项目存在性校验并透传至 `StagingReviewTablePane.tsx` / `RawMessageEditorPane.tsx`；`ProductionMessagePage.tsx` 建立 `(projects, lexicon)` 水合屏障与 `tableProjectsLoading` 状态，消除项目列表与词库异步就绪竞态期间的破坏性重解析及草稿覆写；补充 `staging-sync.test.ts` 与 `ProductionMessageEntryWorkbench.test.tsx` 竞态集成单测。

- `2026-12-31`：完成**生产消息 Span 无序解析引擎 + 词库记忆闭环（Slice 1–4）**：
  - **Slice 1（纯函数内核）**：新增 `normalization.ts`（NFKC + UTF-16 偏移映射）与 `lexicon-types.ts`，`parser.ts` 升级为基于 `claimed[]` 的 5 阶段无序 Span 消费流水线（含防日期/设备规格误切护栏、kg 换算、纯日期标题行向下继承），`entity-resolution.ts` 升级为精确 → 有效 `recXXXX` 别名 → 模糊打分 4 步瀑布流。
  - **Slice 2（持久化与 Bridge）**：复用 `AtomicJsonStore<T>` 落盘至 `RuntimeEnvironment.DataDirectory` 下 `production-message-lexicon.json`（正式版/测试版目录隔离），新增 `production.lexicon.get` 与 `production.lexicon.save`（`AllowedOperations` 从 `96` 扩充至 `98`），前端 `api.ts` 封装读写接口。
  - **Slice 3–4（HITL 记忆闭环与词库治理 UI）**：`staging-sync.ts` 接入词库与 `inheritedDate` 并支持未锁定兄弟行实时联动/回退；`ProjectComboboxCell.tsx` 增加「记住简称映射」开关与 `记忆` 微标；`StagingReviewTablePane.tsx` 右键支持设为忽略词；`ProductionMessagePage.tsx` 实现串行保存、防空词库覆盖磁盘保护与入库成功回写 `hitCount / lastHitAt`；`ProductionMessageLexiconSection.tsx` 挂入配置弹窗提供别名/忽略词搜索、增删改、失效主数据提示与工作台热生效。
  - **门禁与冒烟**：全仓库门禁 `scripts/verify.ps1` 通过（退出码 `0`，耗时 `4m24s`）：前端 Vitest `70 files / 564 passed | 1 skipped`（既有 `scripts/check-font-weights.test.mjs` Windows symlink `EPERM` 跳过）、前端构建与 UI 几何检查通过、Desktop `138/138`、后端 Release xUnit `552/552`、Development 打包与资源校验（`missing: 0, changed: 0`）通过，Development 包真机冒烟测试已确认通过；待确认推 PR（建议 squash 合并至 `main`）。

- `2026-12-31`：为测试版（Development）补齐 `deployments\development\Metis（测试版）.lnk` 启动快捷方式与开始菜单 `Metis（测试版）.lnk`：在 Electron 主进程 `lib/environment.js` 与 `main.js` 新增 `--deployment <dir>` / `PRODUCTIONASSISTANT_DEPLOYMENT` 参数解析以直接定位发布目录内的 Sidecar 与前端不可变资源；新增 `scripts/create-launcher.ps1` 并接入 `scripts/verify.ps1` 与 `scripts/check-electron-published-resources.cjs`；同步更新 `README.md` 与 `Desktop` 单测（138 项）。

- `2026-12-31`：完成「全仓数据库去品牌化 + 更名 Metis」专项阶段 2b（遗留 `Notion*` 内部命名收口为通用 `Database*`，专项阶段 1 + 阶段 2 全部收口）：Core `NotionFillModels.cs` 重命名为 `DatabaseFillModels.cs`（`DatabaseFillJob` / `DatabaseFillJobCatalog` / `DatabaseFillRunRecord` / `DatabaseFillPreview` / `DatabaseFillExitCode`）；Infrastructure 收口 `DatabaseSettings` / `DatabaseTargetSettings`、`IDatabaseImportService` / `DatabaseImportService`、`DatabaseImportSchemaResult` 及系列 `Database*` 导入 DTO、`TencentDatabaseBinding` / `TencentSheetDatabaseService`、`MaterialInboundDatabaseFillService`、`DatabaseFillSettingsStore` / `DatabaseFillTaskHandler` / `DatabaseFillTaskScheduler`；Bridge `AppServices` 收口 `DatabaseImport` / `TencentDatabase` / `DatabaseFillTasks`；Web `types.ts` 收口 `DatabaseFill*` 类型；保持全部持久化 JSON 文件名、字段反序列化 100% 兼容与 Bridge 白名单 `M = 96` 不变，补充旧配置 JSON 反序列化兼容性单测，xUnit（547 项）、Desktop（136 项）、Vitest（68 文件 541 项）与 `verify.ps1 -SkipRestore` 全绿通过。

- `2026-12-31`：修复切换页面白屏闪烁与集团填报「配置」页点击延迟（零全局骨架）：将 `App.tsx` 8 个非首屏路由从 `React.lazy` + `<Suspense>` 恢复为直接静态导入消除切页白屏（保留托盘复用、未配置飞书零加载 SDK、`GetTableListCatalogAsync` 60s 缓存与 `ScheduledTaskExecutable` 幂等指纹）；缩短 `LocalDataBootstrap` 预拉延迟至 300ms 并预热 `groupSubmission.getConfiguration` / `groupSubmission.getRuns`，`useSubmissionConfiguration` 接入 `LocalData` 缓存，`GroupSubmissionPage` 在数据就绪后静默预挂载 `SubmissionSettings`；xUnit（546 项）、Desktop（136 项）、Vitest（68 文件 541 项）与 `verify.ps1 -SkipRestore` 全绿通过。

- `2026-12-31`：完成「全仓数据库去品牌化 + 更名 Metis」专项阶段 2a（业务层与驱动层按 `IDataProvider` 解耦）：在 Core 扩展 `IDataProvider.GetTableListCatalogAsync` 默认方法并新增 `DataErrorSanitizer`；在 `DataConnectionStore` / `AppServices` 收口通用连接与默认提供程序入口（保留旧静态成员兼容转发）；解除 `OperationDispatcher.*`、`GroupSubmissionPreflightService`、`ProductionCuttingWriteService`（`IProductionCuttingDataGateway`）、`ProductionCuttingRecordsService`、`IntranetSyncService` 对 `TeableDataProvider` 具体类型及静态脱敏的直接耦合；前端内部局部符号收口为 `database*`（保留深链与 Bridge 协议兼容）；新增并同步单测，xUnit（546 项）、Desktop（136 项）、Vitest（68 文件 541 项）与 `verify.ps1 -SkipRestore` 全绿通过，白名单维持 `M = 96`。

- `2026-12-31`：完成「全仓数据库去品牌化 + 更名 Metis」专项阶段 1b（纯文档）：同步更新 `README.md`、`PRODUCT.md`、`DESIGN.md`、`PLAN.md`、`SECURITY.md`、`STATUS.md` 与 `docs/frontend-ui-standards.md` 的对外产品名 `Metis` 与通用数据库表述（保留实际工程目录与 `%LOCALAPPDATA%\ProductionAssistant` 路径说明）。

- `2026-12-30`：完成「全仓数据库去品牌化 + 更名 Metis」专项阶段 1a：对外应用名统一为纯 `Metis`（窗口标题、托盘提示、关于页与诊断信息、飞书通知默认标题、计划任务调度器提示）；前后端用户可见文案、toast、占位符与报错提示去掉 `Teable`/`Notion` 等数据库品牌并统一称为「数据库」（底层驱动标识与技术详情保留 `Teable`）；同步更新 Desktop（136 项）、Vitest（68 文件 541 项）与 xUnit（544 项）测试及 `src/ProductionAssistant.Web/dist`，白名单维持 `M = 96` 零增删，`verify.ps1` 全绿通过。

- `2026-12-30`：完成冷/热启动性能专项优化：新增 `TeableDataProvider.GetTableListCatalogAsync` 轻量目录接口与 `OperationDispatcher` 60 秒 TTL 并发去重缓存（写/刷新失效），`production.getBindings` 默认本地快速读、`production.checkSchema` 复用轻量目录与单个 `TeableClient`；Electron 主进程改为关闭窗口隐藏到托盘复用、未配置飞书时零加载 28.87 MB SDK 且已配置时延迟至 `sidecar-ready` 后 1.5s 初始化、并调整为先建窗口再启 Sidecar（配早到请求队列）；`ScheduledTaskExecutable` 落地幂等指纹跳过重复 `schtasks.exe` 迁移；前端 `App.tsx` 将 8 个非首屏路由改为 `React.lazy` 拆包（入口 JS 由 1,200.9 KB 降至 750.8 KB，-37.5%）并由 `LocalDataBootstrap` 延后非首屏预拉；白名单维持 `M = 96` 零增删，xUnit（544 项）、Desktop（136 项）、Vitest（68 文件）与 `verify.ps1 -SkipRestore` 全绿通过。

- `2026-12-30`：完成集团填报写入稳定性专项终态切片 **D3.3**（专项 D3.1–D3.3 全部完成）：新增跨进程持久化 `GroupSubmissionNotificationStateStore`（30 天自动裁剪）按 `{documentId}|{targetDate}` 指纹去重并支持活跃告警收敛后补发「集团填报已恢复完成」；`GroupSubmissionNotificationDispatcher` 接入 `FailureAttribution` 纯中文三类归因、区分取数/写入失败标题并收敛 `RetryCardHint` 为「软件未打开时，点击重试无响应」；新增 `GroupSubmissionRetryEngine.RunSafeRetryAsync` 经 `groupSubmission.executeRun` `feishu_safe_retry` 模式挂载（仅只读对账转正 + 补填安全空格，绝不重放 `uncertain` 或触发 `authorizeConflict`）；补齐无头与托盘 `StdioHost` 退出通知排空及 `main.js` 串行 `WSClient` 断连；前端落地 `VerifyAndBackfillDialog` 按项核实补填弹窗、同日跨 `manual+scheduled` 折叠、语义 Token 与右侧 `top-11` 详情 Sheet 归因及折叠「技术详情」区；白名单维持 `M = 96` 零增删，xUnit（543 项）、Desktop（135 项）、Vitest（68 文件 538 项）、`check-ui.cjs` 6 项壳层几何断言与 `verify.ps1 -SkipRestore` 全绿通过。

- `2026-12-30`：完成集团填报写入稳定性专项切片 **D3.2**：新增共享单元格等值比较器 `GroupSubmissionCellValueComparer`（统一 `\u00A0`、零宽字符、千分位、会计 `"-"` 与 `1e-6` 容差并由预检服务复用）；扩展 `GroupSubmissionRunModels` 与 `GroupSubmissionExecutionService` 透传 `rawErrorCode` / `rawErrorMessage` / `recoveredByReadback`（均 `WhenWritingNull` 兼容旧版 JSON）；新增纯 C# 4 态只读对账器 `GroupSubmissionReconciler`（`ConfirmedWritten` 收敛为 `already_same`，其余 3 态严格保持 `uncertain` 零自动重放）；新增同日读时派生器 `GroupSubmissionSameDayStateDeriver`（跨 `manual` + `scheduled` 折叠已收敛保护、防空转并生成纯中文零黑话三类归因 `FailureAttribution`）；更新 `GroupSubmissionRetryEngine` 与 `GroupSubmissionRunsStore` 显式放行 `LocalCommitMismatch` / `AbortedAfterUncertainWrite`、对 `uncertain` 项仅走只读对账并保持 `manual` / `scheduled` 记账分离；白名单维持 `M = 96`，540 项 xUnit 单测与 `verify.ps1 -SkipRestore` 全绿通过。

- `2026-12-30`：完成集团填报写入稳定性专项切片 **D3.1**：在 `frame-guard.cjs` 补入 `TargetClosed` 非瞬态拦截并新增 `safeIsSubframeVisible(frame)`，同步加固 `login.cjs` / `site-adapter.cjs` / `runner.cjs` 分离帧容错与 `frameElement` `dispose()` 释放；加固 `browser.cjs` `isSaveRequest` 异常容错并暴露在途导航状态；在 `write-engine.cjs` 落地 `EVALUATE_TIMEOUT_MS=5000`、`waitForDocumentSettled`（`5000ms`/`300ms`）、`LOCAL_COMMIT_TIMEOUT_MS=6000`（首写冷启动 `>=8000ms`、瞬时 `FrameDetached` 退避 `150ms`）、`cloudSyncTimeoutMs=15000` 失败快退、方案 B 原位只读自愈核验（零键盘重放、不新增 `page.reload()`、保留既有批末 `STAGE.RELOAD_VERIFY`）、`valuesMatch` 会计 `"-"` 与 `\u00a0`/零宽字符匹配、`rawErrorCode`/`rawErrorMessage`/`recoveredByReadback` 透传与 5MB 轮转逐项 JSONL 黑匣子日志（白名单维持 `M = 96`，离线单测与 `verify.ps1 -SkipRestore` 全绿通过）。

- `2026-12-25`：完成生产消息性能专项切片 **PM6**：在 `finereport-runner.cjs` 新增 `--write-worker` 行级 NDJSON 长驻热 Worker 与 5 分钟空闲自动回收、认证文件 `LastWriteTimeUtc` 变更重建、`SessionExpired` 立即销毁与整批短路、提交前断管单次冷重启重试 / 提交后严禁重放及 Sidecar 退出排空强杀兜底；启用按环境隔离的 `runtime/browser-cache/finereport-write` 持久化上下文（`addCookies` + 重登 `storageState` 写回）与保守静态资源 `page.route` 拦截；将 `K1`/`A4`/5 格读值、写入与回读合并为单次 `frame.evaluate` IPC 并清理冗余 `waitForTimeout`；新增直达填报 URL 自动缓存与 3 级菜单降级及 `timingsMs` 遥测；白名单严格维持 `M = 96` 零增删，离线门禁与内网未来日期（`2026-12-30` / `2026-12-31`）冷/热写入、零差量对账及批量耗时冒烟均验证通过。

- `2026-12-25`：完成生产消息重构终态切片 **PM5**：落地输入模态感知焦点（`data-input-modality`）与左栏 Borderless Text Canvas 消除鼠标聚焦蓝框，完善亮/暗双模与 `< 920px` 适配；将 `autoSyncFineReport` 默认开启并引入 `configVersion: 2` 一次性迁移，清理遗留 `sync-production-message-demo.mjs` 与死代码；落地 5 项可靠性加固（初始状态统一落 `未同步`、1.5s 内网 TCP 前置探活快速短路、Teable `PatchSyncStateAsync` 3 次退避重试、进程树强杀看门狗与模板 `K1` 锚点/只读检测及非位置选择器、Electron 与 Sidecar 关窗在途任务排空保护）及 4.2 认证防锁号单次熔断与 detached frame 自愈，白名单维持 `M = 96` 零增删并通过全链路回归与真机验收。

- `2026-12-25`：完成生产消息重构切片 **PM4.5**：修复 `finereport-runner.cjs` `write` 模式 JSON 数组回执解包（`unwrapFineReportReceipt` / `parseFineReportInfo`）与日期查询竞态（`waitForInitialReportLoad` / 点击后新建请求追踪）、移除全局 `_g().isDirty()` 依赖改为逐格属性级脏检查并过滤可见加载遮罩噪音、加固 iframe 生命周期（`ensureActiveWriteFrame` / `waitForReportTableReady` / `readCellValueSafe` / `isSessionExpiredSignal`）并收口诊断日志、新增 `tests/report-center/check-finereport-runner.cjs` 离线真机样本单测并接入 `scripts/verify.ps1`；同步修复 `ProductionCuttingWriteService` 主键 `${date} ${biz || '下料'}` 后缀补全及 `ProductionCuttingRecordsService` 按 `lastModifiedTime DESC` 排序并过滤纯空白占位行；白名单维持 `M = 96` 零增删，真机复验通过。

- `2026-12-25`：完成生产消息重构切片 **PM4**：白名单精确收口至终态 `M = 96`（仅新增只读 `production.listRecords`）；新增 `ProductionCuttingRecordsService` 透出主键 `PrimaryTitle`、UTC+8 日期归一化、按 `createdTime DESC` 排序与 `项目 manyOne` 展开；落地「记录」页 `Skeleton` 占位、按 `YYYY年M月` 分组汇总、6 列加权比例轨道（`记录 | 项目 | 张数 | 重量(吨) | 排班 | 同步状态`）与合规 5 态视觉（`已同步` 6px 绿点禁绿底胶囊，存量 `null` 兜底「历史记录」不计异常）；落地 `top-11` 纯实底详情 Sheet、`状态未知` `AlertDialog` 二次确认重试与「回填到录入区」；同步对齐「录入」页 6 列镜像列序并引入 `schemaStatus` 异步三态清除陈旧项目主表守卫误报。

- `2026-12-25`：完成生产消息重构切片 **PM3**：白名单精确增至 `M = 95`（仅新增 `intranet.syncRow` 并入 `ExclusiveOperations`）；升级 `production.write` 支持 `manyOne`/`manyMany` Link 区分、按日 Upsert 补空白与冲突先决（UTC+8 ISO 日期归一化匹配）、静默 `所属月份`；新增 `FineReportSessionGate` 跨操作锁、`IntranetSyncService`（外键反查原子列、Batch Short-Circuit 熔断、幂等 `PATCH`）与 `finereport-runner.cjs` `write` 模式（含 Step 3 标脏前置与 Step 4 监听竞态修复及诊断摘要）；落地前端 `ProductionMessageConflictDialog` 与非阻塞同步接力；Teable 写入、按日 Upsert 与冲突解决已真机验证通过（自动同步开关默认关闭，FineReport 写入回执专项排查延后至 PM4 合入后单开切片）。

- `2026-12-24`：完成生产消息重构切片 **PM2.5**：通过下料表 `项目` Link 元数据 `options.foreignTableId` 自动推导关联项目表，扩展 `production.checkSchema({ includeProjects?: boolean })` 实现 BFF 全量分页投影真实 `recXXXX` id 与 5 原子列（`项目/工作令/用户/产品/状态`）及结构化 `syncRuleSummary`；移除前端 `.catch(() => {})` 并共享项目缓存与 Fail-Fast 报错状态；落地 `entity-resolution.ts` 多字段实体消歧与 Combobox 置顶候选裁决；修复右栏 78px 排班裁切与项目单行截断 Tooltip；配置弹窗健康态隐藏内部绑定表单并改为类集团填报的结构化 5 格规则 UI；白名单维持 `M = 94`。
- `2026-12-24`：完成生产消息重构切片 **PM2**：安装并规范化纯实底 shadcn `command` 与 `context-menu`（零毛玻璃），落地「录入」页 3:7 解耦双面工作台（左栏活态输入槽 + `Backdrop` + IME 门控 + 尾随换行哨兵、右栏固定 38px 核对表、排班受控 3 选项、项目列 Combobox、Hover-to-Select、右键菜单 + Sonner 4.5s 撤销、仅滚左栏内层的聚焦溯源、草稿持久化，生产态去除示例按钮），守护 `C1.1c` 保活接参并迁移 `App.test.tsx`，白名单维持 `M = 94`。
- `2026-12-24`：完成生产消息重构切片 **PM1**：扩展 `PageShell` `workspace` 全宽锁高变体（豁免 800px 限制，最大 1440px，不影响 `default` 变体）；改造 `production.getBindings / saveBindings` 接入 `TeableDataProvider.GetCatalogAsync` 实时完整目录与离线降级；新增只读操作 `production.checkSchema`（五态诊断、下料表 10 列及 `singleSelect` 选项校验与项目主表 3 角色校验）与 `intranet.openSyncConfig`（补建默认 `intranet-sync.yaml` 并资源管理器定位）；落地持久顶栏（「录入 | 记录」分段器 + `⚙`）与纯实底居中配置 Dialog，保留 `C1.1c` 保活接参并更新 `routeTable` 与 3 处白名单断言（`M = 94`）。
- `2026-12-24`：完成生产消息重构切片 **PM0**：交付前端 TypeScript 数据契约、纯函数解析/跨年推断/校验/LCS 行身份锚定/精准删块与草稿持久化引擎，扩展后端 `NotionSettings` 与 `ProductionMessageMapping`（支持存量项目主表映射与下料表增量 5 列枚举规格），并新增 `IntranetSyncConfigStore`（`intranet-sync.yaml` 零依赖读写与校验）；白名单维持 `N = 92`。

- `2026-12-22`：修复腾讯文档专用浏览器配置跨进程撞锁与重试截止边界问题：关闭浏览器窗口后 worker 主动退出释放文件锁并增加 5 秒关闭兜底；无头后台会话空闲 60 秒自动释放；计划任务命令行入口抢锁增加 25 秒轮询等待；`GroupSubmissionRetryEngine` 重试截止时间按整分钟包含到 `:59.999` 秒。

- `2026-12-21` PR #138：完成视觉验收并将「视觉工艺、状态分级与交互规范（验收沉淀版）」合并沉淀至 `docs/frontend-ui-standards.md`（去重并更新手风琴、字重、焦点体系、间距标尺、Apple 原生导航与 `Sonner`/`Skeleton` 规则）。

- `2026-12-21`：收口区块标题统一组件 `SectionHeader`（`min-h-7 mb-2`）、设置页纯 `ⓘ` 弹窗入口、全仓右下角 `Sonner` Toast、`<Skeleton />` 占位组件，以及腾讯文档副标题时间戳去重与时间输入框白底。

- `2026-12-21`：完成集团填报（概览防闪烁骨架与底栏拆分、记录页执行记录头与详情抽屉降噪去重、配置页执行规则高级参数弹窗与星期降噪）与设置页 Apple 原生「居中 Dialog + 通知规则二级子页」架构重构，并统一全应用间距标尺与轻量浮层遮罩。

- `2026-12-21`：全仓收敛焦点样式，在 `hig-tokens.css` 与 `shadcn-theme.css` 定义柔和 `:focus-visible` 微光晕 Token，统一 `components/ui/` 与业务组件收口为 `:focus-visible`，新增 `handleFloatingOpenAutoFocus` 避免 `Sheet`/`Dialog`/`Popover` 打开自动高亮关闭按钮，并修复 `Calendar` 选中日期双层蓝环。

- `2026-12-21`：完成集团填报「目标文档卡片 + 业务列表区块」界面降噪与排版优化（中性深色 Tooltip、正常态绿点降噪与异常态图标胶囊分级、头部操作主次重构、左标识右规则双列对齐与窄窗口适配）。

- `2026-12-21`：将 `shadcn-shell.css` 中的 `.pa-settings-*` 迁入 `@layer components` 修复 Tailwind v4 工具类 `mb-0` 失效问题，将集团填报标题与 Tab 栏间距收紧为 16px（`space-y-4`），并将全站 `PageShell` 页面容器统一收口为 `800px` 最大宽度。

- `2026-12-21`：集团填报 Sidecar 启动时自动与 Windows 计划任务幂等对账，缺失自动补建、规则或路径漂移自动更新，避免因历史配置早于定时开关放开或路径变更而退化到 2 分钟宽限期兜底。

- `2026-12-17`：实现 Electron 无窗口托盘常驻与 `--background` 静默启动、无头 CLI 飞书通知排空、2 分钟宽限窗口与跨进程互斥锁防双跑、测试版定时能力放开与三类计划任务环境隔离，以及 `ISystemTaskSchedulerBackend` 接口边界解耦。

- `2026-12-16` PR #128：集团填报与全局通知替换为飞书企业自建应用并接入长连接安全回调（D2）。
- `2026-12-16` PR #127：集团填报接入定时调度、可配置重试、同日记录合并与未运行巡检（D1）。
- `2026-12-15` PR #125–#126：修复设置页首屏加载态与 FineReport 切网/日志诊断，优化集团填报配置页缓存与时间选择器。
- `2026-12-15` PR #118、#121–#124：集团填报工作台切片 C1.1a–C1.3（680px 单列、15 态状态机、缺数带参跳转、安全写入与冲突决定、月底焊接分解提醒）。
- `2026-12-15` PR #116、#120：独立设置一级页、全局连接统一管理（P1.4）及内网/帆软凭据迁入设置页（P1.4.1）。
- `2026-12-14` PR #113–#115：完成纯 Apple HIG + shadcn/ui 全站统一，彻底剔除 WinUI 3 / WebView2 宿主，收敛为纯 Electron + Sidecar 架构与 44px Split View 融合顶栏（详见 [apple-hig-ui-refactor-plan.md](docs/apple-hig-ui-refactor-plan.md)）。
- `2026-12-07` PR #112：完成集团填报设置收尾 S0–S3 与读写执行内核 B1–B2（详见 [group-submission-refactor-plan.md](docs/group-submission-refactor-plan.md)）。
- `2026-12-05` 数据层重构切片 1–5 验收合并（详见 [metis-data-layer-phase0-baseline.md](docs/metis-data-layer-phase0-baseline.md)）。
- `2026-12-04` 及以前：PR #92–#109（集团填报位置录制 A1–A4、登录状态统一、Electron 启动架构与前端基线），细节见 `git log` 与 `docs/`。
