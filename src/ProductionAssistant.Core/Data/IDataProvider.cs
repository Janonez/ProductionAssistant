namespace ProductionAssistant.Data;

/// <summary>Database-agnostic provider contract for connectivity, catalog discovery, querying, and partial writes.</summary>
public interface IDataProvider
{
    string ProviderType { get; }
    ProviderCapabilities Capabilities { get; }

    /// <summary>Performs L1 connectivity and authorization checks only without validating any table schema.</summary>
    Task<DataConnectionTestResult> TestConnectionAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default);

    /// <summary>Dynamically discovers namespaces, tables, views, and field schemas.</summary>
    Task<DataCatalog> GetCatalogAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default);

    /// <summary>Discovers namespaces and table list without fetching per-table fields or views when supported.</summary>
    Task<DataCatalog> GetTableListCatalogAsync(DataConnectionProfile profile, CancellationToken cancellationToken = default) =>
        GetCatalogAsync(profile, cancellationToken);

    /// <summary>Executes a parameterized read query with server pushdown or provider-internal fallback.</summary>
    Task<DataQueryResult> QueryAsync(DataConnectionProfile profile, QueryDefinition query, CancellationToken cancellationToken = default);

    /// <summary>Writes only the specified mapped fields without overwriting unrelated columns.</summary>
    Task<DataWriteResult> WriteAsync(DataConnectionProfile profile, DataWriteCommand command, CancellationToken cancellationToken = default);
}
