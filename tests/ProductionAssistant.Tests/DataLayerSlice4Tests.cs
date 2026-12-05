using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Web;
using ProductionAssistant;
using ProductionAssistant.Data;
using ProductionAssistant.Services;
using Xunit;

public sealed class DataLayerSlice4Tests : IDisposable
{
    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web)
    {
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private readonly string _tempRoot = Path.Combine(Path.GetTempPath(), "DataLayerSlice4Tests", Guid.NewGuid().ToString("N"));

    public DataLayerSlice4Tests()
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
    public async Task Connection_listing_L1_test_and_catalog_redact_secrets_and_do_not_persist_drafts()
    {
        var server = new FakeTeableServer();
        server.Bases = [new JsonObject { ["id"] = "bseProd", ["name"] = "生产管理" }];
        server.BaseTables["bseProd"] = [new JsonObject { ["id"] = "tblMat", ["name"] = "原材料入库记录" }];
        server.Tables["tblMat"] =
        [
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldPlate", "板材", "number"),
            FieldJson("fldSection", "型材", "number")
        ];
        server.Views["tblMat"] = [new JsonObject { ["id"] = "viwAll", ["name"] = "全部", ["type"] = "grid" }];

        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://saved.teable.test", Token = "saved-secret-token" });

        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var registry = new DataProviderRegistry([provider]);
        var dispatcher = new OperationDispatcher(new StubBridgeHost());

        // 1. listConnections 不泄露密钥，包含能力声明
        var listNode = ToJsonElement(dispatcher.ListDataConnections(registry));
        var conn = Assert.Single(listNode.GetProperty("connections").EnumerateArray());
        Assert.Equal("teable-default", conn.GetProperty("connectionId").GetString());
        Assert.True(conn.GetProperty("configured").GetBoolean());
        Assert.True(conn.GetProperty("capabilities").GetProperty("supportsStableFieldId").GetBoolean());
        Assert.DoesNotContain("saved-secret-token", listNode.GetRawText());

        // 2. testConnection 支持未保存草稿测试且不改写磁盘配置，仅发 L1 /api/base/access/all
        var draftTest = await dispatcher.TestDataConnectionAsync(
            JsonSerializer.SerializeToElement(new { serverUrl = "https://draft.teable.test", token = "draft-secret-xyz" }),
            CancellationToken.None,
            registry);
        Assert.True(draftTest.Succeeded);
        Assert.Equal(1, draftTest.NamespaceCount);
        Assert.Equal(["/api/base/access/all"], server.RequestedUris.Select(u => u.AbsolutePath).ToArray());
        Assert.Equal("https://saved.teable.test", TeableSettingsStore.Load().ServerUrl);
        Assert.Equal("saved-secret-token", TeableSettingsStore.Load().Token);

        // 3. 认证失败脱敏
        server.ForceAuthFailure = true;
        var failedTest = await dispatcher.TestDataConnectionAsync(
            JsonSerializer.SerializeToElement(new { serverUrl = "https://draft.teable.test", token = "draft-secret-xyz" }),
            CancellationToken.None,
            registry);
        Assert.False(failedTest.Succeeded);
        Assert.DoesNotContain("draft-secret-xyz", failedTest.Message);
        Assert.DoesNotContain("saved-secret-token", failedTest.Message);

        var catalogEx = await Assert.ThrowsAsync<InvalidOperationException>(() => dispatcher.GetDataCatalogAsync(
            JsonSerializer.SerializeToElement(new { connectionId = "teable-default" }),
            CancellationToken.None,
            registry));
        Assert.DoesNotContain("saved-secret-token", catalogEx.Message);
        server.ForceAuthFailure = false;

        // 4. getCatalog 默认返回 all 可见性与完整表/字段结构
        var catalogJson = ToJsonElement(await dispatcher.GetDataCatalogAsync(
            JsonSerializer.SerializeToElement(new { connectionId = "teable-default" }),
            CancellationToken.None,
            registry));
        Assert.Equal("all", catalogJson.GetProperty("visibility").GetProperty("mode").GetString());
        Assert.Equal("tblMat", Assert.Single(catalogJson.GetProperty("visibility").GetProperty("visibleTableIds").EnumerateArray()).GetString());
        var ns = Assert.Single(catalogJson.GetProperty("namespaces").EnumerateArray());
        var tbl = Assert.Single(ns.GetProperty("tables").EnumerateArray());
        Assert.Equal("tblMat", tbl.GetProperty("tableId").GetString());
        Assert.Equal(3, tbl.GetProperty("fields").GetArrayLength());
    }

    [Fact]
    public async Task Visible_tables_store_persists_reconciles_renames_and_reports_missing_tables()
    {
        var server = new FakeTeableServer();
        server.Bases = [new JsonObject { ["id"] = "bseProd", ["name"] = "生产管理" }];
        server.BaseTables["bseProd"] =
        [
            new JsonObject { ["id"] = "tblMat", ["name"] = "原材料入库记录" },
            new JsonObject { ["id"] = "tblDeleted", ["name"] = "临时旧表" }
        ];
        server.Tables["tblMat"] = [FieldJson("fldDate", "日期", "date")];
        server.Tables["tblDeleted"] = [FieldJson("fldDate", "日期", "date")];

        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "secret-token" });
        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var registry = new DataProviderRegistry([provider]);
        var dispatcher = new OperationDispatcher(new StubBridgeHost());

        var saveResult = ToJsonElement(dispatcher.SaveVisibleTables(JsonSerializer.SerializeToElement(new
        {
            connectionId = "teable-default",
            mode = "selected",
            tables = new[]
            {
                new { tableId = "tblMat", tableName = "原材料入库记录", namespaceId = "bseProd", namespaceName = "生产管理" },
                new { tableId = "tblDeleted", tableName = "临时旧表", namespaceId = "bseProd", namespaceName = "生产管理" }
            }
        })));
        Assert.Equal("selected", saveResult.GetProperty("mode").GetString());
        Assert.Equal(2, saveResult.GetProperty("visibleTableIds").GetArrayLength());

        // 模拟表改名 + 删表
        server.BaseTables["bseProd"] = [new JsonObject { ["id"] = "tblMat", ["name"] = "原材料入库_新表名" }];

        var catalog = ToJsonElement(await dispatcher.GetDataCatalogAsync(
            JsonSerializer.SerializeToElement(new { connectionId = "teable-default" }),
            CancellationToken.None,
            registry));
        var visibility = catalog.GetProperty("visibility");
        Assert.Equal("selected", visibility.GetProperty("mode").GetString());
        Assert.Equal(["tblMat"], visibility.GetProperty("visibleTableIds").EnumerateArray().Select(e => e.GetString() ?? string.Empty).ToArray());
        var missing = Assert.Single(visibility.GetProperty("missingTables").EnumerateArray());
        Assert.Equal("tblDeleted", missing.GetProperty("tableId").GetString());

        // 已静默刷新持久化显示名
        var persisted = new DataTableVisibilityStore().GetForConnection("teable-default");
        Assert.Equal("原材料入库_新表名", persisted.VisibleTables.Single(t => t.TableId == "tblMat").TableName);
    }

    [Fact]
    public async Task Query_table_supports_single_day_date_range_recent_records_truncation_empty_and_validation()
    {
        var server = new FakeTeableServer();
        server.Bases = [new JsonObject { ["id"] = "bseProd", ["name"] = "生产管理" }];
        server.BaseTables["bseProd"] = [new JsonObject { ["id"] = "tblMat", ["name"] = "原材料入库记录" }];
        server.Tables["tblMat"] =
        [
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldPlate", "板材", "number"),
            FieldJson("fldSection", "型材", "number"),
            FieldJson("fldRemark", "备注", "singleLineText")
        ];
        server.Records["tblMat"] =
        [
            RecordJson("rec1", ("fldDate", "2026-12-01T16:00:00.000Z"), ("fldPlate", 12.5), ("fldSection", 3.0), ("fldRemark", "A")),
            RecordJson("rec2", ("fldDate", "2026-12-02T16:00:00.000Z"), ("fldPlate", 20.0), ("fldSection", 5.5), ("fldRemark", "B")),
            RecordJson("rec3", ("fldDate", "2026-12-03T16:00:00.000Z"), ("fldPlate", 8.0), ("fldSection", 2.0), ("fldRemark", "C"))
        ];

        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "secret-token" });
        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var registry = new DataProviderRegistry([provider]);
        var dispatcher = new OperationDispatcher(new StubBridgeHost());

        // 1. 单日查询：北京时间 2026-12-03（UTC 2026-12-02T16:00:00Z）返回全字段记录，不使用聚合端点
        var dayResult = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new
            {
                tableId = "tblMat",
                dateFieldId = "fldDate",
                startDate = "2026-12-03",
                endDate = "2026-12-03",
                limit = 50
            }),
            CancellationToken.None,
            registry);
        Assert.True(dayResult.Succeeded, dayResult.Message);
        Assert.Equal("ok", dayResult.Status);
        Assert.Equal("detail_records", dayResult.Metadata.ExecutionPath);
        Assert.Equal(1, dayResult.RowCount);
        Assert.False(dayResult.Truncated);
        Assert.Equal(4, dayResult.Columns!.Count);
        var row = Assert.Single(dayResult.Records!);
        Assert.Equal(20.0, Convert.ToDouble(row["fldPlate"]));
        Assert.Equal(5.5, Convert.ToDouble(row["fldSection"]));
        Assert.Equal("B", row["fldRemark"]?.ToString());
        Assert.DoesNotContain(server.RequestedUris, u => u.AbsolutePath.Contains("/aggregation", StringComparison.Ordinal));

        // 2. 日期范围查询：2026-12-02 至 2026-12-04 命中全部 3 条，并带降序 orderBy
        var rangeResult = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new
            {
                tableId = "tblMat",
                dateFieldId = "fldDate",
                startDate = "2026-12-02",
                endDate = "2026-12-04",
                limit = 50
            }),
            CancellationToken.None,
            registry);
        Assert.True(rangeResult.Succeeded);
        Assert.Equal(3, rangeResult.RowCount);
        Assert.False(rangeResult.Truncated);
        var lastRecordUri = server.RequestedUris.Last(u => u.AbsolutePath.EndsWith("/record", StringComparison.Ordinal));
        Assert.Contains("orderBy=", lastRecordUri.Query);

        // 3. 无日期筛选 + limit=2 截断标志为 true（返回前 2 条而不报错）
        var limitedResult = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new { tableId = "tblMat", limit = 2 }),
            CancellationToken.None,
            registry);
        Assert.True(limitedResult.Succeeded);
        Assert.Equal("ok", limitedResult.Status);
        Assert.Equal(2, limitedResult.RowCount);
        Assert.True(limitedResult.Truncated);

        // 4. 空日期查询返回 status = empty
        var emptyResult = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new { tableId = "tblMat", dateFieldId = "fldDate", startDate = "2099-01-01" }),
            CancellationToken.None,
            registry);
        Assert.True(emptyResult.Succeeded);
        Assert.Equal("empty", emptyResult.Status);
        Assert.Equal(0, emptyResult.RowCount);
        Assert.Empty(emptyResult.Records!);

        // 5. 参数校验：有日期无日期列 / 非法日期 / 起晚于止
        await Assert.ThrowsAsync<ArgumentException>(() => dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new { tableId = "tblMat", startDate = "2026-12-03" }),
            CancellationToken.None,
            registry));
        await Assert.ThrowsAsync<InvalidOperationException>(() => dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new { tableId = "tblMat", dateFieldId = "fldDate", startDate = "2026-02-30" }),
            CancellationToken.None,
            registry));
        await Assert.ThrowsAsync<InvalidOperationException>(() => dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new { tableId = "tblMat", dateFieldId = "fldDate", startDate = "2026-12-05", endDate = "2026-12-01" }),
            CancellationToken.None,
            registry));

        // 6. 认证失败脱敏
        server.ForceAuthFailure = true;
        var errorResult = await dispatcher.QueryDataTableAsync(
            JsonSerializer.SerializeToElement(new { tableId = "tblMat" }),
            CancellationToken.None,
            registry);
        Assert.False(errorResult.Succeeded);
        Assert.DoesNotContain("secret-token", errorResult.Message);
    }

    [Fact]
    public void Open_data_connection_launches_valid_http_or_https_endpoint_and_rejects_invalid_schemes()
    {
        var dispatcher = new OperationDispatcher(new StubBridgeHost());

        // 未配置连接时拒绝
        Assert.Throws<InvalidOperationException>(() =>
            dispatcher.OpenDataConnection(JsonSerializer.SerializeToElement(new { }), _ => { }));

        // 合法 https 地址调用 launcher
        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.example.test", Token = "tok" });
        Uri? launched = null;
        var res = ToJsonElement(dispatcher.OpenDataConnection(
            JsonSerializer.SerializeToElement(new { connectionId = "teable-default" }),
            uri => launched = uri));
        Assert.True(res.GetProperty("opened").GetBoolean());
        Assert.Equal("https://teable.example.test/", launched?.AbsoluteUri);

        // 非 http/https 协议拒绝（即使配置文件被外部篡改为 file:// 等危险协议，也不得放行）
        var saved = TeableSettingsStore.Load();
        File.WriteAllText(TeableSettingsStore.FilePath, JsonSerializer.Serialize(new TeableSettings
        {
            ServerUrl = "file:///C:/Windows/System32/calc.exe",
            EncryptedToken = saved.EncryptedToken
        }));
        Assert.Throws<InvalidOperationException>(() =>
            dispatcher.OpenDataConnection(JsonSerializer.SerializeToElement(new { }), _ => { }));
    }

    [Fact]
    public async Task Quick_lookup_supports_keyword_cross_table_search_date_lookup_midnight_dates_and_warning_isolation()
    {
        var server = new FakeTeableServer();
        server.Bases = [new JsonObject { ["id"] = "bseProd", ["name"] = "生产管理" }];
        server.BaseTables["bseProd"] =
        [
            new JsonObject { ["id"] = "tblProj", ["name"] = "项目台账" },
            new JsonObject { ["id"] = "tblWeld", ["name"] = "焊接产量记录" },
            new JsonObject { ["id"] = "tblBroken", ["name"] = "异常表" }
        ];
        server.Tables["tblProj"] =
        [
            FieldJson("fldProjName", "项目名称", "singleLineText", isPrimary: true),
            FieldJson("fldOwner", "负责人", "singleLineText"),
            FieldJson("fldCreated", "创建时间", "createdTime")
        ];
        server.Tables["tblWeld"] =
        [
            FieldJson("fldDate", "日期", "date", isPrimary: true),
            FieldJson("fldCreatedWeld", "创建时间", "createdTime"),
            FieldJson("fldProject", "关联项目", "singleLineText"),
            FieldJson("fldMeters", "当日焊接米数", "number")
        ];
        server.Tables["tblBroken"] = [FieldJson("fldTitle", "名称", "singleLineText", isPrimary: true)];
        server.FailingTables.Add("tblBroken");

        server.Records["tblProj"] =
        [
            RecordJson("recP1", ("fldProjName", "新疆新业气化炉"), ("fldOwner", "张三"), ("fldCreated", "2026-12-01T08:00:00.000Z")),
            RecordJson("recP2", ("fldProjName", "其他储罐项目"), ("fldOwner", "李四"), ("fldCreated", "2026-12-01T08:00:00.000Z"))
        ];
        server.Records["tblWeld"] =
        [
            RecordJson("recW1", ("fldDate", "2026-12-03T16:00:00.000Z"), ("fldCreatedWeld", "2026-12-01T00:00:00.000Z"), ("fldProject", "新疆新业气化炉"), ("fldMeters", 128.5)),
            RecordJson("recW2", ("fldDate", "2026-12-02T16:00:00.000Z"), ("fldCreatedWeld", "2026-12-01T00:00:00.000Z"), ("fldProject", "储罐"), ("fldMeters", 60.0))
        ];

        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "secret-token" });
        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var registry = new DataProviderRegistry([provider]);
        var dispatcher = new OperationDispatcher(new StubBridgeHost());

        // 1. 关键词跨表检索：命中 项目台账 + 焊接产量记录，过滤空表，并隔离 异常表 警告（不泄漏密钥）
        var keywordResult = ToJsonElement(await dispatcher.QuickLookupAsync(
            JsonSerializer.SerializeToElement(new { mode = "keyword", keyword = "新业气化炉" }),
            CancellationToken.None,
            registry));
        Assert.Equal("keyword", keywordResult.GetProperty("mode").GetString());
        Assert.Equal(3, keywordResult.GetProperty("scannedTableCount").GetInt32());
        Assert.Equal(2, keywordResult.GetProperty("matchedTableCount").GetInt32());
        Assert.Equal(2, keywordResult.GetProperty("matchedRecordCount").GetInt32());

        var kwGroups = keywordResult.GetProperty("groups").EnumerateArray().ToArray();
        Assert.Equal(["tblProj", "tblWeld"], kwGroups.Select(g => g.GetProperty("tableId").GetString() ?? "").ToArray());
        var warning = Assert.Single(keywordResult.GetProperty("warnings").EnumerateArray());
        Assert.Equal("tblBroken", warning.GetProperty("tableId").GetString());
        Assert.DoesNotContain("secret-token", warning.GetProperty("message").GetString()!);

        // 验证发送给 Teable 的 search 三元组格式（非单参数）
        var searchUris = server.RequestedUris.Where(u => u.Query.Contains("search=", StringComparison.Ordinal)).ToArray();
        Assert.NotEmpty(searchUris);
        Assert.All(searchUris, u =>
        {
            var values = HttpUtility.ParseQueryString(u.Query).GetValues("search");
            Assert.NotNull(values);
            Assert.Equal(3, values!.Length);
            Assert.Equal("新业气化炉", values[0]);
            Assert.Equal(string.Empty, values[1]);
            Assert.Equal("true", values[2]);
        });

        // 2. 按日期跨表查询：仅扫描含日期列且存在记录的表，优先使用 rawType=date（而非 createdTime），午夜时间戳格式化为 yyyy-MM-dd
        var dateResult = ToJsonElement(await dispatcher.QuickLookupAsync(
            JsonSerializer.SerializeToElement(new { mode = "date", startDate = "2026-12-04" }),
            CancellationToken.None,
            registry));
        Assert.Equal(2, dateResult.GetProperty("scannedTableCount").GetInt32()); // tblProj(createdTime) + tblWeld(date), 跳过 tblBroken(无日期)
        Assert.Equal(1, dateResult.GetProperty("matchedTableCount").GetInt32());
        var weldGroup = Assert.Single(dateResult.GetProperty("groups").EnumerateArray());
        Assert.Equal("tblWeld", weldGroup.GetProperty("tableId").GetString());
        Assert.Equal("日期", weldGroup.GetProperty("dateFieldName").GetString());
        var weldRow = Assert.Single(weldGroup.GetProperty("records").EnumerateArray());
        Assert.Equal("2026-12-04", weldRow.GetProperty("fldDate").GetString());

        // 3. 单表无日期字段时按日期查询应明确提示
        var noDateEx = await Assert.ThrowsAsync<InvalidOperationException>(() => dispatcher.QuickLookupAsync(
            JsonSerializer.SerializeToElement(new { mode = "date", tableId = "tblBroken", startDate = "2026-12-04" }),
            CancellationToken.None,
            registry));
        Assert.Contains("没有日期字段", noDateEx.Message);
    }

    private static JsonElement ToJsonElement(object value) =>
        JsonSerializer.SerializeToElement(value, WebJson);

    private static JsonObject FieldJson(string id, string name, string type, bool isPrimary = false) =>
        new()
        {
            ["id"] = id,
            ["name"] = name,
            ["type"] = type,
            ["isPrimary"] = isPrimary
        };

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
        public HashSet<string> FailingTables { get; } = new(StringComparer.Ordinal);
        public List<Uri> RequestedUris { get; } = [];
        public JsonArray Bases { get; set; } = [];
        public Dictionary<string, JsonArray> BaseTables { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonArray> Tables { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, JsonArray> Views { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, List<JsonObject>> Records { get; } = new(StringComparer.Ordinal);

        public HttpResponseMessage Send(HttpRequestMessage request)
        {
            var uri = request.RequestUri!;
            RequestedUris.Add(uri);

            if (ForceAuthFailure)
                return new(HttpStatusCode.Unauthorized)
                {
                    Content = new StringContent("{\"message\":\"Bearer saved-secret-token draft-secret-xyz secret-token unauthorized\"}")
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

                if (FailingTables.Contains(tableId))
                    return new(HttpStatusCode.InternalServerError)
                    {
                        Content = new StringContent("{\"message\":\"table error secret-token\"}")
                    };

                var qs = HttpUtility.ParseQueryString(uri.Query);
                var searchValues = qs.GetValues("search");
                if (searchValues is { Length: > 0 } && (searchValues.Length < 3 || searchValues[2] != "true"))
                    return new(HttpStatusCode.BadRequest) { Content = new StringContent("{\"message\":\"invalid search query\"}") };

                var filtered = FilterRecords(tableId, qs["filter"], searchValues?[0]);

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

        private List<JsonObject> FilterRecords(string tableId, string? filterJson, string? searchKeyword = null)
        {
            if (!Records.TryGetValue(tableId, out var list))
                return [];

            IEnumerable<JsonObject> query = list;
            if (!string.IsNullOrWhiteSpace(filterJson))
            {
                var filter = JsonNode.Parse(filterJson)!;
                var filterSet = filter["filterSet"]!.AsArray();
                var timeZone = TeableDataProvider.ResolveTimeZone("Asia/Shanghai");

                query = query.Where(rec =>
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
                });
            }

            if (!string.IsNullOrWhiteSpace(searchKeyword))
            {
                query = query.Where(rec =>
                {
                    var fields = rec["fields"]?.AsObject();
                    if (fields is null) return false;
                    return fields.Any(pair => pair.Value?.ToString().Contains(searchKeyword, StringComparison.OrdinalIgnoreCase) == true);
                });
            }

            return query.ToList();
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
