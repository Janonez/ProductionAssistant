using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class GroupSubmissionExecutionTests : IDisposable
{
    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "group-exec-test-" + Guid.NewGuid().ToString("N"));
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public GroupSubmissionExecutionTests()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _directory);
        Directory.CreateDirectory(RuntimeEnvironment.DataDirectory);
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _originalDataDir);
        if (Directory.Exists(_directory))
            Directory.Delete(_directory, recursive: true);
    }

    private GroupSubmissionRunsStore CreateRunsStore() =>
        new(Path.Combine(_directory, GroupSubmissionRunsStore.FileName));

    private static GroupSubmissionPlanItem ReadyItem(string id, string name, string valueText, double? numericValue, string address, int row = 8, int col = 34) =>
        new(
            BusinessId: id,
            BusinessName: name,
            Status: "ready_to_write",
            SourceValue: new GroupSubmissionPlanSourceValue("ready", numericValue, valueText, 1),
            Target: new GroupSubmissionPlanTarget("sheet-1", "2026年12月", row, col, address),
            Existing: new GroupSubmissionPlanExistingCell("", "", true, false),
            Permission: new GroupSubmissionPlanPermission("writable"),
            OriginalFingerprint: "fp-" + id,
            Action: "write",
            Reason: null);

    private static GroupSubmissionPlanItem ConflictItem(string id, string name, string valueText, double? numericValue, string existingValue, string address, string action = "ask_overwrite", bool hasFormula = false, string permStatus = "writable", int row = 9, int col = 34) =>
        new(
            BusinessId: id,
            BusinessName: name,
            Status: "conflict",
            SourceValue: new GroupSubmissionPlanSourceValue("ready", numericValue, valueText, 1),
            Target: new GroupSubmissionPlanTarget("sheet-1", "2026年12月", row, col, address),
            Existing: new GroupSubmissionPlanExistingCell(existingValue, existingValue, false, hasFormula),
            Permission: new GroupSubmissionPlanPermission(permStatus),
            OriginalFingerprint: "fp-" + id,
            Action: action,
            Reason: new GroupSubmissionPlanReason("ValueConflict", "单元格已有不同内容"));

    private static GroupSubmissionPlanItem BlockedItem(string id, string name, string code = "CellProtected", string message = "无权写入") =>
        new(
            BusinessId: id,
            BusinessName: name,
            Status: "blocked",
            SourceValue: new GroupSubmissionPlanSourceValue("ready", 10, "10", 1),
            Target: new GroupSubmissionPlanTarget("sheet-1", "2026年12月", 10, 34, "AI11"),
            Existing: new GroupSubmissionPlanExistingCell("", "", true, false),
            Permission: new GroupSubmissionPlanPermission("protected", code),
            OriginalFingerprint: "fp-" + id,
            Action: "blocked",
            Reason: new GroupSubmissionPlanReason(code, message));

    private static GroupSubmissionPrepareRunResult BuildPlanResult(
        long configRevision,
        params GroupSubmissionPlanItem[] items) =>
        new(
            Status: "ready",
            PlanToken: null,
            ExpiresAt: null,
            ConfigurationRevision: configRevision,
            TargetDate: "2026-12-06",
            BusinessDateMode: "yesterday",
            ConflictPolicy: "ask",
            Trigger: "manual",
            Document: new GroupSubmissionPlanDocument("doc-1", 3, "https://docs.qq.com/sheet/TESTDOC", "合成日报"),
            BlockingError: null,
            Summary: new GroupSubmissionPlanSummary(items.Length, 0, 0, 0, 0, 0, 0),
            Items: items);

    private static JsonElement WorkerWriteResponse(
        bool closedPreviewWindow,
        GroupSubmissionBlockingError? blockingError,
        params object[] items) =>
        JsonSerializer.SerializeToElement(new
        {
            blockingError,
            closedPreviewWindow,
            items
        }, JsonOptions);

    [Fact]
    public async Task Executes_ready_and_zero_items_and_consumes_plan_token_single_use()
    {
        var now = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero);
        var planStore = new GroupSubmissionPlanStore(() => now);
        var runsStore = CreateRunsStore();
        var (token, _) = planStore.Issue(
            BuildPlanResult(
                configRevision: 5,
                ReadyItem("cut", "下料", "0", 0, "AI9", row: 8),
                new GroupSubmissionPlanItem("same", "焊接", "already_same", new GroupSubmissionPlanSourceValue("ready", 12, "12", 1), new GroupSubmissionPlanTarget("sheet-1", "2026年12月", 9, 34, "AI10"), new GroupSubmissionPlanExistingCell("12", "12", false, false), new GroupSubmissionPlanPermission("writable"), "fp-same", "skip_same", new GroupSubmissionPlanReason("AlreadySame", "一致")),
                new GroupSubmissionPlanItem("miss", "总装", "missing_data", new GroupSubmissionPlanSourceValue("missing", null, null, 0), new GroupSubmissionPlanTarget("sheet-1", "2026年12月", 10, 34, "AI11"), new GroupSubmissionPlanExistingCell("", "", true, false), new GroupSubmissionPlanPermission("writable"), "fp-miss", "wait_missing", new GroupSubmissionPlanReason("MissingData", "无数据")),
                BlockedItem("prot", "包装"),
                ConflictItem("conf-pending", "涂装", "25", 25, "18", "AI12", row: 11),
                ConflictItem("conf-skip", "质检", "30", 30, "20", "AI13", action: "skip_conflict", row: 12)),
            "doc-1",
            3);

        JsonObject? capturedWorkerRequest = null;
        var service = new GroupSubmissionExecutionService(
            (req, _) =>
            {
                capturedWorkerRequest = req;
                return Task.FromResult(WorkerWriteResponse(
                    closedPreviewWindow: true,
                    blockingError: null,
                    new
                    {
                        businessId = "cut",
                        businessName = "下料",
                        status = "completed",
                        writeStage = "DONE",
                        errorCode = (string?)null,
                        errorMessage = (string?)null,
                        verifiedAfter = new { rawValue = "0", displayText = "0.00 ", isEmpty = false, hasFormula = false }
                    }));
            },
            planStore,
            runsStore,
            () => 5,
            docId => docId == "doc-1" ? 3 : null,
            () => now);

        var run = await service.ExecuteRunAsync(new GroupSubmissionExecuteRunRequest(token));

        Assert.Equal("partial", run.Status); // blocked + conflict_pending keep partial
        Assert.True(run.Diagnostics.ClosedPreviewWindow);
        Assert.Equal(1, run.Summary.Attempted);
        Assert.Equal(1, run.Summary.Completed);
        Assert.Equal(1, run.Summary.AlreadySame);
        Assert.Equal(1, run.Summary.MissingData);
        Assert.Equal(1, run.Summary.Blocked);
        Assert.Equal(1, run.Summary.ConflictPending);
        Assert.Equal(1, run.Summary.ConflictSkipped);
        Assert.NotNull(capturedWorkerRequest);
        Assert.Equal("executeWritePlan", (string?)capturedWorkerRequest!["operation"]);
        var sentItems = capturedWorkerRequest["items"]!.AsArray();
        Assert.Single(sentItems);
        Assert.Equal("0", (string?)sentItems[0]!["valueText"]);
        Assert.Equal(0d, (double?)sentItems[0]!["numericValue"]);

        // Persisted in group-submission-runs.json and readable by both List and static Read.
        var persisted = runsStore.GetById(run.RunId);
        Assert.NotNull(persisted);
        var rawRuns = GroupSubmissionRunsStore.Read(Path.Combine(_directory, GroupSubmissionRunsStore.FileName), "doc-1", 10);
        Assert.Single(rawRuns);

        // Single-use planToken cannot be replayed.
        var replayEx = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() =>
            service.ExecuteRunAsync(new GroupSubmissionExecuteRunRequest(token)));
        Assert.Equal("PlanNotFound", replayEx.Code);
    }

    [Fact]
    public async Task Rejects_expired_stale_and_concurrent_plan_tokens_without_calling_worker()
    {
        var now = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero);
        var planStore = new GroupSubmissionPlanStore(() => now, TimeSpan.FromMinutes(10));
        var runsStore = CreateRunsStore();
        long configRev = 2;
        int? docRev = 7;
        var workerCalls = 0;

        GroupSubmissionExecutionService MakeService() => new(
            (_, _) => { workerCalls++; throw new InvalidOperationException("should not call worker"); },
            planStore,
            runsStore,
            () => configRev,
            _ => docRev,
            () => now);

        var (t1, _) = planStore.Issue(BuildPlanResult(2, ReadyItem("cut", "下料", "5", 5, "AI9")), "doc-1", 7);
        configRev = 3;
        var staleCfg = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() => MakeService().ExecuteRunAsync(new(t1)));
        Assert.Equal("PlanStale", staleCfg.Code);

        configRev = 2;
        var (t2, _) = planStore.Issue(BuildPlanResult(2, ReadyItem("cut", "下料", "5", 5, "AI9")), "doc-1", 7);
        docRev = 8;
        var staleDoc = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() => MakeService().ExecuteRunAsync(new(t2)));
        Assert.Equal("PlanStale", staleDoc.Code);

        docRev = 7;
        var (t3, _) = planStore.Issue(BuildPlanResult(2, ReadyItem("cut", "下料", "5", 5, "AI9")), "doc-1", 7);
        now = now.AddMinutes(11);
        var expired = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() => MakeService().ExecuteRunAsync(new(t3)));
        Assert.Equal("PlanExpired", expired.Code);

        // Concurrent lock test.
        var (t4, _) = planStore.Issue(BuildPlanResult(2, ReadyItem("cut", "下料", "5", 5, "AI9")), "doc-1", 7);
        Assert.True(planStore.TryAcquireExecutionLock(t4, 2, _ => 7, out _, out _, out _));
        var locked = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() => MakeService().ExecuteRunAsync(new(t4)));
        Assert.Equal("PlanExecuting", locked.Code);
        planStore.ReleaseExecutionLock(t4);

        Assert.Equal(0, workerCalls);
    }

    [Fact]
    public async Task Authorizes_conflicts_before_and_after_execution_and_forbids_blocked_or_formula_items()
    {
        var now = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero);
        var planStore = new GroupSubmissionPlanStore(() => now);
        var runsStore = CreateRunsStore();
        var (token, _) = planStore.Issue(
            BuildPlanResult(
                1,
                ConflictItem("c1", "下料", "45", 45, "12", "AI9", row: 8),
                ConflictItem("c2", "焊接", "50", 50, "20", "AI10", row: 9),
                ConflictItem("c3", "涂装", "60", 60, "30", "AI11", row: 10),
                ConflictItem("formula-item", "公式格", "70", 70, "=SUM(A1:A2)", "AI12", hasFormula: true, row: 11),
                BlockedItem("blk", "受保护")),
            "doc-1",
            1);

        var service = new GroupSubmissionExecutionService(
            (req, _) =>
            {
                var items = req["items"]!.AsArray().Select(item => new
                {
                    businessId = (string)item!["businessId"]!,
                    status = "completed",
                    writeStage = "DONE",
                    errorCode = (string?)null,
                    errorMessage = (string?)null,
                    verifiedAfter = new { rawValue = (string)item["valueText"]!, displayText = (string)item["valueText"]!, isEmpty = false, hasFormula = false }
                }).ToArray();
                return Task.FromResult(WorkerWriteResponse(false, null, items));
            },
            planStore,
            runsStore,
            () => 1,
            _ => 1,
            () => now);

        // Forbid authorizing blocked / formula items before execution.
        var blockedAuth = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() =>
            service.AuthorizeConflictAsync(new(PlanToken: token, BusinessId: "blk", Decision: "overwrite")));
        Assert.Equal("NotAuthorizable", blockedAuth.Code);

        var formulaAuth = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() =>
            service.AuthorizeConflictAsync(new(PlanToken: token, BusinessId: "formula-item", Decision: "overwrite")));
        Assert.Equal("NotAuthorizable", formulaAuth.Code);

        // Authorize c1=overwrite, c2=skip BEFORE execution; leave c3 conflict_pending.
        var preAuth = await service.AuthorizeConflictAsync(new(
            PlanToken: token,
            Decisions: new Dictionary<string, string> { ["c1"] = "overwrite", ["c2"] = "skip" }));
        Assert.Equal("plan_updated", preAuth.Mode);

        var initialRun = await service.ExecuteRunAsync(new(token));
        Assert.Equal(1, initialRun.Summary.Completed);
        Assert.Equal(1, initialRun.Summary.ConflictSkipped);
        Assert.Equal(1, initialRun.Summary.ConflictPending);
        Assert.Equal(2, initialRun.Summary.Blocked); // blk + formula-item defense-in-depth block
        Assert.Equal("blocked", initialRun.Items.Single(i => i.BusinessId == "formula-item").Status);
        Assert.Equal("overwrite", initialRun.Items.Single(i => i.BusinessId == "c1").ConflictDecision);
        Assert.Equal("skip", initialRun.Items.Single(i => i.BusinessId == "c2").ConflictDecision);

        // Authorize c3 AFTER execution via runId -> writes only c3 and updates run atomically.
        var postAuth = await service.AuthorizeConflictAsync(new(
            RunId: initialRun.RunId,
            BusinessId: "c3",
            Decision: "overwrite"));
        Assert.Equal("executed_run", postAuth.Mode);
        Assert.NotNull(postAuth.Run);
        Assert.Equal(2, postAuth.Run!.Summary.Completed);
        Assert.Equal(0, postAuth.Run.Summary.ConflictPending);
        Assert.Equal("completed", postAuth.Run.Items.Single(i => i.BusinessId == "c3").Status);
        Assert.Equal("overwrite", postAuth.Run.Items.Single(i => i.BusinessId == "c3").ConflictDecision);

        // Completed/blocked items cannot be authorized again via runId.
        var reAuth = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() =>
            service.AuthorizeConflictAsync(new(RunId: initialRun.RunId, BusinessId: "c3", Decision: "overwrite")));
        Assert.Equal("NotAuthorizable", reAuth.Code);
    }

    [Fact]
    public async Task Preserves_uncertain_status_and_caps_stored_runs_at_200()
    {
        var baseTime = new DateTimeOffset(2026, 12, 7, 0, 0, 0, TimeSpan.Zero);
        var planStore = new GroupSubmissionPlanStore(() => baseTime);
        var runsStore = CreateRunsStore();

        var (token, _) = planStore.Issue(
            BuildPlanResult(1, ReadyItem("cut", "下料", "5", 5, "AI9")),
            "doc-1",
            1);

        var service = new GroupSubmissionExecutionService(
            (_, _) => Task.FromResult(WorkerWriteResponse(
                closedPreviewWindow: false,
                blockingError: new GroupSubmissionBlockingError("WriteStateUncertain", "写入中断"),
                new
                {
                    businessId = "cut",
                    status = "uncertain",
                    writeStage = "INPUT_STARTED",
                    errorCode = "WriteStateUncertain",
                    errorMessage = "状态不确定"
                })),
            planStore,
            runsStore,
            () => 1,
            _ => 1,
            () => baseTime);

        var uncertainRun = await service.ExecuteRunAsync(new(token));
        Assert.Equal("uncertain", uncertainRun.Status);
        Assert.Equal(1, uncertainRun.Summary.Uncertain);

        // Verify 200-run cap on GroupSubmissionRunsStore.
        for (var i = 0; i < 205; i++)
        {
            runsStore.Append(uncertainRun with
            {
                RunId = $"run-{i:D3}",
                StartedAt = baseTime.AddMinutes(i).ToString("O"),
                FinishedAt = baseTime.AddMinutes(i).ToString("O")
            });
        }

        var allListed = runsStore.List(limit: 100);
        Assert.Equal(100, allListed.Length);
        var rawFile = JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(Path.Combine(_directory, GroupSubmissionRunsStore.FileName)));
        Assert.Equal(200, rawFile.GetArrayLength());
    }

    [Fact]
    public async Task Bridge_dispatcher_executes_and_authorizes_group_submission_runs()
    {
        var now = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero);
        var planStore = new GroupSubmissionPlanStore(() => now);
        var runsStore = CreateRunsStore();
        var dispatcher = new OperationDispatcher(new NullBridgeHost());

        var (token, _) = planStore.Issue(
            BuildPlanResult(
                4,
                ReadyItem("cut", "下料", "88", 88, "AI9", row: 8),
                ConflictItem("weld", "焊接", "99", 99, "11", "AI10", row: 9)),
            "doc-1",
            2);

        var authBefore = await dispatcher.AuthorizeGroupSubmissionConflictAsync(
            JsonSerializer.SerializeToElement(new
            {
                planToken = token,
                decisions = new Dictionary<string, string> { ["weld"] = "skip" }
            }, JsonOptions),
            CancellationToken.None,
            planStore: planStore,
            runsStore: runsStore,
            currentConfigRevisionResolver: () => 4,
            currentDocumentRevisionResolver: _ => 2,
            utcNowProvider: () => now);
        Assert.Equal("plan_updated", authBefore.Mode);

        var run = await dispatcher.ExecuteGroupSubmissionRunAsync(
            JsonSerializer.SerializeToElement(new { planToken = token }, JsonOptions),
            CancellationToken.None,
            workerCall: (req, _) => Task.FromResult(WorkerWriteResponse(
                closedPreviewWindow: false,
                blockingError: null,
                new
                {
                    businessId = "cut",
                    status = "completed",
                    writeStage = "DONE",
                    verifiedAfter = new { rawValue = "88", displayText = "88", isEmpty = false, hasFormula = false }
                })),
            planStore: planStore,
            runsStore: runsStore,
            currentConfigRevisionResolver: () => 4,
            currentDocumentRevisionResolver: _ => 2,
            utcNowProvider: () => now);

        Assert.Equal("completed", run.Status);
        Assert.Equal(1, run.Summary.Completed);
        Assert.Equal(1, run.Summary.ConflictSkipped);
    }

    [Fact]
    public async Task Post_execution_conflict_authorization_handles_skip_fingerprint_mismatch_and_stale_document()
    {
        var now = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero);
        var planStore = new GroupSubmissionPlanStore(() => now);
        var runsStore = CreateRunsStore();
        var docRev = 5;
        var workerCalls = 0;
        var workerOutcome = "FingerprintMismatch";

        var service = new GroupSubmissionExecutionService(
            (_, _) =>
            {
                workerCalls++;
                return Task.FromResult(WorkerWriteResponse(
                    false,
                    null,
                    new
                    {
                        businessId = "c2",
                        status = "failed",
                        writeStage = "PRE_INPUT",
                        errorCode = workerOutcome,
                        errorMessage = "内容已变更"
                    }));
            },
            planStore,
            runsStore,
            () => 1,
            _ => docRev,
            () => now);

        var (token, _) = planStore.Issue(
            BuildPlanResult(
                1,
                ConflictItem("c1", "下料", "10", 10, "5", "AI9", row: 8),
                ConflictItem("c2", "焊接", "20", 20, "8", "AI10", row: 9)),
            "doc-1",
            5);

        var run = await service.ExecuteRunAsync(new(token));
        Assert.Equal(2, run.Summary.ConflictPending);
        Assert.Equal(0, workerCalls);

        // Skip c1 without calling worker.
        var skipResult = await service.AuthorizeConflictAsync(new(RunId: run.RunId, BusinessId: "c1", Decision: "skip"));
        Assert.Equal(0, workerCalls);
        Assert.Equal("skipped", skipResult.Run!.Items.Single(i => i.BusinessId == "c1").Status);

        // Stale document revision blocks overwrite authorization on historical run.
        docRev = 6;
        var staleEx = await Assert.ThrowsAsync<GroupSubmissionExecutionException>(() =>
            service.AuthorizeConflictAsync(new(RunId: run.RunId, BusinessId: "c2", Decision: "overwrite")));
        Assert.Equal("PlanStale", staleEx.Code);
        Assert.Equal(0, workerCalls);

        // Current revision allows worker attempt; FingerprintMismatch reported cleanly as failed.
        docRev = 5;
        var fpResult = await service.AuthorizeConflictAsync(new(RunId: run.RunId, BusinessId: "c2", Decision: "overwrite"));
        Assert.Equal(1, workerCalls);
        Assert.Equal("failed", fpResult.Run!.Items.Single(i => i.BusinessId == "c2").Status);
        Assert.Equal("FingerprintMismatch", fpResult.Run.Items.Single(i => i.BusinessId == "c2").ErrorCode);
    }

    [Fact]
    public async Task OperationDispatcher_enforces_exclusive_lock_with_OperationBusy_errorCode_for_group_submission_writes()
    {
        var registryField = typeof(OperationDispatcher).GetField("_registry", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!;
        var host = new CapturingBridgeHost();
        var dispatcher = new OperationDispatcher(host);
        var registry = (OperationRegistry)registryField.GetValue(dispatcher)!;

        foreach (var op in new[] { "groupSubmission.executeRun", "groupSubmission.authorizeConflict" })
        {
            using var activeLease = registry.Begin("in-flight-1", op, exclusive: true);
            var req = JsonSerializer.SerializeToElement(new
            {
                id = $"req-{op}",
                operation = op,
                payload = new { planToken = "t-1" }
            }, JsonOptions);

            await dispatcher.HandleAsync(req);

            var lastMsg = host.Messages.Last();
            using var doc = JsonDocument.Parse(lastMsg);
            Assert.False(doc.RootElement.GetProperty("ok").GetBoolean());
            Assert.Equal("OperationBusy", doc.RootElement.GetProperty("errorCode").GetString());
        }
    }

    private sealed class CapturingBridgeHost : IBridgeHost
    {
        public List<string> Messages { get; } = [];
        public string? AppVersion => "1.8.1-test";
        public void Post(string json) => Messages.Add(json);
        public nint GetWindowHandle() => 0;
        public void Mark(string stage) { }
    }

    private sealed class NullBridgeHost : IBridgeHost
    {
        public string? AppVersion => "1.8.1-test";
        public void Post(string json) { }
        public nint GetWindowHandle() => 0;
        public void Mark(string stage) { }
    }
}
