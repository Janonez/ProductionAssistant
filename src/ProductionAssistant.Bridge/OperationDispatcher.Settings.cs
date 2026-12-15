using System.Reflection;
using System.Text.Json;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;

namespace ProductionAssistant;

public sealed partial class OperationDispatcher
{
    private static readonly DailyReportService SettingsNotifications = new();

    internal async Task<object> SaveSettingsConnectionAsync(
        JsonElement payload,
        bool refresh,
        CancellationToken cancellationToken,
        IDataProvider? dataProvider = null)
    {
        var settings = BusinessDatabaseSettingsStore.Load();
        if (payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("clear", out var clearEl) &&
            clearEl.ValueKind == JsonValueKind.True)
        {
            TeableSettingsStore.Clear();
            settings.CachedDataSources.Clear();
            settings.DataSourcesCachedAtUtc = null;
            settings.TeableConfigured = false;
            BusinessDatabaseSettingsStore.Save(settings);
            InvalidateGroupSubmissionCatalogCache();
            return SettingsResult("已清空 Teable 本地凭据。", settings);
        }

        var connection = TeableSettingsStore.Load();
        var serverUrl = ReadString(payload, "serverUrl").Trim();
        var newToken = ReadString(payload, "token").Trim();
        if (!string.IsNullOrWhiteSpace(serverUrl)) connection.ServerUrl = serverUrl;
        if (!IsCredentialMaskOrEmpty(newToken)) connection.Token = newToken;

        // L1 连接校验：仅检查地址、凭据与数据空间可读，严禁连坐任何表结构或字段映射。
        var provider = dataProvider ?? AppServices.DataProviders.Get("teable");
        var profile = new DataConnectionProfile(
            DataConnectionStore.DefaultTeableConnectionId,
            "Teable",
            provider.ProviderType,
            connection.ServerUrl,
            connection.Token);
        var testResult = await provider.TestConnectionAsync(profile, cancellationToken);
        if (!testResult.Succeeded)
            throw new InvalidOperationException(testResult.Message);

        TeableSettingsStore.Save(connection);
        var mapping = TeableQuerySettingsStore.Load();
        settings.CachedDataSources = mapping.Sources
            .Select(source => new NotionDataSourceOption(source.Id, source.Name, source.Path))
            .ToList();
        settings.DataSourcesCachedAtUtc = DateTime.UtcNow;
        BusinessDatabaseSettingsStore.Save(settings);
        InvalidateGroupSubmissionCatalogCache();
        settings.TeableConfigured = true;
        return SettingsResult(testResult.Message, settings);
    }

    private object SaveSettingsNotification(JsonElement payload)
    {
        var settings = SaveNotificationChannel(payload);
        return SettingsResult("通知渠道已保存，建议发送一次测试。", notification: settings);
    }

    internal async Task<object> TestSettingsNotificationAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DailyReportService? sender = null)
    {
        var tested = SaveNotificationChannel(payload);
        // Send the captured credentials through the existing HTTP implementation; do not reload them after capturing.
        var result = !tested.DingTalkEnabled
            ? new DailyReportSendResult(false, "系统通知渠道未启用。")
            : await (sender ?? SettingsNotifications).SendAsync(
                NotificationSettingsStore.ReadWebhook(tested), NotificationSettingsStore.ReadSecret(tested),
                $"【生产助手测试通知】\n渠道：{tested.DingTalkChannelName}\n时间：{DateTime.Now:yyyy-MM-dd HH:mm}",
                cancellationToken);
        var credentialsChanged = false;
        var settings = NotificationSettingsStore.Update(current =>
        {
            credentialsChanged = current.EncryptedWebhook != tested.EncryptedWebhook || current.EncryptedSecret != tested.EncryptedSecret;
            if (credentialsChanged) return;
            current.DingTalkConnected = result.Succeeded;
            current.DingTalkCheckedAt = DateTimeOffset.Now;
            current.DingTalkStatus = result.Message;
        });
        return SettingsResult(credentialsChanged ? "通知凭据已变化，请使用当前配置重新测试。" : result.Message, notification: settings);
    }

    internal object SaveSettingsNotificationRules(JsonElement payload)
    {
        var settings = NotificationSettingsStore.Update(settings =>
        {
            if (payload.ValueKind == JsonValueKind.Object &&
                payload.TryGetProperty("rules", out var rules) &&
                rules.ValueKind == JsonValueKind.Array)
            {
                var enabledByEvent = rules.EnumerateArray()
                    .Where(item => item.ValueKind == JsonValueKind.Object)
                    .Select(item => new
                    {
                        EventType = ReadString(item, "eventType"),
                        Enabled = item.TryGetProperty("enabled", out var enabled) && enabled.ValueKind == JsonValueKind.True
                    })
                    .Where(item => !string.IsNullOrWhiteSpace(item.EventType))
                    .ToDictionary(item => item.EventType, item => item.Enabled, StringComparer.Ordinal);
                foreach (var rule in settings.Rules)
                    if (enabledByEvent.TryGetValue(rule.EventType, out var enabled)) rule.Enabled = enabled;
            }
        });
        return SettingsResult("通知规则已保存。", notification: settings);
    }

    private static NotificationSettings SaveNotificationChannel(JsonElement payload)
    {
        var rawWebhook = ReadString(payload, "webhook").Trim();
        var rawSecret = ReadString(payload, "secret").Trim();
        var webhook = IsCredentialMaskOrEmpty(rawWebhook) ? string.Empty : rawWebhook;
        var secret = IsCredentialMaskOrEmpty(rawSecret) ? string.Empty : rawSecret;
        return NotificationSettingsStore.Update(settings =>
        {
            if (!string.IsNullOrWhiteSpace(webhook) || !string.IsNullOrWhiteSpace(secret))
            {
                settings.DingTalkConnected = null;
                settings.DingTalkStatus = "凭据已更新，请发送测试。";
            }
            settings.DingTalkEnabled = payload.ValueKind == JsonValueKind.Object &&
                payload.TryGetProperty("enabled", out var enabled) && enabled.ValueKind == JsonValueKind.True;
            settings.DingTalkChannelName = string.IsNullOrWhiteSpace(ReadString(payload, "channelName"))
                ? "生产管理群"
                : ReadString(payload, "channelName").Trim();
        }, webhook, secret);
    }

    internal static bool IsCredentialMaskOrEmpty(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return true;
        var trimmed = value.Trim();
        return trimmed.All(ch => ch is '•' or '*');
    }

    private static async Task<TencentSessionStatus> ExecuteSettingsTencentSessionAsync(
        string action,
        JsonElement payload,
        CancellationToken cancellationToken)
    {
        if (payload.ValueKind == JsonValueKind.Object &&
            (payload.TryGetProperty("permissionTargets", out _) || payload.TryGetProperty("refreshPermissions", out _)))
            throw new InvalidOperationException("填写位置权限由填报服务在执行时检查。");

        var documentUrl = ReadString(payload, "documentUrl");
        var jobId = ReadString(payload, "id");
        int? configRevision = payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("configRevision", out var revision) &&
            revision.ValueKind == JsonValueKind.Number &&
            revision.TryGetInt32(out var value)
                ? value
                : null;

        if (action == "Verify" && !string.IsNullOrWhiteSpace(jobId))
        {
            var authResult = await AppServices.TencentDocumentAuth.AuthenticateDocumentAsync(
                documentUrl,
                cancellationToken,
                jobId,
                configRevision);
            return authResult.Status with
            {
                PermissionCheck = null,
                DocumentAuthOutcome = authResult.Outcome.ToString(),
                RequiresSettingsRedirect = authResult.RequiresSettingsRedirect,
                Code = authResult.Status.Code ?? authResult.Code,
                Message = string.IsNullOrWhiteSpace(authResult.Status.Message)
                    ? authResult.Message
                    : authResult.Status.Message
            };
        }

        var status = await AppServices.SettingsTencentSessions.ExecuteAccountActionAsync(
            action,
            documentUrl,
            cancellationToken,
            jobId,
            configRevision,
            ReadString(payload, "loginOperationId"),
            payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("confirmClear", out var confirmation) && confirmation.ValueKind == JsonValueKind.True);
        return status with { PermissionCheck = null };
    }

    private object SettingsResult(
        string message,
        NotionSettings? notion = null,
        NotificationSettings? notification = null) => new
    {
        state = GetSettingsState(notion, notification),
        message
    };

    private object GetSettingsState(
        NotionSettings? notion = null,
        NotificationSettings? notification = null)
    {
        notion ??= BusinessDatabaseSettingsStore.Load();
        notification ??= NotificationSettingsStore.Load();
        var version = _host.AppVersion ?? "1.5.3";
        return new
        {
            notion = new
            {
                configured = notion.ConnectionConfigured,
                provider = "Teable",
                serverUrl = TeableSettingsStore.Load().ServerUrl,
                notion.RootPageId,
                dataSourceCount = notion.CachedDataSources.Count,
                lastSyncedAt = notion.DataSourcesCachedAtUtc?.ToLocalTime().ToString("yyyy-MM-dd HH:mm") ?? string.Empty,
                sources = notion.CachedDataSources.OrderBy(source => source.Path)
                    .Select(source => new { source.Id, source.Name, source.Path })
            },
            notification = new
            {
                enabled = notification.DingTalkEnabled,
                channelName = notification.DingTalkChannelName,
                webhookConfigured = !string.IsNullOrWhiteSpace(notification.EncryptedWebhook),
                secretConfigured = !string.IsNullOrWhiteSpace(notification.EncryptedSecret),
                connected = notification.DingTalkConnected,
                status = notification.DingTalkStatus,
                checkedAt = notification.DingTalkCheckedAt?.ToLocalTime().ToString("yyyy-MM-dd HH:mm") ?? string.Empty,
                rules = notification.Rules.Select(rule => new
                {
                    rule.EventType,
                    rule.Name,
                    rule.Enabled,
                    rule.Level
                })
            },
            version
        };
    }
}
