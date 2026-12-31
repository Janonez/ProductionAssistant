using System.Net;
using System.Runtime.Versioning;
using System.Text.Json;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

public sealed class NotificationServiceTests
{
    [Fact]
    [SupportedOSPlatform("windows")]
    public void Store_encrypts_feishu_secret_with_dpapi_and_preserves_legacy_dingtalk_keys()
    {
        var original = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.NotificationTests", Guid.NewGuid().ToString("N"));
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            var legacyWebhook = WindowsTokenProtector.Protect("https://oapi.dingtalk.com/robot/send?access_token=legacy");
            var legacySecret = WindowsTokenProtector.Protect("SEC-legacy");

            NotificationSettingsStore.Update(settings =>
            {
                settings.EncryptedWebhook = legacyWebhook;
                settings.EncryptedSecret = legacySecret;
                settings.FeishuEnabled = true;
                settings.FeishuAppId = "cli_test_app";
                settings.FeishuReceiveId = "oc_test_chat";
                settings.FeishuReceiveIdType = "chat_id";
                settings.FeishuChannelName = "生产管理群";
            }, feishuAppSecret: "feishu-secret-value");

            var diskText = File.ReadAllText(Path.Combine(RuntimeEnvironment.DataDirectory, "notification-settings.json"));
            Assert.DoesNotContain("feishu-secret-value", diskText, StringComparison.Ordinal);

            var loaded = NotificationSettingsStore.Load();
            Assert.Equal("feishu-secret-value", NotificationSettingsStore.ReadFeishuAppSecret(loaded));
            Assert.Equal(legacyWebhook, loaded.EncryptedWebhook);
            Assert.Equal(legacySecret, loaded.EncryptedSecret);

            // Empty secret must not overwrite existing secret or touch legacy DingTalk keys.
            NotificationSettingsStore.Update(settings =>
            {
                settings.FeishuChannelName = "新群名";
            }, feishuAppSecret: "");

            var reloaded = NotificationSettingsStore.Load();
            Assert.Equal("feishu-secret-value", NotificationSettingsStore.ReadFeishuAppSecret(reloaded));
            Assert.Equal(legacyWebhook, reloaded.EncryptedWebhook);
            Assert.Equal(legacySecret, reloaded.EncryptedSecret);
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", original);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public async Task NotifyAsync_sends_feishu_card_without_retry_hint_for_standard_events()
    {
        var original = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.NotificationTests", Guid.NewGuid().ToString("N"));
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            FeishuNotificationClient.ClearTokenCache();
            NotificationSettingsStore.Update(settings =>
            {
                settings.FeishuEnabled = true;
                settings.FeishuAppId = "cli_app_1";
                settings.FeishuReceiveId = "oc_chat_1";
                settings.FeishuReceiveIdType = "chat_id";
            }, feishuAppSecret: "secret_1");

            var handler = new CaptureFeishuHandler();
            var client = new FeishuNotificationClient(new HttpClient(handler));
            var service = new NotificationService(client);

            foreach (var evt in new[]
                     {
                         NotificationEvents.ReportDataNotReady,
                         NotificationEvents.ReportSendFailed,
                         NotificationEvents.AutomationFailed
                     })
            {
                var result = await service.NotifyAsync(evt, new Dictionary<string, string>
                {
                    ["taskName"] = "加工日报",
                    ["reportDate"] = "2026-12-16",
                    ["reason"] = "网络超时"
                });

                Assert.True(result.Succeeded);
            }

            Assert.Equal(3, handler.MessagePayloads.Count);
            foreach (var payload in handler.MessagePayloads)
            {
                Assert.DoesNotContain(FeishuNotificationClient.RetryCardHint, payload, StringComparison.Ordinal);
                Assert.DoesNotContain("电脑关机时发不出告警", payload, StringComparison.Ordinal);
            }
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", original);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public async Task Group_submission_and_weld_notifications_enforce_retry_button_and_copy_boundaries()
    {
        var original = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.NotificationTests", Guid.NewGuid().ToString("N"));
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            FeishuNotificationClient.ClearTokenCache();
            NotificationSettingsStore.Update(settings =>
            {
                settings.FeishuEnabled = true;
                settings.FeishuAppId = "cli_app_2";
                settings.FeishuReceiveId = "oc_chat_2";
                settings.FeishuReceiveIdType = "chat_id";
                foreach (var rule in settings.Rules) rule.Enabled = true;
            }, feishuAppSecret: "secret_2");

            var handler = new CaptureFeishuHandler();
            var service = new NotificationService(new FeishuNotificationClient(new HttpClient(handler)));

            // 1. Missed run -> MUST have retry button + RetryCardHint
            await GroupSubmissionNotificationDispatcher.NotifyMissedRunAsync(
                service,
                new GroupSubmissionMissedRunDetected("doc-1", "2026-12-15", "2026-12-16", "09:00", DateTimeOffset.UtcNow));

            // 2. Fetch failed (retryable) -> MUST have retry button + RetryCardHint
            await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(
                service,
                CreateRun("failed", new GroupSubmissionBlockingError("DataFetchFailed", "网络超时"), []));

            // 3. Fetch failed (DataSourceNeedsRebind) -> NO retry button, NO RetryCardHint
            await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(
                service,
                CreateRun("failed", new GroupSubmissionBlockingError("DataSourceNeedsRebind", "数据源需要重新绑定"), []));

            // 4. Partial (retryable missing_data) -> MUST have retry button + RetryCardHint
            await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(
                service,
                CreateRun("partial", null, [
                    CreateItem("b1", "completed", null),
                    CreateItem("b2", "missing_data", "MissingData")
                ]));

            // 5. Partial (conflict_pending only) -> NO retry button, NO RetryCardHint
            await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(
                service,
                CreateRun("partial", null, [
                    CreateItem("b1", "completed", null),
                    CreateItem("b2", "conflict_pending", "ValueConflict")
                ]));

            // 6. Uncertain only -> NO retry button, NO RetryCardHint
            await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(
                service,
                CreateRun("uncertain", null, [
                    CreateItem("b1", "uncertain", "WriteStateUncertain")
                ]));

            // 6b. Uncertain + safe retryable AbortedAfterUncertainWrite -> MUST have retry button + RetryCardHint + attribution copy
            await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(
                service,
                CreateRun("uncertain", null, [
                    CreateItem("b1", "uncertain", "WriteStateUncertain"),
                    CreateItem("b2", "failed", "AbortedAfterUncertainWrite")
                ]) with { TargetDate = "2026-12-16" });

            // 7. Login required -> NO retry button, NO RetryCardHint
            await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(
                service,
                CreateRun("failed", new GroupSubmissionBlockingError("LoginRequired", "登录已失效"), []));

            // 8. Weld month not decomposed -> NO retry button, NO RetryCardHint
            TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://app.teable.cn", Token = "test-token" });
            BusinessDatabaseSettingsStore.Save(new DatabaseSettings
            {
                Targets = [new DatabaseTargetSettings { ModuleKey = "daily-weld-simulation", Id = "tbl_weld" }]
            });
            var fakeNow = new DateTimeOffset(2026, 12, 28, 10, 0, 0, TimeSpan.FromHours(8));
            var notifier = new WeldMonthReminderNotifier(new FixedTimeProvider(fakeNow), TimeZoneInfo.CreateCustomTimeZone("CST", TimeSpan.FromHours(8), "CST", "CST"));
            var sentWeld = await notifier.CheckAndNotifyAsync(
                (_, dateFieldId, _, _, _) =>
                {
                    var cols = new DataFieldSchema[]
                    {
                        new("f_date", "日期", "date", "date", false, true),
                        new("f_qty", "焊接（吨）", "number", "number", true, false)
                    };
                    var metadata = new DataQueryMetadata("teable", "2027-01-01", "Asia/Shanghai", 10, 1);
                    if (string.IsNullOrEmpty(dateFieldId))
                        return Task.FromResult(new DataQueryResult(true, "ok", "ok", null, 0, null, null, null, metadata, Columns: cols));
                    var records = new IReadOnlyDictionary<string, object?>[]
                    {
                        new Dictionary<string, object?> { ["f_date"] = "2027-01-01", ["f_qty"] = 10 }
                    };
                    return Task.FromResult(new DataQueryResult(true, "ok", "ok", null, 1, null, null, null, metadata, Columns: cols, Records: records));
                },
                service);
            Assert.True(sentWeld);

            Assert.Equal("软件未打开时，点击重试无响应", FeishuNotificationClient.RetryCardHint);
            Assert.Equal(9, handler.MessagePayloads.Count);

            // Retryable cards (indices 0, 1, 3, 6) MUST contain retry button & RetryCardHint
            foreach (var idx in new[] { 0, 1, 3, 6 })
            {
                var cardJson = ExtractCardContent(handler.MessagePayloads[idx]);
                Assert.Contains("立即重试", cardJson, StringComparison.Ordinal);
                Assert.Contains(FeishuNotificationClient.RetryCardHint, cardJson, StringComparison.Ordinal);
            }

            // Non-retryable cards (indices 2, 4, 5, 7, 8) MUST NOT contain retry button or RetryCardHint
            foreach (var idx in new[] { 2, 4, 5, 7, 8 })
            {
                var cardJson = ExtractCardContent(handler.MessagePayloads[idx]);
                Assert.DoesNotContain("立即重试", cardJson, StringComparison.Ordinal);
                Assert.DoesNotContain(FeishuNotificationClient.RetryCardHint, cardJson, StringComparison.Ordinal);
            }

            // ALL cards MUST NOT contain shutdown notice or technical jargon
            foreach (var payload in handler.MessagePayloads)
            {
                Assert.DoesNotContain("电脑关机时发不出告警", payload, StringComparison.Ordinal);
                Assert.DoesNotContain("WriteStateUncertain", payload, StringComparison.Ordinal);
                Assert.DoesNotContain("AbortedAfterUncertainWrite", payload, StringComparison.Ordinal);
                Assert.DoesNotContain("LOCAL_COMMIT", payload, StringComparison.Ordinal);
            }
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", original);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    private static string ExtractCardContent(string rawRequestBody)
    {
        using var doc = JsonDocument.Parse(rawRequestBody);
        var content = doc.RootElement.GetProperty("content").GetString() ?? string.Empty;
        using var cardDoc = JsonDocument.Parse(content);
        return JsonSerializer.Serialize(cardDoc.RootElement, new JsonSerializerOptions
        {
            Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
        });
    }

    private static GroupSubmissionRunRecord CreateRun(
        string status,
        GroupSubmissionBlockingError? blockingError,
        GroupSubmissionRunItem[] items) =>
        new(
            RunId: "run-1",
            PlanToken: "plan-1",
            ConfigurationRevision: 1,
            DocumentId: "doc-1",
            DocumentRevision: 1,
            DocumentUrl: "https://docs.qq.com/sheet/test",
            DocumentName: "测试文档",
            TargetDate: "2026-12-15",
            BusinessDateMode: "yesterday",
            ConflictPolicy: "ask",
            Trigger: "scheduled",
            Status: status,
            StartedAt: "2026-12-16T01:00:00Z",
            FinishedAt: "2026-12-16T01:00:05Z",
            BlockingError: blockingError,
            Summary: GroupSubmissionExecutionService.Summarize(items),
            Diagnostics: new GroupSubmissionRunDiagnostics(false),
            Items: items);

    private static GroupSubmissionRunItem CreateItem(string businessId, string status, string? errorCode) =>
        new(
            BusinessId: businessId,
            BusinessName: $"业务-{businessId}",
            Status: status,
            ConflictDecision: null,
            AuthorizedAt: null,
            ValueText: null,
            NumericValue: null,
            Target: null,
            ExistingBefore: null,
            VerifiedAfter: null,
            OriginalFingerprint: null,
            WriteStage: null,
            ErrorCode: errorCode,
            ErrorMessage: errorCode);

    private sealed class FixedTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => utcNow;
    }

    private sealed class CaptureFeishuHandler : HttpMessageHandler
    {
        public List<string> MessagePayloads { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(cancellationToken);
            if (request.RequestUri!.AbsolutePath.Contains("tenant_access_token", StringComparison.Ordinal))
            {
                return new(HttpStatusCode.OK)
                {
                    Content = new StringContent("{\"code\":0,\"tenant_access_token\":\"t-fake-token\",\"expire\":7200}")
                };
            }

            MessagePayloads.Add(body);
            return new(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"code\":0,\"data\":{\"message_id\":\"om_123\"}}")
            };
        }
    }
}
