# Metis

面向生产业务的 Windows x64 桌面工具，基于 **Electron + React + .NET 8 Sidecar** 构建。

## 功能模块

- **数据同步**：生产消息入库（数据库）、每日焊接模拟、只读数据查询
- **文件处理**：挂网计划 PDF 校验与导出、生产会资料拆分、文件统计汇总（FineReport）
- **自动化任务**：生产日报定时推送、原材料自动入库、集团填报（腾讯文档自动写入、定时调度与飞书交互式通知）

## 环境要求

- Windows 10 1809 或更高版本（x64）
- .NET 8 SDK（版本见 `global.json`）
- Node.js 22+（用于前端构建、Electron 壳与 Playwright 自动化）
- Microsoft Excel（仅 Excel / PDF 相关功能运行时需要）

## 快速开始

```powershell
# 1. 构建并运行后端测试
dotnet restore ProductionAssistant.sln -p:Platform=x64
dotnet build ProductionAssistant.sln -c Debug -p:Platform=x64 --no-restore
dotnet test tests\ProductionAssistant.Tests\ProductionAssistant.Tests.csproj -c Debug -p:Platform=x64 --no-build

# 2. 准备并启动 Electron 开发桌面端
npm.cmd --prefix src\ProductionAssistant.Desktop ci --ignore-scripts
npm.cmd --prefix src\ProductionAssistant.Desktop run prepare:electron-runtime
npm.cmd --prefix src\ProductionAssistant.Desktop start -- --environment Development
```

完整本地门禁（前端构建、类型检查、单测、Release 编译与 Development 打包）：

```powershell
.\scripts\verify.ps1
```

## 运行环境

- `Development`（测试版）与 `Production`（正式版）通过 `--environment` 或 `deployments/` 隔离，数据目录分别位于 `%LOCALAPPDATA%\ProductionAssistant\Development` 与 `%LOCALAPPDATA%\ProductionAssistant`。
- `.\scripts\verify.ps1` 会在 `deployments\development\` 自动生成测试版启动快捷方式 `Metis（测试版）.lnk`；如需同步添加到当前用户的开始菜单，可执行 `pwsh -NoProfile -File scripts/create-launcher.ps1 -Environment Development -InstallStartMenu`。
- 诊断日志位于对应环境目录的 `logs/bridge-errors.log`，排查方法见 [界面错误定位](docs/error-diagnostics.md)。

## 项目结构

```text
src/
├── ProductionAssistant.Core            # 业务模型、解析与纯计算逻辑
├── ProductionAssistant.Infrastructure  # 数据库（Teable 驱动）、飞书、Excel/PDF、DPAPI 与任务调度
├── ProductionAssistant.Bridge          # 请求分发与独占/会话管理
├── ProductionAssistant.Sidecar         # .NET 8 无窗口 WinExe 后端进程（Stdio JSON）
├── ProductionAssistant.Assets          # 静态资源、字体、脚本与运行环境配置
├── ProductionAssistant.Web             # React 19 + TypeScript + Tailwind v4 + shadcn/ui 前端
└── ProductionAssistant.Desktop         # Electron 桌面外壳、飞书长连接与进程托管
tests/
└── ProductionAssistant.Tests           # xUnit 自动化测试
```

## 相关文档与许可

- [变更记录](CHANGELOG.md)
- [安全说明](SECURITY.md)
- [Electron 启动架构](docs/electron-startup-architecture.md)
- 采用 [MIT License](LICENSE) 开源
