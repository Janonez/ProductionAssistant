using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace ProductionAssistant.Services;

public sealed record GroupSubmissionRules([property: JsonRequired] bool Automatic, string Time, int[] Weekdays,
    string MissingData, int RetryMinutes, string RetryUntil)
{
    public static GroupSubmissionRules Defaults() => new(false, "09:00", [1, 2, 3, 4, 5, 6, 0], "wait", 10, "18:00");
}

public sealed record GroupSubmissionSource(string Value, string Label, string SourceId, string FieldId);
public sealed record GroupSubmissionPositionSample(string Date, string Cell);
public sealed record GroupSubmissionSheetIdentity(string Template, string Sample);
public sealed record GroupSubmissionDateIdentity(string Format, int Span, int Offset);
public sealed record GroupSubmissionIdentityEvidence(string Date, string Address, string Sheet);
public sealed record GroupSubmissionCellIdentity(
    int Version,
    GroupSubmissionSheetIdentity Sheet,
    string Axis,
    GroupSubmissionDateIdentity Date,
    string[] CrossLabels,
    string[] PathLabels,
    GroupSubmissionIdentityEvidence Evidence);
public sealed record GroupSubmissionPosition(
    string Status,
    string? Mode = null,
    GroupSubmissionCellIdentity? Identity = null,
    string? Summary = null,
    string? Sheet = null,
    GroupSubmissionPositionSample? First = null,
    GroupSubmissionPositionSample? Second = null,
    string? Direction = null,
    int? Step = null,
    GroupSubmissionPositionSample[]? Preview = null,
    string? Range = null);
public sealed record GroupSubmissionPositionUpdate(string Id, GroupSubmissionPosition Position);
public sealed record GroupSubmissionBusiness(string Id, string Name, GroupSubmissionSource DataSource,
    GroupSubmissionPosition Position, string? DocumentId = null, int? DocumentRevision = null);
public sealed record GroupSubmissionDocument(string Id, int Revision);
public sealed record GroupSubmissionConfiguration([property: JsonRequired] long Revision,
    GroupSubmissionBusiness[] Businesses, GroupSubmissionRules Rules);
public sealed record GroupSubmissionConfigurationView(long Revision, GroupSubmissionBusiness[] Businesses,
    GroupSubmissionRules Rules, bool HasBusiness, DateTimeOffset? NextRunAt, IReadOnlyList<GroupSubmissionSource> DataOptions);
public sealed record GroupSubmissionSaveResult(GroupSubmissionConfigurationView? Configuration = null,
    string? Error = null, IReadOnlyDictionary<string, string>? FieldErrors = null, bool Conflict = false);

public sealed class GroupSubmissionConfigurationStore(string path, Action<string> diagnostic)
{
    public const string FileName = "group-submission-configuration.json";
    private const int MaxBatchSize = 50;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly Regex CellPattern = new(@"\A([A-Z]{1,3})([1-9][0-9]{0,6})\z", RegexOptions.CultureInvariant);
    private const string ConflictMessage = "配置已在其他窗口更新。请刷新后核对你的修改。";
    private const string DocumentConflictMessage = "文档配置已变化，请重新打开设置并核对填报位置。";
    private readonly AtomicJsonStore<GroupSubmissionConfiguration> _store = new(path,
        () => new(0, [], GroupSubmissionRules.Defaults()), IsValid, diagnostic);

    public GroupSubmissionConfigurationView Read(GroupSubmissionDocument? document, IReadOnlyList<GroupSubmissionSource> sources) =>
        Present(_store.Read(), document, sources);

    public GroupSubmissionSaveResult Save(JsonElement payload, GroupSubmissionDocument? document,
        IReadOnlyList<GroupSubmissionSource> sources)
    {
        if (payload.ValueKind != JsonValueKind.Object || !payload.TryGetProperty("revision", out var expected) ||
            expected.ValueKind != JsonValueKind.Number || !expected.TryGetInt64(out var revision) || revision < 0)
            return new(Error: "缺少有效的配置版本，请刷新后重试。", FieldErrors: new Dictionary<string, string> { ["revision"] = "配置版本无效。" });

        return _store.Update<GroupSubmissionSaveResult>(current =>
        {
            if (current.Revision != revision) return (null, new(Error: ConflictMessage, Conflict: true));

            var hasRules = payload.TryGetProperty("rules", out var rules);
            var hasBusiness = payload.TryGetProperty("business", out var business);
            var hasBusinesses = payload.TryGetProperty("businesses", out var businessesEl);
            var hasBusinessPositions = payload.TryGetProperty("businessPositions", out var positionsEl);
            var hasRemoval = payload.TryGetProperty("deleteBusinessId", out var removal);
            if (new[] { hasRules, hasBusiness, hasBusinesses, hasBusinessPositions, hasRemoval }.Count(value => value) != 1)
                return (null, new(Error: "请选择一项配置变更。"));

            var updated = current;
            var errors = new Dictionary<string, string>();
            if (hasRules)
            {
                var candidate = Deserialize<GroupSubmissionRules>(rules, errors, "rules");
                if (candidate is not null)
                {
                    ValidateRules(candidate, errors);
                    updated = current with { Rules = candidate };
                }
            }
            else if (hasBusiness)
            {
                if (!HasMatchingDocumentRevision(payload, document))
                    return (null, new(Error: DocumentConflictMessage, Conflict: true));

                var candidate = Deserialize<GroupSubmissionBusiness>(business, errors, "business");
                if (candidate is not null)
                {
                    var id = candidate.Id?.Trim() ?? "";
                    if (string.IsNullOrEmpty(id)) errors["business.id"] = "业务标识无效。";
                    var name = candidate.Name?.Trim();
                    if (string.IsNullOrEmpty(name)) errors["business.name"] = "请输入业务名称。";
                    else if (current.Businesses.Any(item => item.Id != id && string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase)))
                        errors["business.name"] = "业务名称已存在。";
                    var source = sources.FirstOrDefault(option => MatchesSource(option, candidate.DataSource));
                    if (source is null) errors["business.dataSource"] = "请选择可用的数据库表和字段。";

                    var existing = current.Businesses.FirstOrDefault(item => item.Id == id);
                    var canKeepInvalid = existing is not null && PresentPosition(existing, document).Status == "invalid";
                    var position = NormalizeSavePosition(candidate.Position, allowUnconfigured: true, allowInvalid: canKeepInvalid);
                    if (position is null) errors["business.position"] = "请录制有效的填报位置。";

                    if (errors.Count == 0)
                    {
                        candidate = new(id, name!, source!, position!, document!.Id, document.Revision);
                        var index = Array.FindIndex(current.Businesses, item => item.Id == id);
                        var businesses = current.Businesses.ToList();
                        if (index < 0) businesses.Add(candidate);
                        else businesses[index] = candidate;
                        updated = current with { Businesses = businesses.ToArray() };
                    }
                }
            }
            else if (hasBusinesses)
            {
                if (!HasMatchingDocumentRevision(payload, document))
                    return (null, new(Error: DocumentConflictMessage, Conflict: true));

                var candidates = Deserialize<GroupSubmissionBusiness[]>(businessesEl, errors, "businesses");
                if (candidates is not null)
                {
                    if (candidates.Length is < 1 or > MaxBatchSize)
                    {
                        errors["businesses"] = $"请提供 1 至 {MaxBatchSize} 个要添加的业务。";
                    }
                    else
                    {
                        var seenIds = new HashSet<string>(current.Businesses.Select(item => item.Id), StringComparer.Ordinal);
                        var seenNames = new HashSet<string>(current.Businesses.Select(item => item.Name.Trim()), StringComparer.OrdinalIgnoreCase);
                        var additions = new List<GroupSubmissionBusiness>(candidates.Length);
                        for (var i = 0; i < candidates.Length; i++)
                        {
                            var candidate = candidates[i];
                            if (candidate is null)
                            {
                                errors[$"businesses[{i}]"] = "业务条目无效。";
                                continue;
                            }
                            var id = candidate.Id?.Trim() ?? "";
                            if (string.IsNullOrEmpty(id) || !seenIds.Add(id))
                                errors[$"businesses[{i}].id"] = "业务标识无效或重复。";
                            var name = candidate.Name?.Trim() ?? "";
                            if (string.IsNullOrEmpty(name))
                                errors[$"businesses[{i}].name"] = "请输入业务名称。";
                            else if (!seenNames.Add(name))
                                errors[$"businesses[{i}].name"] = "业务名称已存在。";
                            var source = sources.FirstOrDefault(option => MatchesSource(option, candidate.DataSource));
                            if (source is null)
                                errors[$"businesses[{i}].dataSource"] = "请选择可用的数据库表和字段。";
                            var position = NormalizeSavePosition(candidate.Position, allowUnconfigured: true, allowInvalid: false);
                            if (position is null)
                                errors[$"businesses[{i}].position"] = "请提供有效的填报位置。";
                            if (errors.Count == 0)
                                additions.Add(new(id, name, source!, position!, document!.Id, document.Revision));
                        }
                        if (errors.Count == 0)
                            updated = current with { Businesses = [.. current.Businesses, .. additions] };
                    }
                }
            }
            else if (hasBusinessPositions)
            {
                if (!HasMatchingDocumentRevision(payload, document))
                    return (null, new(Error: DocumentConflictMessage, Conflict: true));

                var updates = Deserialize<GroupSubmissionPositionUpdate[]>(positionsEl, errors, "businessPositions");
                if (updates is not null)
                {
                    if (updates.Length is < 1 or > MaxBatchSize)
                    {
                        errors["businessPositions"] = $"请提供 1 至 {MaxBatchSize} 个业务位置。";
                    }
                    else
                    {
                        var existingById = current.Businesses.ToDictionary(item => item.Id, StringComparer.Ordinal);
                        var seenIds = new HashSet<string>(StringComparer.Ordinal);
                        var normalizedById = new Dictionary<string, GroupSubmissionPosition>(StringComparer.Ordinal);
                        for (var i = 0; i < updates.Length; i++)
                        {
                            var item = updates[i];
                            if (item is null)
                            {
                                errors[$"businessPositions[{i}]"] = "位置更新条目无效。";
                                continue;
                            }
                            var id = item.Id?.Trim() ?? "";
                            if (string.IsNullOrEmpty(id) || !seenIds.Add(id) || !existingById.ContainsKey(id))
                                errors[$"businessPositions[{i}].id"] = "找不到对应的业务或存在重复更新。";
                            var position = NormalizeConfiguredPosition(item.Position);
                            if (position is null)
                                errors[$"businessPositions[{i}].position"] = "请录制有效的填报位置。";
                            if (errors.Count == 0)
                                normalizedById[id] = position!;
                        }
                        if (errors.Count == 0)
                        {
                            var businesses = current.Businesses.Select(item =>
                                normalizedById.TryGetValue(item.Id, out var nextPos)
                                    ? item with { Position = nextPos, DocumentId = document!.Id, DocumentRevision = document.Revision }
                                    : item).ToArray();
                            updated = current with { Businesses = businesses };
                        }
                    }
                }
            }
            else if (removal.ValueKind != JsonValueKind.String || !current.Businesses.Any(item => item.Id == removal.GetString()))
                errors["deleteBusinessId"] = "找不到要删除的业务，请刷新后重试。";
            else
                updated = current with { Businesses = current.Businesses.Where(item => item.Id != removal.GetString()).ToArray() };

            if (errors.Count > 0) return (null, new(Error: "请检查标记的字段。", FieldErrors: errors));
            updated = updated with { Revision = checked(current.Revision + 1) };
            return (updated, new(Configuration: Present(updated, document, sources)));
        });
    }

    private static bool HasMatchingDocumentRevision(JsonElement payload, GroupSubmissionDocument? document) =>
        document is not null &&
        payload.TryGetProperty("documentRevision", out var expectedDocument) &&
        expectedDocument.ValueKind == JsonValueKind.Number &&
        expectedDocument.TryGetInt32(out var documentRevision) &&
        documentRevision == document.Revision;

    private static T? Deserialize<T>(JsonElement value, Dictionary<string, string> errors, string field) where T : class
    {
        try { if (value.Deserialize<T>(JsonOptions) is { } candidate) return candidate; }
        catch (JsonException ex)
        {
            if (ex.Path is { Length: > 2 } path && path.StartsWith("$."))
                field += "." + path[2..].Split('.', '[')[0];
        }
        errors[field] = "字段值无效。";
        return null;
    }

    private static bool MatchesSource(GroupSubmissionSource option, GroupSubmissionSource? candidate) =>
        candidate is not null && option.SourceId == candidate.SourceId && option.FieldId == candidate.FieldId;

    private static GroupSubmissionConfigurationView Present(GroupSubmissionConfiguration config, GroupSubmissionDocument? document,
        IReadOnlyList<GroupSubmissionSource> sources)
    {
        var businesses = config.Businesses.Select(item => item with { Position = PresentPosition(item, document) }).ToArray();
        var hasBusiness = businesses.Any(item => item.Position.Status == "configured" && sources.Any(source => MatchesSource(source, item.DataSource)));
        var nextRunAt = TencentSheetTaskScheduler.NextGroupSubmissionRun(config.Rules, hasBusiness, DateTimeOffset.Now, TimeZoneInfo.Local);
        return new(config.Revision, businesses, config.Rules, hasBusiness, nextRunAt, sources);
    }

    private static GroupSubmissionPosition PresentPosition(GroupSubmissionBusiness item, GroupSubmissionDocument? document)
    {
        if (item.Position is { Status: "unconfigured" })
            return new("unconfigured");
        if (item.Position is { Status: "invalid" } || IsLegacySamplePosition(item.Position))
            return new("invalid");
        var normalized = NormalizeConfiguredPosition(item.Position);
        if (normalized is null)
            return new("invalid");
        if (document is null || item.DocumentId != document.Id || item.DocumentRevision != document.Revision)
            return normalized with { Status = "invalid" };
        return normalized;
    }

    private static bool IsValid(GroupSubmissionConfiguration config)
    {
        if (config.Revision < 0 || config.Rules is null || config.Businesses is null) return false;
        var errors = new Dictionary<string, string>();
        ValidateRules(config.Rules, errors);
        if (errors.Count > 0) return false;
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        return config.Businesses.All(item => item is not null && !string.IsNullOrWhiteSpace(item.Id) && ids.Add(item.Id) &&
            !string.IsNullOrWhiteSpace(item.Name) && names.Add(item.Name.Trim()) && item.DataSource is { } source &&
            !string.IsNullOrWhiteSpace(source.SourceId) && !string.IsNullOrWhiteSpace(source.FieldId) &&
            !string.IsNullOrWhiteSpace(item.DocumentId) && item.DocumentRevision is >= 0 && IsValidStoredPosition(item.Position));
    }

    private static bool IsValidStoredPosition(GroupSubmissionPosition? position) =>
        position is { Status: "unconfigured" } or { Status: "invalid" } ||
        NormalizeConfiguredPosition(position) is not null ||
        IsLegacySamplePosition(position);

    private static bool IsLegacySamplePosition(GroupSubmissionPosition? position) =>
        position is { Status: "configured", Mode: null, First: not null, Second: not null };

    private static void ValidateRules(GroupSubmissionRules value, Dictionary<string, string> errors)
    {
        var validTime = TimeOnly.TryParseExact(value.Time, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var time);
        var validUntil = TimeOnly.TryParseExact(value.RetryUntil, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var until);
        if (!validTime) errors["rules.time"] = "请输入有效时间，格式为 HH:mm。";
        if (value.Weekdays is not { Length: > 0 } || value.Weekdays.Any(day => day is < 0 or > 6) || value.Weekdays.Distinct().Count() != value.Weekdays.Length)
            errors["rules.weekdays"] = "至少选择一个执行日，执行日不能重复。";
        if (value.MissingData is not ("wait" or "skip")) errors["rules.missingData"] = "请选择昨日数据没录完时的处理方式。";
        if (value.RetryMinutes <= 0) errors["rules.retryMinutes"] = "重试间隔必须为正整数。";
        if (!validUntil) errors["rules.retryUntil"] = "请输入有效时间，格式为 HH:mm。";
        else if (value.MissingData == "wait" && validTime && until <= time) errors["rules.retryUntil"] = "最晚时间必须晚于执行时间。";
    }

    private static GroupSubmissionPosition? NormalizeSavePosition(GroupSubmissionPosition? position, bool allowUnconfigured, bool allowInvalid)
    {
        if (allowUnconfigured && position is { Status: "unconfigured" })
            return new("unconfigured");
        if (allowInvalid && position is { Status: "invalid" })
            return new("invalid");
        return NormalizeConfiguredPosition(position);
    }

    private static GroupSubmissionPosition? NormalizeConfiguredPosition(GroupSubmissionPosition? position)
    {
        if (position is not { Status: "configured" }) return null;

        if (position.Mode == "identity")
        {
            if (position.Identity is not
                {
                    Version: 1,
                    Sheet: { } sheet,
                    Axis: "columns" or "rows",
                    Date: { } date,
                    CrossLabels: { } crossLabels,
                    PathLabels: { Length: > 0 } pathLabels,
                    Evidence: { } evidence
                })
                return null;

            if (string.IsNullOrWhiteSpace(sheet.Template) || string.IsNullOrWhiteSpace(sheet.Sample))
                return null;
            if (string.IsNullOrWhiteSpace(date.Format) || date.Span < 1 || date.Offset < 0 || date.Offset >= date.Span)
                return null;
            if (crossLabels.Any(string.IsNullOrWhiteSpace) || pathLabels.Any(string.IsNullOrWhiteSpace))
                return null;
            if (!DateOnly.TryParseExact(evidence.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _) ||
                ParseCell(evidence.Address?.Trim().ToUpperInvariant()) is null ||
                string.IsNullOrWhiteSpace(evidence.Sheet))
                return null;

            var cleanCross = crossLabels.Select(label => label.Trim()).ToArray();
            var cleanPath = pathLabels.Select(label => label.Trim()).ToArray();
            var cleanIdentity = new GroupSubmissionCellIdentity(
                1,
                new(sheet.Template.Trim(), sheet.Sample.Trim()),
                position.Identity.Axis,
                new(date.Format.Trim(), date.Span, date.Offset),
                cleanCross,
                cleanPath,
                new(evidence.Date, evidence.Address!.Trim().ToUpperInvariant(), evidence.Sheet.Trim()));

            var summary = string.IsNullOrWhiteSpace(position.Summary)
                ? FormatIdentitySummary(cleanPath, cleanCross)
                : position.Summary.Trim();

            return new("configured", Mode: "identity", Identity: cleanIdentity, Summary: summary);
        }

        if (position.Mode == "fixed")
        {
            if (string.IsNullOrWhiteSpace(position.Sheet) ||
                position is not { First: { } first, Second: { } second } ||
                !DateOnly.TryParseExact(first.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var firstDate) ||
                !DateOnly.TryParseExact(second.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var secondDate) ||
                ParseCell(first.Cell) is not { } start || ParseCell(second.Cell) is not { } end)
                return null;

            var days = secondDate.DayNumber - firstDate.DayNumber;
            if (days <= 0 || secondDate.DayNumber > DateOnly.MaxValue.DayNumber - 3) return null;
            var columns = end.Column - start.Column;
            var rows = end.Row - start.Row;
            var right = columns > 0 && columns % days == 0 && rows == 0;
            var down = rows > 0 && rows % days == 0 && columns == 0;
            if (!right && !down) return null;
            var step = (right ? columns : rows) / days;
            if (position.Direction != (right ? "right" : "down") || position.Step != step) return null;

            var preview = new GroupSubmissionPositionSample[3];
            for (var index = 1; index <= preview.Length; index++)
            {
                var column = end.Column + columns / days * index;
                var row = end.Row + rows / days * index;
                if (column > 16384 || row > 1048576) return null;
                var letters = "";
                for (; column > 0; column /= 26) letters = (char)('A' + --column % 26) + letters;
                preview[index - 1] = new(secondDate.AddDays(index).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), letters + row);
            }
            var summary = string.IsNullOrWhiteSpace(position.Summary) ? "按固定间隔定位" : position.Summary.Trim();
            return new(
                Status: "configured",
                Mode: "fixed",
                Summary: summary,
                Sheet: position.Sheet.Trim(),
                First: first,
                Second: second,
                Direction: position.Direction,
                Step: step,
                Preview: preview,
                Range: position.Range);
        }

        return null;
    }

    private static string FormatIdentitySummary(string[] pathLabels, string[] crossLabels)
    {
        var basePath = string.Join(" · ", pathLabels);
        return crossLabels.Length > 0 ? $"{basePath} · {string.Join(" / ", crossLabels)}" : basePath;
    }

    private static (int Column, int Row)? ParseCell(string? cell)
    {
        var match = CellPattern.Match(cell ?? "");
        if (!match.Success) return null;
        var column = match.Groups[1].Value.Aggregate(0, (value, letter) => value * 26 + letter - 'A' + 1);
        var row = int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
        return column <= 16384 && row <= 1048576 ? (column, row) : null;
    }
}
