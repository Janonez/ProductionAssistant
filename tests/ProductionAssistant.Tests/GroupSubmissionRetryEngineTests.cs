using System.Globalization;
using System.Text.Json;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class GroupSubmissionRetryEngineTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "group-submission-retry-test-" + Guid.NewGuid().ToString("N"));
    private static readonly GroupSubmissionDocument Document = new("doc-1", 1);
    private const string DocumentUrl = "https://docs.qq.com/sheet/test";

    private sealed class FakeTimeProvider(DateTimeOffset initialUtc) : TimeProvider
    {
        private DateTimeOffset _utcNow = initialUtc;
        public override DateTimeOffset GetUtcNow() => _utcNow;
        public void Advance(TimeSpan delta) => _utcNow = _utcNow.Add(delta);
        public void SetUtcNow(DateTimeOffset utcNow) => _utcNow = utcNow;
    }

    private string RunsPath => Path.Combine(_directory, GroupSubmissionRunsStore.FileName);

    [Fact]
    public async Task Writes_ready_items_immediately_retries_missing_and_stops_when_only_conflict_remains()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        // 2026-12-16 08:40 +08:00 (Wednesday)
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 8, 40, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);

        var attemptCall = 0;
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, cfg, doc, url, ct) =>
            {
                attemptCall++;
                if (attemptCall == 1)
                {
                    Assert.Null(req.BusinessIds);
                    return Task.FromResult(MakePlan(
                        "plan-1",
                        "2026-12-15",
                        [
                            ReadyItem("b1", "下料"),
                            MissingItem("b2", "型材"),
                            MissingItem("b3", "板材"),
                            ConflictItem("b4", "焊接"),
                        ]));
                }

                // Second attempt should only retry b2 and b3 (not b1 or b4).
                Assert.NotNull(req.BusinessIds);
                Assert.Equal(["b2", "b3"], req.BusinessIds!);
                return Task.FromResult(MakePlan(
                    "plan-2",
                    "2026-12-15",
                    [
                        ReadyItem("b2", "型材"),
                        ReadyItem("b3", "板材"),
                    ]));
            },
            executeRunAsync: (req, ct) =>
            {
                var nowIso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
                if (req.PlanToken == "plan-1")
                {
                    return Task.FromResult(MakeRunRecord("run-a1", "2026-12-15", "partial", nowIso, [
                        RunItem("b1", "下料", "completed"),
                        RunItem("b2", "型材", "missing_data", "MissingData", "无数据"),
                        RunItem("b3", "板材", "missing_data", "MissingData", "无数据"),
                        RunItem("b4", "焊接", "conflict_pending", "ValueConflict", "已有不同值"),
                    ]));
                }

                return Task.FromResult(MakeRunRecord("run-a2", "2026-12-15", "completed", nowIso, [
                    RunItem("b2", "型材", "completed"),
                    RunItem("b3", "板材", "completed"),
                ]));
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        // 08:40 first scheduled tick
        await engine.TickAsync();
        var afterFirst = runsStore.List("doc-1", 10);
        Assert.Single(afterFirst);
        Assert.Equal("partial", afterFirst[0].Status);
        Assert.NotNull(afterFirst[0].NextRetryAt);
        Assert.Single(afterFirst[0].Attempts!);

        // Advance 30 minutes to 09:10 -> second attempt writes b2, b3, leaving only b4 (conflict_pending)
        clock.Advance(TimeSpan.FromMinutes(30));
        await engine.TickAsync();

        var afterSecond = runsStore.List("doc-1", 10);
        Assert.Single(afterSecond);
        Assert.Equal(afterFirst[0].RunId, afterSecond[0].RunId);
        Assert.Equal(2, afterSecond[0].Attempts!.Length);
        Assert.Equal(3, afterSecond[0].Summary.Completed);
        Assert.Equal(1, afterSecond[0].Summary.ConflictPending);
        Assert.Null(afterSecond[0].NextRetryAt); // Stops retrying when only conflict remains
        Assert.NotEqual(afterFirst[0].FinishedAt, afterSecond[0].UpdatedAt);
    }

    [Theory]
    [InlineData("blocked", "DataSourceNeedsRebind")]
    [InlineData("blocked", "LoginRequired")]
    [InlineData("blocked", "SheetNotFound")]
    [InlineData("blocked", "AccessDenied")]
    [InlineData("blocked", "CellProtected")]
    [InlineData("blocked", "TargetCellHasFormula")]
    [InlineData("conflict_pending", "ValueConflict")]
    [InlineData("uncertain", "WriteStateUncertain")]
    public void Non_retryable_errors_never_schedule_retry(string itemStatus, string errorCode)
    {
        var item = RunItem("b1", "下料", itemStatus, errorCode, "不可重试");
        Assert.False(GroupSubmissionRetryEngine.IsItemRetryable(item));
    }

    [Fact]
    public async Task Stops_retrying_after_cutoff_time()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 13, 45, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);

        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, cfg, doc, url, ct) => Task.FromResult(MakePlan(null, "2026-12-15", [MissingItem("b1", "下料")])),
            executeRunAsync: (req, ct) => throw new InvalidOperationException("Should not execute"),
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz);

        // At 13:45, next retry (14:15) > 14:00 cutoff -> NextRetryAt must be null
        await engine.TickAsync();
        var runs = runsStore.List("doc-1", 10);
        Assert.Single(runs);
        Assert.Null(runs[0].NextRetryAt);
    }

    [Fact]
    public async Task Retry_cutoff_includes_entire_cutoff_minute_for_profile_busy()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 22, 8, 20, 2, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:20", [0, 1, 2, 3, 4, 5, 6], "wait", 10, "08:30", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);

        var executeCount = 0;
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, cfg, doc, url, ct) => Task.FromResult(MakePlan("plan-1", "2026-12-21", [ReadyItem("b1", "下料")])),
            executeRunAsync: (req, ct) =>
            {
                executeCount++;
                var iso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
                if (executeCount == 1)
                {
                    return Task.FromResult(new GroupSubmissionRunRecord(
                        RunId: "run-busy-1",
                        PlanToken: "plan-1",
                        ConfigurationRevision: 1,
                        DocumentId: "doc-1",
                        DocumentRevision: 1,
                        DocumentUrl: DocumentUrl,
                        DocumentName: "集团月报",
                        TargetDate: "2026-12-21",
                        BusinessDateMode: "yesterday",
                        ConflictPolicy: "ask",
                        Trigger: "scheduled",
                        Status: "blocked",
                        StartedAt: iso,
                        FinishedAt: iso,
                        BlockingError: new GroupSubmissionBlockingError("ProfileBusy", "专用浏览器配置正被其他进程使用，请先结束该会话。"),
                        Summary: new GroupSubmissionRunSummary(1, 0, 0, 0, 0, 0, 0, 1, 0, 0),
                        Diagnostics: new GroupSubmissionRunDiagnostics(false),
                        Items: [],
                        UpdatedAt: iso));
                }

                return Task.FromResult(MakeRunRecord("run-ok-2", "2026-12-21", "completed", iso, [RunItem("b1", "下料", "completed")]));
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        await engine.TickAsync();
        var afterFirst = runsStore.List("doc-1", 10);
        Assert.Single(afterFirst);
        Assert.Equal("blocked", afterFirst[0].Status);
        Assert.NotNull(afterFirst[0].NextRetryAt);

        clock.SetUtcNow(new DateTimeOffset(2026, 12, 22, 8, 30, 15, TimeSpan.FromHours(8)).ToUniversalTime());
        await engine.TickAsync();
        var afterSecond = runsStore.List("doc-1", 10);
        Assert.Single(afterSecond);
        Assert.Equal(2, executeCount);
        Assert.Equal("completed", afterSecond[0].Status);
        Assert.Null(afterSecond[0].NextRetryAt);
    }

    [Fact]
    public async Task Merges_same_day_scheduled_runs_and_sorts_by_updated_at_above_newer_manual_run()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 8, 40, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 140, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);

        var call = 0;
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, cfg, doc, url, ct) =>
            {
                call++;
                return Task.FromResult(call == 1
                    ? MakePlan(null, "2026-12-15", [MissingItem("b1", "下料"), MissingItem("b2", "焊接")])
                    : MakePlan("plan-2", "2026-12-15", [ReadyItem("b2", "焊接")]));
            },
            executeRunAsync: (req, ct) =>
            {
                var iso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
                return Task.FromResult(MakeRunRecord("run-sched-exec", "2026-12-15", "completed", iso, [RunItem("b2", "焊接", "completed")]));
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        await engine.TickAsync(); // 08:40 scheduled attempt 1 (next retry 11:00)

        // 09:30 manual run completes b1 (b2 still missing, so 11:00 scheduled retry still runs for b2)
        var manualIso = new DateTimeOffset(2026, 12, 16, 9, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        runsStore.Append(MakeRunRecord("run-manual-0930", "2026-12-15", "completed", manualIso, [RunItem("b1", "下料", "completed")], trigger: "manual"));

        // 11:00 scheduled retry attempt 2
        clock.SetUtcNow(new DateTimeOffset(2026, 12, 16, 11, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        await engine.TickAsync();

        var ordered = runsStore.List("doc-1", 10);
        Assert.Equal(2, ordered.Length);
        Assert.Equal("scheduled", ordered[0].Trigger); // 08:40 started, 11:00 updated -> ranks before 09:30 manual
        Assert.Equal("manual", ordered[1].Trigger);
        Assert.Equal(2, ordered[0].Attempts!.Length);

        var rawJson = GroupSubmissionRunsStore.Read(RunsPath, "doc-1", 10);
        Assert.Equal("scheduled", rawJson[0].GetProperty("trigger").GetString());
    }

    [Fact]
    public async Task Exclusive_gate_busy_schedules_retry_without_crashing()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 8, 40, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);

        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (_, _, _, _, _) => throw new InvalidOperationException("Should not run when busy"),
            executeRunAsync: (_, _) => throw new InvalidOperationException("Should not run when busy"),
            runsStore: runsStore,
            exclusiveExecuteGate: (_, _) => throw new InvalidOperationException("该操作正在进行中，请等待完成。"),
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        await engine.TickAsync();
        var runs = runsStore.List("doc-1", 10);
        Assert.Single(runs);
        Assert.Equal("OperationBusy", runs[0].BlockingError?.Code);
        Assert.NotNull(runs[0].NextRetryAt);
    }

    [Fact]
    public void Missed_run_watcher_triggers_once_per_day_when_past_delay_and_no_runs()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 9, 15, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);

        var events = new List<GroupSubmissionMissedRunDetected>();
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (_, _, _, _, _) => throw new NotImplementedException(),
            executeRunAsync: (_, _) => throw new NotImplementedException(),
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz);
        engine.MissedRunDetected += events.Add;

        // 09:05 < 08:40 + 30min (09:10) -> does not trigger
        engine.EvaluateMissedRun(configView, Document, new DateTimeOffset(2026, 12, 16, 9, 5, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        Assert.Empty(events);

        // 09:15 >= 09:10 -> triggers once
        engine.EvaluateMissedRun(configView, Document);
        Assert.Single(events);
        Assert.Equal("2026-12-15", events[0].TargetDate);

        // Repeated check same day -> idempotent
        engine.EvaluateMissedRun(configView, Document);
        Assert.Single(events);
    }

    [Fact]
    public void Module_level_scheduler_flag_enables_only_tencent_sheet_scheduler_in_development()
    {
        var baseDir = Path.Combine(_directory, "env-enabled");
        Directory.CreateDirectory(baseDir);
        File.WriteAllText(Path.Combine(baseDir, "appsettings.Development.json"), """
        {
          "Scheduler": {
            "Enabled": false,
            "GroupSubmissionSchedulerEnabled": true
          }
        }
        """);

        var resolved = RuntimeEnvironment.Resolve(["--environment", "Development"], null, baseDir, _directory);
        Assert.False(resolved.SchedulerEnabled);
        Assert.True(resolved.GroupSubmissionSchedulerEnabled);
        Assert.True(TencentSheetTaskScheduler.IsAvailableFor(resolved));

        var disabledDir = Path.Combine(_directory, "env-disabled");
        Directory.CreateDirectory(disabledDir);
        File.WriteAllText(Path.Combine(disabledDir, "appsettings.Development.json"), """
        {
          "Scheduler": {
            "Enabled": false,
            "GroupSubmissionSchedulerEnabled": false
          }
        }
        """);

        var disabled = RuntimeEnvironment.Resolve(["--environment", "Development"], null, disabledDir, _directory);
        Assert.False(disabled.SchedulerEnabled);
        Assert.False(disabled.GroupSubmissionSchedulerEnabled);
        Assert.False(TencentSheetTaskScheduler.IsAvailableFor(disabled));

        var docGuid = "0123456789abcdef0123456789abcdef";
        var expectedTaskName = $"ProductionAssistant-{RuntimeEnvironment.Current.Name}-TencentSheet-{docGuid}";
        Assert.Equal(expectedTaskName, TencentSheetTaskScheduler.TaskName(docGuid));

        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var xml = TencentSheetTaskScheduler.CreateGroupSubmissionXml(docGuid, @"C:\app\ProductionAssistant.Sidecar.exe", "S-1-5-18", rules);
        Assert.Contains($"--environment {RuntimeEnvironment.Current.Name} --run-automation-task --task-type {TencentSheetTaskScheduler.GroupSubmissionTaskType} --task-id {docGuid}", xml);
        Assert.Contains("<StartWhenAvailable>true</StartWhenAvailable>", xml);
    }

    [Fact]
    public async Task Scheduled_start_respects_two_minute_grace_period_when_windows_scheduler_is_available()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 8, 40, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);

        var prepareCalls = 0;
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, cfg, doc, url, ct) =>
            {
                prepareCalls++;
                return Task.FromResult(MakePlan("plan-1", req.TargetDate!, [ReadyItem("b1", "下料")]));
            },
            executeRunAsync: (req, ct) =>
            {
                var iso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
                return Task.FromResult(MakeRunRecord("run-1", "2026-12-15", "completed", iso, [RunItem("b1", "下料", "completed")]));
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => true,
            environmentName: "TestGrace-" + Guid.NewGuid().ToString("N"));

        // 08:40:00 and 08:41:59 must NOT preempt Windows Task Scheduler.
        await engine.TickAsync();
        Assert.Equal(0, prepareCalls);

        clock.SetUtcNow(new DateTimeOffset(2026, 12, 16, 8, 41, 59, TimeSpan.FromHours(8)).ToUniversalTime());
        await engine.TickAsync();
        Assert.Equal(0, prepareCalls);

        // 08:42:00 (after 2-minute grace period) with no run record triggers fallback execution.
        clock.SetUtcNow(new DateTimeOffset(2026, 12, 16, 8, 42, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        await engine.TickAsync();
        Assert.Equal(1, prepareCalls);
    }

    [Fact]
    public async Task Concurrent_scheduled_attempts_for_same_slot_run_once_and_silently_skip_duplicate()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 8, 40, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);
        var isolatedEnv = "TestMutex-" + Guid.NewGuid().ToString("N");

        var prepareCalls = 0;
        var completedNotifications = 0;
        var firstEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseFirst = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        GroupSubmissionRetryEngine CreateEngine(bool blockPrepare)
        {
            var e = new GroupSubmissionRetryEngine(
                contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
                prepareRunAsync: async (req, cfg, doc, url, ct) =>
                {
                    Interlocked.Increment(ref prepareCalls);
                    if (blockPrepare)
                    {
                        firstEntered.TrySetResult();
                        await releaseFirst.Task;
                    }
                    return MakePlan("plan-1", req.TargetDate!, [ReadyItem("b1", "下料")]);
                },
                executeRunAsync: (req, ct) =>
                {
                    var iso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
                    return Task.FromResult(MakeRunRecord("run-1", "2026-12-15", "completed", iso, [RunItem("b1", "下料", "completed")]));
                },
                runsStore: runsStore,
                timeProvider: clock,
                timeZone: tz,
                environmentName: isolatedEnv);
            e.ScheduledRunCompleted += _ => Interlocked.Increment(ref completedNotifications);
            return e;
        }

        var engine1 = CreateEngine(blockPrepare: true);
        var engine2 = CreateEngine(blockPrepare: false);

        var task1 = engine1.RunScheduledAttemptAsync(targetDate: "2026-12-15");
        await firstEntered.Task;

        var task2 = await engine2.RunScheduledAttemptAsync(targetDate: "2026-12-15");
        releaseFirst.SetResult();
        var run1 = await task1;

        Assert.Equal("completed", run1.Status);
        Assert.True(task2.Status is "running" or "skipped" or "completed");
        Assert.Equal(1, prepareCalls);
        Assert.Equal(1, completedNotifications);
    }

    [Fact]
    public void Automation_launcher_parses_and_validates_target_date_arguments()
    {
        Assert.Null(AutomationLauncher.ParseTargetDateOverride(null));
        Assert.Null(AutomationLauncher.ParseTargetDateOverride("   "));
        Assert.Equal("2026-12-25", AutomationLauncher.ParseTargetDateOverride(" 2026-12-25 "));

        Assert.Equal("2026-12-25", AutomationLauncher.ReadTargetDateArgument(["--run-automation-task", "--target-date", "2026-12-25"]));
        Assert.Equal("2026-12-26", AutomationLauncher.ReadTargetDateArgument(["--target-date=2026-12-26"]));
        Assert.Null(AutomationLauncher.ReadTargetDateArgument(["--run-automation-task", "--task-type", "group_submission"]));

        Assert.Throws<ArgumentException>(() => AutomationLauncher.ParseTargetDateOverride("2026/12/25"));
        Assert.Throws<ArgumentException>(() => AutomationLauncher.ParseTargetDateOverride("2026-02-30"));
        Assert.Throws<ArgumentException>(() => AutomationLauncher.ParseTargetDateOverride("abc"));
        Assert.Throws<ArgumentException>(() => AutomationLauncher.ReadTargetDateArgument(["--target-date"]));
    }

    [Fact]
    public async Task Explicit_target_date_override_flows_through_scheduled_attempt()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 8, 40, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules);

        string? observedTargetDate = null;
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, cfg, doc, url, ct) =>
            {
                observedTargetDate = req.TargetDate;
                return Task.FromResult(MakePlan("plan-future", req.TargetDate!, [ReadyItem("b1", "下料")]));
            },
            executeRunAsync: (req, ct) =>
            {
                var iso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
                return Task.FromResult(MakeRunRecord("run-future", "2026-12-25", "completed", iso, [RunItem("b1", "下料", "completed")]));
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz);

        var run = await engine.RunScheduledAttemptAsync(targetDate: "2026-12-25");
        Assert.Equal("2026-12-25", observedTargetDate);
        Assert.Equal("2026-12-25", run.TargetDate);
        Assert.Equal("completed", run.Status);
    }

    private static GroupSubmissionConfigurationView CreateConfigView(GroupSubmissionRules rules) =>
        new(1, [], rules, true, null, [], new GroupSubmissionReadiness(1, 1, 0, 0, 0, []));

    private static GroupSubmissionPlanItem ReadyItem(string id, string name) =>
        new(id, name, "ready_to_write", new("ok", 10, "10", 1, "吨"), new("s1", "2026年12月", 5, 10, "K6"), new("", "", true, false), new("writable"), "fp-" + id, "write", null);

    private static GroupSubmissionPlanItem MissingItem(string id, string name) =>
        new(id, name, "missing_data", new("missing", null, null, 0), new("s1", "2026年12月", 5, 10, "K6"), new("", "", true, false), new("writable"), "fp-" + id, "wait_missing", new("MissingData", "无数据"));

    private static GroupSubmissionPlanItem ConflictItem(string id, string name) =>
        new(id, name, "conflict", new("ok", 20, "20", 1, "吨"), new("s1", "2026年12月", 5, 10, "K6"), new("15", "15", false, false), new("writable"), "fp-" + id, "ask_overwrite", new("ValueConflict", "已有不同值"));

    private static GroupSubmissionPrepareRunResult MakePlan(string? planToken, string targetDate, GroupSubmissionPlanItem[] items) =>
        new(planToken is null ? "blocked" : "ready", planToken, "2099-01-01T00:00:00Z", 1, targetDate, "yesterday", "ask", "scheduled",
            new GroupSubmissionPlanDocument(Document.Id, Document.Revision, DocumentUrl, "集团月报"),
            null, new GroupSubmissionPlanSummary(items.Length, 0, 0, 0, 0, 0, 0), items);

    private static GroupSubmissionRunItem RunItem(string id, string name, string status, string? errorCode = null, string? errorMsg = null) =>
        new(id, name, status, null, null, "10", 10, new("s1", "2026年12月", 5, 10, "K6"), new("", "", true, false), null, "fp-" + id, null, errorCode, errorMsg);

    private static GroupSubmissionRunRecord MakeRunRecord(string runId, string targetDate, string status, string iso, GroupSubmissionRunItem[] items, string trigger = "scheduled") =>
        new(runId, "plan-1", 1, Document.Id, Document.Revision, DocumentUrl, "集团月报", targetDate, "yesterday", "ask", trigger, status, iso, iso, null,
            GroupSubmissionExecutionService.Summarize(items), new(false), items, iso);

    public void Dispose()
    {
        if (Directory.Exists(_directory))
            Directory.Delete(_directory, true);
    }
}
