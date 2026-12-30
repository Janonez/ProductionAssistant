using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class GroupSubmissionD33FeishuRetryTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "group-d33-test-" + Guid.NewGuid().ToString("N"));
    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public GroupSubmissionD33FeishuRetryTests()
    {
        Directory.CreateDirectory(_directory);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _directory);
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _originalDataDir);
        if (Directory.Exists(_directory))
            Directory.Delete(_directory, recursive: true);
    }

    private sealed class FakeTimeProvider(DateTimeOffset initialUtc) : TimeProvider
    {
        private DateTimeOffset _utcNow = initialUtc;
        public override DateTimeOffset GetUtcNow() => _utcNow;
        public void Advance(TimeSpan delta) => _utcNow = _utcNow.Add(delta);
    }

    private sealed class CaptureFeishuHandler : HttpMessageHandler
    {
        public List<string> Payloads { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(cancellationToken);
            if (request.RequestUri!.AbsolutePath.Contains("tenant_access_token", StringComparison.Ordinal))
            {
                return new(HttpStatusCode.OK)
                {
                    Content = new StringContent("{\"code\":0,\"tenant_access_token\":\"t-fake\",\"expire\":7200}")
                };
            }

            Payloads.Add(body);
            return new(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"code\":0,\"data\":{\"message_id\":\"om_d33\"}}")
            };
        }
    }

    private sealed class StubBridgeHost : IBridgeHost
    {
        public void Post(string json) { }
        public nint GetWindowHandle() => 0;
        public void Mark(string stage) { }
        public string? AppVersion => null;
    }

    [Fact]
    public async Task Notification_state_store_dedupes_same_fingerprint_resends_on_change_and_sends_recovery_even_when_task_succeeded_disabled()
    {
        FeishuNotificationClient.ClearTokenCache();
        NotificationSettingsStore.Update(settings =>
        {
            settings.FeishuEnabled = true;
            settings.FeishuAppId = "cli_d33";
            settings.FeishuReceiveId = "oc_d33";
            settings.FeishuReceiveIdType = "chat_id";
            foreach (var rule in settings.Rules)
                rule.Enabled = rule.EventType != NotificationEvents.TaskSucceeded;
        }, feishuAppSecret: "sec_d33");

        var handler = new CaptureFeishuHandler();
        var service = new NotificationService(new FeishuNotificationClient(new HttpClient(handler)));
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 30, 1, 0, 0, TimeSpan.Zero));
        var statePath = Path.Combine(_directory, GroupSubmissionNotificationStateStore.FileName);
        var stateStore = new GroupSubmissionNotificationStateStore(statePath);

        var runA = MakeRun("doc-1", "2026-12-29", "uncertain", [
            MakeItem("weld", "焊接", "uncertain", "WriteStateUncertain"),
            MakeItem("cut", "下料", "failed", "AbortedAfterUncertainWrite"),
        ]);

        // 1. First alert sends
        await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(service, runA, stateStore, forceNotify: false, clock);
        Assert.Single(handler.Payloads);

        // 2. Identical fingerprint is suppressed across new store instance (cross-process simulation)
        var reloadedStore = new GroupSubmissionNotificationStateStore(statePath);
        await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(service, runA, reloadedStore, forceNotify: false, clock);
        Assert.Single(handler.Payloads);

        // 3. forceNotify (feishu_retry) bypasses dedupe
        await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(service, runA, reloadedStore, forceNotify: true, clock);
        Assert.Equal(2, handler.Payloads.Count);

        // 4. Changed attribution sends updated card
        var runB = MakeRun("doc-1", "2026-12-29", "uncertain", [
            MakeItem("weld", "焊接", "uncertain", "WriteStateUncertain"),
            MakeItem("cut", "下料", "completed", null),
        ]);
        await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(service, runB, reloadedStore, forceNotify: false, clock);
        Assert.Equal(3, handler.Payloads.Count);

        // 5. Completed after active alert sends recovery card even with TaskSucceeded disabled
        var runCompleted = MakeRun("doc-1", "2026-12-29", "completed", [
            MakeItem("weld", "焊接", "already_same", null),
            MakeItem("cut", "下料", "completed", null),
        ]);
        await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(service, runCompleted, reloadedStore, forceNotify: false, clock);
        Assert.Equal(4, handler.Payloads.Count);
        Assert.Contains("集团填报已恢复完成", ExtractCardContent(handler.Payloads[3]), StringComparison.Ordinal);

        // 6. Subsequent completed without active alert does NOT send
        await GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(service, runCompleted, reloadedStore, forceNotify: false, clock);
        Assert.Equal(4, handler.Payloads.Count);
    }

    [Fact]
    public async Task RunSafeRetryAsync_reconciles_uncertain_readonly_and_writes_only_safe_empty_items()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 30, 9, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsPath = Path.Combine(_directory, GroupSubmissionRunsStore.FileName);
        var runsStore = new GroupSubmissionRunsStore(runsPath);

        var seedIso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
        runsStore.UpsertScheduledRun(
            MakeRun("doc-1", "2026-12-29", "uncertain", [
                MakeItem("weld", "焊接", "uncertain", "WriteStateUncertain"),
                MakeItem("cut", "下料", "failed", "AbortedAfterUncertainWrite"),
            ]),
            new GroupSubmissionRunAttempt(1, seedIso, seedIso, "scheduled", [], ["焊接", "下料"]),
            nextRetryAt: null);

        var rules = new GroupSubmissionRules(true, "08:00", [1, 2, 3, 4, 5, 6, 0], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = new GroupSubmissionConfigurationView(
            1,
            [
                new GroupSubmissionBusiness("weld", "焊接", new("tbl/f1", "焊接", "tbl", "f1"), new("configured", "identity", null, "AD19", "12月")),
                new GroupSubmissionBusiness("cut", "下料", new("tbl/f2", "下料", "tbl", "f2"), new("configured", "identity", null, "AD20", "12月")),
            ],
            rules,
            true,
            null,
            [],
            new GroupSubmissionReadiness(2, 2, 0, 0, 0, []));

        var executedTokens = new List<string>();
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)new GroupSubmissionDocument("doc-1", 1), (string?)"https://docs.qq.com/sheet/test", (string?)"集团月报")),
            prepareRunAsync: (req, _, _, _, _) =>
            {
                var ids = req.BusinessIds ?? [];
                if (ids.SequenceEqual(["weld"]))
                {
                    // Weld is still empty -> reconciler keeps it uncertain, MUST NOT execute!
                    return Task.FromResult(MakePlan("plan-weld-never-execute", "2026-12-29", [
                        ReadyPlanItem("weld", "焊接", "89", 89, "AD19")
                    ]));
                }
                Assert.Equal(["cut"], ids);
                return Task.FromResult(MakePlan("plan-cut-safe", "2026-12-29", [
                    ReadyPlanItem("cut", "下料", "12", 12, "AD20")
                ]));
            },
            executeRunAsync: (req, _) =>
            {
                Assert.Null(req.ConflictDecisions);
                executedTokens.Add(req.PlanToken);
                return Task.FromResult(MakeRun("doc-1", "2026-12-29", "completed", [
                    MakeItem("cut", "下料", "completed", null)
                ]));
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        // Even if caller passes both weld (uncertain) and cut (safe) and deleted-id, only cut is executed.
        var result = await engine.RunSafeRetryAsync("doc-1", "2026-12-29", ["weld", "cut", "deleted-id"]);

        Assert.Equal(["plan-cut-safe"], executedTokens);
        Assert.Equal("uncertain", result.Status);
        Assert.Equal("uncertain", Assert.Single(result.Items, i => i.BusinessId == "weld").Status);
        Assert.Equal("completed", Assert.Single(result.Items, i => i.BusinessId == "cut").Status);
    }

    [Fact]
    public async Task ExecuteGroupSubmissionRunAsync_feishu_safe_retry_routes_without_planToken_and_without_deadlock()
    {
        TencentSheetTaskHandler.Save(new JsonObject
        {
            ["id"] = "doc-safe-1",
            ["name"] = "集团月报",
            ["configRevision"] = 1,
            ["config"] = new JsonObject { ["documentUrl"] = "https://docs.qq.com/sheet/test" }
        });

        var runsStore = AppServices.CreateGroupSubmissionRunsStore();
        runsStore.Append(MakeRun("doc-safe-1", "2026-12-29", "completed", [
            MakeItem("cut", "下料", "completed", null)
        ]));

        var dispatcher = new OperationDispatcher(new StubBridgeHost());
        using var payloadDoc = JsonDocument.Parse("{\"mode\":\"feishu_safe_retry\",\"documentId\":\"doc-safe-1\",\"targetDate\":\"2026-12-29\"}");

        var result = await dispatcher.ExecuteGroupSubmissionRunAsync(payloadDoc.RootElement, CancellationToken.None);
        await dispatcher.DrainPendingNotificationsAsync(TimeSpan.FromSeconds(5));
        Assert.Equal("completed", result.Status);
        Assert.Equal("2026-12-29", result.TargetDate);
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

    private static GroupSubmissionPlanItem ReadyPlanItem(string id, string name, string valueText, double numericValue, string address) =>
        new(
            id,
            name,
            "ready_to_write",
            new("ok", numericValue, valueText, 1),
            new("s1", "12月", 19, 30, address),
            new("", "", true, false),
            new("writable"),
            "fp-" + id,
            "write",
            null);

    private static GroupSubmissionPrepareRunResult MakePlan(string planToken, string targetDate, GroupSubmissionPlanItem[] items) =>
        new(
            "ready",
            planToken,
            "2099-01-01T00:00:00Z",
            1,
            targetDate,
            "yesterday",
            "ask",
            "scheduled",
            new("doc-1", 1, "https://docs.qq.com/sheet/test", "集团月报"),
            null,
            new(items.Length, items.Length, 0, 0, 0, 0, 0),
            items);

    private static GroupSubmissionRunItem MakeItem(string id, string name, string status, string? errorCode) =>
        new(
            id,
            name,
            status,
            null,
            null,
            "10",
            10,
            new("s1", "12月", 20, 30, "AD20"),
            new("", "", true, false),
            null,
            "fp-" + id,
            null,
            errorCode,
            errorCode);

    private static GroupSubmissionRunRecord MakeRun(string docId, string targetDate, string status, GroupSubmissionRunItem[] items) =>
        new(
            "run-1",
            "plan-1",
            1,
            docId,
            1,
            "https://docs.qq.com/sheet/test",
            "集团月报",
            targetDate,
            "yesterday",
            "ask",
            "scheduled",
            status,
            "2026-12-30T00:00:00Z",
            "2026-12-30T00:00:05Z",
            null,
            GroupSubmissionExecutionService.Summarize(items),
            new(false),
            items);
}
