using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant;
using ProductionAssistant.Data;
using ProductionAssistant.Services;
using Xunit;

public sealed class DataLayerSlice2Tests : IDisposable
{
    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private readonly string _tempRoot = Path.Combine(Path.GetTempPath(), "DataLayerSlice2Tests", Guid.NewGuid().ToString("N"));

    public DataLayerSlice2Tests()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _tempRoot);
        Directory.CreateDirectory(RuntimeEnvironment.DataDirectory);
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _originalDataDir);
        if (Directory.Exists(_tempRoot)) Directory.Delete(_tempRoot, true);
    }

    [Fact]
    public async Task Adding_unrelated_columns_and_reordering_passes_connection_validation_and_partial_writes()
    {
        var server = new FakeTeableServer();
        // 目标表新增无关列且列序调整，且存在第二张已坏掉的映射表（用于验证不会连坐）
        server.Tables["tblWeld"] =
        [
            FieldJson("fldExtraText", "人工备注", "singleLineText"),
            FieldJson("fldWeldVal", "焊接（吨）", "number"),
            FieldJson("fldExtraNum", "辅助指标", "number"),
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldTitle", "业务", "singleLineText", isPrimary: true)
        ];
        server.Tables["tblBroken"] = []; // 已删光所有列

        var mapping = new TeableQuerySettings(true,
        [
            new TeableQuerySource("weld", "焊接库", "数据库 / 焊接", "tblWeld",
            [
                new TeableQueryField("title", "业务", "title", "fldTitle", "singleLineText"),
                new TeableQueryField("date", "日期", "date", "fldDate", "date"),
                new TeableQueryField("weld", "焊接（吨）", "number", "fldWeldVal", "number")
            ]),
            new TeableQuerySource("broken", "失效表", "数据库 / 失效", "tblBroken",
            [
                new TeableQueryField("missing", "已删字段", "number", "fldDeleted", "number")
            ])
        ], true);
        TeableQuerySettingsStore.Save(mapping);

        // L1 保存连接必须通过，且只请求 base/access/all
        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var dispatcher = new OperationDispatcher(new StubBridgeHost());
        var payload = JsonSerializer.SerializeToElement(new { serverUrl = "https://teable.test", token = "secret-token-123" });
        await dispatcher.SaveSettingsConnectionAsync(payload, refresh: false, CancellationToken.None, provider);
        Assert.Equal(["/api/base/access/all"], server.RequestedPaths);
        Assert.Equal("secret-token-123", TeableSettingsStore.Load().Token);

        // 业务校验与只读 Schema 均忽略新增无关列并成功；更新仅提交目标列
        var store = new TeableBusinessStore(mapping, () => new TeableClient("https://teable.test", "secret-token-123", new Handler(server.Send)));
        var schema = await store.GetSchemaAsync("weld");
        Assert.True(schema.Succeeded);
        Assert.Contains(schema.Properties, p => p.Name == "人工备注");

        var validation = await store.ValidateBindingAsync("weld");
        Assert.Equal(BindingHealthStatus.Valid, validation.Status);

        var createdId = await store.CreateAsync("weld", new Dictionary<string, object>
        {
            ["业务"] = new { title = new[] { new { text = new { content = "2026-12-01 焊接" } } } },
            ["日期"] = new { date = new { start = "2026-12-01", end = (string?)null } },
            ["焊接（吨）"] = new { number = 35.5 }
        });
        Assert.False(string.IsNullOrWhiteSpace(createdId));
        Assert.NotNull(server.LastPatchOrPostFields);
        Assert.False(server.LastPatchOrPostFields!.ContainsKey("fldExtraText"));
        Assert.False(server.LastPatchOrPostFields!.ContainsKey("fldExtraNum"));

        await store.UpdateAsync(createdId, new Dictionary<string, object>
        {
            ["焊接（吨）"] = new { number = 40.2 }
        }, sourceId: "weld");
        Assert.Single(server.LastPatchOrPostFields!);
        Assert.Equal(40.2, server.LastPatchOrPostFields!["fldWeldVal"]!.GetValue<double>());
    }

    [Fact]
    public async Task Renaming_bound_column_passes_validation_and_silently_refreshes_cached_display_name()
    {
        var server = new FakeTeableServer();
        server.Tables["tblWeld"] =
        [
            FieldJson("fldTitle", "业务", "singleLineText", isPrimary: true),
            FieldJson("fldDate", "业务日期_改名", "date"),
            FieldJson("fldWeldVal", "焊接吨数_新列名", "number")
        ];
        server.Records["tblWeld"] =
        [
            new JsonObject
            {
                ["id"] = "rec1",
                ["fields"] = new JsonObject
                {
                    ["fldTitle"] = "日报",
                    ["fldDate"] = "2026-11-27T16:00:00.000Z",
                    ["fldWeldVal"] = 18.6
                }
            }
        ];

        var mapping = new TeableQuerySettings(true,
        [
            new TeableQuerySource("weld", "焊接库", "数据库 / 焊接", "tblWeld",
            [
                new TeableQueryField("title", "业务", "title", "fldTitle", "singleLineText"),
                new TeableQueryField("date", "日期", "date", "fldDate", "date"),
                new TeableQueryField("weld", "焊接（吨）", "number", "fldWeldVal", "number")
            ])
        ], true);
        TeableQuerySettingsStore.Save(mapping);

        TeableQuerySettings? persisted = null;
        var store = new TeableBusinessStore(
            mapping,
            () => new TeableClient("https://teable.test", "secret-token", new Handler(server.Send)),
            saveMapping: updated => { persisted = updated; TeableQuerySettingsStore.Save(updated); });

        var validation = await store.ValidateBindingAsync("weld");
        Assert.Equal(BindingHealthStatus.Valid, validation.Status);
        Assert.Empty(validation.Issues);
        Assert.Equal("业务日期_改名", validation.RefreshedDisplayNames["fldDate"]);
        Assert.Equal("焊接吨数_新列名", validation.RefreshedDisplayNames["fldWeldVal"]);

        Assert.NotNull(persisted);
        var saved = TeableQuerySettingsStore.Load();
        Assert.Equal("业务日期_改名", saved.Sources[0].Fields.Single(f => f.Id == "date").Name);
        Assert.Equal("焊接吨数_新列名", saved.Sources[0].Fields.Single(f => f.Id == "weld").Name);

        // 旧别名在本会话写入中仍可用，按 fieldId 精准写入
        await store.CreateAsync("weld", new Dictionary<string, object>
        {
            ["业务"] = new { title = new[] { new { text = new { content = "新日报" } } } },
            ["日期"] = new { date = new { start = "2026-12-01", end = (string?)null } },
            ["焊接（吨）"] = new { number = 22.0 }
        });
        Assert.Equal(22.0, server.LastPatchOrPostFields!["fldWeldVal"]!.GetValue<double>());

        // TeableDatabaseQueryProvider 在字段改名后仍可按 fieldId 正常只读查询并返回实时显示名
        var queryProvider = new TeableDatabaseQueryProvider(saved, () => new TeableClient("https://teable.test", "secret-token", new Handler(server.Send)));
        var records = await queryProvider.QueryExactMatchAsync("weld", "date", new DateOnly(2026, 11, 28));
        Assert.True(records.Succeeded, records.Message);
        var row = Assert.Single(records.Records);
        Assert.Equal(18.6, row.Fields.Single(f => f.Id == "weld").Value);
        Assert.Equal("焊接吨数_新列名", row.Fields.Single(f => f.Id == "weld").Name);
    }

    [Fact]
    public async Task Deleting_or_breaking_required_field_marks_only_that_binding_needs_rebind_without_blocking_connection_or_other_tables()
    {
        var server = new FakeTeableServer();
        server.Tables["tblMat"] =
        [
            FieldJson("fldTitle", "业务", "singleLineText", isPrimary: true),
            FieldJson("fldDate", "日期", "date"),
            // 板材列被改为不兼容的 singleLineText；型材列被物理删除
            FieldJson("fldPlate", "板材", "singleLineText")
        ];
        server.Tables["tblWeld"] =
        [
            FieldJson("fldWTitle", "业务", "singleLineText", isPrimary: true),
            FieldJson("fldWDate", "日期", "date"),
            FieldJson("fldWeld", "焊接", "number")
        ];

        var mapping = new TeableQuerySettings(true,
        [
            new TeableQuerySource("mat", "原材料入库", "数据库 / 入库", "tblMat",
            [
                new TeableQueryField("title", "业务", "title", "fldTitle", "singleLineText"),
                new TeableQueryField("date", "日期", "date", "fldDate", "date"),
                new TeableQueryField("plate", "板材", "number", "fldPlate", "number"),
                new TeableQueryField("section", "型材", "number", "fldSection", "number")
            ]),
            new TeableQuerySource("weld", "焊接库", "数据库 / 焊接", "tblWeld",
            [
                new TeableQueryField("title", "业务", "title", "fldWTitle", "singleLineText"),
                new TeableQueryField("date", "日期", "date", "fldWDate", "date"),
                new TeableQueryField("weld", "焊接", "number", "fldWeld", "number")
            ])
        ], true);
        TeableQuerySettingsStore.Save(mapping);

        // 1. L1 连接保存不阻断
        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var dispatcher = new OperationDispatcher(new StubBridgeHost());
        await dispatcher.SaveSettingsConnectionAsync(
            JsonSerializer.SerializeToElement(new { serverUrl = "https://teable.test", token = "secret-token" }),
            refresh: false, CancellationToken.None, provider);

        var store = new TeableBusinessStore(mapping, () => new TeableClient("https://teable.test", "secret-token", new Handler(server.Send)));

        // 2. GetSchemaAsync 纯只读不报错
        var matSchema = await store.GetSchemaAsync("mat");
        Assert.True(matSchema.Succeeded);

        // 3. 坏掉的单条绑定标为 NeedsRebind，写出直接阻断且 0 写入
        var plateCheck = await store.ValidateBindingAsync("mat", ["plate"]);
        Assert.Equal(BindingHealthStatus.NeedsRebind, plateCheck.Status);
        Assert.Equal("incompatible_type", Assert.Single(plateCheck.Issues).ReasonCode);

        var sectionCheck = await store.ValidateBindingAsync("mat", ["section"]);
        Assert.Equal(BindingHealthStatus.NeedsRebind, sectionCheck.Status);
        Assert.Equal("missing_field", Assert.Single(sectionCheck.Issues).ReasonCode);

        await Assert.ThrowsAsync<TeableBindingNeedsRebindException>(() => store.CreateAsync("mat", new Dictionary<string, object>
        {
            ["业务"] = new { title = new[] { new { text = new { content = "test" } } } },
            ["日期"] = new { date = new { start = "2026-12-01", end = (string?)null } },
            ["板材"] = new { number = 10 }
        }));
        Assert.Equal(0, server.Posts);

        // 4. 同表内未损坏的字段（或另一张健康表）完全不受影响
        var titleAndDateCheck = await store.ValidateBindingAsync("mat", ["title", "date"]);
        Assert.Equal(BindingHealthStatus.Valid, titleAndDateCheck.Status);

        var weldId = await store.CreateAsync("weld", new Dictionary<string, object>
        {
            ["业务"] = new { title = new[] { new { text = new { content = "健康表写入" } } } },
            ["日期"] = new { date = new { start = "2026-12-01", end = (string?)null } },
            ["焊接"] = new { number = 99 }
        });
        Assert.False(string.IsNullOrWhiteSpace(weldId));
        Assert.Equal(1, server.Posts);
    }

    [Fact]
    public async Task Legacy_fieldName_only_config_lazy_migrates_when_unique_and_enters_needs_rebind_when_unmatched()
    {
        var server = new FakeTeableServer();
        server.Tables["tblLegacy"] =
        [
            FieldJson("fldLTitle", "业务", "singleLineText", isPrimary: true),
            FieldJson("fldLDate", "日期", "date"),
            FieldJson("fldLPlate", "板材", "number")
        ];

        // 稳定版旧配置：仅含 fieldName，缺少 TeableId
        var legacyMapping = new TeableQuerySettings(true,
        [
            new TeableQuerySource("legacy", "历史表", "数据库 / 历史", "tblLegacy",
            [
                new TeableQueryField("title", "业务", "title", "", ""),
                new TeableQueryField("date", "日期", "date", "", ""),
                new TeableQueryField("plate", "板材", "number", "", ""),
                new TeableQueryField("missingOld", "已不存在的旧列名", "number", "", "")
            ])
        ], true);
        TeableQuerySettingsStore.Save(legacyMapping);

        var store = new TeableBusinessStore(
            legacyMapping,
            () => new TeableClient("https://teable.test", "secret-token", new Handler(server.Send)),
            saveMapping: TeableQuerySettingsStore.Save);

        // 可匹配的必需字段自动补全 fieldId 并回写
        var healthyPart = await store.ValidateBindingAsync("legacy", ["title", "date", "plate"]);
        Assert.Equal(BindingHealthStatus.Valid, healthyPart.Status);
        Assert.Equal("fldLTitle", healthyPart.ResolvedFieldIds["title"]);
        Assert.Equal("fldLDate", healthyPart.ResolvedFieldIds["date"]);
        Assert.Equal("fldLPlate", healthyPart.ResolvedFieldIds["plate"]);

        var persisted = TeableQuerySettingsStore.Load();
        Assert.Equal("fldLPlate", persisted.Sources[0].Fields.Single(f => f.Id == "plate").TeableId);

        // 无法匹配的旧字段不崩溃，平滑进入 NeedsRebind
        var brokenPart = await store.ValidateBindingAsync("legacy", ["missingOld"]);
        Assert.Equal(BindingHealthStatus.NeedsRebind, brokenPart.Status);
        Assert.Equal("missing_field", Assert.Single(brokenPart.Issues).ReasonCode);
    }

    [Fact]
    public async Task TeableDataProvider_supports_L1_test_catalog_discovery_partial_write_registry_and_secret_redaction()
    {
        var server = new FakeTeableServer();
        server.Bases = [new JsonObject { ["id"] = "bseMain", ["name"] = "生产管理" }];
        server.BaseTables["bseMain"] =
        [
            new JsonObject { ["id"] = "tblMat", ["name"] = "原材料入库记录" }
        ];
        server.Tables["tblMat"] =
        [
            FieldJson("fldTitle", "业务", "singleLineText", isPrimary: true),
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldPlate", "板材", "number"),
            FieldJson("fldFormula", "去年同期", "formula", cellValueType: "number")
        ];
        server.Views["tblMat"] =
        [
            new JsonObject { ["id"] = "viwAll", ["name"] = "全部记录", ["type"] = "grid" }
        ];

        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var registry = new DataProviderRegistry([provider]);
        Assert.Same(provider, registry.Get("TEABLE"));
        Assert.Throws<InvalidOperationException>(() => registry.Get("postgres"));

        // L1 成功测试
        var profile = new DataConnectionProfile("teable-default", "Teable", "teable", "https://teable.test", "top-secret-token");
        var testOk = await provider.TestConnectionAsync(profile);
        Assert.True(testOk.Succeeded);
        Assert.Equal(1, testOk.NamespaceCount);

        // L1 失败脱敏，绝不泄露密钥
        server.ForceAuthFailure = true;
        var testFail = await provider.TestConnectionAsync(profile);
        Assert.False(testFail.Succeeded);
        Assert.DoesNotContain("top-secret-token", testFail.Message);
        server.ForceAuthFailure = false;

        // Catalog 动态目录发现
        var catalog = await provider.GetCatalogAsync(profile);
        var ns = Assert.Single(catalog.Namespaces);
        Assert.Equal("生产管理", ns.DisplayName);
        var tbl = Assert.Single(ns.Tables);
        Assert.Equal("原材料入库记录", tbl.DisplayName);
        Assert.Single(tbl.Views);
        Assert.True(tbl.Fields.Single(f => f.FieldId == "fldTitle").IsPrimary);
        Assert.True(tbl.Fields.Single(f => f.FieldId == "fldDate").IsDate);
        Assert.True(tbl.Fields.Single(f => f.FieldId == "fldPlate").IsNumeric);
        Assert.True(tbl.Fields.Single(f => f.FieldId == "fldFormula").IsNumeric);

        // WriteAsync 局部字段写回（仅传映射字段）
        var writeResult = await provider.WriteAsync(profile, new DataWriteCommand(
            "teable-default",
            "tblMat",
            "rec123",
            new Dictionary<string, object?> { ["fldPlate"] = 55.5 }));
        Assert.True(writeResult.Succeeded);
        Assert.Single(server.LastPatchOrPostFields!);
        Assert.Equal(55.5, server.LastPatchOrPostFields!["fldPlate"]!.GetValue<double>());

        // QueryAsync 在切片 3 已落地，明细模式可读取刚局部写入的 1 条记录
        var queryResult = await provider.QueryAsync(profile, new QueryDefinition("teable-default", "teable", "tblMat", null, ["fldDate", "fldPlate"]));
        Assert.True(queryResult.Succeeded);
        Assert.Equal("ok", queryResult.Status);
        Assert.Equal(1, queryResult.RowCount);
        Assert.Null(queryResult.Value);
    }

    private static JsonObject FieldJson(string id, string name, string type, bool isPrimary = false, string? cellValueType = null)
    {
        var obj = new JsonObject
        {
            ["id"] = id,
            ["name"] = name,
            ["type"] = type,
            ["isPrimary"] = isPrimary
        };
        if (cellValueType is not null) obj["cellValueType"] = cellValueType;
        return obj;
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
        public int Posts;
        public int Patches;
        public List<string> RequestedPaths { get; } = [];
        public JsonObject? LastPatchOrPostFields { get; private set; }
        public JsonArray Bases { get; set; } = [new JsonObject { ["id"] = "bseDefault", ["name"] = "生产管理" }];
        public Dictionary<string, JsonArray> BaseTables { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonArray> Tables { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonArray> Views { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, List<JsonObject>> Records { get; } = new(StringComparer.Ordinal);

        public HttpResponseMessage Send(HttpRequestMessage request)
        {
            var path = request.RequestUri!.AbsolutePath;
            RequestedPaths.Add(path);
            if (ForceAuthFailure)
                return new(HttpStatusCode.Unauthorized) { Content = new StringContent("{\"message\":\"secret-token-leak-test top-secret-token\"}") };

            if (path == "/api/base/access/all")
                return JsonOk(Bases);

            var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
            // /api/base/{baseId}/table
            if (parts.Length == 4 && parts[1] == "base" && parts[3] == "table")
                return JsonOk(BaseTables.TryGetValue(parts[2], out var tbls) ? tbls : []);

            // /api/table/{tableId}/...
            if (parts.Length >= 4 && parts[1] == "table")
            {
                var tableId = parts[2];
                if (parts[3] == "field")
                    return JsonOk(Tables.TryGetValue(tableId, out var fields) ? fields : []);
                if (parts[3] == "view")
                    return JsonOk(Views.TryGetValue(tableId, out var views) ? views : []);
                if (parts[3] == "record")
                {
                    if (!Records.TryGetValue(tableId, out var list))
                    {
                        list = [];
                        Records[tableId] = list;
                    }
                    if (request.Method == HttpMethod.Get)
                    {
                        if (parts.Length == 5)
                        {
                            var rec = list.FirstOrDefault(r => r["id"]?.GetValue<string>() == parts[4])
                                ?? new JsonObject { ["id"] = parts[4], ["fields"] = new JsonObject() };
                            return JsonOk(rec.DeepClone());
                        }
                        return JsonOk(new JsonObject { ["records"] = new JsonArray(list.Select(r => r.DeepClone()).ToArray()) });
                    }
                    var body = JsonNode.Parse(request.Content!.ReadAsStringAsync().GetAwaiter().GetResult())!;
                    if (request.Method == HttpMethod.Post)
                    {
                        Posts++;
                        var flds = body["records"]![0]!["fields"]!.DeepClone().AsObject();
                        LastPatchOrPostFields = flds.DeepClone().AsObject();
                        var stored = flds.DeepClone().AsObject();
                        foreach (var key in stored.Select(kv => kv.Key).ToArray())
                        {
                            if (stored[key] is JsonValue jv && jv.TryGetValue<string>(out var s) && DateTimeOffset.TryParse(s, out var dto))
                                stored[key] = dto.ToUniversalTime().ToString("o");
                        }
                        var rec = new JsonObject { ["id"] = "recCreated" + Posts, ["fields"] = stored };
                        list.Add(rec);
                        return JsonOk(new JsonObject { ["records"] = new JsonArray(rec.DeepClone()) });
                    }
                    if (request.Method == HttpMethod.Patch && parts.Length == 5)
                    {
                        Patches++;
                        var flds = body["record"]!["fields"]!.DeepClone().AsObject();
                        LastPatchOrPostFields = flds.DeepClone().AsObject();
                        var existing = list.FirstOrDefault(r => r["id"]?.GetValue<string>() == parts[4]);
                        if (existing is null)
                        {
                            existing = new JsonObject { ["id"] = parts[4], ["fields"] = new JsonObject() };
                            list.Add(existing);
                        }
                        foreach (var kv in flds)
                            existing["fields"]![kv.Key] = kv.Value?.DeepClone();
                        return JsonOk(existing.DeepClone());
                    }
                }
            }

            return new(HttpStatusCode.NotFound) { Content = new StringContent("{}") };
        }

        private static HttpResponseMessage JsonOk(JsonNode node) =>
            new(HttpStatusCode.OK) { Content = new StringContent(node.ToJsonString()) };
    }

    private sealed class Handler(Func<HttpRequestMessage, HttpResponseMessage> send) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(send(request));
    }

    [Fact]
    public void DataErrorSanitizer_SanitizesSecretsBearerAndProviderTokens()
    {
        Assert.Equal("数据库请求失败。", DataErrorSanitizer.Sanitize("   ", "secret-123"));
        var sanitized = DataErrorSanitizer.Sanitize(
            "Auth failed: Bearer abc.def secret-123 teable_key_999",
            "secret-123");
        Assert.DoesNotContain("abc.def", sanitized);
        Assert.DoesNotContain("secret-123", sanitized);
        Assert.DoesNotContain("teable_key_999", sanitized);
        Assert.Contains("Bearer ***", sanitized);
    }

    [Fact]
    public async Task DataProvider_GetTableListCatalogAsync_DefaultsToGetCatalogAsync()
    {
        IDataProvider provider = new MinimalCatalogOnlyProvider();
        var profile = new DataConnectionProfile("conn-1", "Demo", "custom", "https://db.example.com", "sec");
        var catalog = await provider.GetTableListCatalogAsync(profile);
        Assert.Equal("conn-1", catalog.ConnectionId);
        Assert.Equal("custom", catalog.ProviderType);
    }

    private sealed class MinimalCatalogOnlyProvider : IDataProvider
    {
        public string ProviderType => "custom";
        public ProviderCapabilities Capabilities => new(true, false, false, false, 100);
        public Task<DataConnectionTestResult> TestConnectionAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataConnectionTestResult(true, "ok"));
        public Task<DataCatalog> GetCatalogAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataCatalog(profile.ConnectionId, ProviderType, DateTimeOffset.UtcNow, []));
        public Task<DataQueryResult> QueryAsync(DataConnectionProfile profile, QueryDefinition query, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataQueryResult(true, "ok", "ok", null, 0, null, null, null, new DataQueryMetadata("detail_records", null, "Asia/Shanghai", 0, 0)));
        public Task<DataWriteResult> WriteAsync(DataConnectionProfile profile, DataWriteCommand command, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataWriteResult(true, "ok"));
    }
}
