namespace ProductionAssistant.Data;

/// <summary>Declares capabilities supported by a database provider.</summary>
public sealed record ProviderCapabilities(
    bool SupportsStableFieldId,
    bool SupportsViews,
    bool SupportsServerAggregation,
    bool SupportsWrite,
    int MaxPageSize = 1000);

/// <summary>Database-agnostic connection profile passed to an <see cref="IDataProvider"/>.</summary>
public sealed record DataConnectionProfile(
    string ConnectionId,
    string DisplayName,
    string ProviderType,
    string Endpoint,
    string Secret = "",
    IReadOnlyDictionary<string, string>? ExtraSettings = null);

/// <summary>Result of an L1 connection test (connectivity, auth, and accessible namespaces only).</summary>
public sealed record DataConnectionTestResult(
    bool Succeeded,
    string Message,
    int NamespaceCount = 0);

/// <summary>Normalized field metadata inside a table catalog.</summary>
public sealed record DataFieldSchema(
    string FieldId,
    string DisplayName,
    string NormalizedType,
    string RawType,
    bool IsNumeric,
    bool IsDate,
    bool IsPrimary = false,
    string? ForeignTableId = null);

/// <summary>View metadata inside a table catalog.</summary>
public sealed record DataViewSchema(
    string ViewId,
    string DisplayName,
    string ViewType);

/// <summary>Table metadata inside a namespace catalog.</summary>
public sealed record DataTableSchema(
    string TableId,
    string DisplayName,
    string NamespaceId,
    IReadOnlyList<DataFieldSchema> Fields,
    IReadOnlyList<DataViewSchema> Views);

/// <summary>Namespace/Base metadata inside a provider catalog.</summary>
public sealed record DataNamespaceSchema(
    string NamespaceId,
    string DisplayName,
    IReadOnlyList<DataTableSchema> Tables);

/// <summary>Full dynamic metadata catalog discovered from a database connection.</summary>
public sealed record DataCatalog(
    string ConnectionId,
    string ProviderType,
    DateTimeOffset FetchedAtUtc,
    IReadOnlyList<DataNamespaceSchema> Namespaces);

/// <summary>Health state of a persisted field or table binding.</summary>
public enum BindingHealthStatus
{
    Valid,
    NeedsRebind
}

/// <summary>Describes a single broken or incompatible field binding issue.</summary>
public sealed record FieldBindingIssue(
    string LogicalKey,
    string ExpectedFieldId,
    string ExpectedName,
    string ReasonCode,
    string Message);

/// <summary>Result of L2/L3 binding validation without cascading failure to other tables.</summary>
public sealed record BindingValidationResult(
    BindingHealthStatus Status,
    IReadOnlyList<FieldBindingIssue> Issues,
    IReadOnlyDictionary<string, string> RefreshedDisplayNames,
    IReadOnlyDictionary<string, string> ResolvedFieldIds);

/// <summary>Natural-day or date-range filter evaluated in a target IANA time zone.</summary>
public sealed record QueryDateFilter(
    string FieldId,
    DateOnly StartDate,
    DateOnly EndDate,
    string TimeZone = "Asia/Shanghai");

/// <summary>Aggregation specification for scalar query results.</summary>
public sealed record QueryAggregation(
    string FieldId,
    string Function);

/// <summary>Database-agnostic parameterized read query contract.</summary>
public sealed record QueryDefinition(
    string ConnectionId,
    string ProviderType,
    string TableId,
    string? ViewId,
    IReadOnlyList<string> ProjectionFieldIds,
    QueryDateFilter? DateFilter = null,
    QueryAggregation? Aggregation = null,
    bool IncludeSampleRecords = false,
    int SampleLimit = 20,
    int MaxFallbackRows = 5000,
    int? DetailLimit = null,
    string? SortFieldId = null,
    bool SortDescending = true,
    string? SearchKeyword = null);

/// <summary>Preview record included when test-fetching a business data definition.</summary>
public sealed record DataSampleRecord(
    string RecordId,
    string? DateText,
    double? NumericValue,
    IReadOnlyDictionary<string, object?> Fields);

/// <summary>Execution diagnostics attached to a <see cref="DataQueryResult"/>.</summary>
public sealed record DataQueryMetadata(
    string ExecutionPath,
    string? BusinessDate,
    string TimeZone,
    long ElapsedMilliseconds,
    int RequestCount);

/// <summary>Unified query output shielding upper layers from provider-specific payloads.</summary>
public sealed record DataQueryResult(
    bool Succeeded,
    string Status,
    string Message,
    double? Value,
    int RowCount,
    string? Unit,
    int? DecimalPlaces,
    IReadOnlyList<DataSampleRecord>? SampleRecords,
    DataQueryMetadata Metadata,
    IReadOnlyList<DataFieldSchema>? Columns = null,
    IReadOnlyList<IReadOnlyDictionary<string, object?>>? Records = null,
    bool Truncated = false);

/// <summary>Partial field write command keyed strictly by stable field IDs.</summary>
public sealed record DataWriteCommand(
    string ConnectionId,
    string TableId,
    string? RecordId,
    IReadOnlyDictionary<string, object?> FieldsByFieldId);

/// <summary>Result of a partial write command.</summary>
public sealed record DataWriteResult(
    bool Succeeded,
    string Message,
    string? RecordId = null);
