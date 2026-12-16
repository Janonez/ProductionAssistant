namespace ProductionAssistant.Models;

public static class NotificationEvents
{
    public const string ReportDataNotReady = "REPORT_DATA_NOT_READY";
    public const string ReportSendFailed = "REPORT_SEND_FAILED";
    public const string FineReportExportFailed = "FINEREPORT_EXPORT_FAILED";
    public const string WeChatDocumentLoginRequired = "WECHAT_DOC_LOGIN_REQUIRED";
    public const string TaskSucceeded = "TASK_SUCCEEDED";
    public const string AutomationFailed = "AUTOMATION_FAILED";
    public const string GroupSubmissionMissedRun = "GROUP_SUBMISSION_MISSED_RUN";
    public const string GroupSubmissionFetchFailed = "GROUP_SUBMISSION_FETCH_FAILED";
    public const string GroupSubmissionPartial = "GROUP_SUBMISSION_PARTIAL";
    public const string GroupSubmissionUncertain = "GROUP_SUBMISSION_UNCERTAIN";
    public const string WeldMonthNotDecomposed = "WELD_MONTH_NOT_DECOMPOSED";
}

public sealed class NotificationSettings
{
    public int ConfigVersion { get; set; } = 1;

    // 保留旧钉钉字段与 DPAPI 密文键，确保回滚时无需重新填写配置。
    public bool DingTalkEnabled { get; set; } = true;
    public string DingTalkChannelName { get; set; } = "生产管理群";
    public string EncryptedWebhook { get; set; } = string.Empty;
    public string EncryptedSecret { get; set; } = string.Empty;
    public DateTimeOffset? DingTalkCheckedAt { get; set; }
    public bool? DingTalkConnected { get; set; }
    public string DingTalkStatus { get; set; } = string.Empty;

    // 飞书企业自建应用配置
    public bool FeishuEnabled { get; set; } = true;
    public string FeishuAppId { get; set; } = string.Empty;
    public string EncryptedFeishuAppSecret { get; set; } = string.Empty;
    public string FeishuReceiveId { get; set; } = string.Empty;
    public string FeishuReceiveIdType { get; set; } = "chat_id";
    public string FeishuChannelName { get; set; } = "生产管理群";
    public DateTimeOffset? FeishuCheckedAt { get; set; }
    public bool? FeishuConnected { get; set; }
    public string FeishuStatus { get; set; } = string.Empty;

    public bool IsFeishuConfigured =>
        !string.IsNullOrWhiteSpace(FeishuAppId) &&
        !string.IsNullOrWhiteSpace(EncryptedFeishuAppSecret) &&
        !string.IsNullOrWhiteSpace(FeishuReceiveId);

    public List<NotificationRule> Rules { get; set; } = NotificationRule.CreateDefaults();
}

public sealed class NotificationRule
{
    public string EventType { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public bool Enabled { get; set; }
    public string Level { get; set; } = "error";
    public string Template { get; set; } = string.Empty;

    public static List<NotificationRule> CreateDefaults() =>
    [
        new() { EventType = NotificationEvents.ReportDataNotReady, Name = "日报数据未就绪", Enabled = true, Level = "warning", Template = "【数据未就绪】\n任务：{{taskName}}\n日期：{{reportDate}}\n原因：{{reason}}" },
        new() { EventType = NotificationEvents.ReportSendFailed, Name = "日报发送失败", Enabled = true, Level = "error", Template = "【日报发送失败】\n任务：{{taskName}}\n日期：{{reportDate}}\n原因：{{reason}}" },
        new() { EventType = NotificationEvents.FineReportExportFailed, Name = "FineReport 导出失败", Enabled = true, Level = "error", Template = "【FineReport 导出失败】\n任务：{{taskName}}\n原因：{{reason}}" },
        new() { EventType = NotificationEvents.WeChatDocumentLoginRequired, Name = "需要重新登录", Enabled = true, Level = "error", Template = "任务「{{taskName}}」登录状态已失效，请重新扫码登录。" },
        new() { EventType = NotificationEvents.TaskSucceeded, Name = "任务执行成功", Enabled = false, Level = "info", Template = "任务「{{taskName}}」已执行成功。" },
        new() { EventType = NotificationEvents.AutomationFailed, Name = "自动任务异常", Enabled = true, Level = "error", Template = "【自动任务异常】\n任务：{{taskName}}\n原因：{{reason}}" },
        new() { EventType = NotificationEvents.GroupSubmissionMissedRun, Name = "集团填报未按时运行", Enabled = true, Level = "warning", Template = "【集团填报未运行告警】\n业务日期：{{targetDate}}\n计划时间：{{scheduledTime}}\n原因：{{reason}}" },
        new() { EventType = NotificationEvents.GroupSubmissionFetchFailed, Name = "集团填报取数失败", Enabled = true, Level = "error", Template = "【集团填报取数失败】\n业务日期：{{targetDate}}\n原因：{{reason}}" },
        new() { EventType = NotificationEvents.GroupSubmissionPartial, Name = "集团填报部分完成", Enabled = true, Level = "warning", Template = "【集团填报部分完成】\n业务日期：{{targetDate}}\n摘要：{{summary}}" },
        new() { EventType = NotificationEvents.GroupSubmissionUncertain, Name = "集团填报结果不确定", Enabled = true, Level = "warning", Template = "【集团填报结果不确定】\n业务日期：{{targetDate}}\n请回到桌面端核对实际写入结果。" },
        new() { EventType = NotificationEvents.WeldMonthNotDecomposed, Name = "焊接数据未分解", Enabled = true, Level = "warning", Template = "【焊接数据未分解】\n目标月份：{{targetMonth}}\n已完成：{{completedDays}} / {{expectedDays}} 天（缺 {{missingDays}} 天）" }
    ];
}
