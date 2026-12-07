using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using ProductionAssistant.Data;

namespace ProductionAssistant.Services;

public sealed record GroupSubmissionRules(
    [property: JsonRequired] bool Automatic,
    string Time,
    int[] Weekdays,
    string MissingData,
    int RetryMinutes,
    string RetryUntil,
    string BusinessDateMode = GroupSubmissionRules.DefaultBusinessDateMode,
    string ConflictPolicy = GroupSubmissionRules.DefaultConflictPolicy)
{
    public const string DefaultBusinessDateMode = "yesterday";
    public const string DefaultConflictPolicy = "ask";

    public static GroupSubmissionRules Defaults() => new(
        false,
        "09:00",
        [1, 2, 3, 4, 5, 6, 0],
        "wait",
        10,
        "18:00",
        DefaultBusinessDateMode,
        DefaultConflictPolicy);
}

public sealed record GroupSubmissionSource(
    string Value,
    string Label,
    string SourceId,
    string FieldId,
    string? ConnectionId = null,
    string? ProviderType = null,
    string? NamespaceId = null,
    string? NamespaceName = null,
    string? TableName = null,
    string? FieldName = null,
    string? DateFieldId = null,
    string? DateFieldName = null,
    string? FieldType = null,
    string? Aggregation = null,
    string? ViewId = null,
    string? ViewName = null);
public sealed record GroupSubmissionCatalogField(
    string FieldId,
    string DisplayName,
    string FieldType,
    bool IsNumeric,
    bool IsDate);
public sealed record GroupSubmissionCatalogView(
    string ViewId,
    string DisplayName);
public sealed record GroupSubmissionCatalogTable(
    string TableId,
    string TableName,
    string NamespaceId,
    string NamespaceName,
    IReadOnlyList<GroupSubmissionCatalogField> Fields,
    IReadOnlyList<GroupSubmissionCatalogField> DateFields,
    IReadOnlyList<GroupSubmissionCatalogView> Views);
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
public sealed record GroupSubmissionPositionPermission(
    string Status,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Reason = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Message = null);
public sealed record GroupSubmissionPositionError(
    string Code,
    string Message);
public sealed record GroupSubmissionPositionVerification(
    string Status,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Sheet = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? FirstDate = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? LastDate = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? FirstAddress = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? LastAddress = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SpacingText = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? MatchedDays = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? TotalDaysInMonth = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string[]? MissingDates = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? CrossMonthVerified = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GroupSubmissionPositionPermission? Permission = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GroupSubmissionPositionError? Error = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? CheckedAt = null);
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
    string? Range = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GroupSubmissionPositionVerification? Verification = null);
public sealed record GroupSubmissionPositionUpdate(string Id, GroupSubmissionPosition Position);
public sealed record GroupSubmissionBusiness(
    string Id,
    string Name,
    GroupSubmissionSource DataSource,
    GroupSubmissionPosition Position,
    string? DocumentId = null,
    int? DocumentRevision = null,
    string? DataSourceStatus = null,
    string? DataSourceMessage = null);
public sealed record GroupSubmissionDocument(string Id, int Revision);
public sealed record GroupSubmissionConfiguration([property: JsonRequired] long Revision,
    GroupSubmissionBusiness[] Businesses, GroupSubmissionRules Rules);
public sealed record GroupSubmissionCatalogContext(
    IReadOnlyList<GroupSubmissionSource> Sources,
    string CatalogStatus = "ready",
    string? CatalogError = null,
    string? ConnectionName = null,
    DataCatalog? LiveCatalog = null,
    IReadOnlySet<string>? VisibleTableIds = null,
    TeableQuerySettings? LegacyMapping = null,
    IReadOnlyList<GroupSubmissionCatalogTable>? CatalogTables = null);
public sealed record GroupSubmissionReadinessIssue(
    string Scope,
    string Code,
    string Message,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? BusinessId = null);
public sealed record GroupSubmissionReadiness(
    int TotalBusinesses,
    int RunnableBusinesses,
    int NeedsRebindCount,
    int NeedsPositionCount,
    int VerificationErrorCount,
    GroupSubmissionReadinessIssue[] Issues);
public sealed record GroupSubmissionConfigurationView(
    long Revision,
    GroupSubmissionBusiness[] Businesses,
    GroupSubmissionRules Rules,
    bool HasBusiness,
    DateTimeOffset? NextRunAt,
    IReadOnlyList<GroupSubmissionSource> DataOptions,
    GroupSubmissionReadiness Readiness,
    string CatalogStatus = "ready",
    string? CatalogError = null,
    string? ConnectionName = null,
    IReadOnlyList<GroupSubmissionCatalogTable>? CatalogTables = null);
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
        Read(document, new GroupSubmissionCatalogContext(sources));

    public GroupSubmissionConfigurationView Read(GroupSubmissionDocument? document, GroupSubmissionCatalogContext catalog)
    {
        var current = _store.Read();
        if (catalog.CatalogStatus == "ready" &&
            File.Exists(path) &&
            current.Businesses.Any(item => TryResolveLiveSource(item.DataSource, catalog) is { } resolved && resolved != item.DataSource))
        {
            current = _store.Update<GroupSubmissionConfiguration>(latest =>
            {
                var changed = false;
                var refreshed = new GroupSubmissionBusiness[latest.Businesses.Length];
                for (var i = 0; i < latest.Businesses.Length; i++)
                {
                    var item = latest.Businesses[i];
                    var resolved = TryResolveLiveSource(item.DataSource, catalog);
                    if (resolved is not null && resolved != item.DataSource)
                    {
                        refreshed[i] = item with { DataSource = resolved, DataSourceStatus = null, DataSourceMessage = null };
                        changed = true;
                    }
                    else
                    {
                        refreshed[i] = item;
                    }
                }

                if (!changed)
                    return (null, latest);

                var next = latest with { Businesses = refreshed };
                return (next, next);
            });
        }

        return Present(current, document, catalog);
    }

    public GroupSubmissionSaveResult Save(JsonElement payload, GroupSubmissionDocument? document,
        IReadOnlyList<GroupSubmissionSource> sources) =>
        Save(payload, document, new GroupSubmissionCatalogContext(sources));

    public GroupSubmissionSaveResult Save(JsonElement payload, GroupSubmissionDocument? document,
        GroupSubmissionCatalogContext catalog)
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
            var hasBatchRemoval = payload.TryGetProperty("deleteBusinessIds", out var batchRemovalEl);
            if (new[] { hasRules, hasBusiness, hasBusinesses, hasBusinessPositions, hasRemoval, hasBatchRemoval }.Count(value => value) != 1)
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
                    var source = catalog.CatalogStatus == "ready"
                        ? ResolveSourceForSave(candidate.DataSource, catalog)
                        : null;
                    if (catalog.CatalogStatus != "ready")
                        errors["business.dataSource"] = catalog.CatalogError ?? "请先在全局设置中配置数据库连接并刷新数据源。";
                    else if (source is null)
                        errors["business.dataSource"] = "请选择可用的数据库表和字段。";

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
                            var source = catalog.CatalogStatus == "ready"
                                ? ResolveSourceForSave(candidate.DataSource, catalog)
                                : null;
                            if (catalog.CatalogStatus != "ready")
                                errors[$"businesses[{i}].dataSource"] = catalog.CatalogError ?? "请先在全局设置中配置数据库连接并刷新数据源。";
                            else if (source is null)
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
            else if (hasRemoval)
            {
                if (removal.ValueKind != JsonValueKind.String || !current.Businesses.Any(item => item.Id == removal.GetString()))
                    errors["deleteBusinessId"] = "找不到要删除的业务，请刷新后重试。";
                else
                    updated = current with { Businesses = current.Businesses.Where(item => item.Id != removal.GetString()).ToArray() };
            }
            else if (hasBatchRemoval)
            {
                if (batchRemovalEl.ValueKind != JsonValueKind.Array || batchRemovalEl.GetArrayLength() is < 1 or > MaxBatchSize)
                {
                    errors["deleteBusinessIds"] = $"请提供 1 至 {MaxBatchSize} 个要删除的业务。";
                }
                else
                {
                    var existingIds = current.Businesses.Select(item => item.Id).ToHashSet(StringComparer.Ordinal);
                    var seenIds = new HashSet<string>(StringComparer.Ordinal);
                    var invalid = false;
                    foreach (var el in batchRemovalEl.EnumerateArray())
                    {
                        var id = el.ValueKind == JsonValueKind.String ? el.GetString()?.Trim() ?? "" : "";
                        if (string.IsNullOrEmpty(id) || !seenIds.Add(id) || !existingIds.Contains(id))
                        {
                            invalid = true;
                            break;
                        }
                    }

                    if (invalid)
                        errors["deleteBusinessIds"] = "找不到要删除的业务，请刷新后重试。";
                    else
                        updated = current with { Businesses = current.Businesses.Where(item => !seenIds.Contains(item.Id)).ToArray() };
                }
            }

            if (errors.Count > 0) return (null, new(Error: "请检查标记的字段。", FieldErrors: errors));
            updated = updated with { Revision = checked(current.Revision + 1) };
            return (updated, new(Configuration: Present(updated, document, catalog)));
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

    private static GroupSubmissionSource? ResolveSourceForSave(GroupSubmissionSource? candidate, GroupSubmissionCatalogContext catalog)
    {
        if (candidate is null) return null;
        var matched = catalog.Sources.FirstOrDefault(option => MatchesSource(option, candidate));
        return matched is null ? null : ApplySourceCustomizations(matched, candidate, catalog);
    }

    private static GroupSubmissionSource? TryResolveLiveSource(GroupSubmissionSource? stored, GroupSubmissionCatalogContext catalog)
    {
        if (stored is null) return null;
        var direct = catalog.Sources.FirstOrDefault(option => MatchesSource(option, stored));
        if (direct is not null)
            return ApplySourceCustomizations(direct, stored, catalog);

        if (catalog.LegacyMapping is not null)
        {
            var legacySource = catalog.LegacyMapping.Sources.FirstOrDefault(s =>
                string.Equals(s.Id, stored.SourceId, StringComparison.Ordinal));
            var legacyField = legacySource?.Fields.FirstOrDefault(f =>
                string.Equals(f.Id, stored.FieldId, StringComparison.Ordinal));
            if (legacySource is not null && legacyField is not null &&
                !string.IsNullOrWhiteSpace(legacySource.TableId) && !string.IsNullOrWhiteSpace(legacyField.TeableId))
            {
                var migrated = catalog.Sources.FirstOrDefault(option =>
                    string.Equals(option.SourceId, legacySource.TableId, StringComparison.Ordinal) &&
                    string.Equals(option.FieldId, legacyField.TeableId, StringComparison.Ordinal));
                return migrated is null ? null : ApplySourceCustomizations(migrated, stored, catalog);
            }
        }

        return null;
    }

    private static GroupSubmissionSource ApplySourceCustomizations(
        GroupSubmissionSource option,
        GroupSubmissionSource candidate,
        GroupSubmissionCatalogContext catalog)
    {
        var aggregation = BusinessDataAggregations.TryNormalize(candidate.Aggregation, out var normalizedAgg)
            ? normalizedAgg
            : option.Aggregation;

        var dateFieldId = option.DateFieldId;
        var dateFieldName = option.DateFieldName;
        var viewId = option.ViewId;
        var viewName = option.ViewName;

        var liveTable = catalog.LiveCatalog?.Namespaces
            .SelectMany(ns => ns.Tables)
            .FirstOrDefault(t => string.Equals(t.TableId, option.SourceId, StringComparison.Ordinal));

        if (liveTable is not null)
        {
            if (!string.IsNullOrWhiteSpace(candidate.DateFieldId))
            {
                var requestedDate = liveTable.Fields.FirstOrDefault(f =>
                    string.Equals(f.FieldId, candidate.DateFieldId.Trim(), StringComparison.Ordinal) && f.IsDate);
                if (requestedDate is not null)
                {
                    dateFieldId = requestedDate.FieldId;
                    dateFieldName = requestedDate.DisplayName;
                }
            }

            if (!string.IsNullOrWhiteSpace(candidate.ViewId))
            {
                var requestedView = liveTable.Views.FirstOrDefault(v =>
                    string.Equals(v.ViewId, candidate.ViewId.Trim(), StringComparison.Ordinal));
                if (requestedView is not null)
                {
                    viewId = requestedView.ViewId;
                    viewName = requestedView.DisplayName;
                }
                else
                {
                    viewId = null;
                    viewName = null;
                }
            }
            else
            {
                viewId = null;
                viewName = null;
            }
        }

        return option with
        {
            Aggregation = aggregation,
            DateFieldId = dateFieldId,
            DateFieldName = dateFieldName,
            ViewId = viewId,
            ViewName = viewName
        };
    }

    private static (GroupSubmissionSource DataSource, string Status, string? Message) ResolveDataSourceState(
        GroupSubmissionSource stored,
        GroupSubmissionCatalogContext catalog)
    {
        if (catalog.CatalogStatus != "ready")
            return (stored, "unverified", null);

        var matched = TryResolveLiveSource(stored, catalog);
        if (matched is not null)
            return (matched, "valid", null);

        return (stored, "needs_rebind", DiagnoseMissingSource(stored, catalog));
    }

    private static string DiagnoseMissingSource(GroupSubmissionSource stored, GroupSubmissionCatalogContext catalog)
    {
        if (catalog.LiveCatalog is null)
            return "原数据来源已删除或不可用，请重新选择。";

        var targetTableId = stored.SourceId;
        var targetFieldId = stored.FieldId;
        string? legacyTableName = null;
        string? legacyFieldName = null;

        if (catalog.LegacyMapping is not null)
        {
            var legacySource = catalog.LegacyMapping.Sources.FirstOrDefault(s =>
                string.Equals(s.Id, stored.SourceId, StringComparison.Ordinal));
            var legacyField = legacySource?.Fields.FirstOrDefault(f =>
                string.Equals(f.Id, stored.FieldId, StringComparison.Ordinal));
            if (legacySource is not null && legacyField is not null &&
                !string.IsNullOrWhiteSpace(legacySource.TableId) && !string.IsNullOrWhiteSpace(legacyField.TeableId))
            {
                targetTableId = legacySource.TableId;
                targetFieldId = legacyField.TeableId;
                legacyTableName = legacySource.Name;
                legacyFieldName = legacyField.Name;
            }
        }

        var liveTable = catalog.LiveCatalog.Namespaces
            .SelectMany(ns => ns.Tables)
            .FirstOrDefault(t => string.Equals(t.TableId, targetTableId, StringComparison.Ordinal));
        if (liveTable is null)
        {
            var tableName = FirstNonEmpty(stored.TableName, legacyTableName, ExtractLabelPart(stored.Label, 0), targetTableId);
            return $"原数据表「{tableName}」已删除或不可访问，请重新选择数据来源。";
        }

        if (catalog.VisibleTableIds is not null && !catalog.VisibleTableIds.Contains(liveTable.TableId))
            return $"原数据表「{liveTable.DisplayName}」当前未在可见范围内，请重新选择数据来源。";

        var liveField = liveTable.Fields.FirstOrDefault(f =>
            string.Equals(f.FieldId, targetFieldId, StringComparison.Ordinal));
        if (liveField is null)
        {
            var fieldName = FirstNonEmpty(stored.FieldName, legacyFieldName, ExtractLabelPart(stored.Label, 1), targetFieldId);
            return $"表「{liveTable.DisplayName}」的原字段「{fieldName}」已删除，请重新选择数据来源。";
        }

        if (!liveField.IsNumeric || string.Equals(liveField.RawType, "autoNumber", StringComparison.OrdinalIgnoreCase))
            return $"表「{liveTable.DisplayName}」的字段「{liveField.DisplayName}」类型已变更，不支持数值填报，请重新选择。";

        return "原数据来源已删除或不可用，请重新选择。";
    }

    private static string? ExtractLabelPart(string? label, int index)
    {
        if (string.IsNullOrWhiteSpace(label)) return null;
        var parts = label.Split(" · ", StringSplitOptions.TrimEntries);
        return parts.Length >= 2 && index < parts.Length && !string.IsNullOrWhiteSpace(parts[index])
            ? parts[index]
            : null;
    }

    private static string FirstNonEmpty(params string?[] candidates)
    {
        foreach (var candidate in candidates)
        {
            if (!string.IsNullOrWhiteSpace(candidate))
                return candidate.Trim();
        }
        return string.Empty;
    }

    private static GroupSubmissionConfigurationView Present(GroupSubmissionConfiguration config, GroupSubmissionDocument? document,
        GroupSubmissionCatalogContext catalog)
    {
        var businesses = config.Businesses.Select(item =>
        {
            var (resolvedSource, status, message) = ResolveDataSourceState(item.DataSource, catalog);
            return item with
            {
                DataSource = resolvedSource,
                Position = PresentPosition(item, document),
                DataSourceStatus = status,
                DataSourceMessage = message
            };
        }).ToArray();
        var readiness = BuildReadiness(document, catalog, businesses);
        var hasBusiness = readiness.RunnableBusinesses > 0;
        var nextRunAt = TencentSheetTaskScheduler.NextGroupSubmissionRun(config.Rules, hasBusiness, DateTimeOffset.Now, TimeZoneInfo.Local);
        return new(
            config.Revision,
            businesses,
            config.Rules,
            hasBusiness,
            nextRunAt,
            catalog.Sources,
            readiness,
            catalog.CatalogStatus,
            catalog.CatalogError,
            catalog.ConnectionName,
            catalog.CatalogTables);
    }

    private static GroupSubmissionReadiness BuildReadiness(
        GroupSubmissionDocument? document,
        GroupSubmissionCatalogContext catalog,
        GroupSubmissionBusiness[] businesses)
    {
        var issues = new List<GroupSubmissionReadinessIssue>();
        if (document is null)
            issues.Add(new("connection", "DocumentUnconfigured", "尚未绑定目标文档，请先在网页配置中连接腾讯文档。"));

        if (catalog.CatalogStatus is "unconfigured" or "error")
        {
            var catalogMessage = !string.IsNullOrWhiteSpace(catalog.CatalogError)
                ? catalog.CatalogError.Trim()
                : catalog.CatalogStatus == "unconfigured"
                    ? "尚未配置数据库连接，请先在全局设置中配置并刷新数据源。"
                    : "数据源目录不可用，请检查数据库连接后刷新。";
            issues.Add(new("catalog", "CatalogUnavailable", catalogMessage));
        }

        if (businesses.Length == 0)
            issues.Add(new("business", "NoBusinesses", "尚未添加填报业务，请先添加业务并录制填报位置。"));

        var runnableBusinesses = 0;
        var needsRebindCount = 0;
        var needsPositionCount = 0;
        var verificationErrorCount = 0;

        foreach (var item in businesses)
        {
            var isSourceValid = string.Equals(item.DataSourceStatus, "valid", StringComparison.Ordinal);
            if (string.Equals(item.DataSourceStatus, "needs_rebind", StringComparison.Ordinal))
            {
                needsRebindCount++;
                var sourceMessage = !string.IsNullOrWhiteSpace(item.DataSourceMessage)
                    ? $"「{item.Name}」：{item.DataSourceMessage}"
                    : $"「{item.Name}」的数据来源已失效，请重新绑定。";
                issues.Add(new("business", "DataSourceNeedsRebind", sourceMessage, item.Id));
            }

            var positionStatus = item.Position.Status;
            var hasVerificationError = false;
            if (string.Equals(positionStatus, "unconfigured", StringComparison.Ordinal))
            {
                needsPositionCount++;
                issues.Add(new("position", "PositionUnconfigured", $"「{item.Name}」尚未录制填报位置。", item.Id));
            }
            else if (string.Equals(positionStatus, "invalid", StringComparison.Ordinal))
            {
                needsPositionCount++;
                issues.Add(new("position", "PositionInvalid", $"「{item.Name}」的填报位置已失效，请重新录制。", item.Id));
            }
            else if (string.Equals(positionStatus, "configured", StringComparison.Ordinal) &&
                     string.Equals(item.Position.Verification?.Status, "error", StringComparison.Ordinal))
            {
                hasVerificationError = true;
                verificationErrorCount++;
                var errorSummary = item.Position.Verification?.Error?.Message;
                var verificationMessage = !string.IsNullOrWhiteSpace(errorSummary)
                    ? $"「{item.Name}」位置核对异常：{errorSummary}"
                    : $"「{item.Name}」位置核对异常，请重新核对或录制。";
                issues.Add(new("position", "PositionVerificationError", verificationMessage, item.Id));
            }

            if (isSourceValid &&
                string.Equals(positionStatus, "configured", StringComparison.Ordinal) &&
                !hasVerificationError)
            {
                runnableBusinesses++;
            }
        }

        return new(
            businesses.Length,
            runnableBusinesses,
            needsRebindCount,
            needsPositionCount,
            verificationErrorCount,
            issues.ToArray());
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
            return normalized with { Status = "invalid", Verification = null };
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
        if (value.BusinessDateMode is not ("yesterday" or "today"))
            errors["rules.businessDateMode"] = "请选择有效的填报数据日期口径。";
        if (!validTime) errors["rules.time"] = "请输入有效时间，格式为 HH:mm。";
        if (value.Weekdays is not { Length: > 0 } || value.Weekdays.Any(day => day is < 0 or > 6) || value.Weekdays.Distinct().Count() != value.Weekdays.Length)
            errors["rules.weekdays"] = "至少选择一个执行日，执行日不能重复。";
        var missingLabel = value.BusinessDateMode == "today" ? "当日" : "昨日";
        if (value.MissingData is not ("wait" or "skip")) errors["rules.missingData"] = $"请选择{missingLabel}数据没录完时的处理方式。";
        if (value.RetryMinutes <= 0) errors["rules.retryMinutes"] = "重试间隔必须为正整数。";
        if (!validUntil) errors["rules.retryUntil"] = "请输入有效时间，格式为 HH:mm。";
        else if (value.MissingData == "wait" && validTime && until <= time) errors["rules.retryUntil"] = "最晚时间必须晚于执行时间。";
        if (value.ConflictPolicy is not ("ask" or "skip"))
            errors["rules.conflictPolicy"] = "请选择目标格已有不同内容时的处理方式。";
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
        if (!TryNormalizeVerification(position.Verification, out var verification)) return null;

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

            return new("configured", Mode: "identity", Identity: cleanIdentity, Summary: summary, Verification: verification);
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
                Range: position.Range,
                Verification: verification);
        }

        return null;
    }

    private static bool TryNormalizeVerification(
        GroupSubmissionPositionVerification? raw,
        out GroupSubmissionPositionVerification? normalized)
    {
        normalized = null;
        if (raw is null) return true;

        string? checkedAt = null;
        if (!string.IsNullOrWhiteSpace(raw.CheckedAt))
        {
            var trimmedCheckedAt = raw.CheckedAt.Trim();
            if (trimmedCheckedAt.Length > 64 ||
                !DateTimeOffset.TryParse(trimmedCheckedAt, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out _))
                return false;
            checkedAt = trimmedCheckedAt;
        }

        string? sheet = null;
        if (!string.IsNullOrWhiteSpace(raw.Sheet))
        {
            sheet = raw.Sheet.Trim();
            if (sheet.Length > 256) return false;
        }

        if (raw.Status == "error")
        {
            if (raw.Error is null ||
                string.IsNullOrWhiteSpace(raw.Error.Code) ||
                string.IsNullOrWhiteSpace(raw.Error.Message))
                return false;
            var code = raw.Error.Code.Trim();
            var message = raw.Error.Message.Trim();
            if (code.Length > 128 || message.Length > 512) return false;
            normalized = new("error", Sheet: sheet, Error: new(code, message), CheckedAt: checkedAt);
            return true;
        }

        if (raw.Status != "ok" || raw.Error is not null)
            return false;

        if (!TryNormalizeIsoDate(raw.FirstDate, out var firstDate) ||
            !TryNormalizeIsoDate(raw.LastDate, out var lastDate) ||
            !TryNormalizeCellAddress(raw.FirstAddress, out var firstAddress) ||
            !TryNormalizeCellAddress(raw.LastAddress, out var lastAddress))
            return false;

        string? spacingText = null;
        if (!string.IsNullOrWhiteSpace(raw.SpacingText))
        {
            spacingText = raw.SpacingText.Trim();
            if (spacingText.Length > 128) return false;
        }

        if (raw.MatchedDays is < 0 or > 366) return false;
        if (raw.TotalDaysInMonth is < 1 or > 31) return false;
        if (raw.MatchedDays is { } matched && raw.TotalDaysInMonth is { } total && matched > total) return false;

        string[]? missingDates = null;
        if (raw.MissingDates is not null)
        {
            if (raw.MissingDates.Length > 31) return false;
            var list = new string[raw.MissingDates.Length];
            for (var i = 0; i < raw.MissingDates.Length; i++)
            {
                if (!TryNormalizeIsoDate(raw.MissingDates[i], out var cleanDate) || cleanDate is null)
                    return false;
                list[i] = cleanDate;
            }
            missingDates = list;
        }

        GroupSubmissionPositionPermission? permission = null;
        if (raw.Permission is not null)
        {
            if (raw.Permission.Status is not ("writable" or "protected" or "readonly" or "unknown"))
                return false;
            string? reason = null;
            if (!string.IsNullOrWhiteSpace(raw.Permission.Reason))
            {
                reason = raw.Permission.Reason.Trim();
                if (reason.Length > 128) return false;
            }
            string? permMessage = null;
            if (!string.IsNullOrWhiteSpace(raw.Permission.Message))
            {
                permMessage = raw.Permission.Message.Trim();
                if (permMessage.Length > 512) return false;
            }
            permission = new(raw.Permission.Status, reason, permMessage);
        }

        normalized = new(
            Status: "ok",
            Sheet: sheet,
            FirstDate: firstDate,
            LastDate: lastDate,
            FirstAddress: firstAddress,
            LastAddress: lastAddress,
            SpacingText: spacingText,
            MatchedDays: raw.MatchedDays,
            TotalDaysInMonth: raw.TotalDaysInMonth,
            MissingDates: missingDates,
            CrossMonthVerified: raw.CrossMonthVerified,
            Permission: permission,
            Error: null,
            CheckedAt: checkedAt);
        return true;
    }

    private static bool TryNormalizeIsoDate(string? raw, out string? normalized)
    {
        normalized = null;
        if (string.IsNullOrWhiteSpace(raw)) return true;
        var trimmed = raw.Trim();
        if (!DateOnly.TryParseExact(trimmed, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
            return false;
        normalized = trimmed;
        return true;
    }

    private static bool TryNormalizeCellAddress(string? raw, out string? normalized)
    {
        normalized = null;
        if (string.IsNullOrWhiteSpace(raw)) return true;
        var upper = raw.Trim().ToUpperInvariant();
        if (ParseCell(upper) is null) return false;
        normalized = upper;
        return true;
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

public static class GroupSubmissionRunsStore
{
    public const string FileName = "group-submission-runs.json";
    public const int DefaultLimit = 20;
    public const int MaxLimit = 100;

    public static JsonElement[] Read(string path, string? documentId = null, int limit = DefaultLimit)
    {
        var clampedLimit = Math.Clamp(limit, 1, MaxLimit);
        if (!File.Exists(path))
            return [];

        JsonDocument document;
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            document = JsonDocument.Parse(stream);
        }
        catch (JsonException)
        {
            throw new InvalidOperationException("集团填报执行记录文件损坏，无法读取。");
        }

        using (document)
        {
            JsonElement arrayElement;
            if (document.RootElement.ValueKind == JsonValueKind.Array)
            {
                arrayElement = document.RootElement;
            }
            else if (document.RootElement.ValueKind == JsonValueKind.Object &&
                     document.RootElement.TryGetProperty("runs", out var runsProp) &&
                     runsProp.ValueKind == JsonValueKind.Array)
            {
                arrayElement = runsProp;
            }
            else
            {
                throw new InvalidOperationException("集团填报执行记录文件格式无效。");
            }

            var expectedDocId = string.IsNullOrWhiteSpace(documentId) ? null : documentId.Trim();
            var matched = new List<(JsonElement Item, long TimestampTicks, bool HasTimestamp, int Index)>();
            var index = 0;
            foreach (var item in arrayElement.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                {
                    index++;
                    continue;
                }

                if (expectedDocId is not null &&
                    (!item.TryGetProperty("documentId", out var docIdEl) ||
                     docIdEl.ValueKind != JsonValueKind.String ||
                     !string.Equals(docIdEl.GetString()?.Trim(), expectedDocId, StringComparison.Ordinal)))
                {
                    index++;
                    continue;
                }

                var hasTimestamp = TryReadRunTimestamp(item, out var ticks);
                matched.Add((item.Clone(), ticks, hasTimestamp, index));
                index++;
            }

            return matched
                .OrderByDescending(entry => entry.HasTimestamp)
                .ThenByDescending(entry => entry.TimestampTicks)
                .ThenBy(entry => entry.Index)
                .Take(clampedLimit)
                .Select(entry => entry.Item)
                .ToArray();
        }
    }

    private static bool TryReadRunTimestamp(JsonElement item, out long utcTicks)
    {
        foreach (var propName in new[] { "startedAt", "finishedAt", "time" })
        {
            if (item.TryGetProperty(propName, out var prop) &&
                prop.ValueKind == JsonValueKind.String &&
                DateTimeOffset.TryParse(prop.GetString(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed))
            {
                utcTicks = parsed.UtcTicks;
                return true;
            }
        }

        utcTicks = 0;
        return false;
    }
}
