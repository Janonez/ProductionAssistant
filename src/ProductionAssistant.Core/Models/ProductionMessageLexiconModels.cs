using System.Text.Json.Serialization;

namespace ProductionAssistant.Models;

public sealed class ProductionMessageLexicon
{
    [JsonPropertyName("schemaVersion")]
    public int SchemaVersion { get; set; } = 1;

    [JsonPropertyName("updatedAt")]
    public string UpdatedAt { get; set; } = string.Empty;

    [JsonPropertyName("aliases")]
    public List<ProductionAliasEntry> Aliases { get; set; } = [];

    [JsonPropertyName("stopwords")]
    public List<ProductionStopwordEntry> Stopwords { get; set; } = [];

    public static ProductionMessageLexicon CreateEmpty() => new()
    {
        SchemaVersion = 1,
        UpdatedAt = string.Empty,
        Aliases = [],
        Stopwords = []
    };
}

public sealed class ProductionAliasEntry
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("scope")]
    public string Scope { get; set; } = string.Empty;

    [JsonPropertyName("contextId")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ContextId { get; set; }

    [JsonPropertyName("normalizedKey")]
    public string NormalizedKey { get; set; } = string.Empty;

    [JsonPropertyName("rawSample")]
    public string RawSample { get; set; } = string.Empty;

    [JsonPropertyName("targetId")]
    public string TargetId { get; set; } = string.Empty;

    [JsonPropertyName("targetLabelSnapshot")]
    public string TargetLabelSnapshot { get; set; } = string.Empty;

    [JsonPropertyName("hitCount")]
    public int HitCount { get; set; }

    [JsonPropertyName("createdAt")]
    public string CreatedAt { get; set; } = string.Empty;

    [JsonPropertyName("updatedAt")]
    public string UpdatedAt { get; set; } = string.Empty;

    [JsonPropertyName("lastHitAt")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? LastHitAt { get; set; }
}

public sealed class ProductionStopwordEntry
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("normalizedKey")]
    public string NormalizedKey { get; set; } = string.Empty;

    [JsonPropertyName("rawSample")]
    public string RawSample { get; set; } = string.Empty;

    [JsonPropertyName("createdAt")]
    public string CreatedAt { get; set; } = string.Empty;
}
