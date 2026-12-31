namespace ProductionAssistant.Models;

public static class PrototypeBridgeProtocol
{
    public static readonly IReadOnlySet<string> AllowedOperations = new HashSet<string>(StringComparer.Ordinal)
    {
        "settings.open",
        "settings.saveConnection",
        "settings.refreshDataSources",
        "settings.saveNotification",
        "settings.testNotification",
        "settings.saveNotificationRules",
        "settings.getFeishuRuntimeCredentials",
        "settings.tencentSessionStatus",
        "settings.tencentSessionVerify",
        "settings.tencentSessionClear",
        "settings.tencentSessionLoginBegin",
        "settings.tencentSessionLoginStatus",
        "settings.tencentSessionLoginCancel",
        "data.listConnections",
        "data.testConnection",
        "data.getCatalog",
        "data.saveVisibleTables",
        "data.queryTable",
        "data.quickLookup",
        "data.openConnection",
        "production.parse",
        "production.check",
        "production.write",
        "production.getBindings",
        "production.saveBindings",
        "production.checkSchema",
        "production.listRecords",
        "production.cancel",
        "production.lexicon.get",
        "production.lexicon.save",
        "intranet.openSyncConfig",
        "intranet.syncRow",
        "weld.getState",
        "weld.generate",
        "weld.saveBinding",
        "weld.check",
        "weld.write",
        "database.getState",
        "database.getSchema",
        "database.inspect",
        "automation.list",
        "automation.setEnabled",
        "automation.delete",
        "tencentSheet.create", "tencentSheet.get", "tencentSheet.save",
        "groupSubmission.getConfiguration", "groupSubmission.saveConfiguration", "groupSubmission.getRuns", "groupSubmission.prepareRun", "groupSubmission.executeRun", "groupSubmission.authorizeConflict",
        "tencentSheet.getConnectionSummary", "tencentSheet.importConnectionSummaries",
        "tencentSheet.sessionOpen", "tencentSheet.sessionClose",
        "tencentSheet.sessionLoginRefresh",
        "tencentSheet.sessionLoginConsent", "tencentSheet.sessionLoginAgreement",
        "tencentSheet.positionRecordStart", "tencentSheet.positionRecordStatus", "tencentSheet.positionRecordAction", "tencentSheet.positionRecordCancel", "tencentSheet.positionPreview",
        "tencentSheet.runs",
        "tencentSheet.sources", "tencentSheet.schema", "tencentSheet.views",
        "notionFill.create",
        "notionFill.get",
        "notionFill.save",
        "notionFill.testSource",
        "notionFill.test",
        "notionFill.runNow",
        "notionFill.runs",
        "daily.list",
        "daily.create",
        "daily.get",
        "daily.saveBasics",
        "daily.saveTemplate",
        "daily.getProperties",
        "daily.addField",
        "daily.preview",
        "daily.test",
        "daily.sendToday",
        "daily.runs",
        "report.getState",
        "report.saveConfig",
        "report.authenticate",
        "report.run",
        "meeting.pickFile", "meeting.export", "meeting.openOutput",
        "plan.pickFolder", "plan.audit", "plan.repair", "plan.export", "plan.openOutput"
    };

    public static bool IsAllowed(string? operation) =>
        !string.IsNullOrWhiteSpace(operation) && AllowedOperations.Contains(operation);

    public static string SafeError(Exception exception)
    {
        var message = exception switch
        {
            InvalidOperationException or ArgumentException or IOException or UnauthorizedAccessException => exception.Message,
            System.Runtime.InteropServices.COMException =>
                $"系统组件调用失败：{exception.Message}（错误码 0x{exception.HResult:X8}）。",
            _ => $"操作失败：{exception.GetType().Name}（错误码 0x{exception.HResult:X8}）。"
        };
        return message[..Math.Min(message.Length, 1000)];
    }
}
