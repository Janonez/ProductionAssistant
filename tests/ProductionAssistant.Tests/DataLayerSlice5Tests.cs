using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Web;
using ProductionAssistant;
using ProductionAssistant.Data;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class DataLayerSlice5Tests : IDisposable
{
    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web)
    {
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private readonly string _tempRoot = Path.Combine(Path.GetTempPath(), "DataLayerSlice5Tests", Guid.NewGuid().ToString("N"));
    private readonly IDisposable _taskSchedulerScope = SystemTaskScheduler.UseScoped(new InMemoryTaskSchedulerBackend());

    public DataLayerSlice5Tests()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _tempRoot);
        Directory.CreateDirectory(RuntimeEnvironment.DataDirectory);
    }

    public void Dispose()
    {
        _taskSchedulerScope.Dispose();
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _originalDataDir);
        if (Directory.Exists(_tempRoot)) Directory.Delete(_tempRoot, true);
    }

    [Fact]
    public async Task Group_submission_discovers_dynamic_catalog_excludes_non_numeric_and_autonumber_and_respects_visibility()
    {
        var server = CreateDefaultReplicaServer();
        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "secret-slice5-token" });

        var registry = CreateRegistry(server);
        var dispatcher = new OperationDispatcher(new StubBridgeHost());

        // 确认未生成任何旧版 teable-query-settings.json，纯靠 IDynamic Catalog 发现
        Assert.False(File.Exists(TeableQuerySettingsStore.FilePath));

        var initial = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { }),
            save: false,
            CancellationToken.None,
            registry));

        Assert.Equal("ready", initial.GetProperty("catalogStatus").GetString());
        Assert.Equal("Teable", initial.GetProperty("connectionName").GetString());
        var options = initial.GetProperty("dataOptions").EnumerateArray().ToArray();
        var values = options.Select(o => o.GetProperty("value").GetString() ?? string.Empty).ToArray();

        Assert.Contains("tblMat/fldPlate", values);
        Assert.Contains("tblMat/fldSection", values);
        Assert.Contains("tblMat/fldFormula", values);
        Assert.Contains("tblWeld/fldWeld", values);
        Assert.DoesNotContain("tblMat/fldDate", values);
        Assert.DoesNotContain("tblMat/fldAuto", values);
        Assert.DoesNotContain("tblMat/fldRemark", values);

        var plateOption = options.Single(o => o.GetProperty("value").GetString() == "tblMat/fldPlate");
        Assert.Equal("原材料入库记录", plateOption.GetProperty("tableName").GetString());
        Assert.Equal("板材", plateOption.GetProperty("fieldName").GetString());
        Assert.Equal("fldDate", plateOption.GetProperty("dateFieldId").GetString());
        Assert.Equal("日期", plateOption.GetProperty("dateFieldName").GetString());
        Assert.Equal("SUM", plateOption.GetProperty("aggregation").GetString());

        var catalogTables = initial.GetProperty("catalogTables").EnumerateArray().ToArray();
        Assert.Equal(2, catalogTables.Length);
        var matCatalogTable = catalogTables.Single(t => t.GetProperty("tableId").GetString() == "tblMat");
        Assert.Equal("原材料入库记录", matCatalogTable.GetProperty("tableName").GetString());
        Assert.Equal(3, matCatalogTable.GetProperty("fields").GetArrayLength());
        Assert.Single(matCatalogTable.GetProperty("dateFields").EnumerateArray());

        // 通过 DataTableVisibilityStore 仅放行 tblMat，集团填报选项随之收缩
        dispatcher.SaveVisibleTables(JsonSerializer.SerializeToElement(new
        {
            connectionId = "teable-default",
            mode = "selected",
            tables = new[]
            {
                new { tableId = "tblMat", tableName = "原材料入库记录", namespaceId = "bseProd", namespaceName = "生产管理" }
            }
        }));

        var filtered = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { }),
            save: false,
            CancellationToken.None,
            registry));
        var filteredValues = filtered.GetProperty("dataOptions").EnumerateArray()
            .Select(o => o.GetProperty("value").GetString() ?? string.Empty)
            .ToArray();

        Assert.All(filteredValues, v => Assert.StartsWith("tblMat/", v, StringComparison.Ordinal));
        Assert.DoesNotContain("tblWeld/fldWeld", filteredValues);
    }

    [Fact]
    public async Task Group_submission_replica_stress_add_column_rename_delete_type_change_and_rebind()
    {
        var server = CreateDefaultReplicaServer();
        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "secret-slice5-token" });
        var provider = new TeableDataProvider(p => new TeableClient(p.Endpoint, p.Secret, new Handler(server.Send)));
        var registry = new DataProviderRegistry([provider]);
        var dispatcher = new OperationDispatcher(new StubBridgeHost());

        var docId = "doc-slice5";
        var docFile = Path.Combine(RuntimeEnvironment.DataDirectory, "tencent-sheet-jobs.json");
        var jobConfig = new JsonObject
        {
            ["id"] = docId,
            ["name"] = "测试文档",
            ["configRevision"] = 2,
            ["config"] = new JsonObject { ["documentUrl"] = "https://docs.qq.com/sheet/slice5" }
        };
        File.WriteAllText(docFile, new JsonArray(jobConfig).ToJsonString());

        var initialConfig = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { documentId = docId }),
            save: false,
            CancellationToken.None,
            registry));
        var options = initialConfig.GetProperty("dataOptions").EnumerateArray().ToArray();
        var plateOpt = options.Single(o => o.GetProperty("value").GetString() == "tblMat/fldPlate");
        var weldOpt = options.Single(o => o.GetProperty("value").GetString() == "tblWeld/fldWeld");

        var saved = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new
            {
                revision = 0,
                documentId = docId,
                documentRevision = 2,
                businesses = new object[]
                {
                    new
                    {
                        id = "b1",
                        name = "板材入库量",
                        dataSource = new
                        {
                            value = plateOpt.GetProperty("value").GetString(),
                            label = plateOpt.GetProperty("label").GetString(),
                            sourceId = plateOpt.GetProperty("sourceId").GetString(),
                            fieldId = plateOpt.GetProperty("fieldId").GetString(),
                            aggregation = "AVG"
                        },
                        position = IdentityPosition("板材入库量")
                    },
                    new { id = "b2", name = "焊接量", dataSource = weldOpt, position = IdentityPosition("焊接量") }
                }
            }),
            save: true,
            CancellationToken.None,
            registry));
        var revAfterAdd = saved.GetProperty("configuration").GetProperty("revision").GetInt64();
        Assert.Equal(1, revAfterAdd);
        Assert.True(saved.GetProperty("configuration").GetProperty("hasBusiness").GetBoolean());
        var b1AfterAdd = saved.GetProperty("configuration").GetProperty("businesses").EnumerateArray()
            .Single(b => b.GetProperty("id").GetString() == "b1");
        Assert.Equal("AVG", b1AfterAdd.GetProperty("dataSource").GetProperty("aggregation").GetString());

        // 1. 副本表新增无关列：连接保存与全部绑定正常
        server.Tables["tblMat"].Add(FieldJson("fldExtra", "新增备注列", "singleLineText"));
        await dispatcher.SaveSettingsConnectionAsync(
            JsonSerializer.SerializeToElement(new { serverUrl = "https://teable.test", token = "" }),
            refresh: true,
            CancellationToken.None,
            provider);

        var afterAddCol = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { documentId = docId }),
            save: false,
            CancellationToken.None,
            registry));
        Assert.All(afterAddCol.GetProperty("businesses").EnumerateArray(),
            b => Assert.Equal("valid", b.GetProperty("dataSourceStatus").GetString()));

        // 2. 副本表改名表名和绑定字段名：校验通过并静默刷新持久化显示名，Revision 不递增
        server.BaseTables["bseProd"][0]!["name"] = "原材料入库_副本改名";
        server.Tables["tblMat"][1]!["name"] = "热轧板材";

        var afterRename = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { documentId = docId }),
            save: false,
            CancellationToken.None,
            registry));
        Assert.Equal(revAfterAdd, afterRename.GetProperty("revision").GetInt64());
        var b1AfterRename = afterRename.GetProperty("businesses").EnumerateArray()
            .Single(b => b.GetProperty("id").GetString() == "b1");
        Assert.Equal("valid", b1AfterRename.GetProperty("dataSourceStatus").GetString());
        Assert.Equal("AVG", b1AfterRename.GetProperty("dataSource").GetProperty("aggregation").GetString());
        Assert.Equal("原材料入库_副本改名", b1AfterRename.GetProperty("dataSource").GetProperty("tableName").GetString());
        Assert.Equal("热轧板材", b1AfterRename.GetProperty("dataSource").GetProperty("fieldName").GetString());
        Assert.Equal("原材料入库_副本改名 · 热轧板材", b1AfterRename.GetProperty("dataSource").GetProperty("label").GetString());

        var diskJson = JsonNode.Parse(File.ReadAllText(Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName)))!;
        Assert.Equal(revAfterAdd, diskJson["revision"]!.GetValue<long>());
        Assert.Equal("热轧板材", diskJson["businesses"]![0]!["dataSource"]!["fieldName"]!.GetValue<string>());

        // 3. 副本表删除绑定字段 fldPlate：L1 连接仍可保存，仅 b1 降级为 needs_rebind，b2 保持 valid
        server.Tables["tblMat"].RemoveAt(1);
        await dispatcher.SaveSettingsConnectionAsync(
            JsonSerializer.SerializeToElement(new { serverUrl = "https://teable.test", token = "" }),
            refresh: false,
            CancellationToken.None,
            provider);

        var afterDelete = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { documentId = docId }),
            save: false,
            CancellationToken.None,
            registry));
        var businessesAfterDelete = afterDelete.GetProperty("businesses").EnumerateArray().ToArray();
        var b1Broken = businessesAfterDelete.Single(b => b.GetProperty("id").GetString() == "b1");
        var b2Healthy = businessesAfterDelete.Single(b => b.GetProperty("id").GetString() == "b2");
        Assert.Equal("needs_rebind", b1Broken.GetProperty("dataSourceStatus").GetString());
        Assert.Contains("热轧板材", b1Broken.GetProperty("dataSourceMessage").GetString());
        Assert.Contains("已删除", b1Broken.GetProperty("dataSourceMessage").GetString());
        Assert.Equal("valid", b2Healthy.GetProperty("dataSourceStatus").GetString());
        Assert.True(afterDelete.GetProperty("hasBusiness").GetBoolean());

        // 4. 用户在编辑弹窗重绑 b1 为 型材 (fldSection) 后立即恢复 valid
        var sectionOpt = afterDelete.GetProperty("dataOptions").EnumerateArray()
            .Single(o => o.GetProperty("value").GetString() == "tblMat/fldSection");
        var rebound = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new
            {
                revision = revAfterAdd,
                documentId = docId,
                documentRevision = 2,
                business = new
                {
                    id = "b1",
                    name = "型材入库量",
                    dataSource = sectionOpt,
                    position = IdentityPosition("型材入库量")
                }
            }),
            save: true,
            CancellationToken.None,
            registry));
        var b1Rebound = rebound.GetProperty("configuration").GetProperty("businesses").EnumerateArray()
            .Single(b => b.GetProperty("id").GetString() == "b1");
        Assert.Equal("valid", b1Rebound.GetProperty("dataSourceStatus").GetString());

        // 5. 副本表字段类型改为不兼容的文本：仅 b1 降级为 needs_rebind（类型已变更）
        var sectionField = server.Tables["tblMat"].OfType<JsonObject>()
            .Single(f => f["id"]?.GetValue<string>() == "fldSection");
        sectionField["type"] = "singleLineText";

        var afterTypeChange = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { documentId = docId }),
            save: false,
            CancellationToken.None,
            registry));
        var b1TypeBroken = afterTypeChange.GetProperty("businesses").EnumerateArray()
            .Single(b => b.GetProperty("id").GetString() == "b1");
        var b2AfterTypeChange = afterTypeChange.GetProperty("businesses").EnumerateArray()
            .Single(b => b.GetProperty("id").GetString() == "b2");
        Assert.Equal("needs_rebind", b1TypeBroken.GetProperty("dataSourceStatus").GetString());
        Assert.Contains("类型已变更", b1TypeBroken.GetProperty("dataSourceMessage").GetString());
        Assert.Equal("valid", b2AfterTypeChange.GetProperty("dataSourceStatus").GetString());

        // 6. 可见范围移除 tblWeld：b2 提示未在可见范围内
        dispatcher.SaveVisibleTables(JsonSerializer.SerializeToElement(new
        {
            connectionId = "teable-default",
            mode = "selected",
            tables = new[]
            {
                new { tableId = "tblMat", tableName = "原材料入库_副本改名", namespaceId = "bseProd", namespaceName = "生产管理" }
            }
        }));
        var afterHide = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { documentId = docId }),
            save: false,
            CancellationToken.None,
            registry));
        var b2Hidden = afterHide.GetProperty("businesses").EnumerateArray()
            .Single(b => b.GetProperty("id").GetString() == "b2");
        Assert.Equal("needs_rebind", b2Hidden.GetProperty("dataSourceStatus").GetString());
        Assert.Contains("未在可见范围内", b2Hidden.GetProperty("dataSourceMessage").GetString());
    }

    [Fact]
    public async Task Group_submission_lazy_migrates_legacy_notion_ids_without_bumping_revision()
    {
        var server = CreateDefaultReplicaServer();
        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "secret-slice5-token" });

        // 构造历史映射（仅旧 Notion ID）与历史 group-submission-configuration.json
        TeableQuerySettingsStore.Save(new TeableQuerySettings(
            Enabled: true,
            Sources:
            [
                new TeableQuerySource(
                    Id: "legacy-mat-notion-id",
                    Name: "原材料入库记录",
                    Path: "生产管理 / 原材料入库记录",
                    TableId: "tblMat",
                    Fields:
                    [
                        new TeableQueryField("legacy-plate-field-id", "板材", "number", "fldPlate", "number")
                    ])
            ]));

        var configPath = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName);
        var legacyConfigJson = JsonSerializer.Serialize(new
        {
            revision = 3,
            rules = GroupSubmissionRules.Defaults(),
            businesses = new[]
            {
                new
                {
                    id = "legacy-b1",
                    name = "板材入库量",
                    documentId = "doc-legacy",
                    documentRevision = 0,
                    dataSource = new
                    {
                        value = "legacy-mat-notion-id/legacy-plate-field-id",
                        label = "原材料入库记录 · 板材",
                        sourceId = "legacy-mat-notion-id",
                        fieldId = "legacy-plate-field-id"
                    },
                    position = new { status = "unconfigured" }
                }
            }
        }, WebJson);
        File.WriteAllText(configPath, legacyConfigJson);

        var dispatcher = new OperationDispatcher(new StubBridgeHost());
        var view = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { documentId = "doc-legacy" }),
            save: false,
            CancellationToken.None,
            CreateRegistry(server)));

        Assert.Equal(3, view.GetProperty("revision").GetInt64());
        var b1 = Assert.Single(view.GetProperty("businesses").EnumerateArray());
        Assert.Equal("valid", b1.GetProperty("dataSourceStatus").GetString());
        Assert.Equal("tblMat", b1.GetProperty("dataSource").GetProperty("sourceId").GetString());
        Assert.Equal("fldPlate", b1.GetProperty("dataSource").GetProperty("fieldId").GetString());

        var persisted = JsonNode.Parse(File.ReadAllText(configPath))!;
        Assert.Equal(3, persisted["revision"]!.GetValue<long>());
        Assert.Equal("tblMat", persisted["businesses"]![0]!["dataSource"]!["sourceId"]!.GetValue<string>());
        Assert.Equal("fldPlate", persisted["businesses"]![0]!["dataSource"]!["fieldId"]!.GetValue<string>());
    }

    [Fact]
    public async Task Query_table_scalar_aggregation_mode_handles_samples_fallback_empty_rebind_and_secret_redaction()
    {
        var server = CreateDefaultReplicaServer();
        server.Records["tblMat"] =
        [
            RecordJson("rec1", ("fldDate", "2026-12-02T16:00:00.000Z"), ("fldPlate", 12.5)),
            RecordJson("rec2", ("fldDate", "2026-12-03T02:00:00.000Z"), ("fldPlate", 20.0)),
            RecordJson("rec3", ("fldDate", "2026-12-03T16:00:00.000Z"), ("fldPlate", 99.0))
        ];

        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "teable_secret_xyz" });
        var dispatcher = new OperationDispatcher(new StubBridgeHost());

        // 1. 服务端聚合 + 前 20 条样本明细
        var serverAgg = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new
            {
                tableId = "tblMat",
                valueFieldId = "fldPlate",
                dateFieldId = "fldDate",
                startDate = "2026-12-03",
                endDate = "2026-12-03",
                aggregation = "SUM",
                includeSampleRecords = true,
                sampleLimit = 20
            }),
            CancellationToken.None,
            CreateRegistry(server));
        Assert.True(serverAgg.Succeeded, serverAgg.Message);
        Assert.Equal("ok", serverAgg.Status);
        Assert.Equal("server_aggregation", serverAgg.Metadata.ExecutionPath);
        Assert.Equal(32.5, serverAgg.Value);
        Assert.Equal(2, serverAgg.RowCount);
        Assert.Equal(2, serverAgg.SampleRecords!.Count);

        // 2. 服务端不支持聚合时自动降级 provider_fallback
        server.ForceAggregationNotImplemented = true;
        var fallbackAgg = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new
            {
                tableId = "tblMat",
                valueFieldId = "fldPlate",
                dateFieldId = "fldDate",
                startDate = "2026-12-03",
                endDate = "2026-12-03",
                aggregation = "SUM",
                includeSampleRecords = true
            }),
            CancellationToken.None,
            CreateRegistry(server));
        Assert.True(fallbackAgg.Succeeded);
        Assert.Equal("provider_fallback", fallbackAgg.Metadata.ExecutionPath);
        Assert.Equal(32.5, fallbackAgg.Value);
        Assert.Equal(2, fallbackAgg.RowCount);
        Assert.Equal(2, fallbackAgg.SampleRecords!.Count);
        server.ForceAggregationNotImplemented = false;

        // 3. 空记录语义：status = empty, value = null
        var emptyAgg = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new
            {
                tableId = "tblMat",
                valueFieldId = "fldPlate",
                dateFieldId = "fldDate",
                startDate = "2099-01-01",
                endDate = "2099-01-01",
                aggregation = "SUM"
            }),
            CancellationToken.None,
            CreateRegistry(server));
        Assert.True(emptyAgg.Succeeded);
        Assert.Equal("empty", emptyAgg.Status);
        Assert.Equal(0, emptyAgg.RowCount);
        Assert.Null(emptyAgg.Value);

        // 4. L3 执行期字段被删返回 status = needs_rebind
        server.Tables["tblMat"].RemoveAt(1); // 删除 fldPlate
        server.ForceErrorOnMissingField = true;
        var rebindAgg = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new
            {
                tableId = "tblMat",
                valueFieldId = "fldPlate",
                dateFieldId = "fldDate",
                startDate = "2026-12-03",
                endDate = "2026-12-03",
                aggregation = "SUM"
            }),
            CancellationToken.None,
            CreateRegistry(server));
        Assert.False(rebindAgg.Succeeded);
        Assert.Equal("needs_rebind", rebindAgg.Status);
        Assert.Contains("已删除", rebindAgg.Message);

        // 5. 目录鉴权失败时：错误脱敏、不泄漏 Token，且仍允许保存执行规则
        server.ForceAuthFailure = true;
        var degradedConfig = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new { }),
            save: false,
            CancellationToken.None,
            CreateRegistry(server)));
        Assert.Equal("error", degradedConfig.GetProperty("catalogStatus").GetString());
        Assert.DoesNotContain("teable_secret_xyz", degradedConfig.GetProperty("catalogError").GetString()!);

        var saveRulesResult = ToJsonElement(await dispatcher.GroupSubmissionConfigurationAsync(
            JsonSerializer.SerializeToElement(new
            {
                revision = 0,
                rules = GroupSubmissionRules.Defaults() with { Time = "10:30" }
            }),
            save: true,
            CancellationToken.None,
            CreateRegistry(server)));
        Assert.Equal("10:30", saveRulesResult.GetProperty("configuration").GetProperty("rules").GetProperty("time").GetString());
    }

    [Fact]
    public void Batch_delete_business_ids_removes_selected_items_atomically_and_validates_ids()
    {
        var storePath = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName);
        var store = new GroupSubmissionConfigurationStore(storePath, _ => { });
        var doc = new GroupSubmissionDocument("doc-batch-del", 1);
        var sources = new[]
        {
            new GroupSubmissionSource("tblMat/fldPlate", "原材料入库记录 · 板材", "tblMat", "fldPlate", TableName: "原材料入库记录", FieldName: "板材", Aggregation: "SUM"),
            new GroupSubmissionSource("tblMat/fldSection", "原材料入库记录 · 型材", "tblMat", "fldSection", TableName: "原材料入库记录", FieldName: "型材", Aggregation: "SUM"),
            new GroupSubmissionSource("tblWeld/fldWeld", "焊接产量记录 · 焊接（吨）", "tblWeld", "fldWeld", TableName: "焊接产量记录", FieldName: "焊接（吨）", Aggregation: "SUM")
        };

        var added = store.Save(
            ToJsonElement(new
            {
                revision = 0,
                documentId = doc.Id,
                documentRevision = doc.Revision,
                businesses = new[]
                {
                    new { id = "b1", name = "板材", dataSource = sources[0], position = new { status = "unconfigured" } },
                    new { id = "b2", name = "型材", dataSource = sources[1], position = new { status = "unconfigured" } },
                    new { id = "b3", name = "焊接", dataSource = sources[2], position = new { status = "unconfigured" } }
                }
            }),
            doc,
            sources);
        Assert.NotNull(added.Configuration);
        Assert.Equal(1, added.Configuration!.Revision);
        Assert.Equal(3, added.Configuration.Businesses.Length);

        // 1. 不存在的 ID / 重复 ID / 空数组均被拒绝，且不会部分删除
        var missingResult = store.Save(
            ToJsonElement(new { revision = 1, deleteBusinessIds = new[] { "b1", "missing-id" } }),
            doc,
            sources);
        Assert.Null(missingResult.Configuration);
        Assert.Contains("找不到要删除的业务", missingResult.FieldErrors!["deleteBusinessIds"]);
        Assert.Equal(3, store.Read(doc, sources).Businesses.Length);

        var duplicateResult = store.Save(
            ToJsonElement(new { revision = 1, deleteBusinessIds = new[] { "b1", "b1" } }),
            doc,
            sources);
        Assert.Null(duplicateResult.Configuration);
        Assert.Contains("找不到要删除的业务", duplicateResult.FieldErrors!["deleteBusinessIds"]);

        var emptyResult = store.Save(
            ToJsonElement(new { revision = 1, deleteBusinessIds = Array.Empty<string>() }),
            doc,
            sources);
        Assert.Null(emptyResult.Configuration);
        Assert.True(emptyResult.FieldErrors!.ContainsKey("deleteBusinessIds"));

        // 2. 陈旧版本触发乐观并发冲突
        var conflictResult = store.Save(
            ToJsonElement(new { revision = 0, deleteBusinessIds = new[] { "b1", "b2" } }),
            doc,
            sources);
        Assert.True(conflictResult.Conflict);

        // 3. 原子删除选中两项，版本号单次递增
        var deleted = store.Save(
            ToJsonElement(new { revision = 1, deleteBusinessIds = new[] { "b1", "b3" } }),
            doc,
            sources);
        Assert.NotNull(deleted.Configuration);
        Assert.Equal(2, deleted.Configuration!.Revision);
        var remaining = Assert.Single(deleted.Configuration.Businesses);
        Assert.Equal("b2", remaining.Id);
    }

    private static DataProviderRegistry CreateRegistry(FakeTeableServer server) =>
        new([new TeableDataProvider(p => new TeableClient(p.Endpoint, p.Secret, new Handler(server.Send)))]);

    private static FakeTeableServer CreateDefaultReplicaServer()
    {
        var server = new FakeTeableServer();
        server.Bases = [new JsonObject { ["id"] = "bseProd", ["name"] = "生产管理" }];
        server.BaseTables["bseProd"] =
        [
            new JsonObject { ["id"] = "tblMat", ["name"] = "原材料入库记录" },
            new JsonObject { ["id"] = "tblWeld", ["name"] = "焊接产量记录" }
        ];
        server.Tables["tblMat"] =
        [
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldPlate", "板材", "number"),
            FieldJson("fldSection", "型材", "number"),
            FieldJson("fldFormula", "公式合计", "formula", cellValueType: "number"),
            FieldJson("fldAuto", "序号", "autoNumber"),
            FieldJson("fldRemark", "备注", "singleLineText")
        ];
        server.Tables["tblWeld"] =
        [
            FieldJson("fldWeldDate", "日期", "date"),
            FieldJson("fldWeld", "焊接（吨）", "number")
        ];
        return server;
    }

    private static object IdentityPosition(string businessName) => new
    {
        status = "configured",
        mode = "identity",
        identity = new
        {
            version = 1,
            sheet = new { template = "日报（{yy}年{M}月）", sample = "日报（26年12月）" },
            axis = "columns",
            date = new { format = "{yyyy}年{M}月{d}日", span = 1, offset = 0 },
            crossLabels = Array.Empty<string>(),
            pathLabels = new[] { businessName, "吨" },
            evidence = new { date = "2026-12-03", address = "F9", sheet = "日报（26年12月）" }
        }
    };

    private static JsonElement ToJsonElement(object value) =>
        JsonSerializer.SerializeToElement(value, WebJson);

    private static JsonObject FieldJson(string id, string name, string type, string? cellValueType = null)
    {
        var obj = new JsonObject
        {
            ["id"] = id,
            ["name"] = name,
            ["type"] = type
        };
        if (cellValueType is not null)
            obj["cellValueType"] = cellValueType;
        return obj;
    }

    private static JsonObject RecordJson(string id, params (string FieldId, object? Value)[] values)
    {
        var fields = new JsonObject();
        foreach (var (fieldId, value) in values)
            fields[fieldId] = JsonSerializer.SerializeToNode(value);
        return new JsonObject { ["id"] = id, ["fields"] = fields };
    }

    private sealed class StubBridgeHost : IBridgeHost
    {
        public string? AppVersion => "test";
        public nint GetWindowHandle() => 0;
        public void Mark(string stage) { }
        public void Post(string json) { }
    }

    private sealed class FakeTeableServer
    {
        public bool ForceAuthFailure;
        public bool ForceAggregationNotImplemented;
        public bool ForceErrorOnMissingField;
        public JsonArray Bases { get; set; } = [];
        public Dictionary<string, JsonArray> BaseTables { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonArray> Tables { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonArray> Views { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, List<JsonObject>> Records { get; } = new(StringComparer.Ordinal);

        public HttpResponseMessage Send(HttpRequestMessage request)
        {
            var uri = request.RequestUri!;
            if (ForceAuthFailure)
                return new(HttpStatusCode.Unauthorized)
                {
                    Content = new StringContent("{\"message\":\"Bearer teable_secret_xyz unauthorized\"}")
                };

            var path = uri.AbsolutePath;
            if (path == "/api/base/access/all")
                return JsonOk(Bases);

            var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length == 4 && parts[1] == "base" && parts[3] == "table")
                return JsonOk(BaseTables.TryGetValue(parts[2], out var tbls) ? tbls : []);

            if (parts.Length >= 4 && parts[1] == "table")
            {
                var tableId = parts[2];
                if (parts[3] == "field")
                    return JsonOk(Tables.TryGetValue(tableId, out var fields) ? fields : []);
                if (parts[3] == "view")
                    return JsonOk(Views.TryGetValue(tableId, out var views) ? views : []);

                var qs = HttpUtility.ParseQueryString(uri.Query);
                if (ForceErrorOnMissingField && parts[3] is "aggregation" or "record")
                {
                    var fieldSet = Tables.TryGetValue(tableId, out var f)
                        ? f.Select(x => x?["id"]?.GetValue<string>()).OfType<string>().ToHashSet(StringComparer.Ordinal)
                        : [];
                    var aggField = qs.AllKeys.Where(k => k is not null && k.StartsWith("field[", StringComparison.Ordinal))
                        .Select(k => qs[k])
                        .FirstOrDefault();
                    if (!string.IsNullOrWhiteSpace(aggField) && !fieldSet.Contains(aggField))
                        return new(HttpStatusCode.BadRequest) { Content = new StringContent("{\"message\":\"unknown field\"}") };
                }

                var filtered = FilterRecords(tableId, qs["filter"]);
                if (parts[3] == "aggregation")
                {
                    if (ForceAggregationNotImplemented)
                        return new(HttpStatusCode.NotImplemented) { Content = new StringContent("{}") };

                    if (parts.Length == 5 && parts[4] == "row-count")
                        return JsonOk(new JsonObject { ["rowCount"] = filtered.Count });

                    if (parts.Length == 4)
                    {
                        var aggKey = qs.AllKeys.FirstOrDefault(k => k is not null && k.StartsWith("field[", StringComparison.Ordinal));
                        var statFunc = aggKey is not null ? aggKey.Split('[', ']')[1] : "sum";
                        var fieldId = aggKey is not null ? qs[aggKey]! : string.Empty;
                        var aggValue = ComputeServerAgg(filtered, fieldId, statFunc);
                        return JsonOk(new JsonObject
                        {
                            ["aggregations"] = new JsonArray
                            {
                                new JsonObject
                                {
                                    ["fieldId"] = fieldId,
                                    ["total"] = new JsonObject
                                    {
                                        ["value"] = aggValue is null ? null : JsonValue.Create(aggValue.Value),
                                        ["aggFunc"] = statFunc
                                    }
                                }
                            }
                        });
                    }
                }

                if (parts[3] == "record" && request.Method == HttpMethod.Get)
                {
                    var take = int.TryParse(qs["take"], out var t) ? t : 100;
                    var skip = int.TryParse(qs["skip"], out var s) ? s : 0;
                    var page = filtered.Skip(skip).Take(take).Select(r => r.DeepClone()).ToArray();
                    return JsonOk(new JsonObject { ["records"] = new JsonArray(page) });
                }
            }

            return new(HttpStatusCode.NotFound) { Content = new StringContent("{}") };
        }

        private List<JsonObject> FilterRecords(string tableId, string? filterJson)
        {
            if (!Records.TryGetValue(tableId, out var list))
                return [];
            if (string.IsNullOrWhiteSpace(filterJson))
                return list;

            var filter = JsonNode.Parse(filterJson)!;
            var filterSet = filter["filterSet"]!.AsArray();
            var timeZone = TeableDataProvider.ResolveTimeZone("Asia/Shanghai");

            return list.Where(rec =>
            {
                var fields = rec["fields"]!.AsObject();
                foreach (var item in filterSet)
                {
                    var fieldId = item!["fieldId"]!.GetValue<string>();
                    var op = item["operator"]!.GetValue<string>();
                    var exactDateStr = item["value"]!["exactDate"]!.GetValue<string>();
                    var targetDto = DateTimeOffset.Parse(exactDateStr, CultureInfo.InvariantCulture);
                    var targetDate = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(targetDto, timeZone).DateTime);

                    var cellRaw = fields[fieldId]?.GetValue<string>();
                    if (string.IsNullOrWhiteSpace(cellRaw)) return false;
                    var cellDto = DateTimeOffset.Parse(cellRaw, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal);
                    var cellDate = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(cellDto, timeZone).DateTime);

                    var matched = op switch
                    {
                        "is" => cellDate == targetDate,
                        "isOnOrAfter" => cellDate >= targetDate,
                        "isOnOrBefore" => cellDate <= targetDate,
                        _ => false
                    };
                    if (!matched) return false;
                }
                return true;
            }).ToList();
        }

        private static double? ComputeServerAgg(List<JsonObject> rows, string fieldId, string statFunc)
        {
            if (rows.Count == 0) return null;
            var nums = rows.Select(r => r["fields"]?[fieldId])
                .Where(n => n is JsonValue jv && jv.TryGetValue<double>(out _))
                .Select(n => n!.GetValue<double>())
                .ToArray();
            if (nums.Length == 0) return null;

            return statFunc switch
            {
                "sum" => nums.Sum(),
                "average" => nums.Average(),
                "min" => nums.Min(),
                "max" => nums.Max(),
                _ => null
            };
        }

        private static HttpResponseMessage JsonOk(JsonNode node) =>
            new(HttpStatusCode.OK) { Content = new StringContent(node.ToJsonString()) };
    }

    private sealed class Handler(Func<HttpRequestMessage, HttpResponseMessage> send) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(send(request));
    }
}
