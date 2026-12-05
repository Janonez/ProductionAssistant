using ProductionAssistant.Data;

namespace ProductionAssistant.Services;

public static class DataTableVisibilityModes
{
    public const string All = "all";
    public const string Selected = "selected";

    public static string Normalize(string? mode)
    {
        if (string.IsNullOrWhiteSpace(mode))
            return All;

        var normalized = mode.Trim().ToLowerInvariant();
        return normalized switch
        {
            All => All,
            Selected => Selected,
            _ => throw new ArgumentException($"不支持的可见性模式：{mode}。", nameof(mode))
        };
    }
}

/// <summary>Persisted visible table anchor keyed by stable <c>TableId</c>.</summary>
public sealed record VisibleTableEntry(
    string TableId,
    string TableName,
    string NamespaceId,
    string NamespaceName);

public sealed record ConnectionTableVisibility(
    string ConnectionId,
    string Mode,
    IReadOnlyList<VisibleTableEntry> VisibleTables);

public sealed record DataTableVisibilityDocument(
    int Version,
    IReadOnlyList<ConnectionTableVisibility> Connections);

public sealed record ReconciledTableVisibility(
    string Mode,
    IReadOnlyList<string> VisibleTableIds,
    IReadOnlyList<VisibleTableEntry> MissingTables);

/// <summary>
/// Persists user-selected visible tables in an isolated JSON file (<c>data-table-visibility.json</c>)
/// without modifying legacy stable-version Teable configuration files.
/// </summary>
public sealed class DataTableVisibilityStore
{
    public const string FileName = "data-table-visibility.json";

    private readonly AtomicJsonStore<DataTableVisibilityDocument> _store;

    public DataTableVisibilityStore(string? path = null, Action<string>? diagnostic = null)
    {
        var resolvedPath = path ?? Path.Combine(RuntimeEnvironment.DataDirectory, FileName);
        _store = new(
            resolvedPath,
            () => new(1, []),
            doc => doc.Version >= 1 && doc.Connections is not null,
            diagnostic ?? (_ => { }));
    }

    public ConnectionTableVisibility GetForConnection(string connectionId)
    {
        var normalizedId = NormalizeConnectionId(connectionId);
        var doc = _store.Read();
        var existing = doc.Connections.FirstOrDefault(c =>
            string.Equals(c.ConnectionId, normalizedId, StringComparison.OrdinalIgnoreCase));
        if (existing is null)
            return new(normalizedId, DataTableVisibilityModes.All, []);

        var mode = existing.Mode is DataTableVisibilityModes.Selected
            ? DataTableVisibilityModes.Selected
            : DataTableVisibilityModes.All;
        return existing with
        {
            Mode = mode,
            VisibleTables = existing.VisibleTables ?? []
        };
    }

    public ConnectionTableVisibility SaveForConnection(
        string connectionId,
        string mode,
        IEnumerable<VisibleTableEntry>? visibleTables)
    {
        var normalizedId = NormalizeConnectionId(connectionId);
        var normalizedMode = DataTableVisibilityModes.Normalize(mode);
        var deduplicated = (visibleTables ?? [])
            .Where(t => !string.IsNullOrWhiteSpace(t.TableId))
            .GroupBy(t => t.TableId.Trim(), StringComparer.Ordinal)
            .Select(g =>
            {
                var first = g.First();
                var tid = first.TableId.Trim();
                var nsId = first.NamespaceId?.Trim() ?? string.Empty;
                return new VisibleTableEntry(
                    TableId: tid,
                    TableName: string.IsNullOrWhiteSpace(first.TableName) ? tid : first.TableName.Trim(),
                    NamespaceId: nsId,
                    NamespaceName: string.IsNullOrWhiteSpace(first.NamespaceName) ? nsId : first.NamespaceName.Trim());
            })
            .ToArray();

        var saved = new ConnectionTableVisibility(normalizedId, normalizedMode, deduplicated);
        _store.Update(current =>
        {
            var next = current.Connections
                .Where(c => !string.Equals(c.ConnectionId, normalizedId, StringComparison.OrdinalIgnoreCase))
                .Append(saved)
                .ToArray();
            return (current with { Connections = next }, saved);
        });
        return saved;
    }

    public ReconciledTableVisibility ReconcileWithCatalog(DataCatalog catalog)
    {
        ArgumentNullException.ThrowIfNull(catalog);

        var config = GetForConnection(catalog.ConnectionId);
        var catalogTables = catalog.Namespaces
            .SelectMany(ns => ns.Tables.Select(tbl => (Namespace: ns, Table: tbl)))
            .ToDictionary(item => item.Table.TableId, StringComparer.Ordinal);

        if (config.Mode == DataTableVisibilityModes.All)
        {
            var allIds = catalog.Namespaces
                .SelectMany(ns => ns.Tables)
                .Select(t => t.TableId)
                .ToArray();
            return new(DataTableVisibilityModes.All, allIds, []);
        }

        var visibleIds = new List<string>();
        var missing = new List<VisibleTableEntry>();
        var refreshedEntries = new List<VisibleTableEntry>(config.VisibleTables.Count);
        var changed = false;

        foreach (var entry in config.VisibleTables)
        {
            if (catalogTables.TryGetValue(entry.TableId, out var matched))
            {
                visibleIds.Add(matched.Table.TableId);
                var updated = new VisibleTableEntry(
                    matched.Table.TableId,
                    matched.Table.DisplayName,
                    matched.Namespace.NamespaceId,
                    matched.Namespace.DisplayName);
                if (!string.Equals(updated.TableName, entry.TableName, StringComparison.Ordinal) ||
                    !string.Equals(updated.NamespaceId, entry.NamespaceId, StringComparison.Ordinal) ||
                    !string.Equals(updated.NamespaceName, entry.NamespaceName, StringComparison.Ordinal))
                {
                    changed = true;
                }
                refreshedEntries.Add(updated);
            }
            else
            {
                missing.Add(entry);
                refreshedEntries.Add(entry);
            }
        }

        if (changed)
            SaveForConnection(catalog.ConnectionId, DataTableVisibilityModes.Selected, refreshedEntries);

        return new(DataTableVisibilityModes.Selected, visibleIds, missing);
    }

    private static string NormalizeConnectionId(string? connectionId) =>
        string.IsNullOrWhiteSpace(connectionId)
            ? DataConnectionStore.DefaultTeableConnectionId
            : connectionId.Trim();
}
