using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class ProductionMessageSchemaAndBindingsTests : IDisposable
{
    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private readonly string _folder = Path.Combine(Path.GetTempPath(), "PmSchemaAndBindingsTests", Guid.NewGuid().ToString("N"));

    public ProductionMessageSchemaAndBindingsTests()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _folder);
        Directory.CreateDirectory(RuntimeEnvironment.DataDirectory);
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _originalDataDir);
        if (Directory.Exists(_folder)) Directory.Delete(_folder, true);
    }

    [Fact]
    public async Task GetBindings_and_SaveBindings_use_live_catalog_and_roundtrip_project_master()
    {
        TeableSettingsStore.Save(new TeableSettings
        {
            ServerUrl = "https://teable.test",
            Token = "pm1-test-token"
        });

        var catalog = new DataCatalog(
            "teable-default",
            "teable",
            DateTimeOffset.UtcNow,
            [
                new DataNamespaceSchema(
                    "bseP4L13CHZZyCtTMZS",
                    "生产管理",
                    [
                        new DataTableSchema(
                            "tblXDCvRKaT11I8KOxq",
                            "下料产量记录",
                            "bseP4L13CHZZyCtTMZS",
                            [
                                new DataFieldSchema("fldTitle", "业务", "text", "singleLineText", false, false, IsPrimary: true),
                                new DataFieldSchema("fldDate", "日期", "date", "date", false, true),
                                new DataFieldSchema("fldWeight", "下料（吨）", "number", "number", true, false),
                                new DataFieldSchema("fldCount", "数量（张）", "number", "number", true, false)
                            ],
                            []),
                        new DataTableSchema(
                            "tblewKYmzUB8ystJ4uc",
                            "项目",
                            "bseP4L13CHZZyCtTMZS",
                            [
                                new DataFieldSchema("fldProj", "项目", "formula", "formula", false, false, IsPrimary: true),
                                new DataFieldSchema("fldWorkOrder", "工作令", "text", "singleLineText", false, false),
                                new DataFieldSchema("fldCustomer", "用户", "text", "singleLineText", false, false)
                            ],
                            [])
                    ])
            ]);

        var dispatcher = new OperationDispatcher(new NoopBridgeHost());
        var registry = new DataProviderRegistry([new StubTeableProvider(catalog)]);

        var initialJson = JsonSerializer.SerializeToElement(
            await dispatcher.GetProductionBindingsAsync(CancellationToken.None, registry));
        Assert.Equal("live", initialJson.GetProperty("catalogStatus").GetString());
        Assert.Equal(2, initialJson.GetProperty("tables").GetArrayLength());
        Assert.Contains(
            initialJson.GetProperty("tables").EnumerateArray(),
            t => t.GetProperty("tableId").GetString() == "tblewKYmzUB8ystJ4uc" &&
                 t.GetProperty("name").GetString() == "项目");

        var savePayload = JsonSerializer.SerializeToElement(new
        {
            cutting = "tblXDCvRKaT11I8KOxq",
            projectMasterTableId = "tblewKYmzUB8ystJ4uc",
            projectMasterTableName = "项目",
            projectFieldMappings = new Dictionary<string, string>
            {
                ["projectName"] = "项目",
                ["workOrder"] = "工作令",
                ["customer"] = "用户"
            }
        });

        var savedJson = JsonSerializer.SerializeToElement(
            await dispatcher.SaveProductionBindingsAsync(savePayload, CancellationToken.None, registry));
        Assert.True(savedJson.GetProperty("saved").GetBoolean());

        var afterJson = JsonSerializer.SerializeToElement(
            await dispatcher.GetProductionBindingsAsync(CancellationToken.None, registry));
        Assert.True(afterJson.GetProperty("cutting").GetProperty("bound").GetBoolean());
        Assert.True(afterJson.GetProperty("projectMaster").GetProperty("bound").GetBoolean());
        Assert.Equal("tblewKYmzUB8ystJ4uc", afterJson.GetProperty("projectMasterTableId").GetString());
        Assert.Equal("项目", afterJson.GetProperty("projectMasterTableName").GetString());
        Assert.Equal("工作令", afterJson.GetProperty("projectFieldMappings").GetProperty("workOrder").GetString());
    }

    [Fact]
    public async Task GetBindings_falls_back_safely_when_catalog_fails()
    {
        TeableSettingsStore.Save(new TeableSettings
        {
            ServerUrl = "https://teable.test",
            Token = "pm1-test-token"
        });

        var dispatcher = new OperationDispatcher(new NoopBridgeHost());
        var failingRegistry = new DataProviderRegistry([new StubTeableProvider(null, throwOnCatalog: true)]);

        var json = JsonSerializer.SerializeToElement(
            await dispatcher.GetProductionBindingsAsync(CancellationToken.None, failingRegistry));
        Assert.True(json.GetProperty("configured").GetBoolean());
        Assert.Equal("stale", json.GetProperty("catalogStatus").GetString());
        Assert.Contains("目录不可用", json.GetProperty("catalogError").GetString());
    }

    [Fact]
    public async Task CheckSchema_covers_ready_missing_columns_unbound_base_mismatch_and_cache_stale()
    {
        var dispatcher = new OperationDispatcher(new NoopBridgeHost());
        var syncPath = Path.Combine(_folder, "intranet-sync.yaml");

        // 1. cache_stale when Teable is not configured
        var unconfigured = JsonSerializer.SerializeToElement(
            await dispatcher.CheckProductionSchemaAsync(CancellationToken.None, syncConfigPath: syncPath));
        Assert.Equal("cache_stale", unconfigured.GetProperty("state").GetString());

        TeableSettingsStore.Save(new TeableSettings
        {
            ServerUrl = "https://teable.test",
            Token = "pm1-test-token"
        });

        var sameBaseCatalog = CreateCatalog(sameBase: true);
        var registry = new DataProviderRegistry([new StubTeableProvider(sameBaseCatalog)]);

        // 2. unbound when tables are not bound yet
        var unbound = JsonSerializer.SerializeToElement(
            await dispatcher.CheckProductionSchemaAsync(CancellationToken.None, registry, syncConfigPath: syncPath));
        Assert.Equal("unbound", unbound.GetProperty("state").GetString());

        // Bind cutting only (project master is auto-discovered via foreignTableId)
        await dispatcher.SaveProductionBindingsAsync(JsonSerializer.SerializeToElement(new
        {
            cutting = "tblCut"
        }), CancellationToken.None, registry);

        // 3. ready when all 10 cutting columns + 5 project master roles exist via FK discovery
        var ready = JsonSerializer.SerializeToElement(
            await dispatcher.CheckProductionSchemaAsync(
                CancellationToken.None,
                registry,
                (_, tableId, _) => Task.FromResult(tableId == "tblCut" ? CreateCompleteCuttingFields("tblProj") : CreateProjectFields()),
                syncPath));
        Assert.Equal("ready", ready.GetProperty("state").GetString());
        Assert.Equal(10, ready.GetProperty("cuttingColumns").GetArrayLength());
        Assert.Equal(5, ready.GetProperty("projectColumns").GetArrayLength());
        Assert.Equal("tblProj", ready.GetProperty("derivedProjectTable").GetProperty("tableId").GetString());
        Assert.Equal("项目", ready.GetProperty("derivedProjectTable").GetProperty("tableName").GetString());
        Assert.Equal(5, ready.GetProperty("syncRuleSummary").GetProperty("fields").GetArrayLength());
        Assert.All(ready.GetProperty("cuttingColumns").EnumerateArray(),
            col => Assert.Equal("ready", col.GetProperty("status").GetString()));

        // 4. missing_columns when 同步说明 is missing and 同步状态 misses "状态未知"
        var missing = JsonSerializer.SerializeToElement(
            await dispatcher.CheckProductionSchemaAsync(
                CancellationToken.None,
                registry,
                (_, tableId, _) => Task.FromResult(tableId == "tblCut" ? CreateIncompleteCuttingFields("tblProj") : CreateProjectFields()),
                syncPath));
        Assert.Equal("missing_columns", missing.GetProperty("state").GetString());
        var statusCol = missing.GetProperty("cuttingColumns").EnumerateArray()
            .First(c => c.GetProperty("name").GetString() == "同步状态");
        Assert.Equal("options_missing", statusCol.GetProperty("status").GetString());
        Assert.Contains("状态未知", statusCol.GetProperty("detail").GetString());
        var noteCol = missing.GetProperty("cuttingColumns").EnumerateArray()
            .First(c => c.GetProperty("name").GetString() == "同步说明");
        Assert.Equal("missing", noteCol.GetProperty("status").GetString());

        // 5. visibility_or_base_limited when project master is in a different base
        var crossBaseRegistry = new DataProviderRegistry([new StubTeableProvider(CreateCatalog(sameBase: false))]);
        var crossBase = JsonSerializer.SerializeToElement(
            await dispatcher.CheckProductionSchemaAsync(
                CancellationToken.None,
                crossBaseRegistry,
                (_, tableId, _) => Task.FromResult(tableId == "tblCut" ? CreateCompleteCuttingFields("tblProj") : CreateProjectFields()),
                syncPath));
        Assert.Equal("visibility_or_base_limited", crossBase.GetProperty("state").GetString());
    }

    [Fact]
    public void OpenIntranetSyncConfig_creates_default_file_and_reveals_path()
    {
        var dispatcher = new OperationDispatcher(new NoopBridgeHost());
        var syncPath = Path.Combine(_folder, "intranet-sync.yaml");
        string? revealed = null;

        var result = JsonSerializer.SerializeToElement(
            dispatcher.OpenIntranetSyncConfig(syncPath, path => revealed = path));

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.Equal(syncPath, result.GetProperty("path").GetString());
        Assert.Equal(syncPath, revealed);
        Assert.True(File.Exists(syncPath));
        Assert.Contains("offsetDays: 0", File.ReadAllText(syncPath));
    }

    private static DataCatalog CreateCatalog(bool sameBase) =>
        new(
            "teable-default",
            "teable",
            DateTimeOffset.UtcNow,
            sameBase
                ? [
                    new DataNamespaceSchema("bse1", "生产管理", [
                        new DataTableSchema("tblCut", "下料产量记录", "bse1", [
                            new DataFieldSchema("fld1", "业务", "text", "singleLineText", false, false, IsPrimary: true),
                            new DataFieldSchema("fld2", "日期", "date", "date", false, true)
                        ], []),
                        new DataTableSchema("tblProj", "项目", "bse1", [
                            new DataFieldSchema("fldP1", "项目", "formula", "formula", false, false, IsPrimary: true)
                        ], [])
                    ])
                ]
                : [
                    new DataNamespaceSchema("bse1", "生产管理", [
                        new DataTableSchema("tblCut", "下料产量记录", "bse1", [], [])
                    ]),
                    new DataNamespaceSchema("bse2", "其他空间", [
                        new DataTableSchema("tblProj", "项目", "bse2", [], [])
                    ])
                ]);

    [Fact]
    public async Task CheckSchema_with_includeProjects_paginates_all_records_and_fails_fast_on_error()
    {
        TeableSettingsStore.Save(new TeableSettings
        {
            ServerUrl = "https://teable.test",
            Token = "pm25-test-token"
        });

        var dispatcher = new OperationDispatcher(new NoopBridgeHost());
        var syncPath = Path.Combine(_folder, "intranet-sync.yaml");
        var registry = new DataProviderRegistry([new StubTeableProvider(CreateCatalog(sameBase: true))]);

        await dispatcher.SaveProductionBindingsAsync(JsonSerializer.SerializeToElement(new
        {
            cutting = "tblCut"
        }), CancellationToken.None, registry);

        var pageCalls = new List<(int Take, int Skip)>();
        var payload = JsonSerializer.SerializeToElement(new { includeProjects = true });

        var result = JsonSerializer.SerializeToElement(
            await dispatcher.CheckProductionSchemaAsync(
                payload,
                CancellationToken.None,
                registry,
                (_, tableId, _) => Task.FromResult(tableId == "tblCut" ? CreateCompleteCuttingFields("tblProj") : CreateProjectFields()),
                syncPath,
                (_, tableId, fieldIds, take, skip, _) =>
                {
                    Assert.Equal("tblProj", tableId);
                    pageCalls.Add((take, skip));
                    var records = new JsonArray();
                    if (skip == 0)
                    {
                        for (var i = 0; i < 200; i++)
                        {
                            records.Add(new JsonObject
                            {
                                ["id"] = $"recProj{i:D3}",
                                ["fields"] = new JsonObject
                                {
                                    ["fldProj"] = $"70126{i:D3} - 客户{i}",
                                    ["fldWo"] = $"70126{i:D3}",
                                    ["fldCust"] = $"客户{i}",
                                    ["fldProd"] = "门座起重机",
                                    ["fldStatus"] = new JsonObject { ["name"] = "生产" }
                                }
                            });
                        }
                    }
                    else if (skip == 200)
                    {
                        records.Add(new JsonObject
                        {
                            ["id"] = "recProj200",
                            ["fields"] = new JsonObject
                            {
                                ["fldProj"] = "70126200 - 汕尾新港 - 门座起重机",
                                ["fldWo"] = "70126200",
                                ["fldCust"] = "汕尾新港",
                                ["fldProd"] = "门座起重机",
                                ["fldStatus"] = "生产"
                            }
                        });
                    }
                    return Task.FromResult(new JsonObject { ["records"] = records });
                }));

        Assert.Equal([(200, 0), (200, 200)], pageCalls);
        Assert.Equal(JsonValueKind.Null, result.GetProperty("projectLoadError").ValueKind);
        var projects = result.GetProperty("projects");
        Assert.Equal(201, projects.GetArrayLength());
        var last = projects[200];
        Assert.Equal("recProj200", last.GetProperty("id").GetString());
        Assert.Equal("70126200", last.GetProperty("workOrder").GetString());
        Assert.Equal("汕尾新港", last.GetProperty("customer").GetString());
        Assert.Equal("门座起重机", last.GetProperty("product").GetString());
        Assert.Equal("生产", last.GetProperty("status").GetString());

        // Fail-Fast on record load error
        var failed = JsonSerializer.SerializeToElement(
            await dispatcher.CheckProductionSchemaAsync(
                payload,
                CancellationToken.None,
                registry,
                (_, tableId, _) => Task.FromResult(tableId == "tblCut" ? CreateCompleteCuttingFields("tblProj") : CreateProjectFields()),
                syncPath,
                (_, _, _, _, _, _) => throw new HttpRequestException("Teable HTTP 403")));

        Assert.Equal(JsonValueKind.Null, failed.GetProperty("projects").ValueKind);
        Assert.Contains("Teable HTTP 403", failed.GetProperty("projectLoadError").GetString());
    }

    private static JsonArray CreateProjectFields() =>
        new(
            new JsonObject { ["id"] = "fldProj", ["name"] = "项目", ["type"] = "formula" },
            new JsonObject { ["id"] = "fldWo", ["name"] = "工作令", ["type"] = "singleLineText" },
            new JsonObject { ["id"] = "fldCust", ["name"] = "用户", ["type"] = "singleLineText" },
            new JsonObject { ["id"] = "fldProd", ["name"] = "产品", ["type"] = "singleLineText" },
            new JsonObject { ["id"] = "fldStatus", ["name"] = "状态", ["type"] = "singleSelect" });

    private static JsonArray CreateCompleteCuttingFields(string foreignTableId) =>
        new(
            new JsonObject { ["id"] = "f1", ["name"] = "业务", ["type"] = "singleLineText" },
            new JsonObject { ["id"] = "f2", ["name"] = "下料（吨）", ["type"] = "number" },
            new JsonObject { ["id"] = "f3", ["name"] = "数量（张）", ["type"] = "number" },
            new JsonObject { ["id"] = "f4", ["name"] = "日期", ["type"] = "date" },
            new JsonObject { ["id"] = "f5", ["name"] = "所属月份", ["type"] = "link", ["options"] = new JsonObject { ["relationship"] = "manyMany" } },
            new JsonObject { ["id"] = "f6", ["name"] = "项目", ["type"] = "link", ["options"] = new JsonObject { ["relationship"] = "manyOne", ["foreignTableId"] = foreignTableId } },
            new JsonObject
            {
                ["id"] = "f7",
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
            new JsonObject { ["id"] = "f8", ["name"] = "原始消息", ["type"] = "longText" },
            new JsonObject
            {
                ["id"] = "f9",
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
            new JsonObject { ["id"] = "f10", ["name"] = "同步说明", ["type"] = "singleLineText" });

    private static JsonArray CreateIncompleteCuttingFields(string foreignTableId) =>
        new(
            new JsonObject { ["id"] = "f1", ["name"] = "业务", ["type"] = "singleLineText" },
            new JsonObject { ["id"] = "f2", ["name"] = "下料（吨）", ["type"] = "number" },
            new JsonObject { ["id"] = "f3", ["name"] = "数量（张）", ["type"] = "number" },
            new JsonObject { ["id"] = "f4", ["name"] = "日期", ["type"] = "date" },
            new JsonObject { ["id"] = "f5", ["name"] = "所属月份", ["type"] = "link", ["options"] = new JsonObject { ["relationship"] = "manyMany" } },
            new JsonObject { ["id"] = "f6", ["name"] = "项目", ["type"] = "link", ["options"] = new JsonObject { ["relationship"] = "manyOne", ["foreignTableId"] = foreignTableId } },
            new JsonObject
            {
                ["id"] = "f7",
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
            new JsonObject { ["id"] = "f8", ["name"] = "原始消息", ["type"] = "longText" },
            new JsonObject
            {
                ["id"] = "f9",
                ["name"] = "同步状态",
                ["type"] = "singleSelect",
                ["options"] = new JsonObject
                {
                    ["choices"] = new JsonArray(
                        new JsonObject { ["name"] = "未同步" },
                        new JsonObject { ["name"] = "已同步" },
                        new JsonObject { ["name"] = "同步失败" })
                }
            });

    private sealed class NoopBridgeHost : IBridgeHost
    {
        public string AppVersion => "1.8.1";
        public IntPtr GetWindowHandle() => IntPtr.Zero;
        public void Mark(string message) { }
        public void Post(string json) { }
    }

    private sealed class StubTeableProvider(DataCatalog? catalog, bool throwOnCatalog = false) : IDataProvider
    {
        public string ProviderType => "teable";
        public ProviderCapabilities Capabilities => new(true, false, false, false);

        public Task<DataConnectionTestResult> TestConnectionAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataConnectionTestResult(true, "ok"));

        public Task<DataCatalog> GetCatalogAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default)
        {
            if (throwOnCatalog)
                throw new InvalidOperationException("目录不可用");
            return Task.FromResult(catalog!);
        }

        public Task<DataQueryResult> QueryAsync(DataConnectionProfile profile, QueryDefinition query, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<DataWriteResult> WriteAsync(DataConnectionProfile profile, DataWriteCommand command, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }
}
