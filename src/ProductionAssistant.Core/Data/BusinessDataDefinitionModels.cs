namespace ProductionAssistant.Data;

/// <summary>Supported scalar aggregation functions for business data definitions (v1).</summary>
public static class BusinessDataAggregations
{
    public const string Sum = "SUM";
    public const string Count = "COUNT";
    public const string Avg = "AVG";
    public const string Min = "MIN";
    public const string Max = "MAX";

    public static readonly IReadOnlyList<string> All = [Sum, Count, Avg, Min, Max];

    public static bool TryNormalize(string? value, out string normalized)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            normalized = string.Empty;
            return false;
        }

        var candidate = value.Trim().ToUpperInvariant();
        if (candidate is Sum or Count or Avg or Min or Max)
        {
            normalized = candidate;
            return true;
        }

        normalized = string.Empty;
        return false;
    }

    public static bool RequiresNumericValueField(string aggregation) =>
        TryNormalize(aggregation, out var normalized) && normalized != Count;
}

/// <summary>Persisted business data indicator definition anchored by stable IDs.</summary>
public sealed record BusinessDataDefinition(
    string Id,
    string Name,
    string ConnectionId,
    string ProviderType,
    string NamespaceId,
    string NamespaceName,
    string TableId,
    string TableName,
    string? ViewId,
    string? ViewName,
    string DateFieldId,
    string DateFieldName,
    string ValueFieldId,
    string ValueFieldName,
    string Aggregation,
    string? Unit = null,
    int? DecimalPlaces = null,
    string TimeZone = "Asia/Shanghai",
    DateTimeOffset CreatedAtUtc = default,
    DateTimeOffset UpdatedAtUtc = default);

/// <summary>Input model for creating or updating a <see cref="BusinessDataDefinition"/>.</summary>
public sealed record BusinessDataDefinitionDraft(
    string Name,
    string ConnectionId,
    string ProviderType,
    string NamespaceId,
    string NamespaceName,
    string TableId,
    string TableName,
    string? ViewId,
    string? ViewName,
    string DateFieldId,
    string DateFieldName,
    string ValueFieldId,
    string ValueFieldName,
    string Aggregation,
    string? Unit = null,
    int? DecimalPlaces = null,
    string? TimeZone = "Asia/Shanghai",
    string? Id = null);

/// <summary>Runtime presentation of a <see cref="BusinessDataDefinition"/> with computed L2 binding status.</summary>
public sealed record BusinessDataDefinitionView(
    BusinessDataDefinition Definition,
    BindingHealthStatus BindingStatus,
    IReadOnlyList<FieldBindingIssue> Issues,
    IReadOnlyDictionary<string, string> RefreshedDisplayNames);

/// <summary>Describes a consumer module referencing a <see cref="BusinessDataDefinition"/>.</summary>
public sealed record BusinessDataDefinitionReference(
    string Module,
    string ModuleDisplayName,
    string TargetId,
    string TargetName,
    string Reason);

/// <summary>Result of checking whether any business module references a definition before deletion.</summary>
public sealed record BusinessDataDefinitionReferenceCheckResult(
    string DefinitionId,
    bool IsReferenced,
    IReadOnlyList<BusinessDataDefinitionReference> References);

/// <summary>Result of deleting a <see cref="BusinessDataDefinition"/> with reference protection.</summary>
public sealed record BusinessDataDefinitionDeleteResult(
    bool Deleted,
    bool BlockedByReferences,
    string Message,
    IReadOnlyList<BusinessDataDefinitionReference> References);

/// <summary>Checks whether a consumer module currently references a <see cref="BusinessDataDefinition"/>.</summary>
public interface IBusinessDataReferenceInspector
{
    IReadOnlyList<BusinessDataDefinitionReference> FindReferences(string definitionId);
}

/// <summary>Raised when a referenced <see cref="BusinessDataDefinition"/> does not exist.</summary>
public sealed class BusinessDataDefinitionNotFoundException : InvalidOperationException
{
    public string DefinitionId { get; }

    public BusinessDataDefinitionNotFoundException(string definitionId, string? message = null)
        : base(string.IsNullOrWhiteSpace(message) ? "原数据来源已删除，请重新选择。" : message)
    {
        DefinitionId = definitionId;
    }
}
