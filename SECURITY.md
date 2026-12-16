# 安全说明

请勿在公开 Issue、Discussion、PR 或日志中提交 Teable Token、飞书自建应用 `AppId` / `AppSecret`、FineReport 账号密码及浏览器登录状态、腾讯文档企业微信登录状态、真实数据库 ID、业务文件或个人信息。

发现安全问题时，请使用仓库 **Security → Report a vulnerability** 私密报告，不要创建公开 Issue。

Production 配置保存在 `%LOCALAPPDATA%\ProductionAssistant`，Development 配置位于其 `Development` 子目录。Teable 令牌、全局 `notification-settings.json` 中的飞书（及兼容保留的历史钉钉）凭据、FineReport 凭据及入库密码均由当前 Windows 用户的 DPAPI 加密保护；飞书运行时凭据仅在主进程使用，`preload.js` 硬拦截渲染进程访问。FineReport 与腾讯文档的浏览器登录态仅用于本机自动化执行，不得复制、记录或提交到仓库。
