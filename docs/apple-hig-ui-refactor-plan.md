# ProductionAssistant（Metis）前端纯 Apple HIG 统一重构与 WinUI 剔除蓝图

> **当前状态**：**全部收官（Phase 1 → Phase 2 → Phase 3 W1–W5 已全部完成；纯 Electron + React + Tailwind CSS v4 + shadcn/ui + .NET 8 WinExe Sidecar 架构正式落地）**  
> **路线决策**：经 Electron 真机决策，**彻底放弃 Liquid Glass（液态玻璃、SVG 折射滤镜、`backdrop-filter` 透镜、`liquid-glass-react`）特效**，转向 **「纯正 Apple HIG（表面明度分层 + 苹果系统蓝 + 弱发丝线边框 + 原装 shadcn/ui）+ 统一全站未重构前端模块 + 最终彻底剔除 WinUI / WebView2 残留」**。  
> **核心技术栈**：Electron（`pa://app` 统一 Chromium 渲染内核）+ React 19 + Tailwind CSS v4 + shadcn/ui + `.NET 8 Sidecar`

---

## 1. Phase 1 锁定基线与总阶段路线

### 1.1 Phase 1 已锁定的纯正 Apple HIG 底座（严格保留）
- **纯视觉语义令牌**：[hig-tokens.css](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/styles/hig-tokens.css) 与 [shadcn-theme.css](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/styles/shadcn-theme.css)
  - **表面明度分层**：浅色画布 `#F4F5F8` / 实心卡片 `#FFFFFF` / 静默侧栏 `rgba(243,244,247,0.78)` / 凹陷控件槽 `rgba(15,23,42,0.045)`；深色画布 `#121215` / 实心卡片 `#1D1D20` / 静默侧栏 `rgba(22,22,26,0.78)` / 凹陷控件槽 `rgba(255,255,255,0.068)`。
  - **苹果系统蓝与语义色**：主强调色 Light `#007AFF` / Dark `#0A84FF`（已彻底清除历史橙色残余），语义状态色（绿/蓝/琥珀/红）配套圆点与文字提示，数字统一 `tabular-nums`。
  - **弱发丝线与同心圆角**：`--hig-hairline`（`rgba(15,23,42,0.08)` / `rgba(255,255,255,0.095)`）与 `--hig-card-shadow` 替代重边框；卡片 `18px` / 内单元格 `10px` / 浮层 `16px`。
  - **无障碍底线**：支持 `:root.reduce-transparency`、`prefers-reduced-transparency: reduce`、`prefers-contrast: more`、`prefers-reduced-motion: reduce`。
- **Electron 原生标题栏联动**：[main.js](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.Desktop/main.js) 保持透明 `titleBarOverlay`（`color: '#00000000'`）与浅/深色 `symbolColor`（`#1D1D1F` / `#F5F5F7`）实时同步。
- **原装外壳与基础组件**：原装 [AppLayout.tsx](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/components/layout/AppLayout.tsx)、[OperationSidebar.tsx](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/components/layout/OperationSidebar.tsx)、[ThemeProvider.tsx](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/components/layout/ThemeProvider.tsx) 及 `src/components/ui/` 下全部官方 `shadcn/ui` 组件。
- **测试基础设施**：[vitest.config.ts](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/vitest.config.ts) 并发 CSS 解析排除策略与 [App.test.tsx](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/app/App.test.tsx) 稳定夹具。

### 1.2 三阶段总路线与设计红线
| 阶段 | 主题 | 核心目标 | 门禁 |
| --- | --- | --- | --- |
| **Phase 1（已完成）** | 去玻璃、锁基线、双盘点 | 卸载 `liquid-glass-react`，清除全部液态玻璃源码/CSS/令牌，锁死纯 HIG 基线，输出全仓两份盘点清单 | `verify.ps1 -SkipRestore` 全绿 |
| **Phase 2（P0 → P3，已完成）** | 前端全站模块统一重构 | 按优先级消除“盒子套盒子”、重边框、硬编码色值与非 shadcn 控件；逐步消除 `.pa-legacy-content` 浅色隔离壳与遗留 CSS | 分批单页编码，浅/深色真机冒烟 + `verify.ps1` 全绿 |
| **Phase 3（W1 → W5）** | WinUI / WebView2 彻底剔除 | 解耦前端与资产目录、补齐 Sidecar 白名单与打包脚本、切出纯 Electron 发布产物，最终安全删除 `src/ProductionAssistant.App/` 与 WebView2 残留 | 纯 Electron `Development` / `Production` 与 CI 全链路验收通过 |

**Phase 2 通用设计红线**（同步遵守 [前端设计与组件复用规范](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/docs/frontend-ui-standards.md)）：
1. **100% 实心表面分层**：使用 `--background` / `--card` / `--muted`（即画布 / 实心卡 / 凹陷槽）建立层级，**禁止“盒子套盒子”**（如卡片内字段再套 `border` 小方框、弹窗内卡片再套重边框表格）。
2. **优先原装 shadcn/ui**：一律使用 `Button`、`Input`、`Textarea`、`Select`、`Switch`、`RadioGroup`、`Tabs`、`Table`、`Card`、`Dialog`、`AlertDialog`、`DropdownMenu`、`Collapsible`、`Badge`、`Alert`、`Sonner`，禁止手写 `<button>`/`<input>`/`<dialog>` 或裸 Radix 弹窗替代。
3. **清零硬编码色值与局部浅色锁**：所有页面接入 `PageShell` / `PageHeader`（或规范的 `framed` 布局），淘汰 `.pa-legacy-content` 强锁浅色壳，实现全站浅/深色一致；所有数值、日期、计数强制 `tabular-nums`。

---

## 2. 清单 1：前端模块统一清单（全站业务页面 + 遗留 CSS）

前端源码根目录：`src/ProductionAssistant.App/Assets/Prototype/src/`

### 2.1 业务模块逐页盘点与排期（共 11 个模块）

| 优先级 | 模块 / 入口 | 源码文件 | 当前布局模式 | 现存问题诊断（盒子套盒子 / 重边框 / 硬编码 / 非 shadcn） | 统一改造方案 |
| --- | --- | --- | --- | --- | --- |
| **P0** | **数据查询** | `features/database-viewer/DatabaseViewerPage.tsx`（647 行）<br>`RecordLookupCard.tsx`（214 行） | `shell` | 1. `RecordLookupCard` 内部字段按钮仍带 `rounded-lg border`（卡片套格子重边框，空字段加虚线框 `border-dashed bg-muted/20`）<br>2. `main.tsx` 仍导入已废弃的 `database-viewer.css`（19 处 `#e7e5e4`/`#fff` 等硬编码） | 将字段格改为无边框 3/4 列网格（仅悬停显示柔和 `--hig-bg-well` 与复制图标，`tabular-nums`）；从 `main.tsx` 移除并删除 `database-viewer.css` |
| **P0** | **设置弹窗** | `app/SettingsModal.tsx`（358 行）<br>`settings-modal.css`（79 行） | 全局 `Dialog` | 1. 保留自定义 `.settings-switch` 原生 `<button>`（非 shadcn `Switch`）<br>2. 「关于」页硬编码 `"WinUI 3 + WebView2"` 文案与搜索关键词（`L44`/`L331`）<br>3. 未收口外观/透明度本地偏好与纯 Electron 运行时展示 | 将 `.settings-switch` 替换为 shadcn `Switch`；对齐设置分组为极简发丝线层次；按当前宿主展示准确运行容器信息（待 Phase 3 W4 彻底清除 WinUI 文案或改由宿主标识驱动） |
| **P1** | **生产消息** | `features/production-message/ProductionMessagePage.tsx`（331 行） | `shell` | 外壳与左侧输入已迁至 `PageShell`/`Card`/`Textarea`，但右侧结果区仍包裹在 `.production-message-demo.pm-retained` 中，依赖 3,318 行自定义 CSS，含原生 `<input>` / `<input type="radio">`、手写 `.pm-dialog-overlay` 弹窗、`pill-*` 状态胶囊及 36 处硬编码 Hex | 彻底移除 `pm-retained` 与 `pm-dialog`；使用 shadcn `Table`/`Input`/`RadioGroup`/`Dialog`/`Badge`/`Alert` 重写解析核对区与绑定/月计划弹窗；退役 `production-message.css` 与 `production-message-adapter.css` |
| **P1** | **每日焊接** | `features/daily-weld/DailyWeldPage.tsx`（392 行） | `shell` | PR #103 已迁移至 `PageShell` + shadcn，但仍残留局部旧 class（如步骤徽章/原生按钮细节）与未对齐 `--hig-*` 发丝线卡片阴影 | 做轻量化 HIG 收口：核对卡片间距、弱边框与表格 `tabular-nums`，确保无遗留样式类 |
| **P1** | **集团填报** | `features/group-submission/*`<br>（另存在遗留 `features/daily-report/tencent-sheet/TencentSheetPage.tsx`） | `framed` | 设置页已采用 shadcn；`SubmissionWorkbench.tsx` 与 `SubmissionHistory.tsx` 待按既定 **阶段 C1 → C2** 推进；旧入口 `TencentSheetPage.tsx` 及 `tencent-sheet-demo.css`（399 行）/`tencent-sheet.css`（49 行）仍滞留仓库 | C1/C2 落地时直接采用纯 Apple HIG 实心分层卡片与 shadcn `Table`/`Dialog`/`AlertDialog`；确认无路由引用后清理旧 `TencentSheetPage` 与 `tencent-sheet*.css` |
| **P2** | **生产会资料** | `features/production-meeting/ProductionMeetingPage.tsx`（54 行） | `legacy`（锁定浅色） | 使用 `.page.meeting-page`、原生 `<input>`、`<details>`、双 `<section>` 重边框白盒与定制 CSS | 接入 `PageShell` + `PageHeader`；替换为 shadcn `Card` + `Input` + `Collapsible` + `Alert`，支持深浅色，删除 `production-meeting.css` |
| **P2** | **挂网计划** | `features/plan-pdf/PlanPdfPage.tsx`（102 行） | `legacy`（锁定浅色） | 使用 `.page.plan-pdf-page`、裸 `@radix-ui/react-dialog`、原生 `<input>` / `<button>` / `<progress>` / `<details>`、问题卡片嵌套边框 | 接入 `PageShell` + `PageHeader`；替换为 shadcn `Card` + `Input` + `ToggleGroup`/`Tabs`（筛选）+ `AlertDialog` + `Badge`，删除 `plan-pdf.css` |
| **P2** | **机加工统计** | `features/report-center/ReportCenterPage.tsx`（156 行） | `legacy`（锁定浅色） | 使用 `.page.report-center-page`、裸 `@radix-ui/react-dialog`、旧 `DatePicker`、原生 `<button>` 与自定义双栏盒、自定义进度条 | 接入 `PageShell` + `PageHeader`；替换为 shadcn `Card` + `Dialog` + `Input` + `Button` + 统一日期组件，删除 `report-center.css` |
| **P3** | **任务清单** | `features/daily-report/AutomationPage.tsx`（241 行） | `legacy`（锁定浅色） | 使用 `.daily-job-list` / `.daily-job-card` 自定义卡片、手写右键定位菜单、裸 Radix `Dialog`、自定义开关/徽章，深度绑定 `automation.css` 与 `daily-report.css` | 接入 `PageShell` + `PageHeader`；使用 shadcn `Card` + `DropdownMenu` + `Switch` + `AlertDialog` + `Dialog` + `Badge` 统一改造 |
| **P3** | **生产日报** | `MessageTemplatePage.tsx`（191 行）<br>`DailyReportCreateWizard.tsx`（48 行）<br>`ReportTemplateEditor.tsx`（117 行） | `legacy`（锁定浅色） | 内嵌 `iframe srcDoc`（`message-template.html`）+ 原生创建向导 + `daily-report.css`（1,091 行，144 处硬编码 Hex） | 剥离 `iframe srcDoc`，以纯 React + shadcn `Dialog` / `Card` / `FieldPill` / Tiptap 编辑器统一接入浅/深色主题 |
| **P3** | **原材料入库** | `notion-fill/NotionFillPage.tsx`（298 行）<br>`NotionFillCreateWizard.tsx`（54 行） | `legacy`（锁定浅色） | 内嵌 `iframe srcDoc`（`notion-fill.html`）+ 原生创建向导 + `notion-fill.css`（14 处 Hex）+ `daily-report.css` | 剥离 `iframe srcDoc`，改为纯 React + shadcn 表单/映射表格，淘汰 `notion-fill.css` |

> 注：`group-submission` 既定功能排期（C1 → D1 → C2 → D2）与其余老模块重构的先后节奏，由用户拍板后依次推进；在各自编码前均先按本表清单核对。

### 2.2 遗留自定义 CSS 文件盘点与退役计划

除现代底座 [hig-tokens.css](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/styles/hig-tokens.css)（342 行，去玻璃后约 218 行）、[shadcn-theme.css](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/styles/shadcn-theme.css)（48 行）与 [shadcn-shell.css](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/Assets/Prototype/src/styles/shadcn-shell.css)（40 行）外，仓库中尚存 **22 个** `src/*.css` 文件（均在 `main.tsx` 顶部全局导入）：

| 文件名 | 行数 | 硬编码 Hex / RGBA | 当前归属 / 问题 | 计划清理时机 |
| --- | ---: | ---: | --- | --- |
| `database-viewer.css` | 29 | 19 / 0 | `DatabaseViewerPage` 已全面采用 Tailwind + shadcn，本文件为死样式且含旧 `#e7e5e4`/`#fff` | **P0 立即删除** |
| `settings-modal.css` | 79 | 0 / 0 | `SettingsModal` 局部 `@scope` 布局与自定义 `.settings-switch` | **P0 精简**（移除 `.settings-switch`） |
| `production-message.css` | 2,999 | 34 / 11 | 生产消息全套旧样式（含大量固定色值与重边框） | **P1 随生产消息重构删除** |
| `production-message-adapter.css` | 319 | 2 / 8 | `production-message.css` 与 shadcn 外壳的过渡桥接补丁 | **P1 随生产消息重构删除** |
| `tencent-sheet-demo.css` | 399 | 15 / 2 | 旧版腾讯表格演示样式 | **P1 核对无引用后删除** |
| `tencent-sheet.css` | 49 | 6 / 0 | 旧 `TencentSheetPage.tsx` 样式 | **P1/P3 随旧页退场删除** |
| `production-meeting.css` | 13 | 0 / 0 | 生产会资料旧页样式 | **P2 随生产会资料重构删除** |
| `plan-pdf.css` | 23 | 0 / 0 | 挂网计划旧页样式 | **P2 随挂网计划重构删除** |
| `report-center.css` | 67 | 0 / 0 | 机加工统计旧页样式 | **P2 随机加工统计重构删除** |
| `daily-report.css` | 1,091 | 144 / 0 | 任务清单/生产日报/原材料入库大杂烩样式，硬编码颜色极重 | **P3 随自动化旧页重构删除** |
| `automation.css` | 127 | 21 / 0 | `AutomationPage` 旧卡片/菜单样式 | **P3 随任务清单重构删除** |
| `notion-fill.css` | 32 | 14 / 0 | 原材料入库旧样式 | **P3 随原材料入库重构删除** |
| `calendar.css` | 29 | 19 / 0 | 旧日历组件硬编码色值（仅旧页面使用） | **P3 随旧 `DatePicker` 替换后删除** |
| `workflow.css` | 29 | 24 / 0 | 旧步骤条/状态样式 | **P3 随旧页清零删除** |
| `field-pill.css` | 21 | 0 / 0 | `FieldPill` 样式（评估转为 Tailwind 类或保留极简语义） | **P3 评估迁移** |
| `control-refinements.css` | 69 | 3 / 0 | 旧控件微调补丁 | **P3 随旧页清零删除** |
| `styles.css` | 80 | 10 / 3 | 旧全局基线（`--canvas: #fafaf9`、`corner-shape: squircle`、`.surface`/`.primary`） | **P3 随 `.pa-legacy-content` 清零删除** |
| `polish.css` | 67 | 0 / 0 | 强设 `:root { --font-body: 16px; --control-height: 44px }` 与全局 `button/input` 字体覆盖，污染桌面紧凑排版 | **P3 随旧页清零删除**（P1/P2 期间禁止新增页面受其影响） |
| `layout.css` | 3 | 0 / 0 | 旧三行布局补丁 | **P3 删除** |
| `skeleton.css` | 12 | 2 / 0 | 旧骨架屏色值（`LoadingSkeleton` 已有 shadcn `Skeleton`） | **P3 删除** |
| `typography.css` | 12 | 0 / 0 | 本地字体 `@font-face` / `--font-ui` 变量声明 | **保留并并入 `styles/hig-tokens.css` 或 `shadcn-theme.css`** |
| `operation-sidebar.css` | 82 | 9 / 0 | Electron 标题栏几何（保留）+ `[data-winui]` 兼容 + `.pa-legacy-content` 浅色隔离 | **P3 移除 `.pa-legacy-content`；Phase 3 W4 移除 `[data-winui]`** |

---

## 3. 清单 2：WinUI / WebView2 剔除审计清单（只审计，Phase 1 暂不删除）

### 3.1 全仓 WinUI / WebView2 残留资产盘点

1. **解决方案与 WinUI 工程配置**：
   - [ProductionAssistant.sln](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/ProductionAssistant.sln)：包含 `ProductionAssistant.App`（`src\ProductionAssistant.App\ProductionAssistant.csproj`）
   - [ProductionAssistant.csproj](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.App/ProductionAssistant.csproj)：配置 `<UseWinUI>true</UseWinUI>`、`<WindowsAppSDKSelfContained>true</WindowsAppSDKSelfContained>`、`Microsoft.WindowsAppSDK 1.8.250907003`、`CopyWinUIResourcesToPublish`（`.xbf` / `.pri`）及业务资产复制。
2. **WinUI / WebView2 C# 桌面宿主源码**（均位于 `src/ProductionAssistant.App/`）：
   - `App.xaml`、`App.xaml.cs`、`MainWindow.xaml`、`MainWindow.xaml.cs`、`app.manifest`
   - `PrototypeBridge.cs`、`Controls/SkeletonShape.cs`
   - `Pages/PrototypePage.xaml`、`Pages/PrototypePage.xaml.cs`（WebView2 宿主、虚拟主机映射 `prototype.production-assistant.local`）
   - `Services/PrototypeWebViewRuntime.cs`
3. **Core / Bridge / Infrastructure 中的旧宿主兼容代码**：
   - [PrototypeBridgeProtocol.cs](file:///d:/zhang/工作/ChatGPT/ProductionAssistant/src/ProductionAssistant.Core/Models/PrototypeBridgeProtocol.cs)：`DocumentUrl = "https://prototype.production-assistant.local/index.html"`、`IsTrustedPrototypeSource`、`BuildDocumentUrl`（仅服务于 WebView2 `CoreWebView2`；Electron 自行使用 `pa://app/index.html` 与 `lib/router.js`）。
   - `src/ProductionAssistant.Bridge/OperationDispatcher.cs`：存在 `IBridgeHost.GetWindowHandle()` 路径及 WebView2 `WebMessageReceived` 异步弹窗注释（`L42`）。
   - `src/ProductionAssistant.Infrastructure/Services/DesktopFilePicker.cs`：Win32 COM `IFileDialog` 原生弹窗实现（Electron 已改用 `dialog.showOpenDialog` 直接接管 `plan.pickFolder` / `meeting.pickFile`）。
4. **前端宿主双轨适配与旧文案**：
   - `src/ProductionAssistant.App/Assets/Prototype/src/bridge/webview.ts`：`window.chrome?.webview` 优先判断与分支。
   - `src/ProductionAssistant.App/Assets/Prototype/src/components/layout/AppLayout.tsx`：`hasNativeTitleBar`（检测 `https://prototype.production-assistant.local`）与 `data-winui` 属性。
   - `src/ProductionAssistant.App/Assets/Prototype/src/operation-sidebar.css`：`.pa-shell-theme[data-winui='true'] { --host-titlebar: 48px; }`。
   - `src/ProductionAssistant.App/Assets/Prototype/src/app/SettingsModal.tsx`：`L44`、`L331` 硬编码 `"WinUI 3 + WebView2"`。
   - `tests/tencent-sheet/check-ui.cjs`：`L41` Mock 注入 `window.chrome = { webview: ... }`（而非 `window.paHost`）。
5. **.NET 测试项目残留**：
   - `tests/ProductionAssistant.Tests/PrototypeDocumentUrlTests.cs`（测 `https://prototype.production-assistant.local` URL 构建）
   - `tests/ProductionAssistant.Tests/DesktopFilePickerTests.cs`（测 WinUI 路径下的 COM 文件对话框）
   - `tests/ProductionAssistant.Tests/ArchitectureTests.cs`（引用与协议检查）
6. **构建、CI、Git 配置与文档**：
   - `scripts/verify.ps1`：`L9`/`L10`/`L92`–`L100`（`dotnet publish src\ProductionAssistant.App\ProductionAssistant.csproj` 生成 `deployments\development` 与 `deployments\production`）
   - `.github/workflows/ci.yml`：缓存路径 `src/ProductionAssistant.App/Assets/Prototype/package-lock.json`
   - `.gitignore` / `.gitattributes`：针对 `src/ProductionAssistant.App/Assets/Prototype/dist` 的特例规则
   - `AGENTS.md`、`PLAN.md`、`README.md`、`STATUS.md`、`docs/electron-host-design.md`

### 3.2 关键依赖边界核查结论

经逐文件审计，当前后端与 Electron 主进程的真实运行链为：

```text
ProductionAssistant.Desktop (Electron main.js / preload.js)
  ├── 静态资源：pa://app → 前端 dist 快照（当前位于 src/ProductionAssistant.App/Assets/Prototype/dist）
  ├── 对话框/主题/窗口：main.js 原生处理 app.ready / app.theme / plan.pickFolder / meeting.pickFile
  └── 业务通道：stdin/stdout JSON-RPC → ProductionAssistant.Sidecar.exe
        ├── 引用 ProductionAssistant.Bridge
        │     ├── 引用 ProductionAssistant.Core
        │     └── 引用 ProductionAssistant.Infrastructure（ClosedXML, DPAPI, schtasks, Playwright/Node runners）
        └── 不引用 ProductionAssistant.App，零引用 Microsoft.WinUI / Microsoft.WindowsAppSDK
```

**核心结论**：代码编译层已彻底解耦，但**直接删除 `src/ProductionAssistant.App/` 会导致 6 处运行时/构建断裂**，剔除前必须逐一迁出或补齐：

1. **前端源码与产物目录寄生在 `App/Assets/Prototype/`**：
   - 被 `Desktop/lib/environment.js`、`Desktop/scripts/prepare-renderer.js`、`Desktop/test/environment.test.js`、`verify.ps1`、`ci.yml`、`.gitignore`、`.gitattributes`、`tests/tencent-sheet/check-ui.cjs`、`scripts/check-electron-*.cjs`、`scripts/measure-electron-startup.cjs` 直接依赖。
2. **TencentSheet 资产寄生在 `App/Assets/TencentSheet/`**：
   - `ProductionAssistant.Sidecar.csproj` 使用 `<Content Include="..\ProductionAssistant.App\Assets\TencentSheet\..." />` 拷贝到输出目录；`verify.ps1` 与 `tests/tencent-sheet/*.cjs` 也硬编码指向此目录。
3. **ReportCenter 资产在 Sidecar 中存在打包遗漏（高风险发现）**：
   - `Assets/ReportCenter/finereport-runner.cjs` 目前仅在 `ProductionAssistant.csproj` 中配置了 `CopyToOutputDirectory`，**`ProductionAssistant.Sidecar.csproj` 并未包含该文件**。当前全靠 `FineReportCollector.cs`（`L96`）回退读取仓库源码路径 `src/ProductionAssistant.App/Assets/ReportCenter/finereport-runner.cjs` 兜底；一旦独立发布 Sidecar 或删除 `App` 目录，报表采集将立即失效。
4. **配置文件与品牌资源未迁入 Sidecar / Electron**：
   - `appsettings.Development.json`、`appsettings.Production.json` 与 `WriteRuntimeEnvironmentMarker`（生成 `runtime-environment.json`）当前只配置在 `ProductionAssistant.csproj` 中，而 `RuntimeEnvironment.cs` 在运行时依赖 `AppContext.BaseDirectory` 下的这两个文件。
   - `Assets/Fonts/`（`Inter.ttf`、`NotoSansSC.ttf`）与 `Assets/production-assistant-logo.{ico,png}` 也仍在 `App` 目录下。
5. **Sidecar 操作白名单未全量放行（阻断性业务缺口）**：
   - `OperationDispatcher` 共实现 **107** 个操作，但 `StdioHost.AllowedOperations` 仅放行 **61** 个，仍有 **46** 个在 `AllowedOperations` 外（被拒返回 `"该操作尚未迁移到新宿主。"`），其中包含多条核心写入与管理链路：`production.write`、`production.saveBindings`、`weld.write`、`weld.saveBinding`、`daily.*`（除 `list/create/get/saveTemplate/runs` 外的 7 项）、`notionFill.*`（6 项）、`report.saveConfig` / `report.authenticate` / `report.run`、`plan.openOutput`、`meeting.openOutput`、`automation.setEnabled` / `automation.delete`、`settings.testNotification`、`tencentSheet.addField/updateField/deleteField/fetch/inspect/recognize/teach/write/backgroundTest`，以及已退役的旧 `tencentSite.*` / `cut.plan` / `material.*` / `tower.*`。在 WinUI 退场前，必须逐域审计并放行所有有效操作、清理废弃操作。
6. **独立 Electron 发布流与 Windows 计划任务切换**：
   - `verify.ps1` 当前以 `dotnet publish ProductionAssistant.csproj` 产出的 `deployments\development\` 作为发布根目录，再把 Electron 前端快照叠放到 `Assets\Prototype`。剔除 WinUI 后，需由 Sidecar 自包含发布 + Electron 运行时打包共同组成 `deployments\development\` 与 `deployments\production\`。
   - `DailyReportTaskScheduler`、`NotionFillTaskScheduler`、`TencentSheetTaskScheduler` 均通过 `Environment.ProcessPath` 注册 `schtasks.exe`；切换到 Sidecar 执行后需验证 Windows 计划任务启动 `ProductionAssistant.Sidecar.exe --run-automation-task ...` 无多余控制台黑窗及存量任务自动迁移策略。

### 3.3 安全剔除分步实施方案（Phase 3：W1 → W5）

| 步骤 | 名称 | 具体动作 | 校验门禁 |
| --- | --- | --- | --- |
| **W1（已完成）** | **资产目录迁出与路径解耦** | 1. 已将 `Assets/Prototype` 迁至 `src/ProductionAssistant.Web/`；将 `Assets/TencentSheet`、`Assets/ReportCenter`、`Assets/Fonts`、`production-assistant-logo.*`、`appsettings.*.json` 迁至 `src/ProductionAssistant.Assets/`。<br>2. 已在 `ProductionAssistant.Sidecar.csproj` 补齐 `TencentSheet`、`ReportCenter/finereport-runner.cjs`、品牌图标、`appsettings.*.json` 复制及 `WriteRuntimeEnvironmentMarker`。<br>3. 已同步更新 `Desktop`、`FineReportCollector.cs`、`verify.ps1`、`ci.yml`、`.gitignore`、`.gitattributes`、Electron 检查脚本及全部 Node/xUnit 测试路径（`ProductionAssistant.csproj` 仍保留兼容链接以维持 W1–W3 期间全仓编译）。 | `verify.ps1` 全绿；`Sidecar` 与前端/资产已彻底与 `src/ProductionAssistant.App/` 零耦合 |
| **W2（已完成）** | **Sidecar 全量操作放行与计划任务切换** | 1. 将 `StdioHost.AllowedOperations` 与 `PrototypeBridgeProtocol.AllowedOperations` 收口为单一权威清单，放行全部 A 类 30 项在用业务操作（共 **91** 项，保留 5 项独占写锁与集团填报全部链路）。<br>2. 清理 B 类 15 项已退役 `tencentSheet.*` / `tencentSite.*` 与 C 类 2 项旧 `daily.setEnabled` / `daily.delete` 接口（含 `OperationDispatcher.TencentSite.cs`），同步更新 `check-ui.cjs` 与单测。<br>3. 抽出 `ScheduledTaskExecutable.Resolve()` 与存量任务迁移（严格仅限 `SchedulerEnabled=true` 的 `Production` 环境），三大 TaskScheduler 统一切至 `ProductionAssistant.Sidecar.exe`；`Sidecar.csproj` 试切 `<OutputType>WinExe</OutputType>` 并修复无控制台启动时 `Console.InputEncoding`/`OutputEncoding` `IOException`，Electron stdio 与隔离目录无头 CLI 实测均通过。 | `verify.ps1` 全绿；`Sidecar.exe` 具备全量业务路由与无黑窗计划任务执行能力 |
| **W3（已完成）** | **纯 Electron 独立打包发布流** | 1. 改造 `scripts/verify.ps1`：`.NET` 恢复、Release 构建与 xUnit 测试直连 `ProductionAssistant.Sidecar.csproj` 与 `ProductionAssistant.Tests.csproj`；`deployments\development\`（及 `-SyncRelease` 下的 `deployments\production\`）改为先清理旧产物，再以自包含 `Sidecar` 发布 + `prepare-renderer.js` 不可变前端快照组装，彻底解除对 `ProductionAssistant.App.csproj` 的构建与发布依赖。<br>2. 在 `scripts/check-electron-published-resources.cjs` 增补 Sidecar 运行期资产校验与 WinUI/WebView2 产物（`ProductionAssistant.exe`、`*.pri`、`WebView2Loader.dll`、`Microsoft.UI.Xaml.dll`、`Microsoft.WindowsAppRuntime.dll`）禁入断言，并纳入 `verify.ps1` 门禁。 | `verify.ps1` 全绿；纯 Electron + Sidecar `deployments\development\` 零 WinUI/WindowsAppSDK/WebView2 残留 |
| **W4（已完成）** | **彻底删除 WinUI / WebView2 宿主工程** | 1. 已从 `ProductionAssistant.sln` 移除 `ProductionAssistant.App` 并彻底删除 `src/ProductionAssistant.App/` 目录（`Test-Path src/ProductionAssistant.App` 为 `False`）。<br>2. 同步将 `scripts/check-electron-published-resources.cjs` 参数化/环境感知化，并接入 `verify.ps1` 的 `-SyncRelease` 校验分支（支持按 `Development` / `Production` 校验对应 `appsettings.*.json` 与 `runtime-environment.json`）。<br>3. 保留 `ScheduledTaskExecutable.cs` 中的 `ProductionAssistant.exe` 旧任务迁移识别逻辑；前端 `chrome.webview` / `data-winui` 与全仓最终文档收口留待 W5。 | `.sln` 与 `verify.ps1` 全绿；`src/ProductionAssistant.App/` 彻底清零 |
| **W5（已完成）** | **残留清理与文档收口** | 1. 前端 `src/ProductionAssistant.Web/` 彻底移除 `chrome.webview`、`hasNativeTitleBar`、`data-winui` 兼容分支与样式（保留 Electron `paHost`、`titleBarOverlay` 与 `--host-titlebar`）；同步更新 Vitest 与 `check-ui.cjs` / `check-document-connection-ui.cjs`。<br>2. 后端 `PrototypeBridgeProtocol.cs` 移除 WebView2 专用 URL 方法并删除 `PrototypeDocumentUrlTests.cs`，更新 `OperationDispatcher.cs` 与 `ArchitectureTests.cs`（保留 `check-electron-published-resources.cjs` 禁入黑名单与 `ScheduledTaskExecutable.cs` 旧任务迁移兜底）。<br>3. 更新 `README.md` 与本蓝图至最终纯 `Electron + React + Tailwind CSS v4 + shadcn/ui + .NET 8 WinExe Sidecar` 架构。 | `verify.ps1` 全绿；`git grep` 有效业务代码零 `chrome.webview` / `data-winui` / `WinUI` / `WebView2` 残留 |
