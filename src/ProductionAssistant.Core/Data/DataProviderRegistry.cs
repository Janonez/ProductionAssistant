namespace ProductionAssistant.Data;

/// <summary>Registry mapping provider type identifiers to <see cref="IDataProvider"/> implementations.</summary>
public sealed class DataProviderRegistry
{
    private readonly Dictionary<string, IDataProvider> _providers = new(StringComparer.OrdinalIgnoreCase);

    public DataProviderRegistry()
    {
    }

    public DataProviderRegistry(IEnumerable<IDataProvider> providers)
    {
        ArgumentNullException.ThrowIfNull(providers);
        foreach (var provider in providers)
            Register(provider);
    }

    public void Register(IDataProvider provider)
    {
        ArgumentNullException.ThrowIfNull(provider);
        if (string.IsNullOrWhiteSpace(provider.ProviderType))
            throw new ArgumentException("数据提供程序标识不能为空。", nameof(provider));
        _providers[provider.ProviderType.Trim()] = provider;
    }

    public IDataProvider Get(string providerType)
    {
        if (TryGet(providerType, out var provider) && provider is not null)
            return provider;
        throw new InvalidOperationException($"不支持的数据源类型：{providerType}。");
    }

    public bool TryGet(string providerType, out IDataProvider? provider)
    {
        if (string.IsNullOrWhiteSpace(providerType))
        {
            provider = null;
            return false;
        }
        return _providers.TryGetValue(providerType.Trim(), out provider);
    }

    public IReadOnlyList<string> ListProviderTypes() =>
        _providers.Keys.OrderBy(key => key, StringComparer.OrdinalIgnoreCase).ToArray();
}
