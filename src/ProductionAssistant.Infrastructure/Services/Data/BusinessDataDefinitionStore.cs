using ProductionAssistant.Data;

namespace ProductionAssistant.Services;

public sealed record BusinessDataDefinitionsDocument(
    int Version,
    IReadOnlyList<BusinessDataDefinition> Definitions);

/// <summary>
/// Persists <see cref="BusinessDataDefinition"/> items in an isolated JSON file (<c>business-data-definitions.json</c>)
/// without touching legacy stable-version Teable configuration files.
/// </summary>
public sealed class BusinessDataDefinitionStore
{
    public const string FileName = "business-data-definitions.json";

    private readonly AtomicJsonStore<BusinessDataDefinitionsDocument> _store;

    public BusinessDataDefinitionStore(string? path = null, Action<string>? diagnostic = null)
    {
        var resolvedPath = path ?? Path.Combine(RuntimeEnvironment.DataDirectory, FileName);
        _store = new(
            resolvedPath,
            () => new(1, []),
            doc => doc.Version >= 1 && doc.Definitions is not null,
            diagnostic ?? (_ => { }));
    }

    public IReadOnlyList<BusinessDataDefinition> List() => _store.Read().Definitions;

    public BusinessDataDefinition? GetById(string id)
    {
        if (string.IsNullOrWhiteSpace(id)) return null;
        var targetId = id.Trim();
        return _store.Read().Definitions.FirstOrDefault(item =>
            string.Equals(item.Id, targetId, StringComparison.Ordinal));
    }

    public BusinessDataDefinition RequireById(string id) =>
        GetById(id) ?? throw new BusinessDataDefinitionNotFoundException(id);

    public BusinessDataDefinition Create(BusinessDataDefinitionDraft draft)
    {
        ArgumentNullException.ThrowIfNull(draft);
        return _store.Update(current =>
        {
            var id = string.IsNullOrWhiteSpace(draft.Id)
                ? $"bdd_{Guid.NewGuid():N}"
                : draft.Id.Trim();

            if (current.Definitions.Any(item => string.Equals(item.Id, id, StringComparison.Ordinal)))
                throw new InvalidOperationException($"业务数据定义标识“{id}”已存在。");

            var now = DateTimeOffset.UtcNow;
            var created = NormalizeAndValidate(draft, id, current.Definitions, now, now);
            var next = current.Definitions.Append(created).ToArray();
            return (current with { Definitions = next }, created);
        });
    }

    public BusinessDataDefinition Update(string id, BusinessDataDefinitionDraft draft)
    {
        ArgumentNullException.ThrowIfNull(draft);
        if (string.IsNullOrWhiteSpace(id))
            throw new BusinessDataDefinitionNotFoundException(id ?? string.Empty);

        var targetId = id.Trim();
        return _store.Update(current =>
        {
            var existing = current.Definitions.FirstOrDefault(item =>
                string.Equals(item.Id, targetId, StringComparison.Ordinal));
            if (existing is null)
                throw new BusinessDataDefinitionNotFoundException(targetId);

            var updated = NormalizeAndValidate(
                draft,
                targetId,
                current.Definitions,
                existing.CreatedAtUtc == default ? DateTimeOffset.UtcNow : existing.CreatedAtUtc,
                DateTimeOffset.UtcNow);

            var next = current.Definitions
                .Select(item => string.Equals(item.Id, targetId, StringComparison.Ordinal) ? updated : item)
                .ToArray();
            return (current with { Definitions = next }, updated);
        });
    }

    public BusinessDataDefinition? RefreshDisplayNames(
        string id,
        string? namespaceName = null,
        string? tableName = null,
        string? viewName = null,
        string? dateFieldName = null,
        string? valueFieldName = null)
    {
        if (string.IsNullOrWhiteSpace(id)) return null;
        var targetId = id.Trim();

        return _store.Update<BusinessDataDefinition?>(current =>
        {
            var existing = current.Definitions.FirstOrDefault(item =>
                string.Equals(item.Id, targetId, StringComparison.Ordinal));
            if (existing is null) return (null, null);

            var nextNamespaceName = string.IsNullOrWhiteSpace(namespaceName) ? existing.NamespaceName : namespaceName.Trim();
            var nextTableName = string.IsNullOrWhiteSpace(tableName) ? existing.TableName : tableName.Trim();
            var nextViewName = existing.ViewId is null
                ? null
                : (string.IsNullOrWhiteSpace(viewName) ? existing.ViewName : viewName.Trim());
            var nextDateFieldName = string.IsNullOrWhiteSpace(dateFieldName) ? existing.DateFieldName : dateFieldName.Trim();
            var nextValueFieldName = string.IsNullOrWhiteSpace(valueFieldName) ? existing.ValueFieldName : valueFieldName.Trim();

            if (string.Equals(nextNamespaceName, existing.NamespaceName, StringComparison.Ordinal) &&
                string.Equals(nextTableName, existing.TableName, StringComparison.Ordinal) &&
                string.Equals(nextViewName, existing.ViewName, StringComparison.Ordinal) &&
                string.Equals(nextDateFieldName, existing.DateFieldName, StringComparison.Ordinal) &&
                string.Equals(nextValueFieldName, existing.ValueFieldName, StringComparison.Ordinal))
            {
                return (null, existing);
            }

            var refreshed = existing with
            {
                NamespaceName = nextNamespaceName,
                TableName = nextTableName,
                ViewName = nextViewName,
                DateFieldName = nextDateFieldName,
                ValueFieldName = nextValueFieldName,
                UpdatedAtUtc = DateTimeOffset.UtcNow
            };

            var next = current.Definitions
                .Select(item => string.Equals(item.Id, targetId, StringComparison.Ordinal) ? refreshed : item)
                .ToArray();
            return (current with { Definitions = next }, refreshed);
        });
    }

    public bool Delete(string id)
    {
        if (string.IsNullOrWhiteSpace(id)) return false;
        var targetId = id.Trim();

        return _store.Update(current =>
        {
            var next = current.Definitions
                .Where(item => !string.Equals(item.Id, targetId, StringComparison.Ordinal))
                .ToArray();
            if (next.Length == current.Definitions.Count)
                return (null, false);
            return (current with { Definitions = next }, true);
        });
    }

    private static BusinessDataDefinition NormalizeAndValidate(
        BusinessDataDefinitionDraft draft,
        string id,
        IReadOnlyList<BusinessDataDefinition> existing,
        DateTimeOffset createdAtUtc,
        DateTimeOffset updatedAtUtc)
    {
        var name = draft.Name?.Trim() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(name))
            throw new ArgumentException("请输入业务指标名称。", nameof(draft));

        if (existing.Any(item =>
                !string.Equals(item.Id, id, StringComparison.Ordinal) &&
                string.Equals(item.Name.Trim(), name, StringComparison.OrdinalIgnoreCase)))
        {
            throw new InvalidOperationException($"业务指标名称“{name}”已存在。");
        }

        var connectionId = RequireId(draft.ConnectionId, "数据库连接");
        var providerType = RequireId(draft.ProviderType, "数据源类型").ToLowerInvariant();
        var namespaceId = RequireId(draft.NamespaceId, "数据空间");
        var tableId = RequireId(draft.TableId, "数据表");
        var dateFieldId = RequireId(draft.DateFieldId, "日期列");

        if (!BusinessDataAggregations.TryNormalize(draft.Aggregation, out var aggregation))
            throw new ArgumentException($"不支持的统计方式：{draft.Aggregation}。", nameof(draft));

        var valueFieldId = draft.ValueFieldId?.Trim() ?? string.Empty;
        if (BusinessDataAggregations.RequiresNumericValueField(aggregation) && string.IsNullOrWhiteSpace(valueFieldId))
            throw new ArgumentException($"统计方式 {aggregation} 必须选择数值列。", nameof(draft));

        if (draft.DecimalPlaces is < 0 or > 6)
            throw new ArgumentException("小数位数必须介于 0 到 6 之间。", nameof(draft));

        var timeZone = string.IsNullOrWhiteSpace(draft.TimeZone) ? "Asia/Shanghai" : draft.TimeZone.Trim();
        _ = TeableDataProvider.ResolveTimeZone(timeZone);

        var viewId = string.IsNullOrWhiteSpace(draft.ViewId) ? null : draft.ViewId.Trim();
        var viewName = viewId is null
            ? null
            : (string.IsNullOrWhiteSpace(draft.ViewName) ? viewId : draft.ViewName.Trim());
        var unit = string.IsNullOrWhiteSpace(draft.Unit) ? null : draft.Unit.Trim();

        return new(
            Id: id,
            Name: name,
            ConnectionId: connectionId,
            ProviderType: providerType,
            NamespaceId: namespaceId,
            NamespaceName: FallbackName(draft.NamespaceName, namespaceId),
            TableId: tableId,
            TableName: FallbackName(draft.TableName, tableId),
            ViewId: viewId,
            ViewName: viewName,
            DateFieldId: dateFieldId,
            DateFieldName: FallbackName(draft.DateFieldName, dateFieldId),
            ValueFieldId: valueFieldId,
            ValueFieldName: string.IsNullOrWhiteSpace(valueFieldId) ? string.Empty : FallbackName(draft.ValueFieldName, valueFieldId),
            Aggregation: aggregation,
            Unit: unit,
            DecimalPlaces: draft.DecimalPlaces,
            TimeZone: timeZone,
            CreatedAtUtc: createdAtUtc,
            UpdatedAtUtc: updatedAtUtc);
    }

    private static string RequireId(string? value, string label)
    {
        if (string.IsNullOrWhiteSpace(value))
            throw new ArgumentException($"请选择{label}。");
        return value.Trim();
    }

    private static string FallbackName(string? name, string id) =>
        string.IsNullOrWhiteSpace(name) ? id : name.Trim();
}
