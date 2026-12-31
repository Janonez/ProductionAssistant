using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class GroupSubmissionBusinessDataReferenceInspectorTests
{
    [Fact]
    public void ResolveSourceModuleKey_maps_cutting_weld_and_notion_fill_without_hardcoded_ids()
    {
        var legacyMapping = new TeableQuerySettings(
            Enabled: true,
            Sources:
            [
                new TeableQuerySource("legacy-weld", "焊接产量记录", "生产数据 / 焊接", "tbl_weld_demo", []),
                new TeableQuerySource("legacy-cut", "下料产量记录", "生产数据 / 下料", "tbl_cut_demo", []),
                new TeableQuerySource("legacy-material", "原材料入库数据库", "生产数据 / 原材料", "tbl_mat_demo", [])
            ]);

        var businessBindings = new DatabaseSettings
        {
            Targets =
            [
                new DatabaseTargetSettings { Id = "legacy-weld", ModuleKey = "daily-weld-simulation" },
                new DatabaseTargetSettings { Id = "legacy-cut", ModuleKey = ProductionMessageKinds.CuttingModuleKey }
            ]
        };

        var notionFillCatalog = new DatabaseFillJobCatalog
        {
            Jobs =
            [
                new DatabaseFillJob { Id = "job-1", TargetDataSourceId = "legacy-material" }
            ]
        };

        var inspector = new GroupSubmissionBusinessDataReferenceInspector(
            null,
            businessBindings,
            legacyMapping,
            notionFillCatalog);

        Assert.Equal("daily-weld-simulation", inspector.ResolveSourceModuleKey("tbl_weld_demo"));
        Assert.Equal("production-message-cutting", inspector.ResolveSourceModuleKey("tbl_cut_demo"));
        Assert.Equal("notion_fill", inspector.ResolveSourceModuleKey("tbl_mat_demo"));
        Assert.Equal("notion_fill", inspector.ResolveSourceModuleKey("legacy-material"));
        Assert.Null(inspector.ResolveSourceModuleKey("tbl_unknown_custom"));
        Assert.Null(inspector.ResolveSourceModuleKey(""));
        Assert.Null(inspector.ResolveSourceModuleKey(null));
    }

    [Fact]
    public void ResolveSourceModuleKey_falls_back_to_material_table_name_when_no_notion_fill_job_exists()
    {
        var legacyMapping = new TeableQuerySettings(
            Enabled: true,
            Sources:
            [
                new TeableQuerySource("legacy-material", "原材料入库数据库", "生产数据 / 原材料", "tbl_mat_only", [])
            ]);

        var inspector = new GroupSubmissionBusinessDataReferenceInspector(
            null,
            new DatabaseSettings(),
            legacyMapping,
            new DatabaseFillJobCatalog());

        Assert.Equal("notion_fill", inspector.ResolveSourceModuleKey("tbl_mat_only"));
    }

    [Fact]
    public async Task PrepareRunAsync_populates_source_module_key_on_plan_items()
    {
        var provider = new StubDataProvider();
        var registry = new DataProviderRegistry([provider]);
        var profile = new DataConnectionProfile(
            ConnectionId: DataConnectionStore.DefaultTeableConnectionId,
            DisplayName: "Teable",
            ProviderType: "teable",
            Endpoint: "https://teable.example.com",
            Secret: "secret");

        var service = new GroupSubmissionPreflightService(
            registry,
            _ => profile,
            (_, _) => throw new InvalidOperationException("worker should not be called"),
            new GroupSubmissionPlanStore(),
            nowProvider: () => new DateTimeOffset(2026, 12, 15, 9, 0, 0, TimeSpan.FromHours(8)),
            sourceModuleKeyResolver: sourceId => sourceId == "tbl_cut" ? "production-message-cutting" : null);

        var config = new GroupSubmissionConfigurationView(
            Revision: 1,
            Businesses:
            [
                new GroupSubmissionBusiness(
                    Id: "biz-cut",
                    Name: "下料",
                    DataSource: new GroupSubmissionSource(
                        Value: "tbl_cut/fld_cut",
                        Label: "下料 · 下料（吨）",
                        SourceId: "tbl_cut",
                        FieldId: "fld_cut",
                        DateFieldId: "fld_date"),
                    Position: new GroupSubmissionPosition("unconfigured"))
            ],
            Rules: GroupSubmissionRules.Defaults(),
            HasBusiness: true,
            NextRunAt: null,
            DataOptions: [],
            Readiness: new GroupSubmissionReadiness(1, 0, 0, 1, 0, []));

        var result = await service.PrepareRunAsync(
            new GroupSubmissionPrepareRunRequest(TargetDate: "2026-12-14", Trigger: "manual"),
            config,
            new GroupSubmissionDocument("doc-1", 1),
            "https://docs.qq.com/sheet/demo",
            liveCatalog: null);

        Assert.Single(result.Items);
        Assert.Equal("production-message-cutting", result.Items[0].SourceModuleKey);
    }

    private sealed class StubDataProvider : IDataProvider
    {
        public string ProviderType => "teable";

        public ProviderCapabilities Capabilities => new(true, true, true, false);

        public Task<DataConnectionTestResult> TestConnectionAsync(
            DataConnectionProfile profile,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataConnectionTestResult(true, "ok"));

        public Task<DataCatalog> GetCatalogAsync(
            DataConnectionProfile profile,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataCatalog(profile.ConnectionId, profile.ProviderType, DateTimeOffset.UtcNow, []));

        public Task<DataQueryResult> QueryAsync(
            DataConnectionProfile profile,
            QueryDefinition query,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataQueryResult(
                true,
                "empty",
                "当日暂无记录",
                null,
                0,
                "吨",
                null,
                [],
                new DataQueryMetadata("stub", "2026-12-14", "Asia/Shanghai", 1, 1)));

        public Task<DataWriteResult> WriteAsync(
            DataConnectionProfile profile,
            DataWriteCommand command,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(new DataWriteResult(false, "not implemented"));
    }
}
