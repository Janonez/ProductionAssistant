using System.Text.Json;
using ProductionAssistant.Data;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

/// <summary>Inspects <c>group-submission-configuration.json</c> for active references to a <see cref="BusinessDataDefinition"/> and resolves source module keys.</summary>
public sealed class GroupSubmissionBusinessDataReferenceInspector : IBusinessDataReferenceInspector
{
    public const string NotionFillModuleKey = "notion_fill";
    private const string NotionFillTargetTableName = "原材料入库数据库";

    private readonly string _configurationPath;
    private readonly DatabaseSettings? _businessBindings;
    private readonly TeableQuerySettings? _legacyMapping;
    private readonly DatabaseFillJobCatalog? _notionFillCatalog;

    public GroupSubmissionBusinessDataReferenceInspector(
        string? configurationPath = null,
        DatabaseSettings? businessBindings = null,
        TeableQuerySettings? legacyMapping = null,
        DatabaseFillJobCatalog? notionFillCatalog = null)
    {
        _configurationPath = configurationPath
            ?? Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName);
        _businessBindings = businessBindings;
        _legacyMapping = legacyMapping;
        _notionFillCatalog = notionFillCatalog;
    }

    public static GroupSubmissionBusinessDataReferenceInspector CreateDefault() =>
        new(
            configurationPath: null,
            businessBindings: TryLoad(() => BusinessDatabaseSettingsStore.Load(), static () => new DatabaseSettings()),
            legacyMapping: TryLoad(() => TeableQuerySettingsStore.Load(), static () => new TeableQuerySettings(false, [])),
            notionFillCatalog: TryLoad(() => DatabaseFillSettingsStore.LoadCatalog(), static () => new DatabaseFillJobCatalog()));

    public string? ResolveSourceModuleKey(string? sourceId)
    {
        if (string.IsNullOrWhiteSpace(sourceId))
            return null;

        var trimmed = sourceId.Trim();
        var candidateIds = new HashSet<string>(StringComparer.Ordinal) { trimmed };
        var matchedLegacySources = new List<TeableQuerySource>();

        var legacyMapping = _legacyMapping ?? TryLoad(() => TeableQuerySettingsStore.Load(), static () => new TeableQuerySettings(false, []));
        foreach (var source in legacyMapping.Sources)
        {
            if (string.Equals(source.TableId, trimmed, StringComparison.Ordinal) ||
                string.Equals(source.Id, trimmed, StringComparison.Ordinal))
            {
                matchedLegacySources.Add(source);
                if (!string.IsNullOrWhiteSpace(source.Id))
                    candidateIds.Add(source.Id.Trim());
                if (!string.IsNullOrWhiteSpace(source.TableId))
                    candidateIds.Add(source.TableId.Trim());
            }
        }

        var businessBindings = _businessBindings ?? TryLoad(() => BusinessDatabaseSettingsStore.Load(), static () => new DatabaseSettings());
        foreach (var target in businessBindings.Targets)
        {
            if (!string.IsNullOrWhiteSpace(target.Id) &&
                candidateIds.Contains(target.Id.Trim()) &&
                !string.IsNullOrWhiteSpace(target.ModuleKey))
            {
                return target.ModuleKey.Trim();
            }
        }

        var notionFillCatalog = _notionFillCatalog ?? TryLoad(() => DatabaseFillSettingsStore.LoadCatalog(), static () => new DatabaseFillJobCatalog());
        foreach (var job in notionFillCatalog.Jobs)
        {
            if (!string.IsNullOrWhiteSpace(job.TargetDataSourceId) &&
                candidateIds.Contains(job.TargetDataSourceId.Trim()))
            {
                return NotionFillModuleKey;
            }
        }

        if (matchedLegacySources.Any(source =>
                string.Equals(source.Name?.Trim(), NotionFillTargetTableName, StringComparison.Ordinal)))
        {
            return NotionFillModuleKey;
        }

        return null;
    }

    private static T TryLoad<T>(Func<T> loader, Func<T> fallback)
    {
        try
        {
            return loader();
        }
        catch
        {
            return fallback();
        }
    }

    public IReadOnlyList<BusinessDataDefinitionReference> FindReferences(string definitionId)
    {
        if (string.IsNullOrWhiteSpace(definitionId) || !File.Exists(_configurationPath))
            return [];

        var targetId = definitionId.Trim();
        try
        {
            using var stream = File.OpenRead(_configurationPath);
            using var doc = JsonDocument.Parse(stream);
            if (doc.RootElement.ValueKind != JsonValueKind.Object ||
                !doc.RootElement.TryGetProperty("businesses", out var businesses) ||
                businesses.ValueKind != JsonValueKind.Array)
            {
                return [];
            }

            var references = new List<BusinessDataDefinitionReference>();
            foreach (var business in businesses.EnumerateArray())
            {
                if (business.ValueKind != JsonValueKind.Object ||
                    !business.TryGetProperty("dataSource", out var dataSource) ||
                    dataSource.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }

                if (!MatchesDefinition(dataSource, targetId))
                    continue;

                var businessId = ReadString(business, "id");
                var businessName = ReadString(business, "name");
                var displayName = string.IsNullOrWhiteSpace(businessName) ? businessId : businessName;
                references.Add(new(
                    Module: "group-submission",
                    ModuleDisplayName: "集团填报",
                    TargetId: businessId,
                    TargetName: displayName,
                    Reason: $"集团填报业务“{displayName}”正在引用该数据来源。"));
            }

            return references;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return [];
        }
    }

    private static bool MatchesDefinition(JsonElement dataSource, string targetId)
    {
        foreach (var propertyName in new[] { "dataDefinitionId", "sourceId", "value" })
        {
            var value = ReadString(dataSource, propertyName);
            if (string.Equals(value, targetId, StringComparison.Ordinal))
                return true;
        }
        return false;
    }

    private static string ReadString(JsonElement element, string propertyName) =>
        element.TryGetProperty(propertyName, out var prop) && prop.ValueKind == JsonValueKind.String
            ? prop.GetString()?.Trim() ?? string.Empty
            : string.Empty;
}
