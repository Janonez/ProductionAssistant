using System.Globalization;
using ProductionAssistant.Data;

namespace ProductionAssistant.Services;

/// <summary>Executes parameterized queries built from <see cref="BusinessDataDefinition"/> via <see cref="IDataProvider"/>.</summary>
public sealed class DataQueryService : IDataQueryService
{
    private readonly BusinessDataDefinitionStore _store;
    private readonly DataProviderRegistry _providers;
    private readonly Func<string, DataConnectionProfile?> _profileResolver;
    private readonly BusinessDataDefinitionService? _definitionService;

    public DataQueryService(
        BusinessDataDefinitionStore store,
        DataProviderRegistry providers,
        DataConnectionStore connections,
        BusinessDataDefinitionService? definitionService = null)
        : this(
            store,
            providers,
            id => connections.TryGetRuntimeProfile(id, out var profile) ? profile : null,
            definitionService)
    {
    }

    public DataQueryService(
        BusinessDataDefinitionStore store,
        DataProviderRegistry providers,
        Func<string, DataConnectionProfile?> profileResolver,
        BusinessDataDefinitionService? definitionService = null)
    {
        _store = store ?? throw new ArgumentNullException(nameof(store));
        _providers = providers ?? throw new ArgumentNullException(nameof(providers));
        _profileResolver = profileResolver ?? throw new ArgumentNullException(nameof(profileResolver));
        _definitionService = definitionService;
    }

    public QueryDefinition BuildQuery(
        BusinessDataDefinition definition,
        DateOnly businessDate,
        DateOnly? endDate = null,
        bool includeSampleRecords = false,
        int sampleLimit = 20,
        bool detailMode = false,
        int maxFallbackRows = 5000)
    {
        ArgumentNullException.ThrowIfNull(definition);
        var resolvedEnd = endDate ?? businessDate;
        if (businessDate > resolvedEnd)
            throw new ArgumentException("开始日期不能晚于结束日期。", nameof(businessDate));

        var timeZone = string.IsNullOrWhiteSpace(definition.TimeZone) ? "Asia/Shanghai" : definition.TimeZone.Trim();
        var projection = new[] { definition.DateFieldId, definition.ValueFieldId }
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        return new QueryDefinition(
            ConnectionId: definition.ConnectionId,
            ProviderType: definition.ProviderType,
            TableId: definition.TableId,
            ViewId: definition.ViewId,
            ProjectionFieldIds: projection,
            DateFilter: new QueryDateFilter(definition.DateFieldId, businessDate, resolvedEnd, timeZone),
            Aggregation: detailMode ? null : new QueryAggregation(definition.ValueFieldId, definition.Aggregation),
            IncludeSampleRecords: includeSampleRecords,
            SampleLimit: Math.Clamp(sampleLimit, 1, 100),
            MaxFallbackRows: maxFallbackRows > 0 ? maxFallbackRows : 5000);
    }

    public async Task<DataQueryResult> QueryByDefinitionIdAsync(
        string definitionId,
        DateOnly businessDate,
        bool includeSampleRecords = false,
        int sampleLimit = 20,
        DateOnly? endDate = null,
        CancellationToken cancellationToken = default)
    {
        var definition = _store.GetById(definitionId);
        if (definition is null)
        {
            var dateText = endDate is { } end && end != businessDate
                ? $"{businessDate:yyyy-MM-dd}..{end:yyyy-MM-dd}"
                : businessDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            return new(
                Succeeded: false,
                Status: "definition_not_found",
                Message: "原数据来源已删除，请重新选择。",
                Value: null,
                RowCount: 0,
                Unit: null,
                DecimalPlaces: null,
                SampleRecords: null,
                Metadata: new("none", dateText, "Asia/Shanghai", 0, 0));
        }

        return await QueryDefinitionAsync(definition, businessDate, includeSampleRecords, sampleLimit, endDate, cancellationToken);
    }

    public async Task<DataQueryResult> QueryDefinitionAsync(
        BusinessDataDefinition definition,
        DateOnly businessDate,
        bool includeSampleRecords = false,
        int sampleLimit = 20,
        DateOnly? endDate = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(definition);
        var query = BuildQuery(definition, businessDate, endDate, includeSampleRecords, sampleLimit);
        var result = await ExecuteQueryAsync(query, definition.Unit, definition.DecimalPlaces, cancellationToken);

        if (!result.Succeeded && result.Status == "error" && _definitionService is not null)
        {
            try
            {
                var validation = await _definitionService.ValidateByIdAsync(definition.Id, cancellationToken);
                if (validation.BindingStatus == BindingHealthStatus.NeedsRebind && validation.Issues.Count > 0)
                {
                    return result with
                    {
                        Status = "needs_rebind",
                        Message = string.Join("；", validation.Issues.Select(i => i.Message))
                    };
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch
            {
                // L3 诊断失败时保留原始脱敏错误，不覆盖原始上下文。
            }
        }

        return result;
    }

    public async Task<DataQueryResult> ExecuteQueryAsync(
        QueryDefinition query,
        string? unit = null,
        int? decimalPlaces = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(query);
        var dateText = query.DateFilter is null
            ? null
            : (query.DateFilter.StartDate == query.DateFilter.EndDate
                ? query.DateFilter.StartDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
                : $"{query.DateFilter.StartDate:yyyy-MM-dd}..{query.DateFilter.EndDate:yyyy-MM-dd}");
        var timeZone = string.IsNullOrWhiteSpace(query.DateFilter?.TimeZone)
            ? "Asia/Shanghai"
            : query.DateFilter.TimeZone.Trim();

        var profile = _profileResolver(query.ConnectionId);
        if (profile is null)
        {
            return new(
                Succeeded: false,
                Status: "connection_not_found",
                Message: $"找不到数据库连接：{query.ConnectionId}。",
                Value: null,
                RowCount: 0,
                Unit: unit,
                DecimalPlaces: decimalPlaces,
                SampleRecords: null,
                Metadata: new("none", dateText, timeZone, 0, 0));
        }

        var providerType = string.IsNullOrWhiteSpace(query.ProviderType) ? profile.ProviderType : query.ProviderType;
        if (!_providers.TryGet(providerType, out var provider) || provider is null)
        {
            return new(
                Succeeded: false,
                Status: "unsupported_provider",
                Message: $"不支持的数据源类型：{providerType}。",
                Value: null,
                RowCount: 0,
                Unit: unit,
                DecimalPlaces: decimalPlaces,
                SampleRecords: null,
                Metadata: new("none", dateText, timeZone, 0, 0));
        }

        var result = await provider.QueryAsync(profile, query, cancellationToken);
        return result with { Unit = unit, DecimalPlaces = decimalPlaces };
    }
}
