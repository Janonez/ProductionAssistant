using System.Diagnostics;
using System.Text.Json.Nodes;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class GroupSubmissionNotificationDrainTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "group-submission-drain-test-" + Guid.NewGuid().ToString("N"));
    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");

    public GroupSubmissionNotificationDrainTests()
    {
        Directory.CreateDirectory(_directory);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _directory);
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _originalDataDir);
        try
        {
            if (Directory.Exists(_directory))
                Directory.Delete(_directory, recursive: true);
        }
        catch
        {
        }
    }

    private sealed class StubBridgeHost : IBridgeHost
    {
        public List<string> Marks { get; } = [];
        public void Post(string json) { }
        public nint GetWindowHandle() => 0;
        public void Mark(string stage) => Marks.Add(stage);
        public string? AppVersion => null;
    }

    private sealed class FakeTimeProvider(DateTimeOffset initialUtc) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => initialUtc;
    }

    private static string SeedDocument(string documentId = "doc00000000000000000000000000001")
    {
        TencentSheetTaskHandler.Save(new JsonObject
        {
            ["id"] = documentId,
            ["name"] = "测试集团月报",
            ["configRevision"] = 1,
            ["config"] = new JsonObject
            {
                ["documentUrl"] = "https://docs.qq.com/sheet/test"
            }
        });
        return documentId;
    }

    [Fact]
    public async Task DrainPendingNotificationsAsync_waits_for_delayed_scheduled_and_missed_run_notifications()
    {
        var docId = SeedDocument();
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        // 2026-12-16 09:30 +08:00 (Wednesday)
        var nowUtc = new DateTimeOffset(2026, 12, 16, 9, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime();
        var host = new StubBridgeHost();
        var dispatcher = new OperationDispatcher(host);

        var missedCompleted = false;
        var scheduledCompleted = false;
        var engine = dispatcher.CreateGroupSubmissionRetryEngine(
            timeProvider: new FakeTimeProvider(nowUtc),
            timeZone: tz,
            notifyMissedRunAsync: async _ =>
            {
                await Task.Delay(150);
                missedCompleted = true;
            },
            notifyScheduledRunAsync: async _ =>
            {
                await Task.Delay(150);
                scheduledCompleted = true;
            });

        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = new GroupSubmissionConfigurationView(1, [], rules, true, null, [], new GroupSubmissionReadiness(1, 1, 0, 0, 0, []));
        var missed = engine.EvaluateMissedRun(configView, new GroupSubmissionDocument(docId, 1), nowUtc);
        Assert.NotNull(missed);

        await engine.RunScheduledAttemptAsync(targetDate: "2026-12-15");

        await dispatcher.DrainPendingNotificationsAsync(TimeSpan.FromSeconds(5));
        Assert.True(missedCompleted);
        Assert.True(scheduledCompleted);
    }

    [Fact]
    public async Task DrainPendingNotificationsAsync_isolates_notification_exceptions_and_timeouts()
    {
        SeedDocument();
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var nowUtc = new DateTimeOffset(2026, 12, 16, 9, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime();
        var host = new StubBridgeHost();
        var dispatcher = new OperationDispatcher(host);

        // Case 1: notification callback throws
        var failingEngine = dispatcher.CreateGroupSubmissionRetryEngine(
            timeProvider: new FakeTimeProvider(nowUtc),
            timeZone: tz,
            notifyScheduledRunAsync: _ => throw new InvalidOperationException("模拟网络异常"));

        await failingEngine.RunScheduledAttemptAsync(targetDate: "2026-12-15");
        await dispatcher.DrainPendingNotificationsAsync(TimeSpan.FromSeconds(5));
        Assert.Contains(host.Marks, mark => mark.StartsWith("group-submission-notification-failed:scheduled-run:InvalidOperationException", StringComparison.Ordinal));

        // Case 2: notification callback exceeds drain timeout without blocking exit
        using var blocker = new ManualResetEventSlim(false);
        var slowEngine = dispatcher.CreateGroupSubmissionRetryEngine(
            timeProvider: new FakeTimeProvider(nowUtc),
            timeZone: tz,
            notifyScheduledRunAsync: _ => Task.Run(() => blocker.Wait(TimeSpan.FromSeconds(5))));

        await slowEngine.RunScheduledAttemptAsync(targetDate: "2026-12-15");
        var sw = Stopwatch.StartNew();
        await dispatcher.DrainPendingNotificationsAsync(TimeSpan.FromMilliseconds(100));
        sw.Stop();
        blocker.Set();

        Assert.True(sw.Elapsed < TimeSpan.FromMilliseconds(1500), $"Drain took too long: {sw.Elapsed}");
        Assert.Contains(host.Marks, mark => mark.StartsWith("group-submission-notification-drain-timeout:", StringComparison.Ordinal));
    }
}
