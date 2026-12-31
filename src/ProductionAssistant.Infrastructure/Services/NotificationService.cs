using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed class NotificationService(FeishuNotificationClient? feishuClient = null)
{
    private readonly FeishuNotificationClient _feishuClient = feishuClient ?? new();

    public async Task<DailyReportSendResult> SendMessageAsync(string text, CancellationToken cancellationToken = default)
    {
        var settings = NotificationSettingsStore.Load();
        if (!settings.FeishuEnabled) return new(false, "系统通知渠道未启用。");
        var appSecret = NotificationSettingsStore.ReadFeishuAppSecret(settings);
        if (string.IsNullOrWhiteSpace(settings.FeishuAppId) || string.IsNullOrWhiteSpace(appSecret) || string.IsNullOrWhiteSpace(settings.FeishuReceiveId))
            return new(false, "飞书通知渠道未配置完整。");

        var title = string.IsNullOrWhiteSpace(settings.FeishuChannelName)
            ? "Metis 通知"
            : $"Metis · {settings.FeishuChannelName}";
        return await _feishuClient.SendCardAsync(settings, appSecret, title, text, "info", null, cancellationToken);
    }

    public async Task<DailyReportSendResult> NotifyAsync(
        string eventType,
        IReadOnlyDictionary<string, string> context,
        CancellationToken cancellationToken = default)
    {
        var settings = NotificationSettingsStore.Load();
        var rule = settings.Rules.FirstOrDefault(item => item.EventType == eventType);
        if (!settings.FeishuEnabled || rule?.Enabled != true) return new(true, "当前通知规则已关闭。", 0);
        var appSecret = NotificationSettingsStore.ReadFeishuAppSecret(settings);
        if (string.IsNullOrWhiteSpace(settings.FeishuAppId) || string.IsNullOrWhiteSpace(appSecret) || string.IsNullOrWhiteSpace(settings.FeishuReceiveId))
            return new(false, "飞书通知渠道未配置完整。");

        var message = context.Aggregate(rule.Template,
            (text, item) => text.Replace($"{{{{{item.Key}}}}}", item.Value, StringComparison.Ordinal));
        return await _feishuClient.SendCardAsync(settings, appSecret, rule.Name, message, rule.Level, null, cancellationToken);
    }

    public async Task<DailyReportSendResult> NotifyCardAsync(
        string eventType,
        string title,
        string markdownBody,
        string? levelOverride = null,
        FeishuRetryAction? retryAction = null,
        CancellationToken cancellationToken = default,
        bool ignoreRuleToggle = false)
    {
        var settings = NotificationSettingsStore.Load();
        var rule = settings.Rules.FirstOrDefault(item => item.EventType == eventType);
        if (!settings.FeishuEnabled || (!ignoreRuleToggle && rule?.Enabled != true)) return new(true, "当前通知规则已关闭。", 0);
        var appSecret = NotificationSettingsStore.ReadFeishuAppSecret(settings);
        if (string.IsNullOrWhiteSpace(settings.FeishuAppId) || string.IsNullOrWhiteSpace(appSecret) || string.IsNullOrWhiteSpace(settings.FeishuReceiveId))
            return new(false, "飞书通知渠道未配置完整。");

        var resolvedLevel = string.IsNullOrWhiteSpace(levelOverride) ? (rule?.Level ?? "info") : levelOverride;
        return await _feishuClient.SendCardAsync(settings, appSecret, title, markdownBody, resolvedLevel, retryAction, cancellationToken);
    }

    public async Task<DailyReportSendResult> SendTestCardAsync(
        NotificationSettings settings,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(settings);
        if (!settings.FeishuEnabled) return new(false, "系统通知渠道未启用。");
        var appSecret = NotificationSettingsStore.ReadFeishuAppSecret(settings);
        if (string.IsNullOrWhiteSpace(settings.FeishuAppId) || string.IsNullOrWhiteSpace(appSecret) || string.IsNullOrWhiteSpace(settings.FeishuReceiveId))
            return new(false, "请填写 App ID、App Secret 与接收目标 ID 后再发送测试。");

        var markdown = string.Join("\n",
            $"**接收目标**：{settings.FeishuChannelName}",
            $"**发送时间**：{DateTime.Now:yyyy-MM-dd HH:mm:ss}",
            "飞书主动推送通道连接正常。");
        return await _feishuClient.SendCardAsync(settings, appSecret, "Metis 测试通知", markdown, "info", null, cancellationToken);
    }
}
