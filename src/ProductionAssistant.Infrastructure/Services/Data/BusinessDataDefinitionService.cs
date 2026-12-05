using ProductionAssistant.Data;

namespace ProductionAssistant.Services;

/// <summary>
/// Manages <see cref="BusinessDataDefinition"/> CRUD, delete reference protection,
/// and L2 catalog validation with silent display-name refresh and per-item <c>NeedsRebind</c> isolation.
/// </summary>
public sealed class BusinessDataDefinitionService
{
    private readonly BusinessDataDefinitionStore _store;
    private readonly DataProviderRegistry _providers;
    private readonly Func<string, DataConnectionProfile?> _profileResolver;
    private readonly IReadOnlyList<IBusinessDataReferenceInspector> _referenceInspectors;

    public BusinessDataDefinitionService(
        BusinessDataDefinitionStore store,
        DataProviderRegistry providers,
        DataConnectionStore connections,
        IEnumerable<IBusinessDataReferenceInspector>? referenceInspectors = null)
        : this(
            store,
            providers,
            id => connections.TryGetRuntimeProfile(id, out var profile) ? profile : null,
            referenceInspectors)
    {
    }

    public BusinessDataDefinitionService(
        BusinessDataDefinitionStore store,
        DataProviderRegistry providers,
        Func<string, DataConnectionProfile?> profileResolver,
        IEnumerable<IBusinessDataReferenceInspector>? referenceInspectors = null)
    {
        _store = store ?? throw new ArgumentNullException(nameof(store));
        _providers = providers ?? throw new ArgumentNullException(nameof(providers));
        _profileResolver = profileResolver ?? throw new ArgumentNullException(nameof(profileResolver));
        _referenceInspectors = referenceInspectors?.ToArray() ?? [new GroupSubmissionBusinessDataReferenceInspector()];
    }

    public IReadOnlyList<BusinessDataDefinition> ListDefinitions() => _store.List();

    public BusinessDataDefinition? GetDefinition(string id) => _store.GetById(id);

    public BusinessDataDefinition RequireDefinition(string id) => _store.RequireById(id);

    public BusinessDataDefinition CreateDefinition(BusinessDataDefinitionDraft draft) => _store.Create(draft);

    public BusinessDataDefinition UpdateDefinition(string id, BusinessDataDefinitionDraft draft) => _store.Update(id, draft);

    public BusinessDataDefinitionReferenceCheckResult CheckReferences(string definitionId)
    {
        var normalized = definitionId?.Trim() ?? string.Empty;
        var references = _referenceInspectors
            .SelectMany(inspector => inspector.FindReferences(normalized))
            .ToArray();
        return new(normalized, references.Length > 0, references);
    }

    public BusinessDataDefinitionDeleteResult DeleteDefinition(string id, bool force = false)
    {
        var existing = _store.GetById(id);
        if (existing is null)
            return new(false, false, "找不到指定的业务数据定义。", []);

        var refCheck = CheckReferences(existing.Id);
        if (refCheck.IsReferenced && !force)
        {
            var targets = string.Join("、", refCheck.References.Select(r => $"{r.ModuleDisplayName}（{r.TargetName}）"));
            return new(
                Deleted: false,
                BlockedByReferences: true,
                Message: $"无法删除“{existing.Name}”，正被 {targets} 引用。",
                References: refCheck.References);
        }

        _store.Delete(existing.Id);
        return new(true, false, $"已删除业务数据定义“{existing.Name}”。", refCheck.References);
    }

    public BusinessDataDefinitionView ValidateWithCatalog(
        BusinessDataDefinition definition,
        DataCatalog catalog,
        bool persistRefreshedNames = true)
    {
        ArgumentNullException.ThrowIfNull(definition);
        ArgumentNullException.ThrowIfNull(catalog);

        var issues = new List<FieldBindingIssue>();
        var refreshedNames = new Dictionary<string, string>(StringComparer.Ordinal);

        var namespaceSchema = catalog.Namespaces.FirstOrDefault(ns =>
            string.Equals(ns.NamespaceId, definition.NamespaceId, StringComparison.Ordinal));
        var tableSchema = namespaceSchema?.Tables.FirstOrDefault(t =>
                              string.Equals(t.TableId, definition.TableId, StringComparison.Ordinal))
                          ?? catalog.Namespaces
                              .SelectMany(ns => ns.Tables)
                              .FirstOrDefault(t => string.Equals(t.TableId, definition.TableId, StringComparison.Ordinal));

        if (tableSchema is null)
        {
            issues.Add(new(
                "table",
                definition.TableId,
                definition.TableName,
                "missing_table",
                $"数据表“{definition.TableName}”已不可用，请重新选择。"));
            return new(definition, BindingHealthStatus.NeedsRebind, issues, refreshedNames);
        }

        var matchedNamespace = namespaceSchema
            ?? catalog.Namespaces.FirstOrDefault(ns => string.Equals(ns.NamespaceId, tableSchema.NamespaceId, StringComparison.Ordinal));

        string? nextNamespaceName = null;
        if (matchedNamespace is not null && !string.Equals(matchedNamespace.DisplayName, definition.NamespaceName, StringComparison.Ordinal))
        {
            nextNamespaceName = matchedNamespace.DisplayName;
            refreshedNames[matchedNamespace.NamespaceId] = matchedNamespace.DisplayName;
        }

        string? nextTableName = null;
        if (!string.Equals(tableSchema.DisplayName, definition.TableName, StringComparison.Ordinal))
        {
            nextTableName = tableSchema.DisplayName;
            refreshedNames[tableSchema.TableId] = tableSchema.DisplayName;
        }

        string? nextViewName = null;
        if (!string.IsNullOrWhiteSpace(definition.ViewId))
        {
            var viewSchema = tableSchema.Views.FirstOrDefault(v =>
                string.Equals(v.ViewId, definition.ViewId, StringComparison.Ordinal));
            if (viewSchema is null)
            {
                issues.Add(new(
                    "view",
                    definition.ViewId,
                    definition.ViewName ?? definition.ViewId,
                    "missing_view",
                    $"表“{tableSchema.DisplayName}”的视图“{definition.ViewName ?? definition.ViewId}”已不可用，请重新选择。"));
            }
            else if (!string.Equals(viewSchema.DisplayName, definition.ViewName, StringComparison.Ordinal))
            {
                nextViewName = viewSchema.DisplayName;
                refreshedNames[viewSchema.ViewId] = viewSchema.DisplayName;
            }
        }

        string? nextDateFieldName = null;
        var dateField = tableSchema.Fields.FirstOrDefault(f =>
            string.Equals(f.FieldId, definition.DateFieldId, StringComparison.Ordinal));
        if (dateField is null)
        {
            issues.Add(new(
                "dateField",
                definition.DateFieldId,
                definition.DateFieldName,
                "missing_date_field",
                $"表“{tableSchema.DisplayName}”的原日期字段“{definition.DateFieldName}”已不可用，请重新选择。"));
        }
        else if (!dateField.IsDate)
        {
            issues.Add(new(
                "dateField",
                definition.DateFieldId,
                dateField.DisplayName,
                "incompatible_date_field",
                $"表“{tableSchema.DisplayName}”的字段“{dateField.DisplayName}”类型已变更为 {dateField.RawType}，不再是日期列，请重新选择。"));
        }
        else if (!string.Equals(dateField.DisplayName, definition.DateFieldName, StringComparison.Ordinal))
        {
            nextDateFieldName = dateField.DisplayName;
            refreshedNames[dateField.FieldId] = dateField.DisplayName;
        }

        string? nextValueFieldName = null;
        var requiresNumeric = BusinessDataAggregations.RequiresNumericValueField(definition.Aggregation);
        if (requiresNumeric || !string.IsNullOrWhiteSpace(definition.ValueFieldId))
        {
            var valueField = tableSchema.Fields.FirstOrDefault(f =>
                string.Equals(f.FieldId, definition.ValueFieldId, StringComparison.Ordinal));
            if (valueField is null)
            {
                issues.Add(new(
                    "valueField",
                    definition.ValueFieldId,
                    definition.ValueFieldName,
                    "missing_value_field",
                    $"表“{tableSchema.DisplayName}”的原数值字段“{definition.ValueFieldName}”已不可用，请重新选择。"));
            }
            else if (requiresNumeric && !valueField.IsNumeric)
            {
                issues.Add(new(
                    "valueField",
                    definition.ValueFieldId,
                    valueField.DisplayName,
                    "incompatible_value_field",
                    $"表“{tableSchema.DisplayName}”的字段“{valueField.DisplayName}”类型已变更为 {valueField.RawType}，不再支持 {definition.Aggregation} 统计，请重新选择。"));
            }
            else if (!string.Equals(valueField.DisplayName, definition.ValueFieldName, StringComparison.Ordinal))
            {
                nextValueFieldName = valueField.DisplayName;
                refreshedNames[valueField.FieldId] = valueField.DisplayName;
            }
        }

        var effectiveDefinition = definition;
        if (persistRefreshedNames &&
            (nextNamespaceName is not null || nextTableName is not null || nextViewName is not null ||
             nextDateFieldName is not null || nextValueFieldName is not null))
        {
            effectiveDefinition = _store.RefreshDisplayNames(
                definition.Id,
                nextNamespaceName,
                nextTableName,
                nextViewName,
                nextDateFieldName,
                nextValueFieldName) ?? definition;
        }

        var status = issues.Count == 0 ? BindingHealthStatus.Valid : BindingHealthStatus.NeedsRebind;
        return new(effectiveDefinition, status, issues, refreshedNames);
    }

    public async Task<IReadOnlyList<BusinessDataDefinitionView>> ListWithValidationAsync(
        CancellationToken cancellationToken = default)
    {
        var definitions = _store.List();
        if (definitions.Count == 0) return [];

        var catalogsByConnection = new Dictionary<string, (DataCatalog? Catalog, string? Error)>(StringComparer.OrdinalIgnoreCase);
        foreach (var group in definitions.GroupBy(d => d.ConnectionId, StringComparer.OrdinalIgnoreCase))
        {
            var connectionId = group.Key;
            var providerType = group.First().ProviderType;
            catalogsByConnection[connectionId] = await TryLoadCatalogAsync(connectionId, providerType, cancellationToken);
        }

        var results = new List<BusinessDataDefinitionView>(definitions.Count);
        foreach (var definition in definitions)
        {
            var (catalog, error) = catalogsByConnection[definition.ConnectionId];
            if (catalog is null)
            {
                results.Add(new(
                    definition,
                    BindingHealthStatus.NeedsRebind,
                    [new("connection", definition.ConnectionId, definition.ConnectionId, "connection_unavailable", error ?? "无法加载数据库连接目录。")],
                    new Dictionary<string, string>()));
                continue;
            }

            results.Add(ValidateWithCatalog(definition, catalog, persistRefreshedNames: true));
        }

        return results;
    }

    public async Task<BusinessDataDefinitionView> ValidateByIdAsync(
        string definitionId,
        CancellationToken cancellationToken = default)
    {
        var definition = _store.RequireById(definitionId);
        var (catalog, error) = await TryLoadCatalogAsync(definition.ConnectionId, definition.ProviderType, cancellationToken);
        if (catalog is null)
        {
            return new(
                definition,
                BindingHealthStatus.NeedsRebind,
                [new("connection", definition.ConnectionId, definition.ConnectionId, "connection_unavailable", error ?? "无法加载数据库连接目录。")],
                new Dictionary<string, string>());
        }

        return ValidateWithCatalog(definition, catalog, persistRefreshedNames: true);
    }

    private async Task<(DataCatalog? Catalog, string? Error)> TryLoadCatalogAsync(
        string connectionId,
        string providerType,
        CancellationToken cancellationToken)
    {
        var profile = _profileResolver(connectionId);
        if (profile is null)
            return (null, $"找不到数据库连接：{connectionId}。");

        if (!_providers.TryGet(string.IsNullOrWhiteSpace(profile.ProviderType) ? providerType : profile.ProviderType, out var provider) ||
            provider is null)
            return (null, $"不支持的数据源类型：{providerType}。");

        try
        {
            var catalog = await provider.GetCatalogAsync(profile, cancellationToken);
            return (catalog, null);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is ArgumentException or HttpRequestException or System.Text.Json.JsonException or InvalidOperationException or TaskCanceledException)
        {
            var message = string.IsNullOrEmpty(profile.Secret)
                ? ex.Message
                : ex.Message.Replace(profile.Secret, "***", StringComparison.Ordinal);
            return (null, message);
        }
    }
}
