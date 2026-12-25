using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class ProductionCuttingWriteAndSyncTests : IDisposable
{
    private readonly string _tempDir = Path.Combine(
        Path.GetTempPath(),
        "ProductionCuttingWriteAndSyncTests",
        Guid.NewGuid().ToString("N"));

    public ProductionCuttingWriteAndSyncTests()
    {
        Directory.CreateDirectory(_tempDir);
    }

    public void Dispose()
    {
        if (Directory.Exists(_tempDir))
            Directory.Delete(_tempDir, recursive: true);
    }

    private static DataConnectionProfile CreateTestProfile() =>
        new("teable-default", "Teable", "teable", "https://teable.example.invalid", "test-token-value");

    private sealed class MockTeableGateway : IProductionCuttingTeableGateway
    {
        public Dictionary<string, JsonArray> FieldsByTable { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonObject> RecordsByTable { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonObject> SingleRecordsByKey { get; } = new(StringComparer.Ordinal);
        public List<(string TableId, JsonObject Fields)> CreatedRecords { get; } = [];
        public List<(string TableId, string RecordId, JsonObject Fields)> PatchedRecords { get; } = [];
        public bool ThrowOnMonthlyRead { get; set; }

        private int _createSeq;

        public Task<JsonArray> ReadFieldsAsync(string tableId, CancellationToken cancellationToken = default) =>
            Task.FromResult(FieldsByTable.TryGetValue(tableId, out var arr) ? arr : new JsonArray());

        public Task<JsonObject> ReadFilteredRecordsAsync(
            string tableId,
            IReadOnlyList<string> fieldIds,
            int take,
            int skip,
            CancellationToken cancellationToken = default)
        {
            if (ThrowOnMonthlyRead && tableId == "tblMonth")
                throw new HttpRequestException("Simulated monthly table failure");
            return Task.FromResult(RecordsByTable.TryGetValue(tableId, out var obj)
                ? obj
                : new JsonObject { ["records"] = new JsonArray() });
        }

        public Task<JsonObject> CreateRecordAsync(string tableId, JsonObject fields, CancellationToken cancellationToken = default)
        {
            _createSeq++;
            var id = $"recCreated{_createSeq:D3}";
            CreatedRecords.Add((tableId, (JsonObject)fields.DeepClone()));
            return Task.FromResult(new JsonObject
            {
                ["records"] = new JsonArray(new JsonObject
                {
                    ["id"] = id,
                    ["fields"] = fields.DeepClone()
                })
            });
        }

        public Task<JsonObject> ReadRecordAsync(string tableId, string recordId, CancellationToken cancellationToken = default)
        {
            if (SingleRecordsByKey.TryGetValue($"{tableId}:{recordId}", out var obj))
                return Task.FromResult((JsonObject)obj.DeepClone());
            throw new InvalidOperationException($"Record not found: {tableId}:{recordId}");
        }

        public Task<JsonObject> UpdateRecordAsync(string tableId, string recordId, JsonObject fields, CancellationToken cancellationToken = default)
        {
            PatchedRecords.Add((tableId, recordId, (JsonObject)fields.DeepClone()));
            if (SingleRecordsByKey.TryGetValue($"{tableId}:{recordId}", out var existing) &&
                existing["fields"] is JsonObject existingFields)
            {
                foreach (var kv in fields)
                    existingFields[kv.Key] = kv.Value?.DeepClone();
            }
            return Task.FromResult(new JsonObject { ["id"] = recordId, ["fields"] = fields.DeepClone() });
        }

        public void Dispose()
        {
        }
    }

    private sealed class MockFineReportWriteRunner(
        Func<FineReportWriteRequest, FineReportWriteRunnerResult> handler) : IFineReportWriteRunner
    {
        public List<FineReportWriteRequest> Requests { get; } = [];

        public Task<FineReportWriteRunnerResult> WriteAsync(
            FineReportWriteRequest request,
            CancellationToken cancellationToken = default)
        {
            Requests.Add(request);
            return Task.FromResult(handler(request));
        }
    }

    private static JsonArray BuildCuttingFields() =>
    [
        new JsonObject { ["id"] = "fldBiz", ["name"] = "业务", ["type"] = "singleLineText" },
        new JsonObject { ["id"] = "fldDate", ["name"] = "日期", ["type"] = "date" },
        new JsonObject { ["id"] = "fldCount", ["name"] = "数量（张）", ["type"] = "number" },
        new JsonObject { ["id"] = "fldWeight", ["name"] = "下料（吨）", ["type"] = "number" },
        new JsonObject
        {
            ["id"] = "fldProj",
            ["name"] = "项目",
            ["type"] = "link",
            ["options"] = new JsonObject { ["relationship"] = "manyOne", ["foreignTableId"] = "tblProj" }
        },
        new JsonObject
        {
            ["id"] = "fldShift",
            ["name"] = "排班",
            ["type"] = "singleSelect",
            ["options"] = new JsonObject
            {
                ["choices"] = new JsonArray(
                    new JsonObject { ["name"] = "双班" },
                    new JsonObject { ["name"] = "单班" },
                    new JsonObject { ["name"] = "无" })
            }
        },
        new JsonObject { ["id"] = "fldRaw", ["name"] = "原始消息", ["type"] = "longText" },
        new JsonObject
        {
            ["id"] = "fldStatus",
            ["name"] = "同步状态",
            ["type"] = "singleSelect",
            ["options"] = new JsonObject
            {
                ["choices"] = new JsonArray(
                    new JsonObject { ["name"] = "未同步" },
                    new JsonObject { ["name"] = "已同步" },
                    new JsonObject { ["name"] = "同步失败" },
                    new JsonObject { ["name"] = "状态未知" })
            }
        },
        new JsonObject { ["id"] = "fldNote", ["name"] = "同步说明", ["type"] = "singleLineText" },
        new JsonObject
        {
            ["id"] = "fldMonth",
            ["name"] = "所属月份",
            ["type"] = "link",
            ["options"] = new JsonObject { ["relationship"] = "manyMany", ["foreignTableId"] = "tblMonth" }
        }
    ];

    private static JsonArray BuildProjectFields() =>
    [
        new JsonObject { ["id"] = "fldProjName", ["name"] = "项目", ["type"] = "formula" },
        new JsonObject { ["id"] = "fldWorkOrder", ["name"] = "工作令", ["type"] = "singleLineText" },
        new JsonObject { ["id"] = "fldCustomer", ["name"] = "用户", ["type"] = "singleLineText" },
        new JsonObject { ["id"] = "fldProduct", ["name"] = "产品", ["type"] = "singleLineText" },
        new JsonObject { ["id"] = "fldProjStatus", ["name"] = "状态", ["type"] = "singleSelect" }
    ];

    private string WriteTestSyncYaml()
    {
        var path = Path.Combine(_tempDir, "intranet-sync.yaml");
        IntranetSyncConfigStore.EnsureDefaultFileExists(path);
        return path;
    }

    [Fact]
    public async Task WriteAsync_distinguishes_manyOne_project_and_manyMany_month_silently_and_validates_rows()
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.FieldsByTable["tblMonth"] =
        [
            new JsonObject { ["id"] = "fldMTitle", ["name"] = "月份", ["type"] = "singleLineText", ["isPrimary"] = true },
            new JsonObject { ["id"] = "fldMDate", ["name"] = "日期", ["type"] = "date" }
        ];
        gateway.RecordsByTable["tblMonth"] = new JsonObject
        {
            ["records"] = new JsonArray(
                new JsonObject
                {
                    ["id"] = "recMonth202612",
                    ["fields"] = new JsonObject
                    {
                        ["fldMTitle"] = "2026-12",
                        ["fldMDate"] = "2026-12-01T00:00:00+08:00"
                    }
                })
        };

        var service = new ProductionCuttingWriteService(_ => gateway);
        var result = await service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: true,
                Rows:
                [
                    new ProductionCuttingWriteRowInput("r1", "2026-12-24", "下料", "双班", "recProj1", "项目1", 10, 12.345, "12.24下料", false),
                    new ProductionCuttingWriteRowInput("r2", "2026-11-24", "下料", "单班", "recProj2", "项目2", 5, 4.5, null, true),
                    new ProductionCuttingWriteRowInput("r3", "2026-12-25", "下料", "白班", "recProj1", "项目1", 5, 4.5, "bad shift", false),
                    new ProductionCuttingWriteRowInput("r4", "2026-12-26", "下料", "无", "bad-id", "项目X", 5, 4.5, "bad fk", false)
                ]));

        Assert.Equal(2, result.SucceededCount);
        Assert.Equal(2, result.FailedCount);
        Assert.True(result.Items[0].Ok);
        Assert.True(result.Items[1].Ok);
        Assert.False(result.Items[2].Ok);
        Assert.False(result.Items[3].Ok);

        Assert.Equal(2, gateway.CreatedRecords.Count);
        var first = gateway.CreatedRecords[0].Fields;
        Assert.Equal("2026-12-24 下料", first["fldBiz"]!.GetValue<string>());
        Assert.Equal("未同步", first["fldStatus"]!.GetValue<string>());
        Assert.Equal("12.24下料", first["fldRaw"]!.GetValue<string>());
        Assert.Equal("recProj1", first["fldProj"]!.AsObject()["id"]!.GetValue<string>()); // manyOne object
        Assert.Equal("recMonth202612", first["fldMonth"]!.AsArray()[0]!.AsObject()["id"]!.GetValue<string>()); // manyMany array

        var second = gateway.CreatedRecords[1].Fields;
        Assert.False(second.ContainsKey("fldRaw")); // manual row omits raw message
        Assert.False(second.ContainsKey("fldMonth")); // missing 2026-11 month plan does NOT block write
    }

    [Fact]
    public async Task WriteAsync_sets_unsynced_when_autoSync_is_false_and_never_throws_on_monthly_read_error()
    {
        var gateway = new MockTeableGateway { ThrowOnMonthlyRead = true };
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.FieldsByTable["tblMonth"] = [new JsonObject { ["id"] = "fldMDate", ["name"] = "日期", ["type"] = "date" }];

        var service = new ProductionCuttingWriteService(_ => gateway);
        var result = await service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: false,
                Rows: [new ProductionCuttingWriteRowInput("r1", "2026-12-24", "下料", "无", "recProj1", "项目1", 2, 1.5, "msg", false)]));

        Assert.Equal(1, result.SucceededCount);
        Assert.Equal("未同步", gateway.CreatedRecords[0].Fields["fldStatus"]!.GetValue<string>());
    }

    [Fact]
    public async Task SyncAsync_hydrates_atomic_project_columns_without_splitting_formula_and_patches_only()
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.FieldsByTable["tblProj"] = BuildProjectFields();
        gateway.SingleRecordsByKey["tblCut:recCut1"] = new JsonObject
        {
            ["id"] = "recCut1",
            ["fields"] = new JsonObject
            {
                ["fldDate"] = "2026-12-24T00:00:00+08:00",
                ["fldShift"] = "双班",
                ["fldCount"] = 8,
                ["fldWeight"] = 14.5,
                ["fldProj"] = new JsonObject { ["id"] = "recProj1" },
                ["fldStatus"] = "状态未知"
            }
        };
        gateway.SingleRecordsByKey["tblProj:recProj1"] = new JsonObject
        {
            ["id"] = "recProj1",
            ["fields"] = new JsonObject
            {
                ["fldProjName"] = "70126002 - 汕尾新港 - A区 - 门座起重机",
                ["fldWorkOrder"] = "70126002",
                ["fldCustomer"] = "汕尾新港-A区"
            }
        };

        var runner = new MockFineReportWriteRunner(_ =>
            new FineReportWriteRunnerResult(true, "synced", null, "ok", false, ["L1", "E7", "F7", "G7", "H7"], [], []));

        var service = new IntranetSyncService(
            _ => gateway,
            runner,
            new FineReportSessionGate(),
            WriteTestSyncYaml(),
            preflightProbe: (_, _) => Task.FromResult(true),
            reportUrlResolver: () => "https://intranet.example.invalid:8443/webroot/decision",
            patchRetryDelays: []);
        var result = await service.SyncAsync(
            CreateTestProfile(),
            "tblCut",
            new IntranetSyncRequest(["recCut1"], IsAutoRelay: true));

        Assert.Equal(1, result.SyncedCount);
        Assert.Empty(gateway.CreatedRecords); // strictly idempotent: never POST
        Assert.Single(gateway.PatchedRecords);
        Assert.Equal("recCut1", gateway.PatchedRecords[0].RecordId);
        Assert.Equal("已同步", gateway.PatchedRecords[0].Fields["fldStatus"]!.GetValue<string>());

        var req = Assert.Single(runner.Requests);
        Assert.Equal("2026-12-24", req.ReportDate);
        Assert.Equal("70126002", req.Fields.Single(f => f.Cell == "E7").Value);
        Assert.Equal("汕尾新港-A区", req.Fields.Single(f => f.Cell == "F7").Value); // atomic column preserved hyphen
        Assert.Equal("8", req.Fields.Single(f => f.Cell == "G7").Value);
        Assert.Equal("14.50", req.Fields.Single(f => f.Cell == "H7").Value);
    }

    [Theory]
    [InlineData("SessionExpired")]
    [InlineData("NetworkUnreachable")]
    public async Task SyncAsync_trips_batch_short_circuit_on_session_expired_or_network_unreachable(string errorCode)
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.FieldsByTable["tblProj"] = BuildProjectFields();
        foreach (var id in new[] { "rec1", "rec2", "rec3" })
        {
            gateway.SingleRecordsByKey[$"tblCut:{id}"] = new JsonObject
            {
                ["id"] = id,
                ["fields"] = new JsonObject
                {
                    ["fldDate"] = "2026-12-24T00:00:00+08:00",
                    ["fldShift"] = "双班",
                    ["fldCount"] = 3,
                    ["fldWeight"] = 5.0,
                    ["fldProj"] = new JsonObject { ["id"] = "recProj1" },
                    ["fldStatus"] = "状态未知"
                }
            };
        }
        gateway.SingleRecordsByKey["tblProj:recProj1"] = new JsonObject
        {
            ["id"] = "recProj1",
            ["fields"] = new JsonObject { ["fldWorkOrder"] = "WO1", ["fldCustomer"] = "Cust1" }
        };

        var runner = new MockFineReportWriteRunner(_ =>
            new FineReportWriteRunnerResult(false, "failed", errorCode, "blocked", false, [], [], []));

        var service = new IntranetSyncService(
            _ => gateway,
            runner,
            new FineReportSessionGate(),
            WriteTestSyncYaml(),
            preflightProbe: (_, _) => Task.FromResult(true),
            reportUrlResolver: () => "https://intranet.example.invalid:8443/webroot/decision",
            patchRetryDelays: []);
        var result = await service.SyncAsync(
            CreateTestProfile(),
            "tblCut",
            new IntranetSyncRequest(["rec1", "rec2", "rec3"], IsAutoRelay: true));

        Assert.True(result.ShortCircuited);
        Assert.Equal(errorCode, result.ShortCircuitCode);
        Assert.Equal(3, result.FailedCount);
        Assert.Single(runner.Requests); // Runner invoked ONLY once, remaining 2 short-circuited
        Assert.Equal(3, gateway.PatchedRecords.Count);
        Assert.All(gateway.PatchedRecords, p => Assert.Equal("同步失败", p.Fields["fldStatus"]!.GetValue<string>()));
        Assert.True(result.Items[1].ShortCircuited);
        Assert.True(result.Items[2].ShortCircuited);
    }

    [Fact]
    public async Task SyncAsync_marks_uncertain_on_timeout_or_readback_mismatch_and_requires_confirmation_on_manual_retry()
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.FieldsByTable["tblProj"] = BuildProjectFields();
        gateway.SingleRecordsByKey["tblCut:recU1"] = new JsonObject
        {
            ["id"] = "recU1",
            ["fields"] = new JsonObject
            {
                ["fldDate"] = "2026-12-24T00:00:00+08:00",
                ["fldShift"] = "双班",
                ["fldCount"] = 3,
                ["fldWeight"] = 5.0,
                ["fldProj"] = new JsonObject { ["id"] = "recProj1" },
                ["fldStatus"] = "未同步"
            }
        };
        gateway.SingleRecordsByKey["tblProj:recProj1"] = new JsonObject
        {
            ["id"] = "recProj1",
            ["fields"] = new JsonObject { ["fldWorkOrder"] = "WO1", ["fldCustomer"] = "Cust1" }
        };

        var runner = new MockFineReportWriteRunner(_ =>
            new FineReportWriteRunnerResult(
                false,
                "uncertain",
                "ReadbackMismatch",
                "回读不一致",
                false,
                [],
                [],
                [new FineReportCellMismatch("H7", "重量", "5.00", "4.00")]));

        var service = new IntranetSyncService(
            _ => gateway,
            runner,
            new FineReportSessionGate(),
            WriteTestSyncYaml(),
            preflightProbe: (_, _) => Task.FromResult(true),
            reportUrlResolver: () => "https://intranet.example.invalid:8443/webroot/decision",
            patchRetryDelays: []);
        var firstAttempt = await service.SyncAsync(
            CreateTestProfile(),
            "tblCut",
            new IntranetSyncRequest(["recU1"], IsAutoRelay: true));

        Assert.Equal(1, firstAttempt.UncertainCount);
        Assert.Equal("状态未知", gateway.PatchedRecords[0].Fields["fldStatus"]!.GetValue<string>());

        // Manual retry without confirmUncertain must be blocked before calling runner
        var blockedRetry = await service.SyncAsync(
            CreateTestProfile(),
            "tblCut",
            new IntranetSyncRequest(["recU1"], ConfirmUncertain: false, IsAutoRelay: false));

        Assert.True(blockedRetry.Items[0].ConfirmationRequired);
        Assert.Single(runner.Requests); // runner was NOT called again
        Assert.Single(gateway.PatchedRecords); // no second PATCH
    }

    [Fact]
    public async Task FineReportSessionGate_serializes_concurrent_execution()
    {
        var gate = new FineReportSessionGate();
        var active = 0;
        var maxConcurrent = 0;

        await Task.WhenAll(Enumerable.Range(0, 6).Select(async _ =>
        {
            using var lease = await gate.AcquireAsync();
            var current = Interlocked.Increment(ref active);
            if (current > maxConcurrent) maxConcurrent = current;
            await Task.Delay(25);
            Interlocked.Decrement(ref active);
        }));

        Assert.Equal(1, maxConcurrent);
    }

    [Fact]
    public async Task WriteAsync_upserts_skeleton_row_by_utc8_iso_date_without_creating_duplicate()
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.RecordsByTable["tblCut"] = new JsonObject
        {
            ["records"] = new JsonArray(
                new JsonObject
                {
                    ["id"] = "recExisting24",
                    ["fields"] = new JsonObject
                    {
                        // UTC 16:00 on 2026-12-23 == Beijing 2026-12-24 00:00
                        ["fldDate"] = "2026-12-23T16:00:00.000Z",
                        ["fldMonth"] = new JsonArray(new JsonObject { ["id"] = "recMonth202612" })
                    }
                })
        };

        var service = new ProductionCuttingWriteService(_ => gateway);
        var result = await service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: false,
                Rows: [new ProductionCuttingWriteRowInput("r1", "2026-12-24", "下料", "双班", "recProj1", "项目1", 10, 12.5, "12.24下料", false)]));

        Assert.Equal(1, result.SucceededCount);
        Assert.Equal(0, result.ConflictCount);
        Assert.Equal("updated", result.Items[0].Action);
        Assert.Equal("recExisting24", result.Items[0].RecordId);
        Assert.Empty(gateway.CreatedRecords);
        var patch = Assert.Single(gateway.PatchedRecords);
        Assert.Equal("recExisting24", patch.RecordId);
        Assert.Equal("2026-12-24 下料", patch.Fields["fldBiz"]!.GetValue<string>());
        Assert.Equal("双班", patch.Fields["fldShift"]!.GetValue<string>());
        Assert.Equal(10, patch.Fields["fldCount"]!.GetValue<int>());
        Assert.Equal(12.5, patch.Fields["fldWeight"]!.GetValue<double>());
        Assert.Equal("12.24下料", patch.Fields["fldRaw"]!.GetValue<string>());
        Assert.Equal("未同步", patch.Fields["fldStatus"]!.GetValue<string>());
        Assert.False(patch.Fields.ContainsKey("fldMonth")); // Existing 所属月份 preserved
    }

    [Fact]
    public async Task WriteAsync_fills_missing_columns_and_preserves_synced_status_when_no_business_change()
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.RecordsByTable["tblCut"] = new JsonObject
        {
            ["records"] = new JsonArray(
                new JsonObject
                {
                    ["id"] = "recExistingSame",
                    ["fields"] = new JsonObject
                    {
                        ["fldBiz"] = "2026-12-24 下料",
                        ["fldDate"] = "2026-12-24T00:00:00+08:00",
                        ["fldProj"] = new JsonObject { ["id"] = "recProj1", ["title"] = "项目1" },
                        ["fldShift"] = "双班",
                        ["fldCount"] = 4,
                        ["fldWeight"] = 42,
                        ["fldStatus"] = "已同步",
                        ["fldNote"] = "已写入帆软"
                    }
                })
        };

        var service = new ProductionCuttingWriteService(_ => gateway);
        var result = await service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: true,
                Rows: [new ProductionCuttingWriteRowInput("r1", "2026-12-24", "下料", "双班", "recProj1", "项目1", 4, 42.00, "原文补齐", false)]));

        Assert.Equal(1, result.SucceededCount);
        Assert.Equal("updated", result.Items[0].Action);
        Assert.Empty(gateway.CreatedRecords);
        var patch = Assert.Single(gateway.PatchedRecords);
        Assert.Equal("原文补齐", patch.Fields["fldRaw"]!.GetValue<string>());
        Assert.False(patch.Fields.ContainsKey("fldStatus")); // 0 business changes -> preserve 已同步
    }

    [Fact]
    public async Task WriteAsync_intercepts_conflicts_and_applies_keep_existing_or_use_incoming_resolutions()
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.RecordsByTable["tblCut"] = new JsonObject
        {
            ["records"] = new JsonArray(
                new JsonObject
                {
                    ["id"] = "recConflict1",
                    ["fields"] = new JsonObject
                    {
                        ["fldBiz"] = "2026-12-24 下料",
                        ["fldDate"] = "2026-12-24T00:00:00+08:00",
                        ["fldProj"] = new JsonObject { ["id"] = "recProj1", ["title"] = "项目1" },
                        ["fldShift"] = "双班",
                        ["fldCount"] = 4,
                        ["fldWeight"] = 42,
                        ["fldStatus"] = "已同步"
                    }
                })
        };

        var service = new ProductionCuttingWriteService(_ => gateway);

        // 1. Initial submit without resolutions -> conflict intercepted, zero writes
        var first = await service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: false,
                Rows: [new ProductionCuttingWriteRowInput("r1", "2026-12-24", "下料", "单班", "recProj1", "项目1", 4, 44, "12.24下料", false)]));

        Assert.Equal(0, first.SucceededCount);
        Assert.Equal(1, first.ConflictCount);
        Assert.Equal("conflict", first.Items[0].Status);
        Assert.Equal(2, first.Items[0].Conflicts!.Count);
        Assert.Empty(gateway.CreatedRecords);
        Assert.Empty(gateway.PatchedRecords);

        // 2. Re-submit with keep_existing for shift & use_incoming for w
        var resolved = await service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: false,
                Rows:
                [
                    new ProductionCuttingWriteRowInput(
                        "r1",
                        "2026-12-24",
                        "下料",
                        "单班",
                        "recProj1",
                        "项目1",
                        4,
                        44,
                        "12.24下料",
                        false,
                        new Dictionary<string, string>(StringComparer.Ordinal)
                        {
                            ["shift"] = "keep_existing",
                            ["w"] = "use_incoming"
                        })
                ]));

        Assert.Equal(1, resolved.SucceededCount);
        Assert.Equal("updated", resolved.Items[0].Action);
        Assert.Empty(gateway.CreatedRecords);
        var patch = Assert.Single(gateway.PatchedRecords);
        Assert.Equal("recConflict1", patch.RecordId);
        Assert.False(patch.Fields.ContainsKey("fldShift")); // keep_existing
        Assert.Equal(44, patch.Fields["fldWeight"]!.GetValue<double>()); // use_incoming
        Assert.Equal("未同步", patch.Fields["fldStatus"]!.GetValue<string>()); // business field changed
    }

    [Fact]
    public async Task WriteAsync_rejects_duplicate_date_records_in_db_and_same_batch_duplicates()
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.RecordsByTable["tblCut"] = new JsonObject
        {
            ["records"] = new JsonArray(
                new JsonObject { ["id"] = "recDup1", ["fields"] = new JsonObject { ["fldDate"] = "2026-12-24T00:00:00+08:00" } },
                new JsonObject { ["id"] = "recDup2", ["fields"] = new JsonObject { ["fldDate"] = "2026-12-24T00:00:00+08:00" } })
        };

        var service = new ProductionCuttingWriteService(_ => gateway);
        var dupDbResult = await service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: false,
                Rows: [new ProductionCuttingWriteRowInput("r1", "2026-12-24", "下料", "双班", "recProj1", "项目1", 2, 3, "msg", false)]));

        Assert.Equal(1, dupDbResult.FailedCount);
        Assert.Equal("DuplicateDateRecords", dupDbResult.Items[0].ErrorCode);
        Assert.Empty(gateway.CreatedRecords);
        Assert.Empty(gateway.PatchedRecords);

        await Assert.ThrowsAsync<InvalidOperationException>(() => service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: false,
                Rows:
                [
                    new ProductionCuttingWriteRowInput("r1", "2026-12-25", "下料", "双班", "recProj1", "项目1", 2, 3, "m1", false),
                    new ProductionCuttingWriteRowInput("r2", "2026-12-25", "下料", "单班", "recProj1", "项目1", 3, 4, "m2", false)
                ])));
    }

    [Fact]
    public async Task WriteAsync_canonicalizes_primary_title_suffix_on_create_and_repairs_degraded_primary_on_upsert()
    {
        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.RecordsByTable["tblCut"] = new JsonObject
        {
            ["records"] = new JsonArray(
                new JsonObject
                {
                    ["id"] = "recDegradedDateOnly",
                    ["fields"] = new JsonObject
                    {
                        ["fldBiz"] = "2026-12-29",
                        ["fldDate"] = "2026-12-29T00:00:00+08:00",
                        ["fldProj"] = new JsonObject { ["id"] = "recProj1", ["title"] = "项目1" },
                        ["fldShift"] = "双班",
                        ["fldCount"] = 5,
                        ["fldWeight"] = 6.5,
                        ["fldStatus"] = "未同步"
                    }
                },
                new JsonObject
                {
                    ["id"] = "recCompletePrimary",
                    ["fields"] = new JsonObject
                    {
                        ["fldBiz"] = "2026-12-30 下料",
                        ["fldDate"] = "2026-12-30T00:00:00+08:00",
                        ["fldProj"] = new JsonObject { ["id"] = "recProj1", ["title"] = "项目1" },
                        ["fldShift"] = "双班",
                        ["fldCount"] = 5,
                        ["fldWeight"] = 6.5,
                        ["fldStatus"] = "未同步"
                    }
                })
        };

        var service = new ProductionCuttingWriteService(_ => gateway);
        var result = await service.WriteAsync(
            CreateTestProfile(),
            "tblCut",
            new ProductionCuttingWriteRequest(
                AutoSync: false,
                Rows:
                [
                    new ProductionCuttingWriteRowInput("c1", "2026-12-27", "", "双班", "recProj1", "项目1", 1, 2.0, null, true),
                    new ProductionCuttingWriteRowInput("c2", "2026-12-28", "2026-12-28", "双班", "recProj1", "项目1", 1, 2.0, null, true),
                    new ProductionCuttingWriteRowInput("u1", "2026-12-29", "2026-12-29", "双班", "recProj1", "项目1", 5, 6.5, null, true),
                    new ProductionCuttingWriteRowInput("u2", "2026-12-30", "", "双班", "recProj1", "项目1", 5, 6.5, null, true)
                ]));

        Assert.Equal(4, result.SucceededCount);
        Assert.Equal(2, gateway.CreatedRecords.Count);
        Assert.Equal("2026-12-27 下料", gateway.CreatedRecords[0].Fields["fldBiz"]!.GetValue<string>());
        Assert.Equal("2026-12-28 下料", gateway.CreatedRecords[1].Fields["fldBiz"]!.GetValue<string>());

        var patch = Assert.Single(gateway.PatchedRecords);
        Assert.Equal("recDegradedDateOnly", patch.RecordId);
        Assert.Equal("2026-12-29 下料", patch.Fields["fldBiz"]!.GetValue<string>());
    }

    [Fact]
    public async Task IntranetSync_preflight_unreachable_short_circuits_batch_without_launching_runner()
    {
        var configPath = Path.Combine(_tempDir, "intranet-sync.yaml");
        IntranetSyncConfigStore.EnsureDefaultFileExists(configPath);

        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.FieldsByTable["tblProj"] = BuildProjectFields();
        gateway.SingleRecordsByKey["tblProj:recProj1"] = new JsonObject
        {
            ["id"] = "recProj1",
            ["fields"] = new JsonObject
            {
                ["fldWo"] = "WO-001",
                ["fldCust"] = "客户A"
            }
        };
        gateway.SingleRecordsByKey["tblCut:rec1"] = new JsonObject
        {
            ["id"] = "rec1",
            ["fields"] = new JsonObject
            {
                ["fldDate"] = "2026-12-30T00:00:00+08:00",
                ["fldShift"] = "双班",
                ["fldCount"] = 5,
                ["fldWeight"] = 6.5,
                ["fldProj"] = new JsonObject { ["id"] = "recProj1" },
                ["fldStatus"] = "未同步"
            }
        };
        gateway.SingleRecordsByKey["tblCut:rec2"] = new JsonObject
        {
            ["id"] = "rec2",
            ["fields"] = new JsonObject
            {
                ["fldDate"] = "2026-12-31T00:00:00+08:00",
                ["fldShift"] = "单班",
                ["fldCount"] = 3,
                ["fldWeight"] = 2.1,
                ["fldProj"] = new JsonObject { ["id"] = "recProj1" },
                ["fldStatus"] = "未同步"
            }
        };

        var runner = new MockFineReportWriteRunner(_ =>
            throw new InvalidOperationException("Runner should not be invoked when preflight fails."));

        var preflightCalls = 0;
        var service = new IntranetSyncService(
            _ => gateway,
            runner,
            new FineReportSessionGate(),
            configPath,
            preflightProbe: (_, _) =>
            {
                preflightCalls++;
                return Task.FromResult(false);
            },
            reportUrlResolver: () => "https://intranet.example.invalid:8443/webroot/decision",
            patchRetryDelays: []);

        var result = await service.SyncAsync(
            CreateTestProfile(),
            "tblCut",
            new IntranetSyncRequest(["rec1", "rec2"], IsAutoRelay: true));

        Assert.Equal(1, preflightCalls);
        Assert.Empty(runner.Requests);
        Assert.True(result.ShortCircuited);
        Assert.Equal("NetworkUnreachable", result.ShortCircuitCode);
        Assert.Equal(2, result.FailedCount);
        Assert.Equal(0, result.UncertainCount);
        Assert.All(result.Items, item =>
        {
            Assert.Equal("同步失败", item.SyncStatus);
            Assert.Contains("当前未连接内网", item.SyncNote);
        });
    }

    [Fact]
    public async Task IntranetSync_retries_patch_sync_state_up_to_three_times()
    {
        var configPath = Path.Combine(_tempDir, "intranet-sync.yaml");
        IntranetSyncConfigStore.EnsureDefaultFileExists(configPath);

        var gateway = new RetryFlakyPatchGateway(failCount: 2);
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.FieldsByTable["tblProj"] = BuildProjectFields();
        gateway.SingleRecordsByKey["tblProj:recProj1"] = new JsonObject
        {
            ["id"] = "recProj1",
            ["fields"] = new JsonObject
            {
                ["fldWo"] = "WO-001",
                ["fldCust"] = "客户A"
            }
        };
        gateway.SingleRecordsByKey["tblCut:rec1"] = new JsonObject
        {
            ["id"] = "rec1",
            ["fields"] = new JsonObject
            {
                ["fldDate"] = "2026-12-30T00:00:00+08:00",
                ["fldShift"] = "双班",
                ["fldCount"] = 5,
                ["fldWeight"] = 6.5,
                ["fldProj"] = new JsonObject { ["id"] = "recProj1" },
                ["fldStatus"] = "未同步"
            }
        };

        var runner = new MockFineReportWriteRunner(_ =>
            new FineReportWriteRunnerResult(true, "synced", null, "ok", false, ["H7"], [], []));

        var service = new IntranetSyncService(
            _ => gateway,
            runner,
            new FineReportSessionGate(),
            configPath,
            preflightProbe: (_, _) => Task.FromResult(true),
            reportUrlResolver: () => "https://intranet.example.invalid:8443/webroot/decision",
            patchRetryDelays: [TimeSpan.Zero, TimeSpan.Zero, TimeSpan.Zero]);

        var result = await service.SyncAsync(
            CreateTestProfile(),
            "tblCut",
            new IntranetSyncRequest(["rec1"]));

        Assert.Equal(1, result.SyncedCount);
        Assert.Equal(3, gateway.UpdateAttempts);
        Assert.Equal("已同步", gateway.SingleRecordsByKey["tblCut:rec1"]["fields"]!["fldStatus"]!.GetValue<string>());
    }

    [Fact]
    public async Task IntranetSync_session_expired_auth_failure_short_circuits_batch_and_preserves_message()
    {
        var configPath = Path.Combine(_tempDir, "intranet-sync.yaml");
        IntranetSyncConfigStore.EnsureDefaultFileExists(configPath);

        var gateway = new MockTeableGateway();
        gateway.FieldsByTable["tblCut"] = BuildCuttingFields();
        gateway.FieldsByTable["tblProj"] = BuildProjectFields();
        gateway.SingleRecordsByKey["tblProj:recProj1"] = new JsonObject
        {
            ["id"] = "recProj1",
            ["fields"] = new JsonObject
            {
                ["fldWo"] = "WO-001",
                ["fldCust"] = "客户A"
            }
        };
        gateway.SingleRecordsByKey["tblCut:rec1"] = new JsonObject
        {
            ["id"] = "rec1",
            ["fields"] = new JsonObject
            {
                ["fldDate"] = "2026-12-30T00:00:00+08:00",
                ["fldShift"] = "双班",
                ["fldCount"] = 5,
                ["fldWeight"] = 6.5,
                ["fldProj"] = new JsonObject { ["id"] = "recProj1" },
                ["fldStatus"] = "未同步"
            }
        };
        gateway.SingleRecordsByKey["tblCut:rec2"] = new JsonObject
        {
            ["id"] = "rec2",
            ["fields"] = new JsonObject
            {
                ["fldDate"] = "2026-12-31T00:00:00+08:00",
                ["fldShift"] = "单班",
                ["fldCount"] = 3,
                ["fldWeight"] = 2.1,
                ["fldProj"] = new JsonObject { ["id"] = "recProj1" },
                ["fldStatus"] = "未同步"
            }
        };

        const string authFailureMsg = "内网自动登录失败，请检查账号密码是否已变更";
        var runner = new MockFineReportWriteRunner(_ =>
            new FineReportWriteRunnerResult(false, "failed", "SessionExpired", authFailureMsg, false, [], [], []));

        var service = new IntranetSyncService(
            _ => gateway,
            runner,
            new FineReportSessionGate(),
            configPath,
            preflightProbe: (_, _) => Task.FromResult(true),
            reportUrlResolver: () => "https://intranet.example.invalid:8443/webroot/decision",
            patchRetryDelays: []);

        var result = await service.SyncAsync(
            CreateTestProfile(),
            "tblCut",
            new IntranetSyncRequest(["rec1", "rec2"], IsAutoRelay: true));

        Assert.Single(runner.Requests);
        Assert.True(result.ShortCircuited);
        Assert.Equal("SessionExpired", result.ShortCircuitCode);
        Assert.Equal(2, result.FailedCount);
        Assert.All(result.Items, item =>
        {
            Assert.Equal("同步失败", item.SyncStatus);
            Assert.Equal(authFailureMsg, item.SyncNote);
        });
    }

    [Fact]
    public void OperationRegistry_tracks_active_intranet_sync_operation()
    {
        var registry = new OperationRegistry();
        Assert.False(registry.HasActiveOperation("intranet.syncRow"));
        using (var lease = registry.Begin("req-1", "intranet.syncRow", exclusive: true))
        {
            Assert.True(registry.HasActiveOperation("intranet.syncRow"));
            Assert.False(registry.HasActiveOperation("production.write"));
        }
        Assert.False(registry.HasActiveOperation("intranet.syncRow"));
    }

    private sealed class RetryFlakyPatchGateway(int failCount) : IProductionCuttingTeableGateway
    {
        public Dictionary<string, JsonArray> FieldsByTable { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonObject> SingleRecordsByKey { get; } = new(StringComparer.Ordinal);
        public int UpdateAttempts { get; private set; }

        public Task<JsonArray> ReadFieldsAsync(string tableId, CancellationToken cancellationToken = default) =>
            Task.FromResult(FieldsByTable.TryGetValue(tableId, out var arr) ? arr : new JsonArray());

        public Task<JsonObject> ReadFilteredRecordsAsync(string tableId, IReadOnlyList<string> fieldIds, int take, int skip, CancellationToken cancellationToken = default) =>
            Task.FromResult(new JsonObject { ["records"] = new JsonArray() });

        public Task<JsonObject> CreateRecordAsync(string tableId, JsonObject fields, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<JsonObject> ReadRecordAsync(string tableId, string recordId, CancellationToken cancellationToken = default) =>
            Task.FromResult((JsonObject)SingleRecordsByKey[$"{tableId}:{recordId}"].DeepClone());

        public Task<JsonObject> UpdateRecordAsync(string tableId, string recordId, JsonObject fields, CancellationToken cancellationToken = default)
        {
            UpdateAttempts++;
            if (UpdateAttempts <= failCount)
                throw new HttpRequestException("Simulated transient Teable patch error");

            var existing = SingleRecordsByKey[$"{tableId}:{recordId}"];
            var existingFields = existing["fields"]!.AsObject();
            foreach (var kv in fields)
                existingFields[kv.Key] = kv.Value?.DeepClone();
            return Task.FromResult(new JsonObject { ["id"] = recordId, ["fields"] = fields.DeepClone() });
        }

        public void Dispose()
        {
        }
    }

    private static FineReportWriteRequest CreateSampleWriteRequest(string reportDate = "2026-12-30") =>
        new(
            reportDate,
            true,
            new FineReportWriteTarget(["制造部", "滨海", "下料"], "entry-1", "REPORTDATE", "#fr-btn-Search", "#fr-btn-Submit"),
            [new FineReportWriteCellSpec("L1", "排班", "双班", "text", "fail")]);

    private string WriteFakeWorkerScript(string scriptBody)
    {
        var path = Path.Combine(_tempDir, $"fake-worker-{Guid.NewGuid():N}.cjs");
        File.WriteAllText(path, scriptBody);
        return path;
    }

    private NodeFineReportWriteRunner CreateTestRunner(
        string scriptPath,
        string authStatePath,
        TimeSpan? idleTimeout = null,
        TimeSpan? shutdownTimeout = null,
        TimeSpan? watchdogTimeout = null) =>
        new(
            runnerPathResolver: () => scriptPath,
            nodeModulesResolver: () => _tempDir,
            watchdogTimeout: watchdogTimeout ?? TimeSpan.FromSeconds(10),
            idleTimeout: idleTimeout ?? TimeSpan.FromMinutes(5),
            shutdownTimeout: shutdownTimeout ?? TimeSpan.FromSeconds(2),
            authStatePathResolver: () => authStatePath,
            reportUrlResolver: () => "https://intranet.example.invalid:8443/webroot/decision",
            credentialsResolver: () => ("u", "p"),
            queryTimeoutSecondsResolver: () => 30,
            browserCacheDirResolver: () => Path.Combine(_tempDir, "browser-cache"),
            directUrlCachePathResolver: () => Path.Combine(_tempDir, "direct-url.json"));

    [Fact]
    public async Task HotWorker_reuses_single_process_across_batch_and_recycles_on_idle_timeout()
    {
        var pidLogPath = Path.Combine(_tempDir, "pids.log");
        var authStatePath = Path.Combine(_tempDir, "finereport-state.json");
        File.WriteAllText(authStatePath, "{}");

        var scriptPath = WriteFakeWorkerScript($$"""
const fs = require('fs');
const readline = require('readline');
const pidLog = {{System.Text.Json.JsonSerializer.Serialize(pidLogPath)}};
fs.appendFileSync(pidLog, `start:${process.pid}\n`);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  if (cmd.type === 'shutdown') {
    fs.appendFileSync(pidLog, `shutdown:${process.pid}\n`);
    process.stdout.write(JSON.stringify({ type: 'shutdown_ack', requestId: cmd.requestId }) + '\n');
    process.exit(0);
  }
  if (cmd.type === 'write') {
    process.stdout.write(JSON.stringify({
      type: 'result',
      requestId: cmd.requestId,
      data: { ok: true, outcome: 'synced', errorCode: null, message: String(process.pid), unchanged: false, updatedCells: ['L1'], skippedCells: [], mismatches: [] }
    }) + '\n');
  }
});
""");

        await using var runner = CreateTestRunner(scriptPath, authStatePath, idleTimeout: TimeSpan.FromMilliseconds(250));
        var r1 = await runner.WriteAsync(CreateSampleWriteRequest("2026-12-30"));
        var r2 = await runner.WriteAsync(CreateSampleWriteRequest("2026-12-31"));

        Assert.True(r1.Ok);
        Assert.True(r2.Ok);
        Assert.Equal(r1.Message, r2.Message); // Same PID reused

        await Task.Delay(600); // Wait for idle timeout recycle
        var r3 = await runner.WriteAsync(CreateSampleWriteRequest("2027-01-01"));
        Assert.True(r3.Ok);
        Assert.NotEqual(r1.Message, r3.Message); // New PID after idle recycle

        var lines = File.ReadAllLines(pidLogPath);
        Assert.Contains($"shutdown:{r1.Message}", lines);
    }

    [Fact]
    public async Task HotWorker_recycles_when_auth_state_file_changes()
    {
        var authStatePath = Path.Combine(_tempDir, "finereport-state.json");
        File.WriteAllText(authStatePath, "{\"v\":1}");

        var scriptPath = WriteFakeWorkerScript("""
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  if (cmd.type === 'shutdown') {
    process.stdout.write(JSON.stringify({ type: 'shutdown_ack', requestId: cmd.requestId }) + '\n');
    process.exit(0);
  }
  if (cmd.type === 'write') {
    process.stdout.write(JSON.stringify({
      type: 'result',
      requestId: cmd.requestId,
      data: { ok: true, outcome: 'synced', errorCode: null, message: String(process.pid), unchanged: false, updatedCells: ['L1'], skippedCells: [], mismatches: [] }
    }) + '\n');
  }
});
""");

        await using var runner = CreateTestRunner(scriptPath, authStatePath);
        var r1 = await runner.WriteAsync(CreateSampleWriteRequest());

        File.WriteAllText(authStatePath, "{\"v\":2}");
        File.SetLastWriteTimeUtc(authStatePath, DateTime.UtcNow.AddSeconds(5));

        var r2 = await runner.WriteAsync(CreateSampleWriteRequest());
        Assert.NotEqual(r1.Message, r2.Message);
    }

    [Fact]
    public async Task HotWorker_destroys_process_on_session_expired()
    {
        var authStatePath = Path.Combine(_tempDir, "finereport-state.json");
        File.WriteAllText(authStatePath, "{}");

        var scriptPath = WriteFakeWorkerScript("""
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  if (cmd.type === 'shutdown') {
    process.stdout.write(JSON.stringify({ type: 'shutdown_ack', requestId: cmd.requestId }) + '\n');
    process.exit(0);
  }
  if (cmd.type === 'write') {
    process.stdout.write(JSON.stringify({
      type: 'result',
      requestId: cmd.requestId,
      data: { ok: false, outcome: 'failed', errorCode: 'SessionExpired', message: 'expired:' + process.pid, unchanged: false, updatedCells: [], skippedCells: [], mismatches: [] }
    }) + '\n');
  }
});
""");

        await using var runner = CreateTestRunner(scriptPath, authStatePath);
        var r1 = await runner.WriteAsync(CreateSampleWriteRequest());
        var r2 = await runner.WriteAsync(CreateSampleWriteRequest());

        Assert.Equal("SessionExpired", r1.ErrorCode);
        Assert.Equal("SessionExpired", r2.ErrorCode);
        Assert.NotEqual(r1.Message, r2.Message); // Destroyed after SessionExpired so next call spawns fresh worker
    }

    [Fact]
    public async Task HotWorker_retries_once_on_pre_submit_crash_but_never_replays_after_submit()
    {
        var authStatePath = Path.Combine(_tempDir, "finereport-state.json");
        File.WriteAllText(authStatePath, "{}");
        var counterPath = Path.Combine(_tempDir, "calls.txt");

        // 1. Pre-submit crash on 1st attempt -> cold restart retry succeeds
        var preSubmitScript = WriteFakeWorkerScript($$"""
const fs = require('fs');
const readline = require('readline');
const counterPath = {{System.Text.Json.JsonSerializer.Serialize(counterPath)}};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  if (cmd.type === 'shutdown') process.exit(0);
  if (cmd.type === 'write') {
    const count = fs.existsSync(counterPath) ? Number(fs.readFileSync(counterPath, 'utf8')) + 1 : 1;
    fs.writeFileSync(counterPath, String(count));
    if (count === 1) process.exit(1);
    process.stdout.write(JSON.stringify({
      type: 'result',
      requestId: cmd.requestId,
      data: { ok: true, outcome: 'synced', errorCode: null, message: 'recovered', unchanged: false, updatedCells: ['L1'], skippedCells: [], mismatches: [] }
    }) + '\n');
  }
});
""");

        await using (var runner1 = CreateTestRunner(preSubmitScript, authStatePath))
        {
            var res1 = await runner1.WriteAsync(CreateSampleWriteRequest());
            Assert.True(res1.Ok);
            Assert.Equal("recovered", res1.Message);
            Assert.Equal("2", File.ReadAllText(counterPath));
        }

        // 2. Post-submit crash (after stage: submitting) -> NEVER replay, return uncertain
        var postSubmitCounterPath = Path.Combine(_tempDir, "post-calls.txt");
        var postSubmitScript = WriteFakeWorkerScript($$"""
const fs = require('fs');
const readline = require('readline');
const counterPath = {{System.Text.Json.JsonSerializer.Serialize(postSubmitCounterPath)}};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  if (cmd.type === 'shutdown') process.exit(0);
  if (cmd.type === 'write') {
    const count = fs.existsSync(counterPath) ? Number(fs.readFileSync(counterPath, 'utf8')) + 1 : 1;
    fs.writeFileSync(counterPath, String(count));
    process.stdout.write(JSON.stringify({ type: 'stage', requestId: cmd.requestId, stage: 'submitting' }) + '\n');
    setTimeout(() => process.exit(1), 30);
  }
});
""");

        await using (var runner2 = CreateTestRunner(postSubmitScript, authStatePath))
        {
            var res2 = await runner2.WriteAsync(CreateSampleWriteRequest());
            Assert.False(res2.Ok);
            Assert.Equal("uncertain", res2.Outcome);
            Assert.Equal("WorkerCrashedAfterSubmit", res2.ErrorCode);
            Assert.Equal("1", File.ReadAllText(postSubmitCounterPath));
        }
    }

    [Fact]
    public async Task HotWorker_dispose_kills_unresponsive_worker_after_shutdown_timeout()
    {
        var authStatePath = Path.Combine(_tempDir, "finereport-state.json");
        File.WriteAllText(authStatePath, "{}");

        var stubbornScript = WriteFakeWorkerScript("""
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  if (cmd.type === 'write') {
    process.stdout.write(JSON.stringify({
      type: 'result',
      requestId: cmd.requestId,
      data: { ok: true, outcome: 'synced', errorCode: null, message: String(process.pid), unchanged: false, updatedCells: ['L1'], skippedCells: [], mismatches: [] }
    }) + '\n');
  }
  // Intentionally ignore shutdown
});
setInterval(() => {}, 10000);
""");

        var runner = CreateTestRunner(stubbornScript, authStatePath, shutdownTimeout: TimeSpan.FromMilliseconds(200));
        var res = await runner.WriteAsync(CreateSampleWriteRequest());
        var pid = int.Parse(res.Message);

        await runner.DisposeAsync();
        await Task.Delay(150);

        var stillAlive = true;
        try
        {
            using var proc = System.Diagnostics.Process.GetProcessById(pid);
            stillAlive = !proc.HasExited;
        }
        catch (ArgumentException)
        {
            stillAlive = false;
        }

        Assert.False(stillAlive);
    }
}
