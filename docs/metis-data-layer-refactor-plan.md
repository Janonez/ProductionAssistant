1. # Metis · 数据库无关数据层重构与分切片实施文档

   > **项目**：Metis（ProductionAssistant）
   >
   > **适用范围**：未来正式版本数据层重构与首个业务纵向切片（`数据报送 → 集团填报 → 业务配置 → 数据来源`）
   >
   > **交付方式**：按 **5 个独立会话切片** 逐轮推进，每轮结束保证仓库可编译、测试通过、可独立验收

   ## 一、背景问题与核心架构原则

   ### 1.1 当前架构的根因缺陷

   1. **数据库与表结构强耦合**：现有代码将特定数据库（Teable）的具体表名、列名假设写死在业务逻辑与校验层中，数据库一旦修改字段名或换表即大面积失效。
   2. **校验职责越界与连坐故障**：现有链路存在 `PrototypeBridge.Settings.cs:27 (SaveSettingsConnectionAsync)` → `TeableBusinessStore.cs:63 (GetSchemaAsync)` → `TeableBusinessStore.cs:47 (ValidateAsync)` 的错误耦合。写前映射校验卡死了元数据读取与连接保存，导致任意单表字段改名就使整个数据库连接无法保存。
   3. **集团填报数据来源未真实化**：`SubmissionSettingsAdapter.listDataSources()` 仍停留在 Mock 或临时状态，缺少可复用的业务指标定义层与统一查询层。

   ### 1.2 五条核心架构原则

   1. **数据库类型无关**：上层业务与 UI 只依赖统一的 `IDataProvider` 抽象契约，不感知底层是 Teable、飞书多维表格、PostgreSQL 还是 MySQL。**本轮以 `TeableDataProvider` 作为首个标准插件落地**，未来接入其他数据库只需新增 Provider，不改动上层业务与页面骨架。
   2. **表结构无关（零硬编码）**：代码中严禁写死具体表名或列名（如 `tbl_xxx`、`fld_xxx` 或中文列名）。一切表、视图、字段关系全部通过动态元数据目录拉取并由用户在本地映射中配置。
   3. **三层校验解耦**：连接保存只验连通性，业务绑定只验当前必需字段（`fieldId` 优先），单条绑定损坏仅降级为 `NeedsRebind`，绝不连坐整个连接与其他正常业务。
   4. **兼容现有稳定版（免热修、零干扰）**：已实测确认当前稳定版可正常容忍正式表新增列，**本轮不对稳定版做任何热修或代码改动**；过渡期守住“不动正式表旧列名、新配置独立 JSON 落盘、改名抗压仅在副本表测试”三条底线即可实现双版本和平共存。
   5. **交互收口（取消普通/高级双轨）**：取消“普通模式 / 高级模式”分类，改为**全局设置独立管理与查看 + 各业务模块按需引用与查看**。

   ### 1.3 目标架构链路

   ```
   全局设置（数据库连接管理 / 业务数据定义管理 / 独立查看与测试取数）
           │  持久化到独立本地 JSON 文件（与稳定版配置物理隔离）
           ▼
   BusinessDataDefinition / FieldMapping（业务语义 + ID 锚定映射）
           │  各模块按需引用（首个消费者：集团填报；未来：DatabaseViewer / 写入业务）
           ▼
   QueryDefinition / WriteCommand（数据库无关的参数化读写契约）
           │
           ▼
   统一数据层（IDataQueryService / DataProviderRegistry）
           │
           ▼
   IDataProvider（首个标准实现：TeableDataProvider）
           │
           ▼
   底层数据库 API（当前复用现有 TeableClient）
   ```

   ## 二、核心技术规范（跨切片统一契约）

   ### 2.1 数据库无关插件契约（`IDataProvider`）

   所有数据库通过同一套契约接入，能力差异通过 `ProviderCapabilities` 声明，由 Provider 内部消化：

   | **契约成员**          | **职责与边界**                                               |
   | --------------------- | ------------------------------------------------------------ |
   | `Capabilities`        | 声明底层能力：`SupportsStableFieldId`（是否支持稳定列 ID）、`SupportsViews`（是否支持视图）、`SupportsServerAggregation`（是否原生支持服务端聚合）、`SupportsWrite`（是否支持写回） |
   | `TestConnectionAsync` | **仅执行 L1 连接校验**（URL 可达、凭据有效、目标库/空间可访问），严禁夹带任何表结构或字段映射校验 |
   | `GetCatalogAsync`     | 动态拉取真实元数据目录：`Namespace/Base` → `Table` → 可选 `View` → `Fields`（含稳定列标识 `fieldId` 或列名键、`displayName`、`normalizedType`、`rawType`） |
   | `QueryAsync`          | 接收数据库无关的 `QueryDefinition`，执行服务端下推或内部兜底查询，返回统一 `DataQueryResult` |
   | `WriteAsync`          | 按映射后的目标列标识执行**局部字段写入**，仅提交本次负责的列，绝不整行覆盖无关列 |

   > 若项目现有 `IDatabaseQueryProvider` 抽象合理，可在其上演进或封装适配，避免为改名做无意义的大范围重命名；重点在于职责与边界彻底清晰。

   ### 2.2 三层校验解耦与 `NeedsRebind` 自愈机制

   必须彻底拆断 `SaveSettingsConnectionAsync` → `GetSchemaAsync` → `ValidateAsync` 的连坐链路：

   | **校验层级**        | **触发时机**                   | **校验范围**                                     | **容错与降级行为**                                           |
   | ------------------- | ------------------------------ | ------------------------------------------------ | ------------------------------------------------------------ |
   | **L1 连接校验**     | 保存/测试连接                  | 地址、凭据、目标库可读                           | 忽略表内一切字段增删改名，**绝不阻断连接保存**               |
   | **L2 绑定校验**     | 打开配置 / 刷新元数据 / 执行前 | 仅校验**当前单条绑定必需字段**是否存在且类型兼容 | 天然忽略新增无关列与列顺序调整；支持稳定 `fieldId` 的库在字段改名后**直接通过并静默刷新本地缓存显示名** |
   | **L3 读写执行校验** | 实际取数或写回                 | 仅校验本次操作涉及的字段并按 `fieldId` 执行      | 单条绑定损坏时仅将该条标为 `NeedsRebind`（待重绑），**不影响连接和其他正常业务** |

   **`NeedsRebind` 触发与修复**：

   - **触发条件**：`fieldId` 被物理删除、字段类型变更为不兼容类型（如数字列改为纯文本）、或历史旧配置仅含旧 `fieldName` 且改名后无法匹配。
   - **修复方式**：UI 在对应业务数据定义或映射项高亮提示“表 X 的原字段 Y 已不可用，请重新选择”，用户下拉重选一次并保存后立即固化新 `fieldId` 恢复正常。

   ### 2.3 核心数据模型与持久化

   #### 1. `DataConnectionProfile`（数据库连接配置）

   - 字段：`connectionId`、`displayName`、`providerType`（首个值：`teable`）、`settings`（复用现有 `TeableSettingsStore` 的连接与鉴权信息，不重复配置）。

   #### 2. `BusinessDataDefinition`（业务数据定义）

   业务指标与数据表为**多对一关系**（`Table ≠ Business Data Item`）。针对同一张表以独立数值列区分品类的场景（如入库表同时包含 `板材` 列和 `型材` 列），通过选择不同 `valueFieldId` 即可定义多个独立指标，**v1 不做行级条件构建器**：

   ```
   原材料入库记录（同一张表）
    ├── 板材入库量（日期字段：入库日期，数值字段：板材，统计方式：SUM）
    └── 型材入库量（日期字段：入库日期，数值字段：型材，统计方式：SUM）
   ```

   - 核心字段：
     - `id`、`name`（业务语义名称，如 `焊接量`、`板材入库量`、`型材入库量`）
     - `connectionId`、`providerType`
     - `namespaceId` / `namespaceName`（Teable 对应 Base）
     - `tableId` / `tableName`
     - `viewId` / `viewName`（可选）
     - `dateFieldId` / `dateFieldName`
     - `valueFieldId` / `valueFieldName`
     - `aggregation`（v1 支持 `SUM`、`COUNT`、`AVG`、`MIN`、`MAX`）
     - `unit`（可选，如 `吨`、`张`）、`decimalPlaces`（可选，显示精度）
     - `timeZone`（默认 `Asia/Shanghai`）
     - `bindingStatus`（运行时计算：`Valid` / `NeedsRebind`）
   - **ID 真源原则**：持久化以 `tableId`、`viewId`、`dateFieldId`、`valueFieldId` 为唯一真源，`*Name` 字段仅作显示缓存。

   #### 3. `QueryDefinition`（参数化查询契约）

   由 `BusinessDataDefinition` 转换生成，禁止把具体日期写死进配置：

   - `connectionId`、`providerType`、`tableId`、`viewId`（可选）
   - `projection`（仅请求所需 `fieldIds[]`）
   - `dateFilter`：`fieldId`、日期参数 `$businessDate`、业务时区 `timeZone`（默认 `Asia/Shanghai`）
   - `aggregation`（可选：`fieldId`、`function`；为空时表示明细查询，供未来 `DatabaseViewer` 复用）
   - `includeSampleRecords` / `sampleLimit`（可选，测试取数时支持返回前 20 条命中记录明细用于核对）

   #### 4. `DataQueryResult`（统一查询结果）

   彻底屏蔽 Teable 原始 JSON 与 `record.fields["fld_xxx"]`，清晰区分返回形态：

   - **标量聚合模式**（填报与测试取数使用）：`status`、`value`（可空数值）、`rowCount`、`unit`、`decimalPlaces`、`sampleRecords`（可选，前 20 条命中记录的日期列与数值列预览）、`metadata`（含执行路径 `server_aggregation` 或 `provider_fallback`、实际业务日期、耗时）。
     - **0 记录语义**：当 `rowCount` 为 0 时，`value` 必须返回 `null`（UI 明确提示“当日无匹配记录”），**严禁静默伪造为 `0`**。
   - **明细记录模式**（供未来 `DatabaseViewer` 使用）：`status`、`records`、`columns`、`rowCount`、`metadata`。

   ### 2.4 `TeableDataProvider` 下推与防截断规则

   1. **真实 API 实测优先**：不凭猜测编造 endpoint 或参数，严格依据切片 1 实测结果实现。
   2. **ID 键读写**：调用 Teable API 优先启用 `fieldKeyType=id`，杜绝改列名导致取数或写回失败。
   3. **自然日与时区语义**：严禁将本地日期字符串裸传服务端碰运气；必须按实测支持的机制实现指定时区（默认 `Asia/Shanghai`）下的完整自然日匹配（如服务端 `exactDate` 加 `timeZone`，或换算为 `[当日起始时间戳, 次日起始时间戳)` 半开区间），防止 UTC 偏移或带时分秒记录漏算、串日。
   4. **服务端优先下推**：日期过滤、View、Projection、排序、分页及聚合尽量下推至 Teable 服务端，严禁新链路继续“全量拉取 → C# 内存过滤 → foreach 求和”。
   5. **聚合兜底与防静默截断**：若当前 Teable 版本不支持带日期 Filter 的服务端聚合，兼容路径必须完全封装在 `TeableDataProvider` 内部（`服务端 Filter + Projection → 自动完整分页拉取 → Provider 内聚合并汇总`），并设置**安全条数上限（如 5,000 条）**，超限直接返回明确错误中断，绝不允许因默认单页 `take=100` 静默漏算。
   6. **凭据脱敏**：所有错误转换与异常消息严禁泄露 Token、Cookie 或鉴权头。

   ### 2.5 稳定版共存与测试隔离契约

   1. **稳定版免热修**：已确认稳定版允许正式表新增列，本轮不对 `Production` / `stable` / `release` 分支做任何代码修改或热修；过渡期只需守住**不修改稳定版正在使用的旧字段名与列类型**。
   2. **独立 JSON 配置落盘（物理隔离）**：
      - 保留现有 `TeableSettingsStore`、`TeableQuerySettingsStore` 原有文件结构与关键键名，不修改、不删除稳定版依赖的旧字段；
      - 新版新增的 `BusinessDataDefinition` 集合与 `fieldId` 扩展映射必须写入**独立 JSON 文件**（例如 `data-definitions.json`），确保切回稳定版时绝不发生反序列化冲突。
   3. **历史配置无损懒迁移**：新版读取到仅含旧 `fieldName`、缺少 `fieldId` 的历史配置时，严禁要求用户清空重配；联网拉取元数据后，唯一命中旧名则自动补全 `fieldId` 写回新版存储，无法匹配则平滑进入 `NeedsRebind` 引导重选。
   4. **副本表隔离测试规则（严禁在正式表做破坏性测试）**：
      - **改名 / 删列 / 改类型抗压测试**：必须在 Teable 中复制出的**测试副本表或独立 Test Base** 上执行，严禁修改稳定版正在连接的正式表结构；
      - **正式表核对**：仅允许对正式表执行**纯只读的“测试取数”**，用于核对业务口径与数值准确性；
      - **共享写回保护**：新版写回仅按 `fieldId` 局部更新映射列，绝不覆写稳定版字段或人工新增列。
   5. **热修复防回归**：切片 1 须核查近期 `git log` 中已落地的热修复提交（含共享文档生命周期与校验相关修复），确保重构不引发回归。

   ### 2.6 UI 与交互边界

   沿用现有视觉设计体系，不推翻整页布局，明确以下 4 项交互细节：

   #### 1. 全局设置：独立管理与查看入口（清晰区分两层概念）

   - **数据库连接管理**：独立区块管理 `DataConnectionProfile`（当前支持 Teable，未来扩展其他数据库），保存/测试仅执行 L1 连通性校验。
   - **业务数据定义管理（`BusinessDataDefinition` CRUD）**：
     - 列表展示全部已定义指标（业务名称、来源连接、数据表、日期列、数值列、统计方式、单位、绑定状态 `正常 / 待重绑`）；
     - 新建 / 编辑表单全动态下拉点选：连接 → 数据空间 → 数据表 → 可选视图 → 日期列 → 数值列 → 统计方式 → 单位与小数位；
     - `NeedsRebind` 修复交互：高亮失效字段并支持一键下拉重选修复；
     - **删除引用保护**：删除某条业务数据定义前，检查是否正被业务模块（如 `集团填报`）引用；若正被引用，禁止直接静默删除，需拦截或明确列出引用方并强提示确认。
   - **独立测试取数与命中明细查看**：
     - 默认业务日期为今天，支持切换任意日期，展示状态、业务日期、真实聚合值与单位、匹配记录条数（无记录时明确显示“当日无匹配记录”，失败时显示脱敏错误原因）；
     - 提供可折叠的“查看命中记录（前 20 条）”面板，列出命中记录的日期列与数值列，方便业务人员当场核对汇总数是否准确。

   #### 2. 各业务模块：按需引用与查看（首个落地：`集团填报 → 业务配置`）

   - `SubmissionSettingsAdapter.listDataSources()` 改为读取真实全局 `BusinessDataDefinition` 列表，彻底移除 Mock；
   - **下拉选项展示规范**：不展示 `tbl_xxx` / `fld_xxx`；主文案显示业务语义名称（如 `焊接量`、`板材入库量`、`型材入库量`），右侧灰字小标签展示 **`表名 · 统计方式`**（如 `原材料入库记录 · SUM`），失效项带红标 **`待重绑`**；
   - **引用失效兜底态**：若引用的 `dataDefinitionId` 已被删除或不存在，模块侧不得白屏或静默清空，必须明确提示“原数据来源已删除，请重新选择”；
   - 选中后展示**只读来源摘要**（连接名、表名、日期列、数值列、统计方式、当前状态），并提供**模块内一键测试取数**（同样支持折叠查看前 20 条命中明细）；
   - **跳转全局设置防丢状态**：在 `BusinessConfigDialog` 中点击“前往全局设置维护/修复”时，先检测当前弹窗是否存在未保存改动并提示先保存（或允许先保存不含数据来源的草稿态填报位置），防止用户刚标定好的腾讯文档位置因路由跳转丢失；
   - **严守职责分离**：保持“数据来源”与“填报位置（腾讯文档 / 日期轴 / 两点标定 / Playwright / 写入核查）”完全独立。

   ## 三、全局执行与 Git 安全红线（全部 5 个切片共同遵守）

   每个会话开始前与执行中必须遵守：

   1. 先读项目及父级 `AGENTS.md`、`STATUS.md` 与 `git status -sb`。
   2. 严禁 `git reset`、`git clean`、`git restore` 用户已有未提交修改，严禁 `git stash`。
   3. 不得覆盖无关文件、不得删除现有可用功能、不得修改 `Production` / `stable` / `release` 分支、不得创建额外 worktree。
   4. 未经明确授权，不自行 `commit`、`push`、创建 PR 或 `merge`。
   5. 路径假设与实际目录不一致时，先枚举目录并按真实类名/符号名搜索定位，不得因此中断任务。
   6. 遵循“**新增/重构 → 迁移消费者 → 测试通过 → 确认无消费者后再删旧代码**”顺序，禁止先删旧基础设施再补功能。

   ## 四、5 个独立会话切片执行计划

   ### 切片总览

   | **切片**   | **主题**                                       | **涉及层**       | **本轮结束后的仓库状态**                                 |
   | ---------- | ---------------------------------------------- | ---------------- | -------------------------------------------------------- |
   | **切片 1** | 现状审计与 Teable API 实测                     | 只读调研         | **0 代码改动**，产出事实基线供后续 4 轮复用              |
   | **切片 2** | 拆断校验连坐 + `IDataProvider` 与 Catalog 底座 | .NET 后端        | **旧校验故障根治**，新增列/改名不再卡死连接              |
   | **切片 3** | 业务数据定义持久化 + 参数化查询引擎            | .NET 后端        | 后端具备完整 CRUD 与真实 Teable 下推取数能力             |
   | **切片 4** | Bridge + 全局设置数据来源管理与查看页          | Bridge + React   | **首个可见切片**：全局可建指标、测试取数与看前 20 条明细 |
   | **切片 5** | 集团填报接入真实来源 + 全链路回归收尾          | React + 全量验证 | 集团填报移除 Mock，全链路跑通并通过完整 verify           |

   ### 切片 1：现状审计与 Teable API 实测（只读，不改代码）

   **目标**：摸清现有代码真实结构、校验故障精确逻辑、双版本本地配置目录共用情况以及实际部署 Teable 版本的真实 API 能力，消除后续 4 轮的所有猜测。

   **输入**：本文档第一至三节。

   **执行任务**：

   1. 读取项目及父级 `AGENTS.md`、`STATUS.md`，检查 `git status -sb`、当前分支及近期 `git log`（重点留意共享文档生命周期或校验相关的历史热修复）。
   2. 枚举真实目录结构并定位关键文件：
      - `src/ProductionAssistant.Infrastructure/Services/TeableBusinessStore.cs`（重点分析第 47 行 `ValidateAsync` 与第 63 行 `GetSchemaAsync`）
      - `src/ProductionAssistant.App/PrototypeBridge.Settings.cs`（重点分析第 27 行 `SaveSettingsConnectionAsync`）
      - `TeableClient`、`TeableSettingsStore`、`TeableQuerySettingsStore`、`TeableQuerySource`、`IDatabaseQueryProvider`、`DatabaseQueryService`、`TeableDatabaseQueryProvider`、`DatabaseViewerPage`
      - `BusinessConfiguration`、`BusinessConfigDialog`、`SubmissionSettingsAdapter.listDataSources()` 及相关 Bridge operation 与现有测试。
   3. 核查 `ValidateAsync` 真实判断条件，列出全部硬编码表名/列名的位置。
   4. 盘点现有本地 JSON 配置文件路径、读写类及字段结构，**核实开发版与稳定版是否共用同一配置目录**，确定新版独立 JSON 文件（如 `data-definitions.json`）的落盘路径。
   5. 对真实部署的 Teable 环境逐项实测并记录接口能力：`List Records`、`Filter`（含日期/时区写法）、`Projection`、`View`、`Sort`、`Pagination`、`Aggregation`、`fieldKeyType=id`。
   6. 确认用于只读核对的真实正式表，以及用于改名/删列抗压测试的 Teable 副本表（或 Test Base）。

   **明确不做**：严禁修改、创建或删除任何业务代码与配置文件，严禁修改任何正式 Teable 表结构。

   **验收标准与交接产物（《Phase 0 审计基线》）**：

   1. 现有代码处置清单（A 直接保留 / B 必须重构 / C 必须迁移 / D 本轮保持兼容不动）；
   2. `ValidateAsync` 故障链分析与硬编码位置清单；
   3. 双版本配置目录核实结果与独立 JSON 文件落盘设计；
   4. 当前 Teable 版本 API 实测结论（明确服务端聚合可用性、日期过滤精确语法、分页参数上限）；
   5. 最终 `IDataProvider`、`BusinessDataDefinition`、`QueryDefinition`、`DataQueryResult` 模型字段确认表与测试标的。

   ### 切片 2：拆断校验连坐 + `IDataProvider` 抽象与目录底座

   **目标**：彻底根治“数据库字段改名导致保存连接失效”的缺陷，同时建立数据库无关的 `IDataProvider` 底座与真实元数据目录能力。

   **输入**：本文档第二、三节 + 切片 1 产出的《Phase 0 审计基线》。

   **执行任务**：

   1. 建立数据库无关核心接口与模型：
      - `IDataProvider`、`ProviderCapabilities`、`DataProviderRegistry`、`DataConnectionProfile`、`DataCatalog`（Namespace/Base、Table、View、Field）。
   2. 拆断校验连坐链路：
      - `SaveSettingsConnectionAsync`（`PrototypeBridge.Settings.cs`）改为仅调用 L1 连接测试（`TestConnectionAsync`），彻底移除对 `ValidateAsync` 的调用；
      - `GetSchemaAsync`（`TeableBusinessStore.cs`）回归纯只读元数据拉取，绝不抛写入映射异常。
   3. 重构 `TeableBusinessStore` 绑定与校验逻辑：
      - 改为仅校验当前操作必需字段，天然忽略表内新增无关列与列顺序变更；
      - 改为 `fieldId` 优先匹配，字段显示名变更时校验通过并静默刷新缓存显示名；
      - 字段被删、类型变不兼容或旧名无法匹配时，仅将该条绑定标为 `NeedsRebind`，绝不阻断连接与其他业务；
      - 实现历史配置（仅含 `fieldName`）的无损懒迁移（唯一命中则自动补全 `fieldId`，否则标记 `NeedsRebind`）；
      - 确认写入路径仅按 `fieldId` 局部更新映射列，不覆盖无关列。
   4. 基于现有 `TeableClient` 与 Settings Store 实现 `TeableDataProvider` 的 `Capabilities`、`TestConnectionAsync` 与 `GetCatalogAsync`。

   **明确不做**：本轮不实现 `QueryAsync` 聚合、不新增 `BusinessDataDefinition` 持久化、不改 React 前端页面、不动集团填报。

   **验收标准与交接产物**：

   - .NET 编译通过且既有测试零退化；
   - 新增并通过 4 组核心单测：
     1. 目标表**新增无关字段** → `saveConnection` 与业务校验全部通过；
     2. 目标表**修改已绑定字段显示名** → 校验通过并自动刷新缓存显示名；
     3. 目标表**删除必需字段或改为不兼容类型** → 连接仍可保存，仅该单条绑定返回 `NeedsRebind`；
     4. 加载**仅含旧 `fieldName` 的稳定版配置** → 不崩溃，可匹配时自动补全 `fieldId`，否则平滑进入 `NeedsRebind`；
   - 输出交接说明：新增/重构的接口签名、文件路径及新旧配置兼容验证结果。

   ### 切片 3：`BusinessDataDefinition` 持久化与参数化查询引擎

   **目标**：打通后端“业务指标定义 → 参数化 `QueryDefinition` → `TeableDataProvider` 下推/兜底取数 → 统一 `DataQueryResult`”的完整数据获取链路。

   **输入**：本文档第二、三节 + 切片 1 实测结论 + 切片 2 交接说明。

   **执行任务**：

   1. 实现 `BusinessDataDefinition` 独立 JSON 文件持久化与 CRUD 服务：
      - 按切片 1 确定的独立 JSON 文件落盘，不修改稳定版原有配置文件结构；
      - 以 `tableId`、`viewId`、`dateFieldId`、`valueFieldId` 为唯一真源，源码零硬编码 ID；
      - 支持列表查询、新增、更新、删除（含引用检查接口，供前端做删除保护）、绑定状态实时校验（结合 `GetCatalogAsync` 输出 `Valid` / `NeedsRebind`），引用不存在的数据源时返回明确错误。
   2. 实现参数化 `QueryDefinition`、统一 `DataQueryResult` 与 `IDataQueryService`（复用或演进现有 `DatabaseQueryService`）：
      - 支持 `BusinessDataDefinition` + `$businessDate` 转换为 `QueryDefinition`；
      - 支持标量聚合模式（含可选返回前 20 条命中记录 `sampleRecords`）与明细模式。
   3. 实现 `TeableDataProvider.QueryAsync`：
      - 严格按切片 1 实测结果构造 `Asia/Shanghai` 自然日过滤、Projection 下推与 `fieldKeyType=id`；
      - 服务端支持聚合则直接调用服务端聚合（若请求 `sampleRecords` 则按需补查前 20 条）；否则在 Provider 内走兼容路径（服务端 Filter + Projection + 自动完整分页 + 5,000 条安全上限保护，超限显式报错，杜绝单页 `take=100` 静默截断）；
      - `rowCount` 为 0 时返回 `value = null`；
      - 统一异常转换，确保 Token / 凭据绝不进入错误消息或日志。

   **明确不做**：本轮不写 Bridge 与 React UI、不迁移 `DatabaseViewerPage`、不动 `SubmissionSettingsAdapter`。

   **验收标准与交接产物**：

   - .NET 单测覆盖：`BusinessDataDefinition` 独立文件 CRUD 与重启持久化、自然日跨时区过滤、Projection 与 `fieldKeyType=id`、跨页自动分页汇总、超过安全上限显式报错、`rowCount` 为 0 返回 `null`、`sampleRecords` 返回、错误脱敏；
   - 使用切片 1 选定的真实 Teable 表跑通一次后端只读真实取数验证（记录实际执行路径、返回条数与结果值）；
   - 输出交接说明：服务入口签名、DTO 结构、真实取数验证摘要。

   ### 切片 4：Bridge + 全局设置“数据库连接与业务数据定义”独立入口

   **目标**：交付首个用户可见、可交互的完整 UI 纵向切片，在全局设置中完成数据库连接管理、业务数据定义维护、删除引用保护与独立测试取数（含前 20 条命中明细），暂不干扰现有集团填报页。

   **输入**：本文档第二、三节 + 切片 3 交接说明。

   **执行任务**：

   1. 扩展 Bridge / OperationDispatcher 协议（补齐对应 TypeScript 类型与调用封装）：
      - L1 连接保存与测试（复用切片 2 改造后的无连坐链路）；
      - 拉取 `DataCatalog`（Base / Table / View / Field）；
      - `BusinessDataDefinition` 列表、创建、更新、删除（含引用检查）、重绑修复；
      - 按指定业务日期执行测试取数（返回 `DataQueryResult` 及前 20 条命中明细）。
   2. 在全局设置中实现独立管理入口（沿用现有设计体系，无普通/高级模式切换）：
      - 清晰区分**数据库连接**与**业务数据定义**两块；
      - 业务数据定义列表：显示业务名称、来源连接、数据表、日期列、数值列、统计方式、单位、绑定状态（`正常 / 待重绑`）；
      - 新建 / 编辑表单：通过动态拉取的 `DataCatalog` 级联选择连接 → 数据空间 → 数据表 → 可选视图 → 日期列 → 数值列 → 统计方式 → 单位与小数位；
      - `NeedsRebind` 修复交互：高亮失效字段并支持下拉重选保存；
      - 删除引用保护：删除前检查引用，正被引用时拦截或列出引用方强提示确认；
      - 独立测试取数面板：默认今天、支持切换日期，展示状态、业务日期、聚合值与单位、匹配记录数，提供可折叠的“查看命中记录（前 20 条）”；无记录时显示“当日无匹配记录”，失败时显示脱敏错误原因。

   **明确不做**：本轮不修改 `SubmissionSettingsAdapter.listDataSources()` 与集团填报业务配置页，不重写 `DatabaseViewerPage`。

   **验收标准与交接产物**：

   - Bridge 契约测试与全局设置前端单测全部通过；
   - 在真实环境中于全局设置页成功创建至少 1 个真实业务数据定义（例如同表的 `板材入库量` / `型材入库量` 或 `焊接量`），并真实测试取数返回正确结果及命中明细（或如实验证空记录态，严禁伪造成功）；
   - 输出交接说明：新增 Bridge operation 清单、前端组件与适配器导出清单。

   ### 切片 5：集团填报接入真实数据来源 + 全链路回归收尾

   **目标**：把第一个真实业务消费者（`集团填报 → 业务配置`）迁移至新数据层，彻底移除 Mock，在副本表完成改名抗压测试，完成全量回归并交付最终报告。

   **输入**：本文档第二、三节 + 切片 4 交接说明。

   **执行任务**：

   1. 改造 `SubmissionSettingsAdapter.listDataSources()`：彻底移除 Mock / 示例数据，改为读取全局真实 `BusinessDataDefinition` 列表。
   2. 升级集团填报 `BusinessConfiguration` / `BusinessConfigDialog`：
      - 下拉选项规范：主文案展示业务语义名称（如 `焊接量`、`板材入库量`、`型材入库量`），右侧灰字小标签展示 **`表名 · 统计方式`**，失效项带红标 **`待重绑`**，不展示 `tbl_xxx` / `fld_xxx`；
      - 引用失效兜底态：若原引用的 `dataDefinitionId` 已不存在，明确提示“原数据来源已删除，请重新选择”；
      - 选中后显示**只读来源摘要**（连接名、表名、日期列、数值列、统计方式、绑定状态）；
      - 提供**模块内一键测试取数**（含可折叠前 20 条命中明细、无数据态及脱敏错误态）；
      - 提供**前往全局设置维护/修复**快捷入口，并在跳转前做**防丢状态保护**（检测未保存改动提示先保存，或允许先保存草稿态填报位置）；
      - 严格保持“数据来源”与“填报位置（腾讯文档 / 日期轴 / 两点标定 / Playwright / 写入核查）”完全解耦。
   3. 端到端真实验证（严格遵守测试隔离规则）：
      - **正式表只读验证**：跑通全局定义 → 集团填报选择绑定 → 选业务日期测试取数 → React 显示真实汇总与前 20 条明细（不修改正式表结构）；
      - **副本表抗压验证**：在 Teable 测试副本表上实测新增无关列、修改已绑定字段名、删除已绑定字段，验证连接保存正常、改名自动刷新显示名、删列单条降级为 `NeedsRebind` 且重绑后恢复。
   4. 清理确认无消费者的死代码（若仍有旧消费者则保留并记录），确认 `DatabaseViewerPage` 编译与现有功能零退化，整理其后续接入新数据层的迁移清单。
   5. 运行全套验证：前端专项测试、.NET 测试、Bridge 测试、相关浏览器测试、项目完整 verify，以及 `git diff --check`。

   **明确不做**：不重写或迁移 `DatabaseViewerPage`，不修改 `Production` / `stable` 分支，不修改正式 Teable 表结构，不擅自 commit/push。

   **验收标准**：

   - 全链路真实跑通，集团填报页完全脱离 Mock；
   - 既有共享文档填报（会话、Sheet 定位、两点标定、Playwright、写入核查）与 `DatabaseViewerPage` 零回归；
   - 全部测试与 verify 通过，`git diff --check` 无异常，无无关文件改动。

   ## 五、本里程碑明确不做（全局范围红线）

   1. 不实现第二个具体数据库驱动（PostgreSQL / MySQL / 飞书多维表格等留待后续按 `IDataProvider` 插件扩展）；
   2. 不绕过 Teable API 直连 PostgreSQL 执行 SQL，不做 SQL 编辑器；
   3. 不做行级复杂条件构建器、任意公式语言或低代码查询平台；
   4. 不新增 SQLite，不将 Metis 本地业务配置写回 Teable；
   5. 不嵌入 Teable iframe，不重做 Teable；
   6. 本轮不迁移或重写 `DatabaseViewerPage`；
   7. 不重写整个 Group Submission 页面，不改动腾讯文档定位与写入核查链路；
   8. 不对稳定版做热修，不在开发分支触碰 `Production` / `stable` / `release` 分支代码；
   9. 不在稳定版正在使用的正式 Teable 表上做改名或删列测试。

   ## 六、最终交付汇报清单（切片 5 完成后提交）

   1. 最终落地的数据库无关架构与 `IDataProvider` 核心契约；
   2. `SaveSettingsConnectionAsync` 与 `ValidateAsync` 调用链拆解前后对比，以及副本表新增列、改名、删列实测结果；
   3. 稳定版免热修共存策略、独立 JSON 文件落盘路径与历史配置懒迁移实现细节；
   4. 保留、重构、删除的代码清单及理由；
   5. `TeableDataProvider` 中由服务端执行的能力 vs Provider 内兜底的逻辑及原因；
   6. `BusinessDataDefinition`、`QueryDefinition`、`DataQueryResult` 最终模型字段；
   7. 正式表只读纵向切片跑通的业务指标与实测取数结果；
   8. 全部测试与完整 verify 结果；
   9. `DatabaseViewerPage` 后续迁移建议清单及其他遗留项；
   10. `git status -sb` 最终状态。