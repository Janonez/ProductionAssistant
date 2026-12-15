using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class GroupSubmissionPreflightTests : IDisposable
{
    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "group-preflight-test-" + Guid.NewGuid().ToString("N"));
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public GroupSubmissionPreflightTests()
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

    private sealed class StubDataProvider(
        Func<QueryDefinition, DataQueryResult> onQuery) : IDataProvider
    {
        public int QueryCount { get; private set; }
        public List<QueryDefinition> Queries { get; } = [];
        public string ProviderType => "teable";
        public ProviderCapabilities Capabilities => new(true, true, true, false);

        public Task<DataConnectionTestResult> TestConnectionAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataConnectionTestResult(true, "ok", 1));

        public Task<DataCatalog> GetCatalogAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default) =>
            Task.FromResult(BuildSampleCatalog());

        public Task<DataQueryResult> QueryAsync(DataConnectionProfile profile, QueryDefinition query, CancellationToken cancellationToken = default)
        {
            QueryCount++;
            Queries.Add(query);
            return Task.FromResult(onQuery(query));
        }

        public Task<DataWriteResult> WriteAsync(DataConnectionProfile profile, DataWriteCommand command, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private static DataCatalog BuildSampleCatalog() => new(
        "teable-default",
        "teable",
        DateTimeOffset.UtcNow,
        [
            new DataNamespaceSchema("ns1", "生产库", [
                new DataTableSchema(
                    "tbl1",
                    "产量表",
                    "ns1",
                    [
                        new DataFieldSchema("fldDate", "日期", "date", "date", IsNumeric: false, IsDate: true),
                        new DataFieldSchema("fldCut", "下料量", "number", "number", IsNumeric: true, IsDate: false),
                        new DataFieldSchema("fldWeld", "焊接量", "number", "number", IsNumeric: true, IsDate: false),
                        new DataFieldSchema("fldPaint", "涂装量", "number", "number", IsNumeric: true, IsDate: false)
                    ],
                    [])
            ])
        ]);

    private static GroupSubmissionSource MakeSource(string fieldId, string fieldName) => new(
        Value: $"tbl1/{fieldId}",
        Label: $"产量表 · {fieldName}",
        SourceId: "tbl1",
        FieldId: fieldId,
        ConnectionId: "teable-default",
        ProviderType: "teable",
        NamespaceId: "ns1",
        NamespaceName: "生产库",
        TableName: "产量表",
        FieldName: fieldName,
        DateFieldId: "fldDate",
        DateFieldName: "日期",
        FieldType: "number",
        Aggregation: BusinessDataAggregations.Sum);

    private static GroupSubmissionPosition MakeConfiguredPosition(string name, string address = "D2") => new(
        Status: "configured",
        Mode: "identity",
        Identity: new GroupSubmissionCellIdentity(
            Version: 1,
            Sheet: new("生产（{yy}年{M}月）", "生产（26年12月）"),
            Axis: "columns",
            Date: new("{yyyy}年{M}月{d}日", 1, 0),
            CrossLabels: [],
            PathLabels: [name, "吨"],
            Evidence: new("2026-12-01", address, "生产（26年12月）")));

    private static GroupSubmissionBusiness MakeBusiness(
        string id,
        string name,
        string fieldId,
        string dataSourceStatus = "valid",
        GroupSubmissionPosition? position = null) => new(
            Id: id,
            Name: name,
            DataSource: MakeSource(fieldId, name),
            Position: position ?? MakeConfiguredPosition(name),
            DocumentId: "doc-1",
            DocumentRevision: 1,
            DataSourceStatus: dataSourceStatus);

    private static GroupSubmissionConfigurationView MakeConfig(
        GroupSubmissionBusiness[] businesses,
        GroupSubmissionRules? rules = null,
        long revision = 5,
        string catalogStatus = "ready") => new(
            Revision: revision,
            Businesses: businesses,
            Rules: rules ?? GroupSubmissionRules.Defaults(),
            HasBusiness: businesses.Length > 0,
            NextRunAt: null,
            DataOptions: [],
            Readiness: new(businesses.Length, businesses.Length, 0, 0, 0, []),
            CatalogStatus: catalogStatus,
            CatalogError: catalogStatus == "error" ? "Teable 连接失败" : null);

    private static DataConnectionProfile DefaultProfileResolver(string id) =>
        new(id, "默认 Teable", "teable", "https://teable.invalid", "stub-secret");

    private static GroupSubmissionPreflightService CreateService(
        IDataProvider provider,
        Func<JsonObject, CancellationToken, Task<JsonElement>> workerCall,
        GroupSubmissionPlanStore? planStore = null,
        Func<DateTimeOffset>? nowProvider = null,
        TimeZoneInfo? tz = null)
    {
        return new GroupSubmissionPreflightService(
            new DataProviderRegistry([provider]),
            DefaultProfileResolver,
            workerCall,
            planStore ?? new GroupSubmissionPlanStore(),
            nowProvider,
            tz ?? TimeZoneInfo.Utc);
    }

    private static DataQueryResult OkQuery(double value, int rowCount = 1) => new(
        Succeeded: true,
        Status: "ok",
        Message: "查询成功。",
        Value: value,
        RowCount: rowCount,
        Unit: "吨",
        DecimalPlaces: null,
        SampleRecords: null,
        Metadata: new("server_aggregation", "2026-12-06", "Asia/Shanghai", 1, 1));

    private static DataQueryResult EmptyQuery(int rowCount = 0, double? value = null) => new(
        Succeeded: true,
        Status: rowCount == 0 ? "empty" : "ok",
        Message: "暂无记录。",
        Value: value,
        RowCount: rowCount,
        Unit: "吨",
        DecimalPlaces: null,
        SampleRecords: null,
        Metadata: new("server_aggregation", "2026-12-06", "Asia/Shanghai", 1, 1));

    private static JsonElement WorkerItemsResponse(params object[] items) =>
        JsonSerializer.SerializeToElement(new
        {
            blockingError = (object?)null,
            documentName = "测试集团日报",
            isHeaded = false,
            inspectedSheets = new[] { "生产（26年12月）" },
            items
        }, JsonOptions);

    private static object WorkerOkItem(
        string businessId,
        string address,
        string rawValue,
        string displayText,
        bool isEmpty,
        bool hasFormula = false,
        string permStatus = "writable",
        string? permCode = null,
        string? permMessage = null) => new
        {
            businessId,
            businessName = businessId,
            ok = true,
            target = new { sheetId = "sheet-dec", sheetName = "生产（26年12月）", row = 1, col = 3, address },
            existing = new { rawValue, displayText, isEmpty, hasFormula },
            permission = new { status = permStatus, code = permCode, reason = (string?)null, message = permMessage },
            originalFingerprint = "fp-" + businessId,
            error = (object?)null
        };

    [Fact]
    public async Task Resolves_default_date_from_business_date_mode_and_supports_explicit_target_date()
    {
        var fixedNow = new DateTimeOffset(2026, 12, 7, 9, 30, 0, TimeSpan.FromHours(8));
        var tz = TimeZoneInfo.CreateCustomTimeZone("China", TimeSpan.FromHours(8), "China", "China");
        var provider = new StubDataProvider(_ => OkQuery(10));
        var service = CreateService(
            provider,
            (_, _) => Task.FromResult(WorkerItemsResponse(WorkerOkItem("b1", "D2", "", "", isEmpty: true))),
            nowProvider: () => fixedNow,
            tz: tz);

        var biz = new[] { MakeBusiness("b1", "下料", "fldCut") };
        var doc = new GroupSubmissionDocument("doc-1", 1);

        var yesterdayPlan = await service.PrepareRunAsync(
            new GroupSubmissionPrepareRunRequest(),
            MakeConfig(biz, GroupSubmissionRules.Defaults() with { BusinessDateMode = "yesterday" }),
            doc,
            "https://docs.qq.com/sheet/fixture",
            null);
        Assert.Equal("2026-12-06", yesterdayPlan.TargetDate);
        Assert.Equal("yesterday", yesterdayPlan.BusinessDateMode);

        var todayPlan = await service.PrepareRunAsync(
            new GroupSubmissionPrepareRunRequest(),
            MakeConfig(biz, GroupSubmissionRules.Defaults() with { BusinessDateMode = "today" }),
            doc,
            "https://docs.qq.com/sheet/fixture",
            null);
        Assert.Equal("2026-12-07", todayPlan.TargetDate);
        Assert.Equal("today", todayPlan.BusinessDateMode);

        var explicitPlan = await service.PrepareRunAsync(
            new GroupSubmissionPrepareRunRequest(TargetDate: "2026-12-01"),
            MakeConfig(biz, GroupSubmissionRules.Defaults() with { BusinessDateMode = "today" }),
            doc,
            "https://docs.qq.com/sheet/fixture",
            null);
        Assert.Equal("2026-12-01", explicitPlan.TargetDate);
    }

    [Fact]
    public async Task Global_blocking_fails_fast_without_calling_provider_or_worker_or_issuing_token()
    {
        var workerCalls = 0;
        var provider = new StubDataProvider(_ => OkQuery(10));
        var planStore = new GroupSubmissionPlanStore();
        var service = CreateService(provider, (_, _) =>
        {
            workerCalls++;
            return Task.FromResult(WorkerItemsResponse());
        }, planStore);

        var biz = new[] { MakeBusiness("b1", "下料", "fldCut") };
        var doc = new GroupSubmissionDocument("doc-1", 1);

        var noDoc = await service.PrepareRunAsync(
            new(), MakeConfig(biz), null, null, null);
        Assert.Equal("blocked", noDoc.Status);
        Assert.Equal("DocumentUnconfigured", noDoc.BlockingError?.Code);
        Assert.Null(noDoc.PlanToken);

        var badCatalog = await service.PrepareRunAsync(
            new(), MakeConfig(biz, catalogStatus: "error"), doc, "https://docs.qq.com/sheet/fixture", null);
        Assert.Equal("blocked", badCatalog.Status);
        Assert.Equal("CatalogUnavailable", badCatalog.BlockingError?.Code);
        Assert.Null(badCatalog.PlanToken);

        var noBiz = await service.PrepareRunAsync(
            new(), MakeConfig([]), doc, "https://docs.qq.com/sheet/fixture", null);
        Assert.Equal("blocked", noBiz.Status);
        Assert.Equal("NoBusinesses", noBiz.BlockingError?.Code);
        Assert.Null(noBiz.PlanToken);

        Assert.Equal(0, provider.QueryCount);
        Assert.Equal(0, workerCalls);
        Assert.Equal(0, planStore.Count);
    }

    [Fact]
    public async Task Distinguishes_explicit_zero_from_blank_cell_and_missing_data_and_preserves_raw_decimals()
    {
        var provider = new StubDataProvider(q =>
        {
            var valField = q.Aggregation!.FieldId;
            return valField switch
            {
                "fldCut" => OkQuery(0d, rowCount: 1),           // Explicit 0 -> ready_to_write on empty cell
                "fldWeld" => OkQuery(128.345d, rowCount: 2),    // Preserves raw numeric precision (no 2-decimal truncation)
                "fldPaint" => EmptyQuery(rowCount: 0),          // No records -> missing_data
                _ => EmptyQuery(rowCount: 1, value: null)       // Null value -> missing_data
            };
        });

        var workerResponse = WorkerItemsResponse(
            WorkerOkItem("bZero", "D2", "", "", isEmpty: true),
            WorkerOkItem("bRaw", "D3", "", "", isEmpty: true),
            WorkerOkItem("bMissing", "D4", "", "", isEmpty: true),
            WorkerOkItem("bNullVal", "D5", "", "", isEmpty: true));

        var service = CreateService(provider, (_, _) => Task.FromResult(workerResponse));
        var businesses = new[]
        {
            MakeBusiness("bZero", "零值业务", "fldCut"),
            MakeBusiness("bRaw", "小数业务", "fldWeld"),
            MakeBusiness("bMissing", "无记录业务", "fldPaint"),
            MakeBusiness("bNullVal", "空值业务", "fldOther")
        };

        var result = await service.PrepareRunAsync(
            new(TargetDate: "2026-12-06"),
            MakeConfig(businesses, GroupSubmissionRules.Defaults() with { MissingData = "wait" }),
            new GroupSubmissionDocument("doc-1", 1),
            "https://docs.qq.com/sheet/fixture",
            null);

        Assert.Equal("needs_attention", result.Status);
        Assert.NotNull(result.PlanToken);
        Assert.Equal(4, result.Summary.Total);
        Assert.Equal(2, result.Summary.ReadyToWrite);
        Assert.Equal(2, result.Summary.MissingData);

        var zeroItem = result.Items[0];
        Assert.Equal("ready_to_write", zeroItem.Status);
        Assert.Equal("write", zeroItem.Action);
        Assert.Equal(0d, zeroItem.SourceValue?.RawNumber);
        Assert.Equal("0", zeroItem.SourceValue?.Text);

        var rawItem = result.Items[1];
        Assert.Equal("ready_to_write", rawItem.Status);
        Assert.Equal("128.345", rawItem.SourceValue?.Text);

        Assert.Equal("missing_data", result.Items[2].Status);
        Assert.Equal("wait_missing", result.Items[2].Action);
        Assert.Equal("missing_data", result.Items[3].Status);
        Assert.Equal("wait_missing", result.Items[3].Action);
    }

    [Fact]
    public async Task Evaluates_numeric_equivalence_with_tolerance_and_handles_conflicts_and_formulas()
    {
        var provider = new StubDataProvider(q => q.Aggregation!.FieldId switch
        {
            "fldSame1" => OkQuery(12.5d),
            "fldSameZero" => OkQuery(0d),
            "fldConflict" => OkQuery(12.51d),
            "fldFormula" => OkQuery(100d),
            _ => OkQuery(1d)
        });

        var workerResponse = WorkerItemsResponse(
            WorkerOkItem("b1", "D2", "12.5", "12.50", isEmpty: false),
            WorkerOkItem("b2", "D3", "0.0", "0.00", isEmpty: false),
            WorkerOkItem("b3", "D4", "12.50", "12.50", isEmpty: false),
            WorkerOkItem("b4", "D5", "=SUM(D2:D4)", "100", isEmpty: false, hasFormula: true));

        var service = CreateService(provider, (_, _) => Task.FromResult(workerResponse));
        var businesses = new[]
        {
            MakeBusiness("b1", "同值小数", "fldSame1"),
            MakeBusiness("b2", "同值零", "fldSameZero"),
            MakeBusiness("b3", "冲突值", "fldConflict"),
            MakeBusiness("b4", "公式格", "fldFormula")
        };

        var askPlan = await service.PrepareRunAsync(
            new(TargetDate: "2026-12-06"),
            MakeConfig(businesses, GroupSubmissionRules.Defaults() with { ConflictPolicy = "ask" }),
            new GroupSubmissionDocument("doc-1", 1),
            "https://docs.qq.com/sheet/fixture",
            null);

        Assert.Equal("needs_attention", askPlan.Status);
        Assert.NotNull(askPlan.PlanToken);
        Assert.Equal(2, askPlan.Summary.AlreadySame);
        Assert.Equal(1, askPlan.Summary.ConflictAsk);
        Assert.Equal(1, askPlan.Summary.Blocked);

        Assert.Equal("already_same", askPlan.Items[0].Status);
        Assert.Equal("skip_same", askPlan.Items[0].Action);
        Assert.Equal("already_same", askPlan.Items[1].Status);
        Assert.Equal("skip_same", askPlan.Items[1].Action);
        Assert.Equal("conflict", askPlan.Items[2].Status);
        Assert.Equal("ask_overwrite", askPlan.Items[2].Action);
        Assert.Equal("blocked", askPlan.Items[3].Status);
        Assert.Equal("TargetCellHasFormula", askPlan.Items[3].Reason?.Code);

        // When conflictPolicy == 'skip' and no items are ready_to_write or conflictAsk, planToken MUST NOT be issued.
        var skipPlan = await service.PrepareRunAsync(
            new(TargetDate: "2026-12-06"),
            MakeConfig(businesses, GroupSubmissionRules.Defaults() with { ConflictPolicy = "skip" }),
            new GroupSubmissionDocument("doc-1", 1),
            "https://docs.qq.com/sheet/fixture",
            null);

        Assert.Equal("needs_attention", skipPlan.Status);
        Assert.Null(skipPlan.PlanToken);
        Assert.Null(skipPlan.ExpiresAt);
        Assert.Equal(1, skipPlan.Summary.ConflictSkip);
        Assert.Equal("skip_conflict", skipPlan.Items[2].Action);
    }

    [Theory]
    [InlineData("readonly", "DocumentReadOnly")]
    [InlineData("protected", "CellProtected")]
    [InlineData("unknown", "PermissionUnverified")]
    [InlineData("PermissionUnverified", "PermissionUnverified")]
    public async Task Blocks_any_non_writable_live_permission_fail_closed(string permStatus, string expectedCode)
    {
        var provider = new StubDataProvider(_ => OkQuery(55));
        var workerResponse = WorkerItemsResponse(
            WorkerOkItem("b1", "D2", "", "", isEmpty: true, permStatus: permStatus, permCode: expectedCode, permMessage: "权限受限"));

        var service = CreateService(provider, (_, _) => Task.FromResult(workerResponse));
        var plan = await service.PrepareRunAsync(
            new(TargetDate: "2026-12-06"),
            MakeConfig([MakeBusiness("b1", "下料", "fldCut")]),
            new GroupSubmissionDocument("doc-1", 1),
            "https://docs.qq.com/sheet/fixture",
            null);

        Assert.Equal("needs_attention", plan.Status);
        Assert.Null(plan.PlanToken);
        Assert.Equal(1, plan.Summary.Blocked);
        Assert.Equal("blocked", plan.Items[0].Status);
        Assert.Equal(expectedCode, plan.Items[0].Reason?.Code);
    }

    [Fact]
    public async Task Blocks_rebind_position_and_worker_locate_errors_accurately()
    {
        var provider = new StubDataProvider(q =>
            q.TableId == "tblErr"
                ? new(false, "error", "网络失败", null, 0, null, null, null, new("none", "2026-12-06", "Asia/Shanghai", 1, 1))
                : OkQuery(20));

        var workerResponse = WorkerItemsResponse(
            new
            {
                businessId = "bSheetMissing",
                ok = false,
                error = new { code = "SheetNotFound", message = "没找到工作表" }
            },
            new
            {
                businessId = "bRoundTrip",
                ok = false,
                error = new { code = "RoundTripMismatch", message = "结构变化" }
            });

        var service = CreateService(provider, (_, _) => Task.FromResult(workerResponse));
        var bRebind = MakeBusiness("bRebind", "失效数据源", "fldCut", dataSourceStatus: "needs_rebind");
        var bFetchErr = MakeBusiness("bFetchErr", "取数异常", "fldCut") with
        {
            DataSource = MakeSource("fldCut", "取数异常") with { SourceId = "tblErr" }
        };
        var bUnconf = MakeBusiness("bUnconf", "未录位置", "fldCut", position: new GroupSubmissionPosition("unconfigured"));
        var bInvalid = MakeBusiness("bInvalid", "失效位置", "fldCut", position: new GroupSubmissionPosition("invalid"));
        var bSheetMissing = MakeBusiness("bSheetMissing", "缺表", "fldCut");
        var bRoundTrip = MakeBusiness("bRoundTrip", "往返失败", "fldCut");

        var plan = await service.PrepareRunAsync(
            new(TargetDate: "2026-12-06"),
            MakeConfig([bRebind, bFetchErr, bUnconf, bInvalid, bSheetMissing, bRoundTrip]),
            new GroupSubmissionDocument("doc-1", 1),
            "https://docs.qq.com/sheet/fixture",
            null);

        Assert.Null(plan.PlanToken);
        Assert.Equal(6, plan.Summary.Blocked);
        Assert.Equal("DataSourceNeedsRebind", plan.Items[0].Reason?.Code);
        Assert.Equal("DataFetchFailed", plan.Items[1].Reason?.Code);
        Assert.Equal("PositionUnconfigured", plan.Items[2].Reason?.Code);
        Assert.Equal("PositionInvalid", plan.Items[3].Reason?.Code);
        Assert.Equal("SheetNotFound", plan.Items[4].Reason?.Code);
        Assert.Equal("RoundTripMismatch", plan.Items[5].Reason?.Code);
    }

    [Fact]
    public void Plan_store_enforces_ttl_revision_binding_capacity_execution_lock_and_stays_in_memory()
    {
        var now = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero);
        var store = new GroupSubmissionPlanStore(
            utcNow: () => now,
            ttl: TimeSpan.FromMinutes(10),
            maxCapacity: 3);

        GroupSubmissionPrepareRunResult MakeDummyPlan(long rev) => new(
            "ready", null, null, rev, "2026-12-06", "yesterday", "ask", "manual",
            new("doc-1", 1, "https://docs.qq.com/sheet/fixture", "测试表"),
            null,
            new(1, 1, 0, 0, 0, 0, 0),
            []);

        var (t1, exp1) = store.Issue(MakeDummyPlan(5), "doc-1", 1);
        Assert.Equal(now.AddMinutes(10), exp1);
        Assert.True(store.TryGetValid(t1, 5, out var stored));
        Assert.Equal(t1, stored?.PlanToken);
        Assert.False(store.TryGetValid(t1, 6, out _), "configurationRevision change must invalidate planToken");

        // Execution lock prevents concurrent double execution.
        Assert.True(store.TryAcquireExecutionLock(t1));
        Assert.False(store.TryAcquireExecutionLock(t1));
        store.ReleaseExecutionLock(t1);
        Assert.True(store.TryAcquireExecutionLock(t1));
        store.ReleaseExecutionLock(t1);

        // Capacity eviction removes oldest non-executing plan.
        var (t2, _) = store.Issue(MakeDummyPlan(5), "doc-1", 1);
        var (t3, _) = store.Issue(MakeDummyPlan(5), "doc-1", 1);
        var (t4, _) = store.Issue(MakeDummyPlan(5), "doc-1", 1);
        Assert.Equal(3, store.Count);
        Assert.False(store.TryGetValid(t1, 5, out _));
        Assert.True(store.TryGetValid(t2, 5, out _));
        Assert.True(store.TryGetValid(t3, 5, out _));
        Assert.True(store.TryGetValid(t4, 5, out _));

        // 10 minute TTL expiration
        now = now.AddMinutes(10);
        Assert.False(store.TryGetValid(t4, 5, out _));
        Assert.Equal(0, store.Count);

        // Confirm zero disk files created in DataDirectory.
        Assert.Empty(Directory.GetFiles(_directory, "*", SearchOption.AllDirectories));
    }

    [Fact]
    public async Task Dispatcher_prepareRun_executes_end_to_end_and_supports_businessIds_subset_without_disk_persistence()
    {
        var provider = new StubDataProvider(q => q.Aggregation!.FieldId switch
        {
            "fldCut" => OkQuery(42.5d),
            "fldWeld" => OkQuery(0d),
            _ => OkQuery(10d)
        });

        // Persist a synthetic document job + GroupSubmissionConfiguration in isolated temp DataDirectory
        var docJob = new JsonObject
        {
            ["id"] = "doc-fixture",
            ["name"] = "测试填报",
            ["configRevision"] = 2,
            ["config"] = new JsonObject
            {
                ["documentUrl"] = "https://docs.qq.com/sheet/preflight-e2e"
            }
        };
        TencentSheetTaskHandler.Save(docJob);

        var configStore = new GroupSubmissionConfigurationStore(
            Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName),
            _ => { });
        var doc = new GroupSubmissionDocument("doc-fixture", 0);
        var catalog = new GroupSubmissionCatalogContext(
            [MakeSource("fldCut", "下料"), MakeSource("fldWeld", "焊接")],
            CatalogStatus: "ready",
            LiveCatalog: BuildSampleCatalog(),
            VisibleTableIds: new HashSet<string>(["tbl1"], StringComparer.Ordinal));
        var saveRes = configStore.Save(
            JsonSerializer.SerializeToElement(new
            {
                revision = 0,
                documentRevision = 0,
                businesses = new[]
                {
                    new { id = "cut", name = "下料", dataSource = MakeSource("fldCut", "下料"), position = MakeConfiguredPosition("下料", "D2") },
                    new { id = "weld", name = "焊接", dataSource = MakeSource("fldWeld", "焊接"), position = MakeConfiguredPosition("焊接", "D3") }
                }
            }, JsonOptions),
            doc,
            catalog);
        Assert.NotNull(saveRes.Configuration);

        JsonObject? capturedWorkerReq = null;
        var planStore = new GroupSubmissionPlanStore();
        var dispatcher = new OperationDispatcher(new NullBridgeHost());
        var result = await dispatcher.PrepareGroupSubmissionRunAsync(
            JsonSerializer.SerializeToElement(new
            {
                targetDate = "2026-12-06",
                businessIds = new[] { "weld" },
                trigger = "scheduled"
            }, JsonOptions),
            CancellationToken.None,
            providers: new DataProviderRegistry([provider]),
            profileResolver: DefaultProfileResolver,
            workerCall: (req, _) =>
            {
                capturedWorkerReq = req;
                return Task.FromResult(WorkerItemsResponse(WorkerOkItem("weld", "D3", "", "", isEmpty: true)));
            },
            planStore: planStore);

        Assert.Equal("ready", result.Status);
        Assert.Equal("scheduled", result.Trigger);
        Assert.Equal("2026-12-06", result.TargetDate);
        Assert.NotNull(result.PlanToken);
        Assert.Single(result.Items);
        Assert.Equal("weld", result.Items[0].BusinessId);
        Assert.Equal("ready_to_write", result.Items[0].Status);
        Assert.Equal("0", result.Items[0].SourceValue?.Text);

        Assert.NotNull(capturedWorkerReq);
        Assert.Equal("inspectRunTargets", (string?)capturedWorkerReq!["operation"]);
        Assert.Single(capturedWorkerReq["targets"]!.AsArray());
        Assert.True(planStore.TryGetValid(result.PlanToken, result.ConfigurationRevision, out _));

        // Must NOT create runs file or profile directory during B1 prepareRun.
        Assert.False(File.Exists(Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionRunsStore.FileName)));
        Assert.False(Directory.Exists(Path.Combine(RuntimeEnvironment.DataDirectory, "tencent-sheet-profile")));
    }

    [Fact]
    public async Task Preflight_checks_value_equivalence_before_lock_and_handles_zero_representations()
    {
        var provider = new StubDataProvider(q => q.Aggregation!.FieldId switch
        {
            "fldSameLocked" => OkQuery(42.5d),
            "fldDiffLocked" => OkQuery(50.0d),
            "fldEmptyLocked" => OkQuery(10.0d),
            "fldZeroDash" => OkQuery(0d),
            "fldZeroFixed" => OkQuery(0d),
            "fldMissingZero" => EmptyQuery(),
            "fldZeroEmpty" => OkQuery(0d),
            _ => OkQuery(1d)
        });

        var service = CreateService(provider, (req, _) =>
        {
            return Task.FromResult(WorkerItemsResponse(
                WorkerOkItem("sameLocked", "D2", "42.5", "42.50", isEmpty: false, permStatus: "protected"),
                WorkerOkItem("diffLocked", "D3", "12", "12.00", isEmpty: false, permStatus: "protected"),
                WorkerOkItem("emptyLocked", "D4", "", "", isEmpty: true, permStatus: "protected"),
                new
                {
                    businessId = "noSnap",
                    businessName = "无快照",
                    ok = false,
                    error = new { code = "SnapshotIncomplete", message = "快照未完整加载" }
                },
                WorkerOkItem("zeroDash", "D6", "", "-", isEmpty: false, permStatus: "protected"),
                WorkerOkItem("zeroFixed", "D7", "0", "0.00", isEmpty: false, permStatus: "writable"),
                WorkerOkItem("missingZero", "D8", "0", "-", isEmpty: false, permStatus: "writable"),
                WorkerOkItem("zeroEmpty", "D9", "", "", isEmpty: true, permStatus: "writable")));
        });

        var businesses = new[]
        {
            MakeBusiness("sameLocked", "封表一致", "fldSameLocked", position: MakeConfiguredPosition("封表一致", "D2")),
            MakeBusiness("diffLocked", "封表不一致", "fldDiffLocked", position: MakeConfiguredPosition("封表不一致", "D3")),
            MakeBusiness("emptyLocked", "封表空白", "fldEmptyLocked", position: MakeConfiguredPosition("封表空白", "D4")),
            MakeBusiness("noSnap", "无快照", "fldSameLocked", position: MakeConfiguredPosition("无快照", "D5")),
            MakeBusiness("zeroDash", "会计零", "fldZeroDash", position: MakeConfiguredPosition("会计零", "D6")),
            MakeBusiness("zeroFixed", "小数零", "fldZeroFixed", position: MakeConfiguredPosition("小数零", "D7")),
            MakeBusiness("missingZero", "缺数不推零", "fldMissingZero", position: MakeConfiguredPosition("缺数不推零", "D8")),
            MakeBusiness("zeroEmpty", "空格写零", "fldZeroEmpty", position: MakeConfiguredPosition("空格写零", "D9")),
        };

        var result = await service.PrepareRunAsync(
            new GroupSubmissionPrepareRunRequest(TargetDate: "2026-12-06"),
            MakeConfig(businesses),
            new GroupSubmissionDocument("doc-1", 1),
            "https://docs.qq.com/sheet/test",
            BuildSampleCatalog());

        var byId = result.Items.ToDictionary(i => i.BusinessId, StringComparer.Ordinal);

        // 1. Value-first: locked cell with matching value is already_same, not blocked.
        Assert.Equal("already_same", byId["sameLocked"].Status);
        Assert.Equal("skip_same", byId["sameLocked"].Action);

        // 2. Locked cell with different value or empty cell remains blocked.
        Assert.Equal("blocked", byId["diffLocked"].Status);
        Assert.Equal("CellProtected", byId["diffLocked"].Reason?.Code);
        Assert.Equal("12.00", byId["diffLocked"].Existing?.DisplayText);
        Assert.Equal("blocked", byId["emptyLocked"].Status);
        Assert.Equal("CellProtected", byId["emptyLocked"].Reason?.Code);

        // 3. Missing snapshot remains blocked.
        Assert.Equal("blocked", byId["noSnap"].Status);
        Assert.Equal("SnapshotIncomplete", byId["noSnap"].Reason?.Code);

        // 4. Zero equivalence: "-", "0.00" with source 0 -> already_same; missing source -> missing_data; empty + 0 -> ready_to_write.
        Assert.Equal("already_same", byId["zeroDash"].Status);
        Assert.Equal("already_same", byId["zeroFixed"].Status);
        Assert.Equal("missing_data", byId["missingZero"].Status);
        Assert.Equal("ready_to_write", byId["zeroEmpty"].Status);
        Assert.Equal("0", byId["zeroEmpty"].SourceValue?.Text);
    }

    private sealed class NullBridgeHost : IBridgeHost
    {
        public string? AppVersion => "1.8.1-test";
        public void Post(string json) { }
        public nint GetWindowHandle() => 0;
        public void Mark(string stage) { }
    }
}
