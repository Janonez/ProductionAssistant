using System.Reflection;
using System.Text.Json;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;

namespace ProductionAssistant;

public sealed partial class OperationDispatcher
{
    private static readonly NotificationService SettingsNotifications = new();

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
            InvalidateProductionTableListCatalogCache();
            return SettingsResult("已清空数据库本地凭据。", settings);
        }

        var connection = TeableSettingsStore.Load();
        var serverUrl = ReadString(payload, "serverUrl").Trim();
        var newToken = ReadString(payload, "token").Trim();
        if (!string.IsNullOrWhiteSpace(serverUrl)) connection.ServerUrl = serverUrl;
        if (!IsCredentialMaskOrEmpty(newToken)) connection.Token = newToken;

        // L1 连接校验：仅检查地址、凭据与数据空间可读，严禁连坐任何表结构或字段映射。
        var provider = dataProvider ?? AppServices.DataProviders.Get(AppServices.DefaultDataProviderType);
        var profile = new DataConnectionProfile(
            DataConnectionStore.DefaultConnectionId,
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
            .Select(source => new DatabaseDataSourceOption(source.Id, source.Name, source.Path))
            .ToList();
        settings.DataSourcesCachedAtUtc = DateTime.UtcNow;
        BusinessDatabaseSettingsStore.Save(settings);
        InvalidateGroupSubmissionCatalogCache();
        InvalidateProductionTableListCatalogCache();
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
        NotificationService? sender = null)
    {
        var tested = SaveNotificationChannel(payload);
        var result = await (sender ?? SettingsNotifications).SendTestCardAsync(tested, cancellationToken);
        var credentialsChanged = false;
        var settings = NotificationSettingsStore.Update(current =>
        {
            credentialsChanged =
                !string.Equals(current.FeishuAppId, tested.FeishuAppId, StringComparison.Ordinal) ||
                !string.Equals(current.EncryptedFeishuAppSecret, tested.EncryptedFeishuAppSecret, StringComparison.Ordinal) ||
                !string.Equals(current.FeishuReceiveId, tested.FeishuReceiveId, StringComparison.Ordinal);
            if (credentialsChanged) return;
            current.FeishuConnected = result.Succeeded;
            current.FeishuCheckedAt = DateTimeOffset.Now;
            current.FeishuStatus = result.Message;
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
        var rawAppId = ReadString(payload, "appId").Trim();
        var rawAppSecret = ReadString(payload, "appSecret").Trim();
        var rawReceiveId = ReadString(payload, "receiveId").Trim();
        var rawReceiveIdType = ReadString(payload, "receiveIdType").Trim();
        var rawChannelName = ReadString(payload, "channelName").Trim();
        var appSecret = IsCredentialMaskOrEmpty(rawAppSecret) ? string.Empty : rawAppSecret;
        return NotificationSettingsStore.Update(settings =>
        {
            var appIdChanged = !string.Equals(settings.FeishuAppId, rawAppId, StringComparison.Ordinal);
            var receiveChanged = !string.Equals(settings.FeishuReceiveId, rawReceiveId, StringComparison.Ordinal);
            if (appIdChanged || !string.IsNullOrWhiteSpace(appSecret) || receiveChanged)
            {
                settings.FeishuConnected = null;
                settings.FeishuStatus = "凭据已更新，请发送测试。";
            }
            if (payload.ValueKind == JsonValueKind.Object &&
                payload.TryGetProperty("enabled", out var enabled) &&
                enabled.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                settings.FeishuEnabled = enabled.GetBoolean();
            }
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("appId", out _))
                settings.FeishuAppId = rawAppId;
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("receiveId", out _))
                settings.FeishuReceiveId = rawReceiveId;
            if (!string.IsNullOrWhiteSpace(rawReceiveIdType))
                settings.FeishuReceiveIdType = FeishuNotificationClient.NormalizeReceiveIdType(rawReceiveIdType);
            settings.FeishuChannelName = string.IsNullOrWhiteSpace(rawChannelName)
                ? (string.IsNullOrWhiteSpace(settings.FeishuChannelName) ? "生产管理群" : settings.FeishuChannelName)
                : rawChannelName;
        }, feishuAppSecret: appSecret);
    }

    internal static object GetFeishuRuntimeCredentials()
    {
        var settings = NotificationSettingsStore.Load();
        var appSecret = NotificationSettingsStore.ReadFeishuAppSecret(settings);
        return new
        {
            enabled = settings.FeishuEnabled,
            appId = settings.FeishuAppId,
            appSecret,
            receiveId = settings.FeishuReceiveId,
            receiveIdType = FeishuNotificationClient.NormalizeReceiveIdType(settings.FeishuReceiveIdType),
            configured = settings.FeishuEnabled &&
                         !string.IsNullOrWhiteSpace(settings.FeishuAppId) &&
                         !string.IsNullOrWhiteSpace(appSecret)
        };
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
        DatabaseSettings? notion = null,
        NotificationSettings? notification = null) => new
    {
        state = GetSettingsState(notion, notification),
        message
    };

    private object GetSettingsState(
        DatabaseSettings? notion = null,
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
                enabled = notification.FeishuEnabled,
                appId = notification.FeishuAppId,
                hasAppSecret = !string.IsNullOrWhiteSpace(notification.EncryptedFeishuAppSecret),
                receiveId = notification.FeishuReceiveId,
                receiveIdType = FeishuNotificationClient.NormalizeReceiveIdType(notification.FeishuReceiveIdType),
                channelName = notification.FeishuChannelName,
                connected = notification.FeishuConnected,
                status = notification.FeishuStatus,
                checkedAt = notification.FeishuCheckedAt?.ToLocalTime().ToString("yyyy-MM-dd HH:mm") ?? string.Empty,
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
