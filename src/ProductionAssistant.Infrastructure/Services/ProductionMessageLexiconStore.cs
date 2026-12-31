using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed class ProductionMessageLexiconStore
{
    public const string FileName = "production-message-lexicon.json";

    private static readonly IReadOnlySet<string> AllowedScopes =
        new HashSet<string>(["project", "shift", "biz"], StringComparer.Ordinal);

    private readonly AtomicJsonStore<ProductionMessageLexicon> _store;

    public string FilePath { get; }

    public static string DefaultFilePath => Path.Combine(RuntimeEnvironment.DataDirectory, FileName);

    public ProductionMessageLexiconStore(string? filePath = null, Action<string>? diagnostic = null)
    {
        FilePath = Path.GetFullPath(string.IsNullOrWhiteSpace(filePath) ? DefaultFilePath : filePath);
        _store = new AtomicJsonStore<ProductionMessageLexicon>(
            FilePath,
            ProductionMessageLexicon.CreateEmpty,
            isValid: lexicon => lexicon is not null && lexicon.SchemaVersion == 1,
            diagnostic: diagnostic ?? (_ => { }));
    }

    public static ProductionMessageLexiconStore ForDirectory(string directory, Action<string>? diagnostic = null) =>
        new(Path.Combine(directory, FileName), diagnostic);

    public ProductionMessageLexicon Load()
    {
        var loaded = _store.Read();
        return Sanitize(loaded, refreshTimestamp: false);
    }

    public ProductionMessageLexicon Save(ProductionMessageLexicon lexicon)
    {
        ArgumentNullException.ThrowIfNull(lexicon);
        var sanitized = Sanitize(lexicon, refreshTimestamp: true);
        return _store.Update(_ => (sanitized, sanitized));
    }

    private static ProductionMessageLexicon Sanitize(ProductionMessageLexicon source, bool refreshTimestamp)
    {
        var nowIso = DateTimeOffset.UtcNow.ToString("O");
        var updatedAt = refreshTimestamp
            ? nowIso
            : (source.UpdatedAt ?? string.Empty).Trim();

        var aliasByKey = new Dictionary<(string Scope, string ContextId, string NormalizedKey), ProductionAliasEntry>();
        var aliasOrder = new List<(string Scope, string ContextId, string NormalizedKey)>();

        if (source.Aliases is not null)
        {
            foreach (var raw in source.Aliases)
            {
                if (raw is null) continue;
                var scope = (raw.Scope ?? string.Empty).Trim().ToLowerInvariant();
                var normalizedKey = (raw.NormalizedKey ?? string.Empty).Trim();
                var targetId = (raw.TargetId ?? string.Empty).Trim();
                if (!AllowedScopes.Contains(scope) ||
                    string.IsNullOrWhiteSpace(normalizedKey) ||
                    string.IsNullOrWhiteSpace(targetId))
                {
                    continue;
                }

                var trimmedContext = (raw.ContextId ?? string.Empty).Trim();
                var contextId = string.IsNullOrEmpty(trimmedContext) ? null : trimmedContext;
                var id = string.IsNullOrWhiteSpace(raw.Id) ? Guid.NewGuid().ToString("N") : raw.Id.Trim();
                var createdAt = string.IsNullOrWhiteSpace(raw.CreatedAt) ? nowIso : raw.CreatedAt.Trim();
                var entryUpdatedAt = string.IsNullOrWhiteSpace(raw.UpdatedAt) ? nowIso : raw.UpdatedAt.Trim();
                var lastHitAt = string.IsNullOrWhiteSpace(raw.LastHitAt) ? null : raw.LastHitAt.Trim();

                var sanitizedEntry = new ProductionAliasEntry
                {
                    Id = id,
                    Scope = scope,
                    ContextId = contextId,
                    NormalizedKey = normalizedKey,
                    RawSample = (raw.RawSample ?? string.Empty).Trim(),
                    TargetId = targetId,
                    TargetLabelSnapshot = (raw.TargetLabelSnapshot ?? string.Empty).Trim(),
                    HitCount = raw.HitCount < 0 ? 0 : raw.HitCount,
                    CreatedAt = createdAt,
                    UpdatedAt = entryUpdatedAt,
                    LastHitAt = lastHitAt
                };

                var compositeKey = (scope, contextId ?? string.Empty, normalizedKey);
                if (!aliasByKey.ContainsKey(compositeKey))
                {
                    aliasOrder.Add(compositeKey);
                }
                aliasByKey[compositeKey] = sanitizedEntry;
            }
        }

        var stopwordByKey = new Dictionary<string, ProductionStopwordEntry>(StringComparer.Ordinal);
        var stopwordOrder = new List<string>();

        if (source.Stopwords is not null)
        {
            foreach (var raw in source.Stopwords)
            {
                if (raw is null) continue;
                var normalizedKey = (raw.NormalizedKey ?? string.Empty).Trim();
                if (string.IsNullOrWhiteSpace(normalizedKey)) continue;

                var id = string.IsNullOrWhiteSpace(raw.Id) ? Guid.NewGuid().ToString("N") : raw.Id.Trim();
                var createdAt = string.IsNullOrWhiteSpace(raw.CreatedAt) ? nowIso : raw.CreatedAt.Trim();

                var sanitizedStopword = new ProductionStopwordEntry
                {
                    Id = id,
                    NormalizedKey = normalizedKey,
                    RawSample = (raw.RawSample ?? string.Empty).Trim(),
                    CreatedAt = createdAt
                };

                if (!stopwordByKey.ContainsKey(normalizedKey))
                {
                    stopwordOrder.Add(normalizedKey);
                }
                stopwordByKey[normalizedKey] = sanitizedStopword;
            }
        }

        return new ProductionMessageLexicon
        {
            SchemaVersion = 1,
            UpdatedAt = updatedAt,
            Aliases = aliasOrder.Select(k => aliasByKey[k]).ToList(),
            Stopwords = stopwordOrder.Select(k => stopwordByKey[k]).ToList()
        };
    }
}
