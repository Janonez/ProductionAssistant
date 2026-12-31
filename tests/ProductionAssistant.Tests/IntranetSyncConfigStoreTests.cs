using System.Text.Json;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class IntranetSyncConfigStoreTests
{
    [Fact]
    public void EnsureDefaultFileExists_creates_valid_yaml_with_locked_template()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pa-intranet-sync-tests", Guid.NewGuid().ToString("N"));
        var yamlPath = Path.Combine(tempDir, "intranet-sync.yaml");
        try
        {
            var createdPath = IntranetSyncConfigStore.EnsureDefaultFileExists(yamlPath);
            Assert.Equal(yamlPath, createdPath);
            Assert.True(File.Exists(yamlPath));

            var loaded = IntranetSyncConfigStore.Load(yamlPath);
            Assert.Equal(1, loaded.Version);
            Assert.True(loaded.Businesses.TryGetValue("cutting", out var cutting));
            Assert.NotNull(cutting);
            Assert.True(cutting!.Enabled);
            Assert.Equal("滨海公司-下料", cutting.DisplayName);
            Assert.Equal(["制造部日报管理", "滨海公司", "下料"], cutting.Target.ReportPath);
            Assert.Equal("c743293c-e539-4e11-8331-a006539ddef7", cutting.Target.EntryId);
            Assert.Equal(0, cutting.DateRule.OffsetDays);
            Assert.True(cutting.WritePolicy.SkipIfUnchanged);

            Assert.Collection(
                cutting.Fields,
                f => { Assert.Equal("L1", f.Cell); Assert.Equal("record.shift", f.Source); Assert.Equal("keep", f.OnEmpty); },
                f => { Assert.Equal("E7", f.Cell); Assert.Equal("project.workOrder", f.Source); Assert.Equal("keep", f.OnEmpty); },
                f => { Assert.Equal("F7", f.Cell); Assert.Equal("project.customer", f.Source); Assert.Equal("keep", f.OnEmpty); },
                f => { Assert.Equal("G7", f.Cell); Assert.Equal("record.n", f.Source); Assert.Equal("integer", f.Format); Assert.Equal("keep", f.OnEmpty); },
                f => { Assert.Equal("H7", f.Cell); Assert.Equal("record.w", f.Source); Assert.Equal("number:2", f.Format); Assert.Equal("fail", f.OnEmpty); });
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true);
        }
    }

    [Fact]
    public void Load_throws_readable_chinese_error_when_yaml_is_invalid()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pa-intranet-sync-tests", Guid.NewGuid().ToString("N"));
        var yamlPath = Path.Combine(tempDir, "intranet-sync.yaml");
        Directory.CreateDirectory(tempDir);
        try
        {
            File.WriteAllText(yamlPath, """
version: 1
businesses:
  cutting:
    enabled: true
    displayName: "下料"
    target:
      reportPath: ["制造部日报管理", "滨海公司", "下料"]
      entryId: "id"
      dateWidget: "REPORTDATE"
      queryButton: "#fr-btn-FORMSUBMIT0"
      submitButton: "#fr-btn-Submit"
    fields:
      - cell: "INVALID_CELL"
        source: "record.w"
        onEmpty: "fail"
""");

            var ex = Assert.Throws<InvalidOperationException>(() => IntranetSyncConfigStore.Load(yamlPath));
            Assert.Contains("无效单元格坐标", ex.Message);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true);
        }
    }

    [Fact]
    public void Legacy_teable_business_bindings_without_project_master_fields_deserialize_cleanly()
    {
        const string legacyJson = """
        {
          "ConfigVersion": 2,
          "ActiveTargetId": "tblXDCvRKaT11I8KOxq",
          "Targets": [
            {
              "ModuleKey": "production-message-cutting",
              "ModuleName": "生产消息 · 下料日报库",
              "Id": "tblXDCvRKaT11I8KOxq",
              "Name": "下料产量记录"
            }
          ]
        }
        """;

        var settings = JsonSerializer.Deserialize<DatabaseSettings>(legacyJson);
        Assert.NotNull(settings);
        Assert.Equal(string.Empty, settings!.ProjectMasterTableId);
        Assert.Equal(string.Empty, settings.ProjectMasterTableName);
        Assert.Empty(settings.ProjectFieldMappings);
        Assert.Single(settings.Targets);
    }

    [Fact]
    public void ResolveProjectMasterFields_supports_default_aliases_and_explicit_overrides()
    {
        DatabasePropertyOption[] defaultProps =
        [
            new("项目", "formula", Id: "fldProj"),
            new("工作令", "singleLineText", Id: "fldWo"),
            new("用户", "singleLineText", Id: "fldCust")
        ];

        var matched = ProductionMessageMapping.ResolveProjectMasterFields(defaultProps);
        Assert.Equal("fldProj", matched[ProductionMessageMapping.ProjectMasterRoles.ProjectName].Id);
        Assert.Equal("fldWo", matched[ProductionMessageMapping.ProjectMasterRoles.WorkOrder].Id);
        Assert.Equal("fldCust", matched[ProductionMessageMapping.ProjectMasterRoles.Customer].Id);

        DatabasePropertyOption[] customProps =
        [
            new("工程代号", "singleLineText", Id: "fldCustomProj"),
            new("生产令号", "singleLineText", Id: "fldCustomWo"),
            new("甲方单位", "singleLineText", Id: "fldCustomCust")
        ];

        var overridden = ProductionMessageMapping.ResolveProjectMasterFields(
            customProps,
            new Dictionary<string, string>(StringComparer.Ordinal)
            {
                [ProductionMessageMapping.ProjectMasterRoles.ProjectName] = "工程代号",
                [ProductionMessageMapping.ProjectMasterRoles.WorkOrder] = "fldCustomWo",
                [ProductionMessageMapping.ProjectMasterRoles.Customer] = "甲方单位"
            });

        Assert.Equal("fldCustomProj", overridden[ProductionMessageMapping.ProjectMasterRoles.ProjectName].Id);
        Assert.Equal("fldCustomWo", overridden[ProductionMessageMapping.ProjectMasterRoles.WorkOrder].Id);
        Assert.Equal("fldCustomCust", overridden[ProductionMessageMapping.ProjectMasterRoles.Customer].Id);
    }

    [Fact]
    public void CuttingIncrementalColumnSpecs_match_locked_teable_enums()
    {
        var shiftSpec = Assert.Single(ProductionMessageMapping.CuttingIncrementalColumnSpecs, s => s.ColumnName == "排班");
        Assert.Equal(["双班", "单班", "无"], shiftSpec.RequiredSelectOptions);

        var syncStatusSpec = Assert.Single(ProductionMessageMapping.CuttingIncrementalColumnSpecs, s => s.ColumnName == "同步状态");
        Assert.Equal(["未同步", "已同步", "同步失败", "状态未知"], syncStatusSpec.RequiredSelectOptions);

        var projectSpec = Assert.Single(ProductionMessageMapping.CuttingIncrementalColumnSpecs, s => s.ColumnName == "项目");
        Assert.Equal("manyOne", projectSpec.ExpectedRelationship);
    }
}
