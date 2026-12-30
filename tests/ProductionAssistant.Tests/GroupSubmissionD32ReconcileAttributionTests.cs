using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class GroupSubmissionD32ReconcileAttributionTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "group-d32-test-" + Guid.NewGuid().ToString("N"));
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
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

    public void Dispose()
    {
        if (Directory.Exists(_directory))
            Directory.Delete(_directory, recursive: true);
    }

    [Fact]
    public void Legacy_runs_json_without_new_fields_deserializes_cleanly()
    {
        Directory.CreateDirectory(_directory);
        const string legacyJson = """
            [
              {
                "runId": "run-legacy-1",
                "planToken": "pt-1",
                "configurationRevision": 2,
                "documentId": "doc-1",
                "documentRevision": 1,
                "documentUrl": "https://docs.qq.com/sheet/test",
                "documentName": "集团月报",
                "targetDate": "2026-12-26",
                "businessDateMode": "yesterday",
                "conflictPolicy": "ask",
                "trigger": "scheduled",
                "status": "uncertain",
                "startedAt": "2026-12-26T00:00:00Z",
                "finishedAt": "2026-12-26T00:01:00Z",
                "blockingError": { "code": "WriteStateUncertain", "message": "状态不确定" },
                "summary": {
                  "total": 1, "attempted": 1, "completed": 0, "alreadySame": 0,
                  "conflictPending": 0, "conflictSkipped": 0, "missingData": 0,
                  "blocked": 0, "failed": 0, "uncertain": 1
                },
                "diagnostics": { "closedPreviewWindow": false },
                "items": [
                  {
                    "businessId": "weld",
                    "businessName": "焊接",
                    "status": "uncertain",
                    "conflictDecision": null,
                    "authorizedAt": null,
                    "valueText": "89",
                    "numericValue": 89,
                    "target": { "sheetId": "s1", "sheetName": "12月", "row": 19, "col": 30, "address": "AD19" },
                    "existingBefore": { "rawValue": "", "displayText": "", "isEmpty": true, "hasFormula": false },
                    "verifiedAfter": null,
                    "originalFingerprint": "fp-weld",
                    "writeStage": "LOCAL_COMMIT",
                    "errorCode": "WriteStateUncertain",
                    "errorMessage": "写入中断"
                  }
                ]
              }
            ]
            """;
        File.WriteAllText(RunsPath, legacyJson);

        var store = new GroupSubmissionRunsStore(RunsPath);
        var loaded = store.ReadAll();

        Assert.Single(loaded);
        Assert.Null(loaded[0].FailureAttribution);
        Assert.Single(loaded[0].Items);
        Assert.Null(loaded[0].Items[0].RawErrorCode);
        Assert.Null(loaded[0].Items[0].RawErrorMessage);
        Assert.Null(loaded[0].Items[0].RecoveredByReadback);
    }

    [Fact]
    public async Task Execution_service_propagates_worker_diagnostic_fields()
    {
        var now = new DateTimeOffset(2026, 12, 26, 8, 0, 0, TimeSpan.FromHours(8));
        var planStore = new GroupSubmissionPlanStore(() => now);
        var runsStore = new GroupSubmissionRunsStore(RunsPath);

        var plan = new GroupSubmissionPrepareRunResult(
            Status: "ready",
            PlanToken: null,
            ExpiresAt: null,
            ConfigurationRevision: 1,
            TargetDate: "2026-12-25",
            BusinessDateMode: "yesterday",
            ConflictPolicy: "ask",
            Trigger: "manual",
            Document: new("doc-1", 1, DocumentUrl, "集团月报"),
            BlockingError: null,
            Summary: new(2, 2, 0, 0, 0, 0, 0),
            Items: [
                ReadyPlanItem("cut", "下料", "89", 89, "AD18"),
                ReadyPlanItem("weld", "焊接", "12", 12, "AD19"),
            ]);
        var (token, _) = planStore.Issue(plan, "doc-1", 1);

        var service = new GroupSubmissionExecutionService(
            (_, _) => Task.FromResult(JsonSerializer.SerializeToElement(new
            {
                closedPreviewWindow = false,
                blockingError = (object?)null,
                items = new object[]
                {
                    new
                    {
                        businessId = "cut",
                        status = "completed",
                        writeStage = "CLOUD_SYNC",
                        errorCode = (string?)null,
                        errorMessage = (string?)null,
                        rawErrorCode = "LocalCommitTimeout",
                        rawErrorMessage = "初次回读超时，原位二次回读已确认",
                        recoveredByReadback = true,
                        verifiedAfter = new { rawValue = "89", displayText = "89.00", isEmpty = false, hasFormula = false }
                    },
                    new
                    {
                        businessId = "weld",
                        status = "failed",
                        writeStage = "LOCAL_COMMIT",
                        errorCode = "LocalCommitMismatch",
                        errorMessage = "原位核验确认单元格仍为原值",
                        rawErrorCode = "LocalCommitMismatch",
                        rawErrorMessage = "pageGeneration unchanged, zero save activity",
                        recoveredByReadback = false,
                        verifiedAfter = (object?)null
                    }
                }
            }, JsonOptions)),
            planStore,
            runsStore,
            () => 1,
            _ => 1,
            () => now);

        var run = await service.ExecuteRunAsync(new GroupSubmissionExecuteRunRequest(token));

        var cut = Assert.Single(run.Items, i => i.BusinessId == "cut");
        Assert.Equal("LocalCommitTimeout", cut.RawErrorCode);
        Assert.Equal("初次回读超时，原位二次回读已确认", cut.RawErrorMessage);
        Assert.True(cut.RecoveredByReadback);

        var weld = Assert.Single(run.Items, i => i.BusinessId == "weld");
        Assert.Equal("LocalCommitMismatch", weld.RawErrorCode);
        Assert.Equal("pageGeneration unchanged, zero save activity", weld.RawErrorMessage);
        Assert.False(weld.RecoveredByReadback);
        Assert.NotNull(run.FailureAttribution);
        Assert.Equal(["焊接"], run.FailureAttribution!.PreWriteFailedItems);
        AssertDoesNotContainTechnicalJargon(run.FailureAttribution.SummaryText);
    }

    [Theory]
    [InlineData(89, "89", "89", "89.00 ", true)]
    [InlineData(0, "0", "0", "0.00", true)]
    [InlineData(0, "0", "-", "-", true)]
    [InlineData(0, "0", "—", "—", true)]
    [InlineData(0, "0", "–", "–", true)]
    [InlineData(1234.5, "1234.5", "1,234.50", "1,234.50", true)]
    [InlineData(89, "89", "\u00A089.00\u200B", "\u00A089.00\uFEFF", true)]
    [InlineData(0, "0", "-\u00A0", "-\u00A0", true)]
    [InlineData(89, "89", "90", "90", false)]
    public void Cell_value_comparer_handles_formatting_nbsp_zero_width_and_accounting_zero(
        double targetNum,
        string targetText,
        string rawValue,
        string displayText,
        bool expectedMatch)
    {
        var cell = new GroupSubmissionPlanExistingCell(rawValue, displayText, IsEmpty: false, HasFormula: false);
        Assert.Equal(expectedMatch, GroupSubmissionCellValueComparer.MatchesTargetValue(targetNum, targetText, cell));
    }

    [Fact]
    public void Cell_value_comparer_matches_existing_cells_across_empty_and_formatted_equivalents()
    {
        var emptyA = new GroupSubmissionPlanExistingCell("", "", IsEmpty: true, HasFormula: false);
        var emptyB = new GroupSubmissionPlanExistingCell("", "", IsEmpty: true, HasFormula: false);
        var numA = new GroupSubmissionPlanExistingCell("89", "89.00\u00A0", IsEmpty: false, HasFormula: false);
        var numB = new GroupSubmissionPlanExistingCell("89.0", "89", IsEmpty: false, HasFormula: false);
        var other = new GroupSubmissionPlanExistingCell("90", "90", IsEmpty: false, HasFormula: false);

        Assert.True(GroupSubmissionCellValueComparer.MatchesExistingCell(emptyA, emptyB));
        Assert.True(GroupSubmissionCellValueComparer.MatchesExistingCell(numA, numB));
        Assert.False(GroupSubmissionCellValueComparer.MatchesExistingCell(emptyA, numA));
        Assert.False(GroupSubmissionCellValueComparer.MatchesExistingCell(numA, other));
    }

    [Fact]
    public void Reconciler_covers_all_four_outcomes_and_never_allows_auto_replay_on_uncertain()
    {
        var emptyBefore = new GroupSubmissionPlanExistingCell("", "", IsEmpty: true, HasFormula: false);
        var uncertainItem = UncertainRunItem("weld", "焊接", "89", 89, "AD19", emptyBefore);

        // 1. ConfirmedWritten -> already_same
        var writtenPlan = PlanWithExisting("weld", "焊接", new("89", "89.00\u00A0", IsEmpty: false, HasFormula: false));
        var resWritten = GroupSubmissionReconciler.ReconcileItem(uncertainItem, writtenPlan);
        Assert.Equal(GroupSubmissionReconciliationOutcome.ConfirmedWritten, resWritten.Outcome);
        Assert.Equal("already_same", resWritten.MappedItemStatus);
        var appliedWritten = GroupSubmissionReconciler.ApplyReconciliation(uncertainItem, resWritten);
        Assert.Equal("already_same", appliedWritten.Status);
        Assert.Null(appliedWritten.ErrorCode);
        Assert.NotNull(appliedWritten.VerifiedAfter);

        // 2. ConfirmedNotWritten -> stays uncertain (zero auto-replay!)
        var notWrittenPlan = PlanWithExisting("weld", "焊接", emptyBefore);
        var resNotWritten = GroupSubmissionReconciler.ReconcileItem(uncertainItem, notWrittenPlan);
        Assert.Equal(GroupSubmissionReconciliationOutcome.ConfirmedNotWritten, resNotWritten.Outcome);
        Assert.Equal("uncertain", resNotWritten.MappedItemStatus);
        var appliedNotWritten = GroupSubmissionReconciler.ApplyReconciliation(uncertainItem, resNotWritten);
        Assert.Equal("uncertain", appliedNotWritten.Status);
        Assert.False(GroupSubmissionRetryEngine.IsItemRetryable(appliedNotWritten));

        // 3. ExternalValueChanged -> stays uncertain (no pseudo conflict_pending!)
        var changedPlan = PlanWithExisting("weld", "焊接", new("99", "99", IsEmpty: false, HasFormula: false));
        var resChanged = GroupSubmissionReconciler.ReconcileItem(uncertainItem, changedPlan);
        Assert.Equal(GroupSubmissionReconciliationOutcome.ExternalValueChanged, resChanged.Outcome);
        Assert.Equal("uncertain", resChanged.MappedItemStatus);
        var appliedChanged = GroupSubmissionReconciler.ApplyReconciliation(uncertainItem, resChanged);
        Assert.Equal("uncertain", appliedChanged.Status);
        Assert.False(GroupSubmissionRetryEngine.IsItemRetryable(appliedChanged));

        // 4. StillUncertain (null plan item) -> stays uncertain
        var resStill = GroupSubmissionReconciler.ReconcileItem(uncertainItem, null);
        Assert.Equal(GroupSubmissionReconciliationOutcome.StillUncertain, resStill.Outcome);
        Assert.Equal("uncertain", resStill.MappedItemStatus);
        var appliedStill = GroupSubmissionReconciler.ApplyReconciliation(uncertainItem, resStill);
        Assert.Equal("uncertain", appliedStill.Status);
        Assert.False(GroupSubmissionRetryEngine.IsItemRetryable(appliedStill));
    }

    [Theory]
    [InlineData("LocalCommitMismatch")]
    [InlineData("AbortedAfterUncertainWrite")]
    public void D31_safe_failed_codes_are_explicitly_retryable(string errorCode)
    {
        var item = RunItem("cut", "下料", "failed", errorCode, "前序未完成");
        Assert.True(GroupSubmissionRetryEngine.IsItemRetryable(item));
    }

    [Fact]
    public async Task Incident_2026_12_26_ScenarioA_all_four_cells_already_have_target_value_converges_with_zero_writes()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 26, 8, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:00", [1, 2, 3, 4, 5, 6], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules, "weld", "b2", "b3", "b4");

        // Seed 08:00 scheduled run: weld=uncertain, b2/b3/b4=AbortedAfterUncertainWrite
        var seedIso = new DateTimeOffset(2026, 12, 26, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        var nextRetryIso = new DateTimeOffset(2026, 12, 26, 8, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        var seedRecord = MakeRunRecord(
            "run-0800",
            "2026-12-25",
            "uncertain",
            seedIso,
            [
                UncertainRunItem("weld", "焊接", "89", 89, "AD19", new("", "", true, false)),
                RunItem("b2", "下料", "failed", "AbortedAfterUncertainWrite", "已中止"),
                RunItem("b3", "机加", "failed", "AbortedAfterUncertainWrite", "已中止"),
                RunItem("b4", "总装", "failed", "AbortedAfterUncertainWrite", "已中止"),
            ],
            blockingError: new("WriteStateUncertain", "写入中断"));
        runsStore.UpsertScheduledRun(
            seedRecord,
            new GroupSubmissionRunAttempt(1, seedIso, seedIso, "scheduled", [], ["焊接", "下料", "机加", "总装"], seedRecord.BlockingError),
            nextRetryIso);

        var executeCalls = 0;
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, _, _, _, _) =>
            {
                var ids = req.BusinessIds ?? [];
                // Both reconcile read-only preflight (weld) and write preflight (b2,b3,b4) see already_same (no PlanToken!)
                var items = ids.Select(id => AlreadySamePlanItem(id, id == "weld" ? "焊接" : id, "89", 89)).ToArray();
                return Task.FromResult(MakePlan(null, "2026-12-25", items));
            },
            executeRunAsync: (_, _) =>
            {
                executeCalls++;
                throw new InvalidOperationException("Should not execute any write when all cells already match.");
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        await engine.TickAsync();

        Assert.Equal(0, executeCalls);
        var updated = Assert.Single(runsStore.ReadAll());
        Assert.Equal("completed", updated.Status);
        Assert.Null(updated.BlockingError);
        Assert.Null(updated.FailureAttribution);
        Assert.Null(updated.NextRetryAt);
        var weld = Assert.Single(updated.Items, i => i.BusinessId == "weld");
        Assert.Equal("already_same", weld.Status);
        Assert.Equal(4, updated.Summary.AlreadySame);
        Assert.Equal(0, updated.Summary.Uncertain);
        Assert.Equal(2, updated.Attempts!.Length);
        Assert.Empty(updated.Attempts[1].WrittenItems);
    }

    [Fact]
    public async Task Incident_2026_12_26_ScenarioB_weld_still_empty_writes_only_other_three_and_never_replays_weld()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 26, 8, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:00", [1, 2, 3, 4, 5, 6], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules, "weld", "b2", "b3", "b4");

        var seedIso = new DateTimeOffset(2026, 12, 26, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        var nextRetryIso = new DateTimeOffset(2026, 12, 26, 8, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        var seedRecord = MakeRunRecord(
            "run-0800",
            "2026-12-25",
            "uncertain",
            seedIso,
            [
                UncertainRunItem("weld", "焊接", "89", 89, "AD19", new("", "", true, false)),
                RunItem("b2", "下料", "failed", "AbortedAfterUncertainWrite", "已中止"),
                RunItem("b3", "机加", "failed", "AbortedAfterUncertainWrite", "已中止"),
                RunItem("b4", "总装", "failed", "AbortedAfterUncertainWrite", "已中止"),
            ]);
        runsStore.UpsertScheduledRun(
            seedRecord,
            new GroupSubmissionRunAttempt(1, seedIso, seedIso, "scheduled", [], ["焊接", "下料", "机加", "总装"]),
            nextRetryIso);

        var executedPlanTokens = new List<string>();
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, _, _, _, _) =>
            {
                var ids = req.BusinessIds ?? [];
                if (ids.SequenceEqual(["weld"]))
                {
                    // Even though PrepareRunAsync would return ready_to_write (empty cell), retry engine MUST NOT execute this PlanToken!
                    return Task.FromResult(MakePlan("plan-reconcile-never-execute", "2026-12-25", [ReadyPlanItem("weld", "焊接", "89", 89, "AD19")]));
                }

                Assert.Equal(["b2", "b3", "b4"], ids);
                return Task.FromResult(MakePlan("plan-write-3", "2026-12-25", [
                    ReadyPlanItem("b2", "下料", "10", 10, "AD20"),
                    ReadyPlanItem("b3", "机加", "20", 20, "AD21"),
                    ReadyPlanItem("b4", "总装", "30", 30, "AD22"),
                ]));
            },
            executeRunAsync: (req, _) =>
            {
                executedPlanTokens.Add(req.PlanToken);
                Assert.Equal("plan-write-3", req.PlanToken);
                var nowIso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
                return Task.FromResult(MakeRunRecord("run-0830", "2026-12-25", "completed", nowIso, [
                    RunItem("b2", "下料", "completed"),
                    RunItem("b3", "机加", "completed"),
                    RunItem("b4", "总装", "completed"),
                ]));
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        await engine.TickAsync();

        Assert.Equal(["plan-write-3"], executedPlanTokens);
        var updated = Assert.Single(runsStore.ReadAll());
        Assert.Equal("uncertain", updated.Status);
        Assert.Null(updated.NextRetryAt); // Anti-spin: only uncertain remains, do not schedule further automatic ticks!
        var weld = Assert.Single(updated.Items, i => i.BusinessId == "weld");
        Assert.Equal("uncertain", weld.Status);
        Assert.Equal(3, updated.Summary.Completed);
        Assert.NotNull(updated.FailureAttribution);
        Assert.Equal(["焊接"], updated.FailureAttribution!.PendingVerificationItems);
        Assert.Empty(updated.FailureAttribution.NotWrittenItems);
        Assert.Empty(updated.FailureAttribution.PreWriteFailedItems);
        AssertDoesNotContainTechnicalJargon(updated.FailureAttribution.SummaryText);
    }

    [Fact]
    public async Task Incident_2026_12_26_ScenarioC_manual_completion_suppresses_scheduled_retry_without_mutating_attempts()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 26, 8, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:00", [1, 2, 3, 4, 5, 6], "wait", 30, "14:00", "yesterday", "ask", 30);
        var configView = CreateConfigView(rules, "weld", "b2", "b3", "b4");

        var seedIso = new DateTimeOffset(2026, 12, 26, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        var nextRetryIso = new DateTimeOffset(2026, 12, 26, 8, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        var seedRecord = MakeRunRecord(
            "run-0800",
            "2026-12-25",
            "uncertain",
            seedIso,
            [
                UncertainRunItem("weld", "焊接", "89", 89, "AD19", new("", "", true, false)),
                RunItem("b2", "下料", "failed", "AbortedAfterUncertainWrite", "已中止"),
                RunItem("b3", "机加", "failed", "AbortedAfterUncertainWrite", "已中止"),
                RunItem("b4", "总装", "failed", "AbortedAfterUncertainWrite", "已中止"),
            ]);
        runsStore.UpsertScheduledRun(
            seedRecord,
            new GroupSubmissionRunAttempt(1, seedIso, seedIso, "scheduled", [], ["焊接", "下料", "机加", "总装"]),
            nextRetryIso);

        // 08:22 independent manual run completes all 4 items
        var manualIso = new DateTimeOffset(2026, 12, 26, 8, 22, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        runsStore.Append(MakeRunRecord(
            "run-0822-manual",
            "2026-12-25",
            "completed",
            manualIso,
            [
                RunItem("weld", "焊接", "completed"),
                RunItem("b2", "下料", "completed"),
                RunItem("b3", "机加", "completed"),
                RunItem("b4", "总装", "completed"),
            ],
            trigger: "manual"));

        var prepareCalls = 0;
        var executeCalls = 0;
        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (_, _, _, _, _) => { prepareCalls++; throw new InvalidOperationException("No worker calls allowed"); },
            executeRunAsync: (_, _) => { executeCalls++; throw new InvalidOperationException("No worker calls allowed"); },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        await engine.TickAsync();

        Assert.Equal(0, prepareCalls);
        Assert.Equal(0, executeCalls);
        var scheduled = Assert.Single(runsStore.ReadAll(), r => r.RunId == "run-0800");
        Assert.Null(scheduled.NextRetryAt);
        Assert.Single(scheduled.Attempts!); // Attempts[] must NOT be mutated by manual run!
    }

    [Fact]
    public async Task Incident_2026_12_26_ScenarioD_deleted_uncertain_business_falls_back_to_still_uncertain_without_throwing()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 26, 8, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime());
        var runsStore = new GroupSubmissionRunsStore(RunsPath);
        var rules = new GroupSubmissionRules(true, "08:00", [1, 2, 3, 4, 5, 6], "wait", 30, "14:00", "yesterday", "ask", 30);
        // "deleted-biz" is NOT in current configuration.Businesses
        var configView = CreateConfigView(rules, "b2");

        var seedIso = new DateTimeOffset(2026, 12, 26, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        var nextRetryIso = new DateTimeOffset(2026, 12, 26, 8, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        var seedRecord = MakeRunRecord(
            "run-0800",
            "2026-12-25",
            "uncertain",
            seedIso,
            [
                UncertainRunItem("deleted-biz", "已删业务", "89", 89, "AD19", new("", "", true, false)),
                RunItem("b2", "下料", "failed", "AbortedAfterUncertainWrite", "已中止"),
            ]);
        runsStore.UpsertScheduledRun(
            seedRecord,
            new GroupSubmissionRunAttempt(1, seedIso, seedIso, "scheduled", [], ["已删业务", "下料"]),
            nextRetryIso);

        var engine = new GroupSubmissionRetryEngine(
            contextLoader: _ => Task.FromResult((configView, (GroupSubmissionDocument?)Document, (string?)DocumentUrl, (string?)"集团月报")),
            prepareRunAsync: (req, _, _, _, _) =>
            {
                Assert.Equal(["b2"], req.BusinessIds ?? []);
                return Task.FromResult(MakePlan("plan-b2", "2026-12-25", [ReadyPlanItem("b2", "下料", "10", 10, "AD20")]));
            },
            executeRunAsync: (_, _) =>
            {
                var nowIso = clock.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
                return Task.FromResult(MakeRunRecord("run-0830", "2026-12-25", "completed", nowIso, [RunItem("b2", "下料", "completed")]));
            },
            runsStore: runsStore,
            timeProvider: clock,
            timeZone: tz,
            isWindowsTaskSchedulerAvailable: () => false);

        await engine.TickAsync();

        var updated = Assert.Single(runsStore.ReadAll());
        Assert.Equal("uncertain", updated.Status);
        var deleted = Assert.Single(updated.Items, i => i.BusinessId == "deleted-biz");
        Assert.Equal("uncertain", deleted.Status);
        Assert.Null(updated.NextRetryAt);
    }

    [Fact]
    public void Failure_attribution_categorizes_all_three_buckets_with_pure_chinese_copy()
    {
        var items = new[]
        {
            UncertainRunItem("b1", "焊接", "89", 89, "AD19", new("", "", true, false)),
            RunItem("b2", "下料", "failed", "AbortedAfterUncertainWrite", "已中止", address: "AD20"),
            RunItem("b3", "机加", "missing_data", "MissingData", "缺数", address: "AD21"),
            RunItem("b4", "总装", "completed"),
        };

        var attribution = GroupSubmissionSameDayStateDeriver.BuildFailureAttribution(items);
        Assert.NotNull(attribution);
        Assert.Equal(["焊接"], attribution!.PendingVerificationItems);
        Assert.Equal(["下料"], attribution.NotWrittenItems);
        Assert.Equal(["机加"], attribution.PreWriteFailedItems);
        Assert.Contains("待核实项：焊接（AD19）", attribution.SummaryText, StringComparison.Ordinal);
        Assert.Contains("未填报项：下料（AD20）", attribution.SummaryText, StringComparison.Ordinal);
        Assert.Contains("写入前失败项：机加（AD21）", attribution.SummaryText, StringComparison.Ordinal);
        AssertDoesNotContainTechnicalJargon(attribution.SummaryText);
    }

    private static void AssertDoesNotContainTechnicalJargon(string summaryText)
    {
        string[] forbidden =
        [
            "LOCAL_COMMIT",
            "PRE_INPUT",
            "CLOUD_SYNC",
            "WriteStateUncertain",
            "AbortedAfterUncertainWrite",
            "LocalCommitMismatch",
            "rawErrorCode",
            "MissingData",
        ];
        foreach (var token in forbidden)
            Assert.DoesNotContain(token, summaryText, StringComparison.OrdinalIgnoreCase);
    }

    private static GroupSubmissionConfigurationView CreateConfigView(GroupSubmissionRules rules, params string[] businessIds)
    {
        var businesses = businessIds.Select(id => new GroupSubmissionBusiness(
            Id: id,
            Name: id,
            DataSource: new GroupSubmissionSource("tbl/fld", id, "tbl", "fld"),
            Position: new GroupSubmissionPosition("configured", "identity", null, "AD19", "12月"))).ToArray();
        return new GroupSubmissionConfigurationView(1, businesses, rules, true, null, [], new GroupSubmissionReadiness(businesses.Length, businesses.Length, 0, 0, 0, []));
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

    private static GroupSubmissionPlanItem AlreadySamePlanItem(string id, string name, string valueText, double numericValue) =>
        new(
            id,
            name,
            "already_same",
            new("ok", numericValue, valueText, 1),
            new("s1", "12月", 19, 30, "AD19"),
            new(valueText, valueText, false, false),
            new("writable"),
            "fp-" + id,
            "skip_same",
            new("AlreadySame", "一致"));

    private static GroupSubmissionPlanItem PlanWithExisting(string id, string name, GroupSubmissionPlanExistingCell existing) =>
        new(
            id,
            name,
            "conflict",
            new("ok", 89, "89", 1),
            new("s1", "12月", 19, 30, "AD19"),
            existing,
            new("writable"),
            "fp-" + id,
            "ask_overwrite",
            null);

    private static GroupSubmissionPrepareRunResult MakePlan(string? planToken, string targetDate, GroupSubmissionPlanItem[] items) =>
        new(
            planToken is null ? "ready" : "ready",
            planToken,
            "2099-01-01T00:00:00Z",
            1,
            targetDate,
            "yesterday",
            "ask",
            "scheduled",
            new(Document.Id, Document.Revision, DocumentUrl, "集团月报"),
            null,
            new(items.Length, 0, 0, 0, 0, 0, 0),
            items);

    private static GroupSubmissionRunItem UncertainRunItem(
        string id,
        string name,
        string valueText,
        double numericValue,
        string address,
        GroupSubmissionPlanExistingCell existingBefore) =>
        new(
            id,
            name,
            "uncertain",
            null,
            null,
            valueText,
            numericValue,
            new("s1", "12月", 19, 30, address),
            existingBefore,
            null,
            "fp-" + id,
            "LOCAL_COMMIT",
            "WriteStateUncertain",
            "写入中断");

    private static GroupSubmissionRunItem RunItem(
        string id,
        string name,
        string status,
        string? errorCode = null,
        string? errorMsg = null,
        string address = "AD20") =>
        new(
            id,
            name,
            status,
            null,
            null,
            "10",
            10,
            new("s1", "12月", 20, 30, address),
            new("", "", true, false),
            null,
            "fp-" + id,
            null,
            errorCode,
            errorMsg);

    private static GroupSubmissionRunRecord MakeRunRecord(
        string runId,
        string targetDate,
        string status,
        string iso,
        GroupSubmissionRunItem[] items,
        string trigger = "scheduled",
        GroupSubmissionBlockingError? blockingError = null) =>
        new(
            runId,
            "plan-1",
            1,
            Document.Id,
            Document.Revision,
            DocumentUrl,
            "集团月报",
            targetDate,
            "yesterday",
            "ask",
            trigger,
            status,
            iso,
            iso,
            blockingError,
            GroupSubmissionExecutionService.Summarize(items),
            new(false),
            items,
            iso);
}
