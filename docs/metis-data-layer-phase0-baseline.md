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
