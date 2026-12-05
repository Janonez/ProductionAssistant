namespace ProductionAssistant.Data;

/// <summary>Translates <see cref="BusinessDataDefinition"/> instances into parameterized queries and executes them via <see cref="IDataProvider"/>.</summary>
public interface IDataQueryService
{
    QueryDefinition BuildQuery(
        BusinessDataDefinition definition,
        DateOnly businessDate,
        DateOnly? endDate = null,
        bool includeSampleRecords = false,
        int sampleLimit = 20,
        bool detailMode = false,
        int maxFallbackRows = 5000);

    Task<DataQueryResult> QueryByDefinitionIdAsync(
        string definitionId,
        DateOnly businessDate,
        bool includeSampleRecords = false,
        int sampleLimit = 20,
        DateOnly? endDate = null,
        CancellationToken cancellationToken = default);

    Task<DataQueryResult> QueryDefinitionAsync(
        BusinessDataDefinition definition,
        DateOnly businessDate,
        bool includeSampleRecords = false,
        int sampleLimit = 20,
        DateOnly? endDate = null,
        CancellationToken cancellationToken = default);

    Task<DataQueryResult> ExecuteQueryAsync(
        QueryDefinition query,
        string? unit = null,
        int? decimalPlaces = null,
        CancellationToken cancellationToken = default);
}
