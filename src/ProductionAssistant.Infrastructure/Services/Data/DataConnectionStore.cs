using ProductionAssistant.Data;

namespace ProductionAssistant.Services;

/// <summary>Persisted connection metadata entry in <c>data-connections.json</c> (credentials stay in <c>teable-settings.json</c>).</summary>
public sealed record DataConnectionRecord(
    string ConnectionId,
    string DisplayName,
    string ProviderType,
    string Endpoint);

public sealed record DataConnectionsDocument(
    int Version,
    IReadOnlyList<DataConnectionRecord> Connections);

/// <summary>Manages database-agnostic connection metadata in an isolated JSON file while sharing DPAPI secrets with <see cref="TeableSettingsStore"/>.</summary>
public sealed class DataConnectionStore
{
    public const string FileName = "data-connections.json";
    public const string DefaultTeableConnectionId = "teable-default";
    public const string DefaultConnectionId = DefaultTeableConnectionId;

    private readonly AtomicJsonStore<DataConnectionsDocument> _store;
    private readonly Func<string, DataConnectionProfile?>? _runtimeProfileResolver;

    public DataConnectionStore(
        string? path = null,
        Action<string>? diagnostic = null,
        Func<string, DataConnectionProfile?>? runtimeProfileResolver = null)
    {
        var resolvedPath = path ?? Path.Combine(RuntimeEnvironment.DataDirectory, FileName);
        _store = new(
            resolvedPath,
            () => new(1, []),
            doc => doc.Version >= 1 && doc.Connections is not null,
            diagnostic ?? (_ => { }));
        _runtimeProfileResolver = runtimeProfileResolver;
    }

    /// <summary>Builds the active default connection profile including decrypted runtime secret.</summary>
    public static DataConnectionProfile LoadDefaultProfile(string? serverUrlOverride = null, string? tokenOverride = null)
    {
        var teable = TeableSettingsStore.Load();
        var endpoint = string.IsNullOrWhiteSpace(serverUrlOverride) ? teable.ServerUrl : serverUrlOverride.Trim();
        var secret = string.IsNullOrWhiteSpace(tokenOverride) ? teable.Token : tokenOverride.Trim();
        return new(DefaultConnectionId, "Teable", "teable", endpoint, secret);
    }

    /// <summary>Returns whether the default database connection has both endpoint and secret configured.</summary>
    public static bool IsDefaultConnectionConfigured()
    {
        var teable = TeableSettingsStore.Load();
        return !string.IsNullOrWhiteSpace(teable.ServerUrl) && !string.IsNullOrWhiteSpace(teable.Token);
    }

    /// <summary>Builds the active Teable connection profile including decrypted runtime secret from <see cref="TeableSettingsStore"/>.</summary>
    public static DataConnectionProfile LoadDefaultTeableProfile(string? serverUrlOverride = null, string? tokenOverride = null) =>
        LoadDefaultProfile(serverUrlOverride, tokenOverride);

    /// <summary>Lists connection profiles without exposing secrets (for UI/catalog presentation).</summary>
    public IReadOnlyList<DataConnectionProfile> ListProfiles()
    {
        var teable = TeableSettingsStore.Load();
        var result = new List<DataConnectionProfile>
        {
            new(DefaultTeableConnectionId, "Teable", "teable", teable.ServerUrl, Secret: string.Empty)
        };

        var doc = _store.Read();
        foreach (var item in doc.Connections)
        {
            if (string.IsNullOrWhiteSpace(item.ConnectionId) ||
                string.Equals(item.ConnectionId, DefaultTeableConnectionId, StringComparison.OrdinalIgnoreCase))
                continue;
            result.Add(new(item.ConnectionId, item.DisplayName, item.ProviderType, item.Endpoint, Secret: string.Empty));
        }

        return result;
    }

    /// <summary>Resolves a runtime connection profile (including decrypted secret for the default Teable connection).</summary>
    public bool TryGetRuntimeProfile(string connectionId, out DataConnectionProfile? profile)
    {
        if (string.IsNullOrWhiteSpace(connectionId))
        {
            profile = null;
            return false;
        }

        var normalizedId = connectionId.Trim();
        if (_runtimeProfileResolver is not null)
        {
            var resolved = _runtimeProfileResolver(normalizedId);
            if (resolved is not null)
            {
                profile = resolved;
                return true;
            }
        }

        if (string.Equals(normalizedId, DefaultTeableConnectionId, StringComparison.OrdinalIgnoreCase))
        {
            profile = LoadDefaultTeableProfile();
            return true;
        }

        var item = _store.Read().Connections.FirstOrDefault(c =>
            string.Equals(c.ConnectionId, normalizedId, StringComparison.OrdinalIgnoreCase));
        if (item is null)
        {
            profile = null;
            return false;
        }

        profile = new(item.ConnectionId, item.DisplayName, item.ProviderType, item.Endpoint, Secret: string.Empty);
        return true;
    }

    public void SaveProfileMetadata(DataConnectionRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);
        if (string.IsNullOrWhiteSpace(record.ConnectionId))
            throw new ArgumentException("连接标识不能为空。", nameof(record));

        _store.Update(current =>
        {
            var next = current.Connections
                .Where(item => !string.Equals(item.ConnectionId, record.ConnectionId, StringComparison.OrdinalIgnoreCase))
                .Append(record)
                .ToArray();
            return (current with { Connections = next }, true);
        });
    }
}
