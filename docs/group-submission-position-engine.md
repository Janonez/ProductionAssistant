# 集团填报：通用表格定位引擎规范（现状归档）

> 状态：**现状归档**（切片 A1–A4、S0 帧底座加固与 S2 写权限预检/分块护栏/单层持久化均已实施完成）。
> 定位：只读识别、定位与核对引擎规范；执行内核写入、目标格原值冲突授权、首页工作台与飞书渠道见 [集团填报重构方案](group-submission-refactor-plan.md)。

## 1. 设计原则

| 原则 | 含义 |
|---|---|
| 记“身份”不记地址 | 保存“哪个工作表 × 哪一行（按名称）× 哪一天（按日期表头）× 哪个子列”，不保存 `H35` 或“每天右移 N 列” |
| 一次点击即可录制 | 用户点业务在**任意一天**的数据格，其余由程序推断 |
| 用户只看结果 | 界面不出现“第一点 / 方向 / 步长 / 地址”等概念，只显示范围摘要、权限标签与状态徽章 |
| 只读识别 | 录制、预览、核对全程只读，零改选区、零写数据、不触发保存 |
| 不确定就停 | 任何一步不唯一、对不上或快照分块未就绪，宁可报错要求重录或重试，也不猜 |
| 引擎与页面分离 | 识别/定位是纯函数，输入“表格快照”，可用真实表格样本做离线测试 |

## 2. 典型场景（以当前日报统计表为例）

业务由用户在「业务配置」中结合 Teable 数据目录自由添加（如「下料量」「焊接量」「型材入库量」「板材入库量」等），定位引擎按列/行结构自动适配：

- 上表区块：第 2 行为日期表头，每天占 1 列；多组分组下包含同名公司行。
- 下表区块：第 24 行日期表头每天合并 2 列，第 25 行为二级子表头（「型材」「板材」），同一业务行对应多个指标。

| 示例业务 | 目标行 | 列结构 | 难点 |
|---|---|---|---|
| 下料量 | 第 9 行「下料 → 滨海公司」 | 第 2 行日期，每天 1 列 | 同名行（第 19 行也叫滨海公司） |
| 焊接量 | 第 19 行「焊接 → 滨海公司」 | 同上 | 同上 |
| 型材入库量 | 第 35 行「滨海园区」 | 第 24 行日期合并 2 列，第 25 行「型材」 | 两级列表头 |
| 板材入库量 | 第 35 行「滨海园区」 | 同上，子列「板材」 | 同一行两个业务 |

工作表按月命名：`下料、焊接（26年12月）`（或全年一张固定表）。

## 3. 核心模型：单元格身份

把统计表看作“行表头 × 列表头”的交叉。一个目标格的身份：

```ts
type CellIdentity = {
  version: 1
  sheet: { template: string; sample: string }   // '下料、焊接（{yy}年{M}月）'；全年一张表时为常量
  axis: 'columns' | 'rows'                      // 日期横排（沿列展开）/ 日期竖排（沿行展开）
  date: { format: string; span: number; offset: number } // 日期写法；日期格合并宽度；目标在合并内的偏移
  crossLabels: string[]   // 日期表头与目标格之间的子表头，如 ['型材']；可为空
  pathLabels: string[]    // 目标所在行（或列）的名称路径，如 ['下料', '滨海公司', '吨']
  evidence: { date: string; address: string; sheet: string } // 录制时的点击证据，仅用于诊断
}
```

- `crossLabels` 存在时按子表头选列；为空时才用 `offset`。
- `pathLabels` 带上分组名，天然区分两个「滨海公司」。
- 第 4 节、第 5 节的算法对 `axis` 对称：日期竖排的表只是行列互换。

### 位置模式

| 模式 | 来源 | 说明 |
|---|---|---|
| `identity`（默认） | 一次点击自动识别 | 按身份定位，抗插行插列、跨月 |
| `fixed`（兜底） | 识别失败时“再点明天的格子” | 沿用两点推算，界面提示“表格结构变化后需重录” |

## 4. 识别算法（录制时，一次点击 → 身份）

输入：点击格坐标 + 所在工作表的**只读完整快照**（显示文字与合并区域，并校验底层分块加载完整）。

```mermaid
flowchart TD
  A["点击格 (r, c)"] --> B{"点的是数据格？"}
  B -->|"是日期/文字表头"| X1["提示：请点要填数的格子"]
  B -->|是| C["沿列向上找第一个日期格"]
  C -->|找到| D["校验日期行：同行≥2个递增日期"]
  C -->|未找到| C2["沿行向左找（日期竖排）"]
  C2 -->|找到| D
  C2 -->|未找到| X2["退回 fixed：再点明天的格子"]
  D --> E["记录 format / span / offset - 中间文字格进 crossLabels"]
  E --> F["沿另一方向收集名称 → pathLabels"]
  F --> G["工作表名 → template"]
  G --> H{"往返校验：用身份定位录制日期是否唯一且等于点击格？"}
  H -->|是| OK["录制成功"]
  H -->|否| X3["提示：该行无法唯一识别 → 退回 fixed"]
```

### 4.1 合并格
读取任一格时取其所在合并区域左上角的值（“有效值”）。日期表头 `F24:G24` 对 F、G 两列都显示 `2026年12月1日`。

### 4.2 日期识别
- 先做规范化：全角转半角，去掉空白和星期后缀，比如「12月1日(一)」→「12月1日」。
- 支持的写法：`yyyy年M月d日`、`M月d日`、`yyyy-M-d`、`yyyy/M/d`、`M/d`、`M-d`、`d日`。表格里存成日期序列号的，按显示出来的文字识别。
- **只写数字**（如 1、2、3）时，只有同一行至少 3 个格子是 1–31 内的连续递增数字，才认作日期，避免把数据误认成日期。
- 只有月和日、没有年份时，从工作表名或当前业务日期补出年份。
- 校验日期行：同一行里至少有 2 个可识别、递增、写法一致的日期，才确认是日期表头。
- `span`：相邻两个不同日期在列上的间距（合并宽度），在示例里分别是 1 和 2。

### 4.3 子表头 `crossLabels`
在日期行与目标行之间，取目标列上的文字格，从上到下排列，例如第 25 行的「型材」。纯数字格跳过。

### 4.4 名称路径 `pathLabels`
- 在目标行上，从日期区块的起始列往左收集，直到第 1 列。
- 取每个格子的有效值，丢掉空白格和纯数字格，连续重复的只留一个（合并格会让同一文字连续出现），最后按从左到右排列。
- 示例结果：第 9 行为 `['下料', '滨海公司', '吨']`，第 35 行为 `['滨海园区', '吨']`。

### 4.5 工作表模板
- 从当前工作表名里识别年和月，换成占位符，例如「（26年12月）」→「（{yy}年{M}月）」。
- 名称里没有日期时，模板就是一个固定名称，即全年共用一张表。

## 5. 定位算法（核对 / 每次定位时，身份 + 日期 → 地址）

1. **选工作表**：用模板生成当月表名，必须**唯一存在**。
2. **找行**：在快照里找出名称路径 `pathLabels` 与身份**完全一致**（规范化后）的行。找不到报 `RowNotFound`，多于一行报 `RowAmbiguous`。
3. **找日期**：从这一行往上找最近的日期行。在日期行里找显示**目标日期**（按记录的写法）的格子，并展开它的合并范围。找不到报 `DateNotFound`，找到多个报 `DateAmbiguous`。
4. **选子列**：在合并范围内，选子表头与 `crossLabels` 一致的那一列。子表头为空时，按 `offset` 选列。都对不上报 `SubHeaderMismatch`。
5. **往返校验**：从定位到的格子重新识别一次身份，必须和保存的身份一致。不一致报 `IdentityMismatch`。
6. 返回 `{ sheet, address }`。任何一步出错都**不写入**，界面显示能看懂的原因（见第 7 节）。

> 这样插行、插列、新增“本月累计”列、周末空列、换月份都不受影响；只有业务名称或表头文字本身被改了，才需要重新录制。
>
> **注**：阶段 B/C/D 的填报执行顺序（写入前复核、防重放脱帧状态机、零值与云端保存确认、目标格已有不同内容时的先问再写授权弹窗及飞书渠道扩展）均独立收敛在 [集团填报重构方案](group-submission-refactor-plan.md)。

## 6. 已落地的用户流程与界面约定

### 6.1 入口
- 「业务配置」支持批量管理与单个/批量录制入口：新增业务后可「添加并录制位置」，未录制或已失效列表提供「录制填写位置」，列表顶部提供「核对位置」统一刷新全量位置范围与写权限。
- 每个业务行菜单保留「重新录制位置」「编辑」「删除」。
- 网页配置未完成或未登录时，录制与核对入口不可用，并提示「请先完成网页配置并登录」。

### 6.2 录制中（在文档窗口里完成，不切回软件）
1. 软件通过 [position-recorder.cjs](../src/ProductionAssistant.App/Assets/TencentSheet/position-recorder.cjs) 将文档窗口切到前台，由 [frame-guard.cjs](../src/ProductionAssistant.App/Assets/TencentSheet/frame-guard.cjs) 守卫子帧生命周期，切换至对应工作表并忽略滚动条/边缘误触。
2. 文档顶部提示条显示当前步骤、上一步、跳过与 Esc 取消。
3. 用户点击数据格，程序监听选区变化（不需要再点“记住”），在提示条即时回显人话识别结果并在约 1 秒后自动进入下一步；点到表头或空白区会提示并停留在当前步。
4. 录制中途发生瞬态 iframe 重建时，`tick()` 最多连续自愈重寻帧 3 次并补注提示条，不直接中断会话。

### 6.3 范围核对、写权限预检与单层展示（S2 现状）
- **文档内展示**：已取消单元格上层 Canvas 画框覆盖层，仅在文档右上角固定展示「填写范围核对」卡片，同步列出各业务起止格、跨月/间隔与写权限标签。
- **预览选期**：下个月工作表已建好时优先预览下月第一天以验证跨月换表；当日不在表内时改用当前月最近可用日。
- **录制确认弹窗**：顶部展示写权限预检汇总，行内展示目标表、起止格、匹配天数/缺漏日期及 `可写入` / `文档只读` / `区域受保护` / `受保护 · 待核验` / `写权限未确认` 徽章；存在只读或受保护项时仍允许「确认保存」位置。
- **软件内列表两行布局**：录制「确认保存」与列表「核对位置」均直接通过 `businessPositions` 将核对结果持久化至 `position.verification`，列表统一为唯一两行模板（第 1 行：业务名称 + 单一状态徽章；第 2 行：数据来源摘要与已落盘的范围/权限或错误说明），不再保留双徽章叠加、独立「收起核对」按钮或第二层预览面板。

### 6.4 兜底（识别失败时）
- 提示条改为：「这张表没找到日期表头，请再点一下**明天**这个业务的格子」。
- 两次点击后按固定间隔推算，标记为 `fixed` 模式，在文案中提示「表格结构变化后需重录」。

## 7. 用户可见文案（错误码 → 人话）

| 错误码 | 用户看到 |
|---|---|
| `NotDataCell` | 请点要填数的格子，不要点表头 |
| `DateAxisNotFound` | 没找到日期表头，请再点一下明天这个业务的格子 |
| `RowAmbiguous`（录制时） | 这一行和其他行名称相同，无法区分，将按固定间隔定位 |
| `SheetMissing` | 没找到目标月份工作表（如「下料、焊接（27年1月）」），请确认文档已建好本月表 |
| `RowNotFound` | 表中找不到对应业务行，表头可能被修改，请重新录制 |
| `DateNotFound` | 表中找不到目标日期所在列 |
| `SubHeaderMismatch` / `IdentityMismatch` | 表格结构与录制时不一致，已停止定位，请重新录制 |
| `SnapshotIncomplete` | 表格数据分块尚未加载完整（列出缺块区间），请确认表格已完全加载后重试 |

## 8. 真实架构与接口契约（现状）

### 8.1 模块分层

```mermaid
flowchart LR
  subgraph Page["文档页面层（Assets/TencentSheet/*.cjs）"]
    FG["frame-guard.cjs：isTransientFrameError / retryFrameRead / resolveDocumentFrames"]
    BR["browser.cjs + grid-snapshot.cjs：分块账本 / 缺块主动加载 / SnapshotIncomplete 护栏"]
    PM["permissions.cjs：只读文档权限与保护区预检"]
    PR["position-recorder.cjs：选区监听 / 提示条 / 右上角核对卡片"]
  end
  subgraph Engine["纯函数引擎（position-engine.cjs）"]
    I["identify(grid, cell) → CellIdentity"]
    L["locate(grid, identity, date) → address | error"]
    P["parseDate / sheetTemplate / locateFixedPosition"]
  end
  subgraph Backend["C# 持久化与契约（GroupSubmissionConfigurationStore.cs）"]
    ST["position.verification 单层持久化 + 实时计算只读 readiness"]
  end
  subgraph UI["前端（features/group-submission）"]
    AD["position-adapter.ts + BusinessConfiguration / BusinessPositionField（两行布局）"]
  end
  FG --> BR & PM & PR
  BR --> I & L
  PM --> PR
  PR -->|5 个只读 Bridge 操作| AD
  AD -->|businessPositions| ST
```

- [browser.cjs](../src/ProductionAssistant.App/Assets/TencentSheet/browser.cjs) 在 `adoptPage` 挂载只读分块追踪器（监听 `/dop-api/opendoc` 与 `/dop-api/get/sheet` 的 `block_start_col`/`block_end_col` 与工作表标识）；[grid-snapshot.cjs](../src/ProductionAssistant.App/Assets/TencentSheet/grid-snapshot.cjs) 结合 `dataCenterService.getIsLoaded` 与分块账本计算缺块清单，缺块时只读主动触发加载（`loadSheetData` / `scrollApi.scrollByPixel` 并严格恢复滚动与零改选区），15 秒内仍缺块抛出 `SnapshotIncomplete`。
- [permissions.cjs](../src/ProductionAssistant.App/Assets/TencentSheet/permissions.cjs) 优先依据 `protection === 'unprotected'` 与 `eligibility === 'eligible'` 判 `writable`，已证实受保护不可写标为 `protected`（`protected-read-only`），命中保护区且 15 秒特权缓存缺失/过期标为 `protected`（`range-privilege-unverified`），避免强刷用户有头页或受 15 秒缓存失效误伤；未确认状态优雅降级为 `unknown`。

### 8.2 Bridge 操作与前端适配器

实际落盘的 5 个只读 Bridge 操作（经 `OperationDispatcher.TencentSheet.cs` → `StdioHost.cs` → `runner.cjs`）：
- `tencentSheet.positionRecordStart`
- `tencentSheet.positionRecordStatus`
- `tencentSheet.positionRecordAction`
- `tencentSheet.positionRecordCancel`
- `tencentSheet.positionPreview`（支持 `clear: true` 清理提示卡片）

前端统一经 [position-adapter.ts](../src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/position-adapter.ts) 的 `SubmissionPositionAdapter`（`startRecording` / `pollRecording` / `sendAction` / `cancelRecording` / `previewPositions` / `clearPreview`）调用，完整类型定义见 [business-configuration.types.ts](../src/ProductionAssistant.App/Assets/Prototype/src/features/group-submission/business-configuration.types.ts)。

### 8.3 持久化契约（`GroupSubmissionConfigurationStore.cs`）
- `GroupSubmissionPosition` 支持 `unconfigured`、`invalid` 及 `configured`（`mode: 'identity' | 'fixed'`），并支持可选持久化字段 `verification: GroupSubmissionPositionVerification?`（仅保存工作表名、起止日期/地址、间距文本、匹配天数/缺漏日期、跨月标记、`permission` 与 `error` 摘要，不存业务数值）。
- 文档 `Id` 或 `Revision` 变更时，已配置的 `position` 在读取视图自动标为 `invalid` 并丢弃过期 `verification`；无 `verification` 字段的旧版 `configured` 配置向下兼容正常读取。
- `groupSubmission.getConfiguration` 与 `groupSubmission.saveConfiguration` 返回只读实时计算的 `readiness`（见 [group-submission-refactor-plan.md](group-submission-refactor-plan.md) 切片 S3），不落盘至 `group-submission-configuration.json`。

## 9. 适用范围

**支持**
- 日期横排或竖排。
- 日期格合并多列或多行，下面带一级或多级子表头。
- 多个分组下出现同名行。
- 每月一张表，或全年一张表。
- 中间夹着空列、合计列、累计列。
- 同一行有多个业务；超过 32 列（`AF` 列以后）的跨分块宽表。

**第一版不支持**（识别时报错，退回固定间隔或提示人工处理）
- 每天一张工作表。
- 日期只写在标题里，没有日期表头。
- 目标格和日期表头不在同一个区块里（比如日期表头在另一张工作表）。
- 透视表、筛选后隐藏行列造成的错位。

**后续扩展**
- 名称相近时自动推荐位置（需用户确认，不自动保存）。
- 企微文档域（`doc.weixin.qq.com`）分块识别与权限预检专项适配。

## 10. 验证覆盖（已接入自动化）

| 层级 | 覆盖文件 |
|---|---|
| 引擎单元测试与往返测试 | [check-position-engine.cjs](../tests/tencent-sheet/check-position-engine.cjs) |
| 页面快照与分块完整性测试 | [check-grid-snapshot.cjs](../tests/tencent-sheet/check-grid-snapshot.cjs) |
| 帧生命周期与脱帧自愈测试 | [check-frame-detached.cjs](../tests/tencent-sheet/check-frame-detached.cjs) |
| 写权限预检与录制会话测试 | [check-permissions.cjs](../tests/tencent-sheet/check-permissions.cjs)、[check-position-recorder.cjs](../tests/tencent-sheet/check-position-recorder.cjs) |
| 持久化与后端 `readiness` 契约 | [GroupSubmissionConfigurationTests.cs](../tests/ProductionAssistant.Tests/GroupSubmissionConfigurationTests.cs) |
| 前端配置与 UI 交互测试 | Vitest `features/group-submission/*.test.*`、[check-business-configuration.cjs](../tests/tencent-sheet/check-business-configuration.cjs) |

## 11. 实施切片状态

| 切片 | 内容 | 状态 |
|---|---|---|
| A1 可行性实验 | 页面层只读读取快照：显示文字、合并区域、隐藏行列 | 已完成（真机验收） |
| A2 纯函数引擎 | 日期解析、`identify`、`locate`、工作表模板与往返测试 | 已完成（真机验收） |
| A3 页面录制会话 | 选区监听、提示条步骤、5 个只读 Bridge 操作 | 已完成（真机验收） |
| A4 前端替换 | `position-adapter.ts` 接入与录制确认交互 | 已完成（真机验收） |
| S0 帧底座加固 | 统一 `frame-guard.cjs`、无枚举登录扫描与录制脱帧自愈 | 已完成（`verify.ps1` 通过） |
| S2 预检与单层持久化 | 分块完整性与 `SnapshotIncomplete`、写权限预检、右上角核对卡片、`position.verification` 两行布局 | 代码与 `verify.ps1` 已完成（待真机复核） |

> 后续填报执行内核（B1/B2）、首页工作台与历史记录（C1/C2）、自动调度与外部授权渠道（D1/D2）见 [集团填报重构方案](group-submission-refactor-plan.md)。

## 12. 已定事项

| 事项 | 结论 |
|---|---|
| 业务拆分 | 业务按 Teable 目录自由配置（例如入库可拆成「型材入库量」「板材入库量」两个业务） |
| 目标格已有不同内容 | 先问再写；具体冲突授权流程与飞书渠道见 [集团填报重构方案](group-submission-refactor-plan.md) |
| 快照读取范围 | 从第 1 行、第 1 列读到目标格并校验分块完整，不截断宽表列数 |
| 预览日期 | 下个月的表已建好时，优先预览下个月第一天 |
