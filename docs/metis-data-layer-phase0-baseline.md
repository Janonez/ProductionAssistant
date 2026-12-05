# Metis 数据层重构 · Phase 0 审计基线与切片 2 交接记录

> **对应方案**：[metis-data-layer-refactor-plan.md](metis-data-layer-refactor-plan.md)  
> **状态**：切片 1 审计已完成；切片 2 核心底座与测试已在本分支实现并待验收

---

## 1. 现有代码处置清单

> **路径说明**：计划原述的 `PrototypeBridge.Settings.cs` 已拆分为 [OperationDispatcher.Settings.cs](../src/ProductionAssistant.Bridge/OperationDispatcher.Settings.cs)；集团填报业务数据选项目前由 [OperationDispatcher.TencentSheet.cs](../src/ProductionAssistant.Bridge/OperationDispatcher.TencentSheet.cs) 从本地映射平铺返回，前端经 `groupSubmission.getConfiguration` 获取。

| 处置级别 | 文件 / 模块 | 处置结论 |
| :--- | :--- | :--- |
| **A. 直接保留** | `TeableClient`、`TeableSettingsStore`、`WindowsTokenProtector`、`AtomicJsonStore`、`RuntimeEnvironment` | 保留既有 DPAPI 加密、直连禁代理、防注入校验及跨进程原子落盘基建；`TeableClient` 按需增补只读目录/聚合接口。 |
| **A. 严禁回归** | `Assets/TencentSheet/*`、`BusinessPositionField.tsx`、`position-adapter.ts`、`TencentConnectionSummaryStore` | 保持集团填报位置录制（A1–A4）、登录顺序判定（PR #104）及写前恢复链路完全隔离不动。 |
| **B. 已重构（切片 2）** | `OperationDispatcher.Settings.cs`、`TeableBusinessStore.cs`、`TeableDatabaseQueryProvider.cs`、`BusinessDatabaseSettingsStore.cs`、`AppServices.cs` | 拆断连接保存对表结构校验的连坐；`GetSchemaAsync` 回归纯只读；`ValidateBindingAsync` 改为按需校验、`fieldId` 优先、改名静默刷新与 `NeedsRebind` 单条隔离。 |
| **C. 后续迁移（切片 4–5）** | `SettingsModal.tsx`、`OperationDispatcher.TencentSheet.cs`、`GroupSubmissionConfigurationStore.cs`、`BusinessConfiguration.tsx`、`BusinessConfigDialog.tsx` | 切片 4 落地全局独立管理与取数/前 20 条明细查看；切片 5 迁入集团填报并移除静态映射与占位选项。 |
| **D. 本轮兼容不动** | `DatabaseViewerPage.tsx`、`DatabaseQueryService.cs`、`NotionImportService.cs`、`DailyReportService.cs`、`MaterialInboundNotionFillService.cs`、`TencentSheetNotionService.cs`、`NotionDatabaseQueryProvider.cs` | 保持现有业务模块稳定运行；`DatabaseViewerPage` 的迁移清单将在切片 5 整理交付。 |

---

## 2. `ValidateAsync` 故障链与硬编码核查

1. **连坐链路**：重构前 `SaveSettingsConnectionAsync` 对本地映射中的全部表逐一调用 `TeableBusinessStore.GetSchemaAsync` → `ValidateAsync`。`ValidateAsync` 强判 `actual["type"] != field.TeableType || actual["name"] != field.Name`。
2. **结构变动影响**：
   - **仅新增无关列**：不触发 `ValidateAsync` 报错（真实表已印证额外列存在时未触发 drift），但旧架构下新增表与新增列均不可见。
   - **修改任一绑定字段显示名 / 删除字段 / 类型不兼容 / 关联漂移**：立即整表报错并阻断整个数据库连接保存，连带使所有依赖表受阻。
3. **硬编码位置**：源码中无硬编码表/列 ID；表名与中文列名主要分布在旧版自动映射与视角规则中（`DatabaseQueryService.cs`、`DatabaseViewerPage.tsx`、`OperationDispatcher.DailyReport.cs`、`OperationDispatcher.NotionFill.cs`、`MaterialInboundNotionFillService.cs`、`ProductionMessageMapping.cs`、`NotionImportService.cs`、`OperationDispatcher.Weld.cs`、`SubmissionWorkbench.tsx` 占位指标）。新数据层全程零硬编码表名、列名、视图名与 ID。

---

## 3. 双版本配置目录与独立 JSON 隔离设计

1. **双版本目录隔离核实**（见 [RuntimeEnvironment.cs](../src/ProductionAssistant.Infrastructure/Services/RuntimeEnvironment.cs)）：
   - 稳定版（Production）：`%LOCALAPPDATA%\ProductionAssistant\`
   - 开发版（Development）：`%LOCALAPPDATA%\ProductionAssistant\Development\`
   - 两套环境本就物理分目录存放；但为确保未来正式版升级后即便用户切回旧版本仍能直接读取或并存，新版仍严格遵守独立落盘与向后兼容原则。
2. **稳定版共用旧文件（保持键名结构不变）**：
   - `teable-settings.json`：保留 `ServerUrl`、`TableId`、`EncryptedToken`（DPAPI 密文）。
   - `teable-query-settings.json`：保留 `Enabled`、`WritesEnabled`、`Sources[].Fields[].Views[]` 结构与原 `Id`。
   - `teable-business-bindings.json`：保留 `Targets`、`CachedDataSources` 等既有结构，不写凭据。
   - `group-submission-configuration.json`：保持 `revision`、`businesses`、`rules` 结构兼容。
3. **新版独立 JSON 文件（物理隔离）**：
   - `data-connections.json`（切片 2 已落地 [DataConnectionStore.cs](../src/ProductionAssistant.Infrastructure/Services/Data/DataConnectionStore.cs)）：保存扩展连接档案元数据，默认 Teable 连接复用 `teable-settings.json` 凭据真源，不复制第二份密钥。
   - `business-data-definitions.json`（切片 3 落地）：独立持久化 `BusinessDataDefinition` 集合，切回稳定版时完全不影响旧版反序列化。
4. **测试隔离红线**：稳定版在正式表容忍新增列；改名、删列、改类型抗压测试严禁在正式表执行，仅在 Teable 复制出的测试副本表或独立测试空间验证；正式表仅允许纯只读“测试取数”核对口径。

---

## 4. 当前 Teable 版本 API 实测结论（只读实测）

| 能力项 | 实测端点与写法 | 实测结论 |
| :--- | :--- | :--- |
| **L1 连通性与鉴权** | `GET /api/base/access/all` | **HTTP 200**。注意：`/api/health` 返回 404，`/api/auth/user/me` 对 API Token 返回 403，因此 L1 必须使用 `GET /api/base/access/all`。 |
| **Catalog 目录发现** | `GET /api/base/access/all` → `GET /api/base/{baseId}/table` → `/field` & `/view` | **全部 HTTP 200**。可动态拉取空间、表、视图与字段（含 `id`、`name`、`type`、`cellValueType`、`isPrimary`、`options.foreignTableId`）。 |
| **分页上限与投影** | `GET /api/table/{tableId}/record?fieldKeyType=id&take=...&projection=...&orderBy=...` | `take` 上限为 **1000**（`take=1001` 返回 HTTP 400）；支持多 `projection` 字段 ID 投影、`orderBy` 排序、`viewId` 与 `ignoreViewQuery=true`。 |
| **自然日与时区过滤** | `filter={"conjunction":"and","filterSet":[{"fieldId":"...","operator":"is","value":{"mode":"exactDate","exactDate":"YYYY-MM-DDTHH:mm:ss+08:00","timeZone":"Asia/Shanghai"}}]}` | **HTTP 200**，精准命中北京时间自然日（含前一日 UTC 16:00 存储记录）；裸日期字符串 `YYYY-MM-DD` 会报 400，必须传完整 ISO-8601 时间戳。区间支持 `isOnOrAfter` + `isOnOrBefore`。 |
| **服务端聚合** | `GET /api/table/{tableId}/aggregation?field[stat][0]={fieldId}&filter=...` 与 `/aggregation/row-count` | **全部 HTTP 200 且原生可用**。实测 `sum`、`average`、`min`、`max`、`filled`、`count` 与全量手工汇总完全一致，且支持与 `viewId`、`filter` 叠加；参数必须使用 qs 嵌套键格式 `field[stat][0]=...`。 |
| **0 记录语义** | 无命中日期查询 | `aggregation` 返回 `total.value = null`，`row-count` 返回 `rowCount = 0`。上层统一约定 `rowCount == 0` 时 `value = null`，严禁伪造 `0`。 |

---

## 5. 测试标的与切片 2 交付签名

1. **正式表只读核对标的（切片 3–5 仅只读）**：
   - 同表多指标：`原材料入库记录`（日期列 `日期`，数值列 `板材`、`型材`）。
   - 单指标 + 视图叠加：`焊接产量记录`（日期列 `日期`，数值列 `焊接（吨）`，视图 `本年截止今日`）。
2. **切片 2 新增与重构接口（不含查询聚合实现）**：
   - Core 契约：[IDataProvider.cs](../src/ProductionAssistant.Core/Data/IDataProvider.cs)、[DataProviderModels.cs](../src/ProductionAssistant.Core/Data/DataProviderModels.cs)、[DataProviderRegistry.cs](../src/ProductionAssistant.Core/Data/DataProviderRegistry.cs)（含 `QueryDefinition.IncludeSampleRecords` / `SampleLimit` 与 `DataQueryResult.SampleRecords` 契约）。
   - Infrastructure 实现：[TeableDataProvider.cs](../src/ProductionAssistant.Infrastructure/Services/Data/TeableDataProvider.cs)、[DataConnectionStore.cs](../src/ProductionAssistant.Infrastructure/Services/Data/DataConnectionStore.cs)、[TeableClient.cs](../src/ProductionAssistant.Infrastructure/Services/TeableClient.cs)（新增 `ReadAccessibleBasesAsync`、`ReadViewsAsync`）。
   - 解耦与自愈重构：[TeableBusinessStore.cs](../src/ProductionAssistant.Infrastructure/Services/TeableBusinessStore.cs)（新增 `ValidateBindingAsync`、`TeableBindingNeedsRebindException`，`GetSchemaAsync` 纯只读）、[TeableDatabaseQueryProvider.cs](../src/ProductionAssistant.Infrastructure/Services/TeableDatabaseQueryProvider.cs)、[OperationDispatcher.Settings.cs](../src/ProductionAssistant.Bridge/OperationDispatcher.Settings.cs)。

---

## 6. 切片 3 交付签名与真实只读取数摘要

1. **Core 契约与 DTO**：
   - [BusinessDataDefinitionModels.cs](../src/ProductionAssistant.Core/Data/BusinessDataDefinitionModels.cs)：`BusinessDataAggregations`（`SUM`/`COUNT`/`AVG`/`MIN`/`MAX`）、`BusinessDataDefinition`、`BusinessDataDefinitionDraft`、`BusinessDataDefinitionView`、`BusinessDataDefinitionReference`、`BusinessDataDefinitionReferenceCheckResult`、`BusinessDataDefinitionDeleteResult`、`IBusinessDataReferenceInspector`、`BusinessDataDefinitionNotFoundException`。
   - [IDataQueryService.cs](../src/ProductionAssistant.Core/Data/IDataQueryService.cs)：`BuildQuery`、`QueryByDefinitionIdAsync`、`QueryDefinitionAsync`、`ExecuteQueryAsync`。
2. **Infrastructure 实现**：
   - [BusinessDataDefinitionStore.cs](../src/ProductionAssistant.Infrastructure/Services/Data/BusinessDataDefinitionStore.cs)：独立 `business-data-definitions.json` 原子 CRUD 与 `RefreshDisplayNames`，零接触旧版配置。
   - [GroupSubmissionBusinessDataReferenceInspector.cs](../src/ProductionAssistant.Infrastructure/Services/Data/GroupSubmissionBusinessDataReferenceInspector.cs)：检查 `group-submission-configuration.json` 引用，支持切片 4–5 删除引用保护。
   - [BusinessDataDefinitionService.cs](../src/ProductionAssistant.Infrastructure/Services/Data/BusinessDataDefinitionService.cs)：CRUD、删除引用检查与 L2 Catalog 绑定校验（忽略无关新增列、改名静默刷新、单条损坏隔离 `NeedsRebind`）。
   - [DataQueryService.cs](../src/ProductionAssistant.Infrastructure/Services/Data/DataQueryService.cs)：参数化查询构建、缺失定义返回 `definition_not_found`、L3 `NeedsRebind` 错误诊断与单位/精度附加。
   - [TeableClient.cs](../src/ProductionAssistant.Infrastructure/Services/TeableClient.cs) & [TeableDataProvider.cs](../src/ProductionAssistant.Infrastructure/Services/Data/TeableDataProvider.cs)：新增 `ReadRowCountAsync` / `ReadAggregationAsync` / `ReadFilteredRecordsAsync`，实现 `QueryAsync`（`Asia/Shanghai` `exactDate` 自然日/区间过滤、`fieldKeyType=id`、服务端聚合下推 + 5,000 条安全上限分页兜底、HTTP 404/405/501 自动降级、`rowCount == 0` 返回 `value = null`、前 20 条 `sampleRecords`、明细模式及 Token 脱敏）。
   - [DataConnectionStore.cs](../src/ProductionAssistant.Infrastructure/Services/Data/DataConnectionStore.cs)：新增 `TryGetRuntimeProfile` 解析运行时连接配置。
3. **验证与真实只读取数结果**：
   - **xUnit 全量测试**：`dotnet build`（0 警告 0 错误）+ `dotnet test` 全部通过（425 通过 / 0 失败，含 [DataLayerSlice3Tests.cs](../tests/ProductionAssistant.Tests/DataLayerSlice3Tests.cs)）。
   - **真实 Teable 只读核对（零修改、零写入）**：
     - `板材入库量`（`原材料入库记录`，`2026-12-03`）：L2 `Valid`；`server_aggregation` 与 `provider_fallback` 均返回 `RowCount=1`、`Value=0`、`Samples=1`（一致，耗时 131ms）。
     - `型材入库量`（`原材料入库记录`，`2026-12-03`）：L2 `Valid`；`server_aggregation` 与 `provider_fallback` 均返回 `RowCount=1`、`Value=0`、`Samples=1`（一致，耗时 132ms）。
     - `焊接量`（`焊接产量记录` + 视图 `本年截止今日`，`2026-12-04`）：L2 `Valid`；`server_aggregation` 与 `provider_fallback` 均返回 `RowCount=1`、`Value=99`、`Samples=1`（一致，耗时 140ms）。
     - 空记录日期（`板材入库量`，`2099-01-01`）：`Status=empty`、`RowCount=0`、`Value=null`。

---

## 7. 切片 4 交付清单与真实 Sidecar 验收摘要

> **方案收口（用户确认）**：全局设置不再单设“业务/指标定义”或“数据表”子页，仅在“连接”页保留保存/刷新与 L1 连通测试；侧边栏“数据管理 → 数据查询”使用独立信息速查页面（按关键词跨表/单表检索 + 按日期检索含日期列的表），输出键值信息卡片，支持单击字段值复制与“复制整条”换行键值对复制；切片 5 下游模块继续直接从数据表目录中选 **表 + 字段**。

1. **新增 / 开放 Bridge 与 Sidecar 操作（[PrototypeBridgeProtocol.cs](../src/ProductionAssistant.Core/Models/PrototypeBridgeProtocol.cs)、[OperationDispatcher.Data.cs](../src/ProductionAssistant.Bridge/OperationDispatcher.Data.cs)、[StdioHost.cs](../src/ProductionAssistant.Sidecar/StdioHost.cs)）**：
   - 新增 6 个数据库无关操作（总白名单 `97` → `103`）：`data.listConnections`、`data.testConnection`、`data.getCatalog`、`data.saveVisibleTables`、`data.queryTable`、`data.quickLookup`。
   - Sidecar 同步开放上述 6 个 `data.*` 操作以及 `settings.saveConnection`、`settings.refreshDataSources`（[AppServices.cs](../src/ProductionAssistant.Bridge/AppServices.cs) 提供按调用构造工厂，[DataTableVisibilityStore.cs](../src/ProductionAssistant.Infrastructure/Services/Data/DataTableVisibilityStore.cs) 持久化可见数据表，[TeableClient.cs](../src/ProductionAssistant.Infrastructure/Services/TeableClient.cs) 支持 Teable 三元组 `search=<kw>&search=&search=true`，[TeableDataProvider.cs](../src/ProductionAssistant.Infrastructure/Services/Data/TeableDataProvider.cs) 支持明细限量截断/排序、未指定投影列时返回全表列，并将零时分秒 ISO 时间标准化为 `yyyy-MM-dd`）。
2. **前端模块与组件导出清单（`src/ProductionAssistant.App/Assets/Prototype/src/`）**：
   - `routes/routeTable.ts`：侧边栏“数据管理”条目定名为“数据查询”（`database-viewer`），切换为 `'shell'` 布局。
   - `features/data-sources/types.ts`：导出 `ProviderCapabilities`、`DataConnectionItem`、`DataConnectionListResult`、`DataConnectionTestResult`、`DataFieldSchema`、`DataViewSchema`、`DataTableSchema`、`DataNamespaceSchema`、`VisibleTableEntry`、`DataTableVisibilityMode`、`DataTableVisibility`、`DataCatalog`、`SaveVisibleTablesResult`、`DataQueryMetadata`、`DataQueryResult`、`QuickLookupMode`、`QuickLookupTableGroup`、`QuickLookupWarning`、`QuickLookupResult`。
   - `features/data-sources/api.ts`：导出 `formatLocalDate`、`parseLocalDate`、`getRelativeDateString`、`getTodayDateString`、`fieldTypeLabel`、`listDataConnections`、`testDataConnection`、`getDataCatalog`、`saveVisibleTables`、`queryDataTable`、`quickLookupData`。
   - `features/data-sources/TableDateRangePicker.tsx`：导出 `TableDateRangePicker` 与 `DateRangeValue`（基于官方 shadcn `Popover + Calendar` + `date-fns/locale/zh-CN`，支持单日、范围选择与“今天/昨天/近 7 天/本月/可选不限日期”，无原生 `<input type="date">`）。
   - `features/database-viewer/RecordLookupCard.tsx`：导出 `RecordLookupCard`、`isRecordValueEmpty`、`formatRecordValue`、`copyPlainText`、`buildRecordKeyValueLines`（隐藏空字段并支持按需展开，单击字段仅复制该字段值，“复制整条”复制换行 `字段名：值`）。
   - `features/database-viewer/DatabaseViewerPage.tsx`：导出 `DatabaseViewerPage`（提供“按关键词查”全表/单表检索、“按日期查”今天/昨天与 shadcn 日历检索、最近查询记忆与信息卡片展示；无 `DataTablesSettings` 设置冗余页）。
   - `app/SettingsModal.tsx`：保持 4 项设置分类，连接页新增 L1“测试连接”按钮（`data.testConnection`）。
3. **自动化测试与构建结果**：
   - `.NET` 构建与 xUnit 全量测试：`dotnet build` 0 错误（含预存 `PACKAGE-LOCK` 的 PRI249 警告）；`dotnet test`（含 [DataLayerSlice4Tests.cs](../tests/ProductionAssistant.Tests/DataLayerSlice4Tests.cs)、[ArchitectureTests.cs](../tests/ProductionAssistant.Tests/ArchitectureTests.cs)、[SidecarLocalConfigurationTests.cs](../tests/ProductionAssistant.Tests/SidecarLocalConfigurationTests.cs)）430 通过 / 0 失败 / 0 跳过。
   - 前端：`lint:font-weights` 通过；`vitest run`（含 `DatabaseViewerPage.test.tsx` 5 项、`SettingsModal.test.tsx` 24 项、`App.database-preview.business.test.tsx` 等）52 个文件全部通过（469 通过 / 0 失败 / 2 跳过，跳过为已有符号链接 EPERM）；`tsc --noEmit && vite build && prepare-renderer.js dist` 通过（Renderer `6d1acd8e-9f30-8573-8a57-eaae2fb3b2f4`）。
   - Desktop 壳纯逻辑测试：`node --test` 121 通过 / 0 失败 / 1 跳过（符号链接 EPERM）。
4. **真实 Teable 环境 Sidecar 只读验收（隔离临时目录，零修改正式表与本地配置）**：
   - `data.testConnection`（L1）：`succeeded=true, namespaces=1`。
   - `data.getCatalog`：动态发现 `1` 个数据空间、`14` 张表，默认 `visibility.mode=all`。
   - `data.saveVisibleTables`：`selected(2) -> getCatalog 校验 -> 恢复 all` 持久化往返通过。
   - `data.queryTable`：
     - `原材料入库记录`（单日 `2026-12-03`）：`status=ok, rowCount=1, cols=5, truncated=false, 144ms`。
     - `原材料入库记录`（范围 `2026-12-01..2026-12-04`）：`status=ok, rowCount=4, truncated=false, 99ms`。
     - `原材料入库记录`（无日期 `limit=2`）：`status=ok, rowCount=2, truncated=true, 82ms`。
     - `焊接产量记录`（单日 `2026-12-04`）：`status=ok, rowCount=1, cols=4, 103ms`。
     - 空日期（`2099-01-01`）：`status=empty, rowCount=0, message=当日无匹配记录。`。
   - `data.quickLookup`：
     - 按日期（`2026-12-04`）：自动筛选并并发扫描 `8` 张含日期列的表，命中 `3` 张表 / `3` 条记录，`warnings=0`，耗时 `1289ms`。
     - 按关键词（真实记录关键词抽样）：并发扫描全部 `14` 张表，命中 `6` 张表 / `60` 条记录，`warnings=0`，耗时 `1625ms`。
   - Electron 桌面窗口人工视觉验收仍待用户确认。
