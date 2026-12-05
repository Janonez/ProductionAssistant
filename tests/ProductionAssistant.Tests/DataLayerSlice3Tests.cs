using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Web;
using ProductionAssistant.Data;
using ProductionAssistant.Services;
using Xunit;

public sealed class DataLayerSlice3Tests : IDisposable
{
    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private readonly string _tempRoot = Path.Combine(Path.GetTempPath(), "DataLayerSlice3Tests", Guid.NewGuid().ToString("N"));

    public DataLayerSlice3Tests()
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
    public void Definition_store_supports_crud_multi_metrics_on_same_table_validation_and_isolated_restart_persistence()
    {
        // 先写入一份旧版 teable-query-settings.json 与 teable-settings.json，确认全程零干扰
        var legacyMapping = new TeableQuerySettings(true,
        [
            new TeableQuerySource("legacy", "旧映射", "数据库 / 旧", "tblLegacy",
                [new TeableQueryField("date", "日期", "date", "fldLegacyDate", "date")])
        ]);
        TeableQuerySettingsStore.Save(legacyMapping);
        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "legacy-secret" });

        var storePath = Path.Combine(RuntimeEnvironment.DataDirectory, BusinessDataDefinitionStore.FileName);
        var store = new BusinessDataDefinitionStore(storePath);

        var plate = store.Create(new BusinessDataDefinitionDraft(
            Name: "板材入库量",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产管理",
            TableId: "tblMat",
            TableName: "原材料入库记录",
            ViewId: null,
            ViewName: null,
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldPlate",
            ValueFieldName: "板材",
            Aggregation: "sum",
            Unit: "吨",
            DecimalPlaces: 2));

        var section = store.Create(new BusinessDataDefinitionDraft(
            Name: "型材入库量",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产管理",
            TableId: "tblMat",
            TableName: "原材料入库记录",
            ViewId: "viwGrid",
            ViewName: "全部",
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldSection",
            ValueFieldName: "型材",
            Aggregation: "SUM",
            Unit: "吨",
            DecimalPlaces: 3));

        Assert.Equal("SUM", plate.Aggregation);
        Assert.Equal("Asia/Shanghai", plate.TimeZone);
        Assert.Equal(plate.TableId, section.TableId);
        Assert.NotEqual(plate.Id, section.Id);

        // 校验非法输入
        Assert.Throws<InvalidOperationException>(() => store.Create(new BusinessDataDefinitionDraft(
            Name: "板材入库量",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产管理",
            TableId: "tblMat",
            TableName: "原材料入库记录",
            ViewId: null,
            ViewName: null,
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldPlate",
            ValueFieldName: "板材",
            Aggregation: "SUM")));

        Assert.Throws<ArgumentException>(() => store.Create(new BusinessDataDefinitionDraft(
            Name: "缺少数值列",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产管理",
            TableId: "tblMat",
            TableName: "原材料入库记录",
            ViewId: null,
            ViewName: null,
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "",
            ValueFieldName: "",
            Aggregation: "AVG")));

        Assert.Throws<ArgumentException>(() => store.Create(new BusinessDataDefinitionDraft(
            Name: "非法小数位",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产管理",
            TableId: "tblMat",
            TableName: "原材料入库记录",
            ViewId: null,
            ViewName: null,
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldPlate",
            ValueFieldName: "板材",
            Aggregation: "SUM",
            DecimalPlaces: 9)));

        // 更新并重启重新读取
        var updatedPlate = store.Update(plate.Id, new BusinessDataDefinitionDraft(
            Name: "板材入库汇总",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产管理",
            TableId: "tblMat",
            TableName: "原材料入库记录",
            ViewId: null,
            ViewName: null,
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldPlate",
            ValueFieldName: "板材",
            Aggregation: "AVG",
            Unit: "千克",
            DecimalPlaces: 1));
        Assert.Equal("AVG", updatedPlate.Aggregation);
        Assert.Equal("千克", updatedPlate.Unit);

        var reloadedStore = new BusinessDataDefinitionStore(storePath);
        var list = reloadedStore.List();
        Assert.Equal(2, list.Count);
        Assert.Equal("板材入库汇总", reloadedStore.RequireById(plate.Id).Name);
        Assert.Equal("型材入库量", reloadedStore.RequireById(section.Id).Name);

        // 旧配置文件完全未受影响
        var legacyReloaded = TeableQuerySettingsStore.Load();
        Assert.Single(legacyReloaded.Sources);
        Assert.Equal("tblLegacy", legacyReloaded.Sources[0].TableId);
        Assert.Equal("legacy-secret", TeableSettingsStore.Load().Token);
    }

    [Fact]
    public void Delete_protection_blocks_referenced_definition_until_forced_and_missing_definition_throws()
    {
        var store = new BusinessDataDefinitionStore();
        var def = store.Create(new BusinessDataDefinitionDraft(
            Name: "焊接量",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产管理",
            TableId: "tblWeld",
            TableName: "焊接产量记录",
            ViewId: null,
            ViewName: null,
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldWeld",
            ValueFieldName: "焊接（吨）",
            Aggregation: "SUM",
            Unit: "吨"));

        var groupConfigPath = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName);
        File.WriteAllText(groupConfigPath, JsonSerializer.Serialize(new
        {
            revision = 1,
            businesses = new[]
            {
                new
                {
                    id = "biz_weld",
                    name = "每日焊接填报",
                    dataSource = new
                    {
                        value = def.Id,
                        label = def.Name,
                        sourceId = def.Id,
                        fieldId = def.ValueFieldId
                    }
                }
            }
        }));

        var registry = new DataProviderRegistry([new TeableDataProvider()]);
        var service = new BusinessDataDefinitionService(
            store,
            registry,
            _ => new DataConnectionProfile(DataConnectionStore.DefaultTeableConnectionId, "Teable", "teable", "https://teable.test", "tok"),
            [new GroupSubmissionBusinessDataReferenceInspector(groupConfigPath)]);

        var check = service.CheckReferences(def.Id);
        Assert.True(check.IsReferenced);
        var reference = Assert.Single(check.References);
        Assert.Equal("group-submission", reference.Module);
        Assert.Equal("每日焊接填报", reference.TargetName);

        var blocked = service.DeleteDefinition(def.Id, force: false);
        Assert.False(blocked.Deleted);
        Assert.True(blocked.BlockedByReferences);
        Assert.NotNull(service.GetDefinition(def.Id));

        var forced = service.DeleteDefinition(def.Id, force: true);
        Assert.True(forced.Deleted);
        Assert.Null(service.GetDefinition(def.Id));
        Assert.Throws<BusinessDataDefinitionNotFoundException>(() => service.RequireDefinition(def.Id));
    }

    [Fact]
    public async Task Catalog_validation_refreshes_renamed_columns_and_isolates_needs_rebind_per_definition()
    {
        var server = new FakeTeableServer();
        server.Bases = [new JsonObject { ["id"] = "bseMain", ["name"] = "生产中心_新版" }];
        server.BaseTables["bseMain"] = [new JsonObject { ["id"] = "tblMat", ["name"] = "原材料入库_新版" }];
        server.Tables["tblMat"] =
        [
            FieldJson("fldExtra", "新增备注列", "singleLineText"),
            FieldJson("fldDate", "入库业务日期", "date"),
            FieldJson("fldPlate", "板材重量", "number"),
            // fldSection 被改成了文本类型，导致型材入库量损坏，而板材入库量应正常并刷新显示名
            FieldJson("fldSection", "型材", "singleLineText")
        ];
        server.Views["tblMat"] =
        [
            new JsonObject { ["id"] = "viwCurrent", ["name"] = "有效视图_改名", ["type"] = "grid" }
        ];

        var store = new BusinessDataDefinitionStore();
        var plate = store.Create(new BusinessDataDefinitionDraft(
            Name: "板材入库量",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产中心",
            TableId: "tblMat",
            TableName: "原材料入库记录",
            ViewId: "viwCurrent",
            ViewName: "有效视图",
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldPlate",
            ValueFieldName: "板材",
            Aggregation: "SUM"));

        var section = store.Create(new BusinessDataDefinitionDraft(
            Name: "型材入库量",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产中心",
            TableId: "tblMat",
            TableName: "原材料入库记录",
            ViewId: null,
            ViewName: null,
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldSection",
            ValueFieldName: "型材",
            Aggregation: "SUM"));

        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var service = new BusinessDataDefinitionService(
            store,
            new DataProviderRegistry([provider]),
            _ => new DataConnectionProfile(DataConnectionStore.DefaultTeableConnectionId, "Teable", "teable", "https://teable.test", "secret-token"));

        var views = await service.ListWithValidationAsync();
        Assert.Equal(2, views.Count);

        var plateView = views.Single(v => v.Definition.Id == plate.Id);
        Assert.Equal(BindingHealthStatus.Valid, plateView.BindingStatus);
        Assert.Empty(plateView.Issues);
        Assert.Equal("生产中心_新版", plateView.Definition.NamespaceName);
        Assert.Equal("原材料入库_新版", plateView.Definition.TableName);
        Assert.Equal("有效视图_改名", plateView.Definition.ViewName);
        Assert.Equal("入库业务日期", plateView.Definition.DateFieldName);
        Assert.Equal("板材重量", plateView.Definition.ValueFieldName);
        // 已写回持久化文件
        Assert.Equal("板材重量", store.RequireById(plate.Id).ValueFieldName);

        var sectionView = views.Single(v => v.Definition.Id == section.Id);
        Assert.Equal(BindingHealthStatus.NeedsRebind, sectionView.BindingStatus);
        var issue = Assert.Single(sectionView.Issues);
        Assert.Equal("incompatible_value_field", issue.ReasonCode);
    }

    [Fact]
    public async Task Teable_server_aggregation_filters_asia_shanghai_day_returns_samples_and_handles_zero_rows()
    {
        var server = new FakeTeableServer();
        server.Tables["tblMat"] =
        [
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldPlate", "板材", "number")
        ];
        // 北京时间 2026-12-01（UTC 2026-11-30T16:00:00Z 至 2026-12-01T15:59:59Z）与前一日边界记录
        server.Records["tblMat"] =
        [
            RecordJson("recPrevDay", ("fldDate", "2026-11-30T15:59:59.000Z"), ("fldPlate", 999.0)),
            RecordJson("recDayStart", ("fldDate", "2026-11-30T16:00:00.000Z"), ("fldPlate", 12.5)),
            RecordJson("recDayMid", ("fldDate", "2026-12-01T02:30:00.000Z"), ("fldPlate", 7.5)),
            RecordJson("recDayEnd", ("fldDate", "2026-12-01T15:59:59.000Z"), ("fldPlate", 5.0)),
            RecordJson("recNextDay", ("fldDate", "2026-12-01T16:00:00.000Z"), ("fldPlate", 888.0))
        ];

        var provider = new TeableDataProvider(profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)));
        var profile = new DataConnectionProfile("teable-default", "Teable", "teable", "https://teable.test", "top-secret-token");

        // 1. 不带样本明细时：只走 row-count + aggregation，不拉取 /record
        var sumQuery = new QueryDefinition(
            "teable-default",
            "teable",
            "tblMat",
            ViewId: "viwToday",
            ProjectionFieldIds: ["fldDate", "fldPlate"],
            DateFilter: new QueryDateFilter("fldDate", new DateOnly(2026, 12, 1), new DateOnly(2026, 12, 1), "Asia/Shanghai"),
            Aggregation: new QueryAggregation("fldPlate", "SUM"),
            IncludeSampleRecords: false);

        var sumResult = await provider.QueryAsync(profile, sumQuery);
        Assert.True(sumResult.Succeeded, sumResult.Message);
        Assert.Equal("ok", sumResult.Status);
        Assert.Equal(25.0, sumResult.Value);
        Assert.Equal(3, sumResult.RowCount);
        Assert.Null(sumResult.SampleRecords);
        Assert.Equal("server_aggregation", sumResult.Metadata.ExecutionPath);
        Assert.DoesNotContain(server.RequestedUris, uri => uri.AbsolutePath.EndsWith("/record", StringComparison.Ordinal));

        // 核对 filter 参数使用了 Asia/Shanghai exactDate 与 viewId + field[sum][0]
        var aggUri = server.RequestedUris.Last(uri => uri.AbsolutePath.EndsWith("/aggregation", StringComparison.Ordinal));
        var qs = HttpUtility.ParseQueryString(aggUri.Query);
        Assert.Equal("fldPlate", qs["field[sum][0]"]);
        Assert.Equal("viwToday", qs["viewId"]);
        var filterNode = JsonNode.Parse(qs["filter"]!)!;
        Assert.Equal("exactDate", filterNode["filterSet"]![0]!["value"]!["mode"]!.GetValue<string>());
        Assert.Equal("2026-12-01T00:00:00+08:00", filterNode["filterSet"]![0]!["value"]!["exactDate"]!.GetValue<string>());
        Assert.Equal("Asia/Shanghai", filterNode["filterSet"]![0]!["value"]!["timeZone"]!.GetValue<string>());

        // 2. 带前 20 条样本预览（无 View 时必须显式传 ignoreViewQuery=true）
        var avgWithSamples = sumQuery with
        {
            ViewId = null,
            Aggregation = new QueryAggregation("fldPlate", "AVG"),
            IncludeSampleRecords = true,
            SampleLimit = 20
        };
        var avgResult = await provider.QueryAsync(profile, avgWithSamples);
        Assert.True(avgResult.Succeeded);
        Assert.Equal(25.0 / 3.0, avgResult.Value!.Value, 6);
        Assert.Equal(3, avgResult.RowCount);
        Assert.NotNull(avgResult.SampleRecords);
        Assert.Equal(3, avgResult.SampleRecords!.Count);
        Assert.Equal("2026-12-01", avgResult.SampleRecords[0].DateText);
        Assert.Equal(12.5, avgResult.SampleRecords[0].NumericValue);
        var recordUri = server.RequestedUris.Last(uri => uri.AbsolutePath.EndsWith("/record", StringComparison.Ordinal));
        Assert.Contains("ignoreViewQuery=true", recordUri.Query);
        Assert.Contains("fieldKeyType=id", recordUri.Query);
        Assert.Contains("projection=fldDate", recordUri.Query);
        Assert.Contains("projection=fldPlate", recordUri.Query);

        // 3. 0 记录语义：rowCount=0 时 value 必须为 null，严禁伪造为 0
        var emptyQuery = sumQuery with
        {
            DateFilter = new QueryDateFilter("fldDate", new DateOnly(2099, 1, 1), new DateOnly(2099, 1, 1), "Asia/Shanghai")
        };
        var emptyResult = await provider.QueryAsync(profile, emptyQuery);
        Assert.True(emptyResult.Succeeded);
        Assert.Equal("empty", emptyResult.Status);
        Assert.Equal(0, emptyResult.RowCount);
        Assert.Null(emptyResult.Value);
    }

    [Fact]
    public async Task Provider_fallback_paginates_across_pages_caps_at_limit_and_handles_http_fallback()
    {
        var server = new FakeTeableServer();
        server.Tables["tblBig"] =
        [
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldNum", "数量", "number")
        ];

        // 构造 250 条匹配记录（2026-12-02 北京时间），以 pageSize=100 分 3 页拉取
        var rows = new List<JsonObject>(250);
        for (var i = 1; i <= 250; i++)
        {
            rows.Add(RecordJson($"rec_{i:D4}", ("fldDate", "2026-12-02T01:00:00.000Z"), ("fldNum", (double)i)));
        }
        server.Records["tblBig"] = rows;
        // 模拟服务端聚合端点不可用（HTTP 501），触发自动降级至 provider_fallback
        server.ForceAggregationNotImplemented = true;

        var provider = new TeableDataProvider(
            profile => new TeableClient(profile.Endpoint, profile.Secret, new Handler(server.Send)),
            enableServerAggregation: true,
            maxPageSize: 100);
        var profile = new DataConnectionProfile("teable-default", "Teable", "teable", "https://teable.test", "tok");

        var query = new QueryDefinition(
            "teable-default",
            "teable",
            "tblBig",
            ViewId: null,
            ProjectionFieldIds: ["fldDate", "fldNum"],
            DateFilter: new QueryDateFilter("fldDate", new DateOnly(2026, 12, 2), new DateOnly(2026, 12, 2)),
            Aggregation: new QueryAggregation("fldNum", "SUM"),
            IncludeSampleRecords: true,
            SampleLimit: 20,
            MaxFallbackRows: 5000);

        var okResult = await provider.QueryAsync(profile, query);
        Assert.True(okResult.Succeeded, okResult.Message);
        Assert.Equal("provider_fallback", okResult.Metadata.ExecutionPath);
        Assert.Equal(250, okResult.RowCount);
        Assert.Equal(250 * 251 / 2.0, okResult.Value);
        Assert.Equal(20, okResult.SampleRecords!.Count);
        Assert.False(okResult.Truncated);

        // 刚好等于上限 250 时允许通过（探针确认无第 251 条）
        var exactCapResult = await provider.QueryAsync(profile, query with { MaxFallbackRows = 250 });
        Assert.True(exactCapResult.Succeeded);
        Assert.Equal(250, exactCapResult.RowCount);

        // 超过安全上限（例如上限 200 而匹配 250 条）必须显式报错中断，严禁静默截断
        var overCapResult = await provider.QueryAsync(profile, query with { MaxFallbackRows = 200 });
        Assert.False(overCapResult.Succeeded);
        Assert.Equal("row_limit_exceeded", overCapResult.Status);
        Assert.True(overCapResult.Truncated);
        Assert.Null(overCapResult.Value);

        // 验证默认 5,000 上限在 5,001 条时触发保护
        var largeServer = new FakeTeableServer();
        largeServer.Tables["tbl5k"] =
        [
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldNum", "数量", "number")
        ];
        largeServer.Records["tbl5k"] = Enumerable.Range(1, 5001)
            .Select(i => RecordJson($"rec5k_{i:D5}", ("fldDate", "2026-12-02T01:00:00.000Z"), ("fldNum", 1.0)))
            .ToList();
        var fallbackOnlyProvider = new TeableDataProvider(
            p => new TeableClient(p.Endpoint, p.Secret, new Handler(largeServer.Send)),
            enableServerAggregation: false,
            maxPageSize: 1000);
        var defaultCapHit = await fallbackOnlyProvider.QueryAsync(profile, query with { TableId = "tbl5k" });
        Assert.False(defaultCapHit.Succeeded);
        Assert.Equal("row_limit_exceeded", defaultCapHit.Status);
        Assert.True(defaultCapHit.Truncated);
        Assert.Contains("5000", defaultCapHit.Message);
    }

    [Fact]
    public async Task DataQueryService_handles_date_ranges_detail_mode_missing_definition_L3_rebind_and_secret_redaction()
    {
        var server = new FakeTeableServer();
        server.Bases = [new JsonObject { ["id"] = "bseMain", ["name"] = "生产管理" }];
        server.BaseTables["bseMain"] = [new JsonObject { ["id"] = "tblWeld", ["name"] = "焊接产量记录" }];
        server.Tables["tblWeld"] =
        [
            FieldJson("fldDate", "日期", "date"),
            FieldJson("fldWeld", "焊接（吨）", "number")
        ];
        server.Records["tblWeld"] =
        [
            RecordJson("rec1", ("fldDate", "2026-12-01T00:00:00.000Z"), ("fldWeld", 10.5)),
            RecordJson("rec2", ("fldDate", "2026-12-02T00:00:00.000Z"), ("fldWeld", 14.5)),
            RecordJson("rec3", ("fldDate", "2026-12-05T00:00:00.000Z"), ("fldWeld", 99.0))
        ];

        var store = new BusinessDataDefinitionStore();
        var def = store.Create(new BusinessDataDefinitionDraft(
            Name: "焊接量",
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            ProviderType: "teable",
            NamespaceId: "bseMain",
            NamespaceName: "生产管理",
            TableId: "tblWeld",
            TableName: "焊接产量记录",
            ViewId: null,
            ViewName: null,
            DateFieldId: "fldDate",
            DateFieldName: "日期",
            ValueFieldId: "fldWeld",
            ValueFieldName: "焊接（吨）",
            Aggregation: "MAX",
            Unit: "吨",
            DecimalPlaces: 2));

        var provider = new TeableDataProvider(p => new TeableClient(p.Endpoint, p.Secret, new Handler(server.Send)));
        var registry = new DataProviderRegistry([provider]);
        var secret = "teable_super_secret_token_xyz";
        DataConnectionProfile? Resolve(string id) =>
            new(id, "Teable", "teable", "https://teable.test", secret);

        var defService = new BusinessDataDefinitionService(store, registry, Resolve);
        var queryService = new DataQueryService(store, registry, Resolve, defService);

        // 1. 跨天区间聚合（含单位与小数位附加）
        var rangeResult = await queryService.QueryByDefinitionIdAsync(
            def.Id,
            new DateOnly(2026, 12, 1),
            includeSampleRecords: true,
            endDate: new DateOnly(2026, 12, 3));
        Assert.True(rangeResult.Succeeded, rangeResult.Message);
        Assert.Equal(14.5, rangeResult.Value);
        Assert.Equal(2, rangeResult.RowCount);
        Assert.Equal("吨", rangeResult.Unit);
        Assert.Equal(2, rangeResult.DecimalPlaces);
        Assert.Equal("2026-12-01..2026-12-03", rangeResult.Metadata.BusinessDate);
        Assert.Equal(2, rangeResult.SampleRecords!.Count);

        // 2. 明细查询模式
        var detailQuery = queryService.BuildQuery(def, new DateOnly(2026, 12, 1), new DateOnly(2026, 12, 3), detailMode: true);
        var detailResult = await queryService.ExecuteQueryAsync(detailQuery);
        Assert.True(detailResult.Succeeded);
        Assert.Equal("detail_records", detailResult.Metadata.ExecutionPath);
        Assert.Equal(2, detailResult.RowCount);
        Assert.Null(detailResult.Value);
        Assert.Equal(2, detailResult.Columns!.Count);
        Assert.Equal(2, detailResult.Records!.Count);

        // 3. 引用不存在的定义返回明确错误
        var missingResult = await queryService.QueryByDefinitionIdAsync("bdd_not_exists", new DateOnly(2026, 12, 1));
        Assert.False(missingResult.Succeeded);
        Assert.Equal("definition_not_found", missingResult.Status);
        Assert.Contains("已删除", missingResult.Message);

        // 4. L3 执行时字段被删除触发 NeedsRebind 精准诊断
        server.Tables["tblWeld"] = [FieldJson("fldDate", "日期", "date")]; // 删掉 fldWeld
        server.ForceErrorOnMissingField = true;
        var rebindResult = await queryService.QueryByDefinitionIdAsync(def.Id, new DateOnly(2026, 12, 1));
        Assert.False(rebindResult.Succeeded);
        Assert.Equal("needs_rebind", rebindResult.Status);
        Assert.Contains("焊接（吨）", rebindResult.Message);

        // 5. 错误脱敏：Token 绝不出现在异常/结果消息中
        server.ForceAuthFailure = true;
        var authFail = await queryService.QueryByDefinitionIdAsync(def.Id, new DateOnly(2026, 12, 1));
        Assert.False(authFail.Succeeded);
        Assert.DoesNotContain(secret, authFail.Message);
        Assert.DoesNotContain("teable_super_secret", authFail.Message);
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

    private static JsonObject RecordJson(string id, params (string FieldId, object? Value)[] values)
    {
        var fields = new JsonObject();
        foreach (var (fieldId, value) in values)
            fields[fieldId] = JsonSerializer.SerializeToNode(value);
        return new JsonObject { ["id"] = id, ["fields"] = fields };
    }

    private sealed class FakeTeableServer
    {
        public bool ForceAuthFailure;
        public bool ForceAggregationNotImplemented;
        public bool ForceErrorOnMissingField;
        public List<Uri> RequestedUris { get; } = [];
        public JsonArray Bases { get; set; } = [new JsonObject { ["id"] = "bseDefault", ["name"] = "生产管理" }];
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
                    Content = new StringContent("{\"message\":\"Bearer teable_super_secret_token_xyz failed\"}")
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
                    var projections = qs.GetValues("projection")?.ToHashSet(StringComparer.Ordinal);

                    var page = filtered.Skip(skip).Take(take).Select(rec =>
                    {
                        if (projections is null || projections.Count == 0)
                            return rec.DeepClone();

                        var projectedFields = new JsonObject();
                        var srcFields = rec["fields"]!.AsObject();
                        foreach (var fid in projections)
                        {
                            if (srcFields.TryGetPropertyValue(fid, out var val))
                                projectedFields[fid] = val?.DeepClone();
                        }
                        return new JsonObject
                        {
                            ["id"] = rec["id"]!.DeepClone(),
                            ["fields"] = projectedFields
                        };
                    }).ToArray();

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
            if (statFunc == "filled")
                return rows.Count(r => r["fields"]?[fieldId] is not null);
            if (statFunc == "count")
                return rows.Count;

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
