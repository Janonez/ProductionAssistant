using System.Text;
using System.Text.RegularExpressions;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

/// <summary>读写本地 <c>intranet-sync.yaml</c> 规则配置（零外部 YAML 依赖）。</summary>
public static class IntranetSyncConfigStore
{
    public const string FileName = "intranet-sync.yaml";
    public const string DefaultCuttingEntryId = "c743293c-e539-4e11-8331-a006539ddef7";

    private static readonly Regex CellRegex = new(@"^[A-Z]{1,3}\d{1,5}$", RegexOptions.Compiled | RegexOptions.CultureInvariant);
    private static readonly IReadOnlySet<string> AllowedOnEmpty = new HashSet<string>(["keep", "clear", "fail"], StringComparer.Ordinal);

    public static string ConfigPath => Path.Combine(RuntimeEnvironment.DataDirectory, FileName);

    public static IntranetSyncConfig CreateDefaultConfig() => new()
    {
        Version = 1,
        Businesses = new Dictionary<string, IntranetSyncBusinessConfig>(StringComparer.Ordinal)
        {
            ["cutting"] = new IntranetSyncBusinessConfig
            {
                Enabled = true,
                DisplayName = "滨海公司-下料",
                Target = new IntranetSyncTargetConfig
                {
                    ReportPath = ["制造部日报管理", "滨海公司", "下料"],
                    EntryId = DefaultCuttingEntryId,
                    DateWidget = "REPORTDATE",
                    QueryButton = "#fr-btn-FORMSUBMIT0",
                    SubmitButton = "#fr-btn-Submit"
                },
                DateRule = new IntranetSyncDateRule { OffsetDays = 0 },
                WritePolicy = new IntranetSyncWritePolicy { SkipIfUnchanged = true },
                Fields =
                [
                    new IntranetSyncFieldMapping { Cell = "L1", Label = "班次", Source = "record.shift", OnEmpty = "keep" },
                    new IntranetSyncFieldMapping { Cell = "E7", Label = "工作令", Source = "project.workOrder", OnEmpty = "keep" },
                    new IntranetSyncFieldMapping { Cell = "F7", Label = "用户", Source = "project.customer", OnEmpty = "keep" },
                    new IntranetSyncFieldMapping { Cell = "G7", Label = "张数", Source = "record.n", Format = "integer", OnEmpty = "keep" },
                    new IntranetSyncFieldMapping { Cell = "H7", Label = "重量", Source = "record.w", Format = "number:2", OnEmpty = "fail" }
                ]
            }
        }
    };

    public static string EnsureDefaultFileExists(string? path = null)
    {
        var targetPath = ResolvePath(path);
        if (!File.Exists(targetPath))
        {
            Save(CreateDefaultConfig(), targetPath);
        }
        return targetPath;
    }

    public static IntranetSyncConfig Load(string? path = null)
    {
        var targetPath = EnsureDefaultFileExists(path);
        var lines = File.ReadAllLines(targetPath, Encoding.UTF8);
        var config = Parse(lines);
        Validate(config);
        return config;
    }

    public static void Save(IntranetSyncConfig config, string? path = null)
    {
        Validate(config);
        var targetPath = ResolvePath(path);
        var directory = Path.GetDirectoryName(targetPath);
        if (!string.IsNullOrWhiteSpace(directory))
            Directory.CreateDirectory(directory);

        var yaml = Serialize(config);
        var tempPath = targetPath + ".tmp";
        File.WriteAllText(tempPath, yaml, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        File.Move(tempPath, targetPath, overwrite: true);
    }

    private static string ResolvePath(string? path) =>
        string.IsNullOrWhiteSpace(path) ? ConfigPath : path;

    public static string Serialize(IntranetSyncConfig config)
    {
        var sb = new StringBuilder();
        sb.AppendLine($"version: {config.Version}");
        sb.AppendLine("businesses:");
        foreach (var (key, biz) in config.Businesses)
        {
            sb.AppendLine($"  {key}:");
            sb.AppendLine($"    enabled: {biz.Enabled.ToString().ToLowerInvariant()}");
            sb.AppendLine($"    displayName: {Quote(biz.DisplayName)}");
            sb.AppendLine("    target:");
            sb.AppendLine($"      reportPath: [{string.Join(", ", biz.Target.ReportPath.Select(Quote))}]");
            sb.AppendLine($"      entryId: {Quote(biz.Target.EntryId)}");
            sb.AppendLine($"      dateWidget: {Quote(biz.Target.DateWidget)}");
            sb.AppendLine($"      queryButton: {Quote(biz.Target.QueryButton)}");
            sb.AppendLine($"      submitButton: {Quote(biz.Target.SubmitButton)}");
            sb.AppendLine("    dateRule:");
            sb.AppendLine($"      offsetDays: {biz.DateRule.OffsetDays}");
            sb.AppendLine("    writePolicy:");
            sb.AppendLine($"      skipIfUnchanged: {biz.WritePolicy.SkipIfUnchanged.ToString().ToLowerInvariant()}");
            sb.AppendLine("    fields:");
            foreach (var field in biz.Fields)
            {
                sb.AppendLine($"      - cell: {Quote(field.Cell)}");
                sb.AppendLine($"        label: {Quote(field.Label)}");
                sb.AppendLine($"        source: {Quote(field.Source)}");
                if (!string.IsNullOrWhiteSpace(field.Format))
                    sb.AppendLine($"        format: {Quote(field.Format)}");
                sb.AppendLine($"        onEmpty: {Quote(field.OnEmpty)}");
            }
        }
        return sb.ToString();
    }

    private static IntranetSyncConfig Parse(IReadOnlyList<string> lines)
    {
        var config = new IntranetSyncConfig();
        string? currentSection = null;
        string? currentBusinessKey = null;
        IntranetSyncBusinessConfig? currentBusiness = null;
        string? currentSubSection = null;
        IntranetSyncFieldMapping? currentField = null;

        foreach (var rawLine in lines)
        {
            var lineWithoutComment = StripComment(rawLine);
            if (string.IsNullOrWhiteSpace(lineWithoutComment)) continue;

            var indent = CountIndent(lineWithoutComment);
            var trimmed = lineWithoutComment.Trim();

            if (indent == 0)
            {
                currentBusinessKey = null;
                currentBusiness = null;
                currentSubSection = null;
                currentField = null;

                var (k, v, hasValue) = SplitKeyValue(trimmed);
                if (!hasValue)
                {
                    if (k == "businesses") currentSection = "businesses";
                    else throw new InvalidOperationException($"intranet-sync.yaml 格式无效：未知顶级节「{k}」。");
                    continue;
                }

                currentSection = null;
                if (k == "version")
                {
                    if (!int.TryParse(v, out var ver))
                        throw new InvalidOperationException("intranet-sync.yaml 格式无效：version 必须为整数。");
                    config.Version = ver;
                }
                continue;
            }

            if (currentSection != "businesses")
                throw new InvalidOperationException($"intranet-sync.yaml 格式无效：第「{trimmed}」行不在 businesses 节内。");

            if (indent == 2)
            {
                var (k, _, hasValue) = SplitKeyValue(trimmed);
                if (hasValue || string.IsNullOrWhiteSpace(k))
                    throw new InvalidOperationException($"intranet-sync.yaml 格式无效：业务键「{trimmed}」格式错误。");
                currentBusinessKey = k;
                currentBusiness = new IntranetSyncBusinessConfig();
                config.Businesses[currentBusinessKey] = currentBusiness;
                currentSubSection = null;
                currentField = null;
                continue;
            }

            if (currentBusiness is null)
                throw new InvalidOperationException("intranet-sync.yaml 格式无效：缺少业务键定义。");

            if (indent == 4)
            {
                currentField = null;
                var (k, v, hasValue) = SplitKeyValue(trimmed);
                if (!hasValue)
                {
                    currentSubSection = k;
                    continue;
                }

                currentSubSection = null;
                switch (k)
                {
                    case "enabled":
                        currentBusiness.Enabled = ParseBool(v, "enabled");
                        break;
                    case "displayName":
                        currentBusiness.DisplayName = Unquote(v);
                        break;
                }
                continue;
            }

            if (indent == 6 && currentSubSection == "target")
            {
                var (k, v, hasValue) = SplitKeyValue(trimmed);
                if (!hasValue && k == "reportPath") continue;
                switch (k)
                {
                    case "reportPath":
                        currentBusiness.Target.ReportPath = ParseInlineArray(v);
                        break;
                    case "entryId":
                        currentBusiness.Target.EntryId = Unquote(v);
                        break;
                    case "dateWidget":
                        currentBusiness.Target.DateWidget = Unquote(v);
                        break;
                    case "queryButton":
                        currentBusiness.Target.QueryButton = Unquote(v);
                        break;
                    case "submitButton":
                        currentBusiness.Target.SubmitButton = Unquote(v);
                        break;
                }
                continue;
            }

            if (indent == 6 && currentSubSection == "dateRule")
            {
                var (k, v, _) = SplitKeyValue(trimmed);
                if (k == "offsetDays")
                {
                    if (!int.TryParse(v, out var offset))
                        throw new InvalidOperationException("intranet-sync.yaml 格式无效：offsetDays 必须为整数。");
                    currentBusiness.DateRule.OffsetDays = offset;
                }
                continue;
            }

            if (indent == 6 && currentSubSection == "writePolicy")
            {
                var (k, v, _) = SplitKeyValue(trimmed);
                if (k == "skipIfUnchanged")
                    currentBusiness.WritePolicy.SkipIfUnchanged = ParseBool(v, "skipIfUnchanged");
                continue;
            }

            if (currentSubSection == "fields" && indent >= 6)
            {
                if (trimmed.StartsWith("- ", StringComparison.Ordinal))
                {
                    currentField = new IntranetSyncFieldMapping();
                    currentBusiness.Fields.Add(currentField);
                    var remainder = trimmed[2..].Trim();
                    if (!string.IsNullOrEmpty(remainder))
                        ApplyFieldProperty(currentField, remainder);
                }
                else if (currentField is not null)
                {
                    ApplyFieldProperty(currentField, trimmed);
                }
            }
        }

        return config;
    }

    private static void ApplyFieldProperty(IntranetSyncFieldMapping field, string line)
    {
        var (k, v, hasValue) = SplitKeyValue(line);
        if (!hasValue) return;
        var val = Unquote(v);
        switch (k)
        {
            case "cell": field.Cell = val; break;
            case "label": field.Label = val; break;
            case "source": field.Source = val; break;
            case "format": field.Format = val; break;
            case "onEmpty": field.OnEmpty = val; break;
        }
    }

    public static void Validate(IntranetSyncConfig? config)
    {
        if (config is null)
            throw new InvalidOperationException("内网同步配置不能为空。");
        if (config.Version != 1)
            throw new InvalidOperationException($"内网同步配置版本不受支持（version={config.Version}，仅支持 1）。");
        if (config.Businesses.Count == 0)
            throw new InvalidOperationException("内网同步配置缺少 businesses 定义。");

        foreach (var (key, biz) in config.Businesses)
        {
            if (string.IsNullOrWhiteSpace(biz.DisplayName))
                throw new InvalidOperationException($"内网同步业务「{key}」缺少 displayName。");
            if (biz.Target.ReportPath.Count == 0)
                throw new InvalidOperationException($"内网同步业务「{key}」缺少 target.reportPath。");
            if (string.IsNullOrWhiteSpace(biz.Target.EntryId))
                throw new InvalidOperationException($"内网同步业务「{key}」缺少 target.entryId。");
            if (string.IsNullOrWhiteSpace(biz.Target.DateWidget) ||
                string.IsNullOrWhiteSpace(biz.Target.QueryButton) ||
                string.IsNullOrWhiteSpace(biz.Target.SubmitButton))
                throw new InvalidOperationException($"内网同步业务「{key}」缺少控件选择器配置。");
            if (biz.Fields.Count == 0)
                throw new InvalidOperationException($"内网同步业务「{key}」至少需要配置 1 个同步字段。");

            var seenCells = new HashSet<string>(StringComparer.Ordinal);
            foreach (var field in biz.Fields)
            {
                if (string.IsNullOrWhiteSpace(field.Cell) || !CellRegex.IsMatch(field.Cell))
                    throw new InvalidOperationException($"内网同步业务「{key}」存在无效单元格坐标「{field.Cell}」。");
                if (!seenCells.Add(field.Cell))
                    throw new InvalidOperationException($"内网同步业务「{key}」存在重复单元格坐标「{field.Cell}」。");
                if (string.IsNullOrWhiteSpace(field.Source))
                    throw new InvalidOperationException($"内网同步业务「{key}」单元格 {field.Cell} 缺少 source 映射。");
                if (!AllowedOnEmpty.Contains(field.OnEmpty))
                    throw new InvalidOperationException($"内网同步业务「{key}」单元格 {field.Cell} 的 onEmpty 值「{field.OnEmpty}」无效，仅支持 keep / clear / fail。");
            }
        }
    }

    private static string StripComment(string line)
    {
        var inSingle = false;
        var inDouble = false;
        for (var i = 0; i < line.Length; i++)
        {
            var c = line[i];
            if (c == '\'' && !inDouble) inSingle = !inSingle;
            else if (c == '"' && !inSingle && (i == 0 || line[i - 1] != '\\')) inDouble = !inDouble;
            else if (c == '#' && !inSingle && !inDouble) return line[..i];
        }
        return line;
    }

    private static int CountIndent(string line)
    {
        var count = 0;
        while (count < line.Length && line[count] == ' ') count++;
        return count;
    }

    private static (string Key, string Value, bool HasValue) SplitKeyValue(string trimmed)
    {
        var idx = trimmed.IndexOf(':');
        if (idx <= 0)
            throw new InvalidOperationException($"intranet-sync.yaml 格式无效：无法解析「{trimmed}」。");
        var key = trimmed[..idx].Trim();
        var rest = trimmed[(idx + 1)..].Trim();
        return (key, rest, rest.Length > 0);
    }

    private static List<string> ParseInlineArray(string raw)
    {
        var trimmed = raw.Trim();
        if (!trimmed.StartsWith('[') || !trimmed.EndsWith(']'))
            throw new InvalidOperationException($"intranet-sync.yaml 格式无效：数组「{raw}」须使用 [...] 格式。");
        var inner = trimmed[1..^1].Trim();
        if (string.IsNullOrEmpty(inner)) return [];
        return inner.Split(',').Select(item => Unquote(item.Trim())).Where(s => !string.IsNullOrEmpty(s)).ToList();
    }

    private static bool ParseBool(string raw, string fieldName) => raw.Trim().ToLowerInvariant() switch
    {
        "true" => true,
        "false" => false,
        _ => throw new InvalidOperationException($"intranet-sync.yaml 格式无效：{fieldName} 必须为 true 或 false。")
    };

    private static string Quote(string value) =>
        $"\"{(value ?? string.Empty).Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal)}\"";

    private static string Unquote(string value)
    {
        var trimmed = value.Trim();
        if (trimmed.Length >= 2 &&
            ((trimmed[0] == '"' && trimmed[^1] == '"') ||
             (trimmed[0] == '\'' && trimmed[^1] == '\'')))
        {
            trimmed = trimmed[1..^1];
        }
        return trimmed.Replace("\\\"", "\"", StringComparison.Ordinal).Replace("\\\\", "\\", StringComparison.Ordinal);
    }
}
