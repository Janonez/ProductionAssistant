using System.Text.Json;
using ProductionAssistant.Data;

namespace ProductionAssistant.Services;

/// <summary>Inspects <c>group-submission-configuration.json</c> for active references to a <see cref="BusinessDataDefinition"/>.</summary>
public sealed class GroupSubmissionBusinessDataReferenceInspector : IBusinessDataReferenceInspector
{
    private readonly string _configurationPath;

    public GroupSubmissionBusinessDataReferenceInspector(string? configurationPath = null)
    {
        _configurationPath = configurationPath
            ?? Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName);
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
