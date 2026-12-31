using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public static class ProductionMessageMapping
{
    private static readonly IReadOnlyDictionary<string, string[]> MappingAliases =
        new Dictionary<string, string[]>(StringComparer.Ordinal)
        {
            [ProductionMessageFields.Process] = ["工序", "动作", "工艺"],
            [ProductionMessageFields.Shift] = ["班次", "班组"],
            [ProductionMessageFields.Project] = ["项目号", "项目", "产品"],
            [ProductionMessageFields.Material] = ["材料", "材质", "规格"],
            [ProductionMessageFields.PieceCount] = ["张数", "件数", "数量", "件"],
            [ProductionMessageFields.Weight] = ["日模拟产量/吨", "下料（吨）", "下料量", "重量", "吨位"],
            [ProductionMessageFields.Unit] = ["单位"],
            [ProductionMessageFields.SheetInStock] = ["板材入库", "板材入库量", "板材"],
            [ProductionMessageFields.ProfileInStock] = ["型材入库", "型材入库量", "型材"],
            [ProductionMessageFields.Cutting] = ["下料量", "下料"],
            [ProductionMessageFields.Welding] = ["焊接量", "焊接"],
            [ProductionMessageFields.DailyOutput] = ["产出情况（套）", "产出（套）", "当日产出", "日产出", "当日产量"],
            [ProductionMessageFields.OutputSections] = ["产出情况（节）", "产出（节）", "产出节数", "产出", "完成节数", "节数", "出塔节数"],
            [ProductionMessageFields.RawMessage] = ["原始消息", "原文", "消息原文"],
            [ProductionMessageFields.MessageType] = ["消息类型", "类型"],
            [ProductionMessageFields.ParserVersion] = ["解析器版本", "解析版本"]
        };

    public static Dictionary<string, string> AutoMap(
        IReadOnlyList<DatabasePropertyOption> properties,
        ProductionMessageKind kind)
    {
        var mapping = new Dictionary<string, string>(StringComparer.Ordinal);
        var used = new HashSet<string>(StringComparer.Ordinal);
        foreach (var key in ProductionMessageFields.FieldsFor(kind)
                     .Concat([ProductionMessageFields.RawMessage,
                              ProductionMessageFields.MessageType,
                              ProductionMessageFields.ParserVersion]))
        {
            if (!MappingAliases.TryGetValue(key, out var aliases)) continue;
            var property = properties.FirstOrDefault(candidate =>
                !used.Contains(candidate.Name) &&
                aliases.Any(alias => string.Equals(candidate.Name, alias, StringComparison.Ordinal)));
            property ??= properties.FirstOrDefault(candidate =>
                !used.Contains(candidate.Name) &&
                aliases.Any(alias => candidate.Name.Contains(alias, StringComparison.OrdinalIgnoreCase)));
            if (property is null) continue;
            mapping[key] = property.Name;
            used.Add(property.Name);
        }
        return mapping;
    }

    public static class ProjectMasterRoles
    {
        public const string ProjectName = "projectName";
        public const string WorkOrder = "workOrder";
        public const string Customer = "customer";
        public const string Product = "product";
        public const string Status = "status";

        public static readonly IReadOnlyList<string> All =
            [ProjectName, WorkOrder, Customer, Product, Status];

        public static readonly IReadOnlySet<string> Required =
            new HashSet<string>([ProjectName, WorkOrder, Customer, Product], StringComparer.Ordinal);
    }

    public sealed record CuttingColumnSpec(
        string ColumnName,
        IReadOnlyList<string> AcceptedRawTypes,
        string? ExpectedRelationship = null,
        IReadOnlyList<string>? RequiredSelectOptions = null);

    public static readonly IReadOnlyList<CuttingColumnSpec> CuttingIncrementalColumnSpecs =
    [
        new("项目", ["link"], ExpectedRelationship: "manyOne"),
        new("排班", ["singleSelect"], RequiredSelectOptions: ["双班", "单班", "无"]),
        new("原始消息", ["longText", "singleLineText"]),
        new("同步状态", ["singleSelect"], RequiredSelectOptions: ["未同步", "已同步", "同步失败", "状态未知"]),
        new("同步说明", ["singleLineText", "longText"])
    ];

    private static readonly IReadOnlyDictionary<string, string[]> ProjectMasterAliases =
        new Dictionary<string, string[]>(StringComparer.Ordinal)
        {
            [ProjectMasterRoles.ProjectName] = ["项目", "项目名称", "项目简称", "项目名"],
            [ProjectMasterRoles.WorkOrder] = ["工作令", "工作令号", "令号"],
            [ProjectMasterRoles.Customer] = ["用户", "用户名称", "客户名称", "客户"],
            [ProjectMasterRoles.Product] = ["产品", "产品名称", "设备名称"],
            [ProjectMasterRoles.Status] = ["状态", "项目状态"]
        };

    public static Dictionary<string, DatabasePropertyOption> ResolveProjectMasterFields(
        IReadOnlyList<DatabasePropertyOption> properties,
        IReadOnlyDictionary<string, string>? explicitOverrides = null)
    {
        var resolved = new Dictionary<string, DatabasePropertyOption>(StringComparer.Ordinal);
        var used = new HashSet<string>(StringComparer.Ordinal);

        foreach (var role in ProjectMasterRoles.All)
        {
            if (explicitOverrides is null ||
                !explicitOverrides.TryGetValue(role, out var overrideKey) ||
                string.IsNullOrWhiteSpace(overrideKey))
            {
                continue;
            }

            var trimmed = overrideKey.Trim();
            var matched = properties.FirstOrDefault(p =>
                !used.Contains(p.Name) &&
                (string.Equals(p.Id, trimmed, StringComparison.Ordinal) ||
                 string.Equals(p.Name, trimmed, StringComparison.Ordinal)));
            if (matched is not null)
            {
                resolved[role] = matched;
                used.Add(matched.Name);
            }
        }

        foreach (var role in ProjectMasterRoles.All)
        {
            if (resolved.ContainsKey(role) || !ProjectMasterAliases.TryGetValue(role, out var aliases))
                continue;

            var matched = properties.FirstOrDefault(p =>
                !used.Contains(p.Name) &&
                aliases.Any(alias => string.Equals(p.Name, alias, StringComparison.Ordinal)));
            matched ??= properties.FirstOrDefault(p =>
                !used.Contains(p.Name) &&
                aliases.Any(alias => p.Name.Contains(alias, StringComparison.OrdinalIgnoreCase)));

            if (matched is not null)
            {
                resolved[role] = matched;
                used.Add(matched.Name);
            }
        }

        return resolved;
    }
}
