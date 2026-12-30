using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using ProductionAssistant.Data;

namespace ProductionAssistant.Services;

/// <summary>Standard <see cref="IDataProvider"/> implementation backed by <see cref="TeableClient"/>.</summary>
public sealed class TeableDataProvider : IDataProvider
{
    private const int DefaultMaxFallbackRows = 5000;
    private static readonly Regex BearerTokenRegex = new(@"(?i)Bearer\s+\S+", RegexOptions.Compiled);
    private static readonly Regex TeableTokenRegex = new(@"\bteable_[A-Za-z0-9_\-]+\b", RegexOptions.Compiled);

    private readonly Func<DataConnectionProfile, TeableClient> _clientFactory;

    public TeableDataProvider(
        Func<DataConnectionProfile, TeableClient>? clientFactory = null,
        bool enableServerAggregation = true,
        int maxPageSize = 1000)
    {
        _clientFactory = clientFactory ?? (profile => new TeableClient(profile.Endpoint, profile.Secret));
        Capabilities = new(
            SupportsStableFieldId: true,
            SupportsViews: true,
            SupportsServerAggregation: enableServerAggregation,
            SupportsWrite: true,
            MaxPageSize: Math.Clamp(maxPageSize, 1, 1000));
    }

    public string ProviderType => "teable";

    public ProviderCapabilities Capabilities { get; }

    public async Task<DataConnectionTestResult> TestConnectionAsync(
        DataConnectionProfile profile,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(profile);
        try
        {
            using var client = _clientFactory(profile);
            var bases = await client.ReadAccessibleBasesAsync(cancellationToken);
            return new(true, $"Teable 连接成功（可访问 {bases.Count} 个数据空间）。", bases.Count);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (TaskCanceledException)
        {
            return new(false, "Teable 连接超时，请检查实例地址或网络。");
        }
        catch (Exception ex) when (ex is ArgumentException or HttpRequestException or JsonException or InvalidOperationException)
        {
            return new(false, SanitizeError(ex.Message, profile.Secret));
        }
    }

    public async Task<DataCatalog> GetCatalogAsync(
        DataConnectionProfile profile,
        CancellationToken cancellationToken = default) =>
        await GetCatalogCoreAsync(profile, includeFieldsAndViews: true, cancellationToken);

    /// <summary>Discovers namespaces and table IDs/names without fetching fields or views for every table.</summary>
    public async Task<DataCatalog> GetTableListCatalogAsync(
        DataConnectionProfile profile,
        CancellationToken cancellationToken = default) =>
        await GetCatalogCoreAsync(profile, includeFieldsAndViews: false, cancellationToken);

    private async Task<DataCatalog> GetCatalogCoreAsync(
        DataConnectionProfile profile,
        bool includeFieldsAndViews,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(profile);
        try
        {
            using var client = _clientFactory(profile);
            var bases = await client.ReadAccessibleBasesAsync(cancellationToken);
            using var concurrency = new SemaphoreSlim(4);
            var baseDescriptors = bases
                .Select(baseNode => (
                    Id: baseNode?["id"]?.GetValue<string>(),
                    Name: baseNode?["name"]?.GetValue<string>()))
                .Where(item => !string.IsNullOrWhiteSpace(item.Id))
                .ToArray();

            var namespaceTasks = baseDescriptors.Select(async baseItem =>
            {
                var baseId = baseItem.Id!;
                var baseName = baseItem.Name ?? baseId;
                var tablesArray = await client.ReadTablesAsync(baseId, cancellationToken);
                var tableDescriptors = tablesArray
                    .Select(item => (
                        Id: item?["id"]?.GetValue<string>(),
                        Name: item?["name"]?.GetValue<string>()))
                    .Where(item => !string.IsNullOrWhiteSpace(item.Id))
                    .ToArray();

                if (!includeFieldsAndViews)
                {
                    var lightTables = tableDescriptors
                        .Select(descriptor => new DataTableSchema(
                            descriptor.Id!,
                            descriptor.Name ?? descriptor.Id!,
                            baseId,
                            Array.Empty<DataFieldSchema>(),
                            Array.Empty<DataViewSchema>()))
                        .ToArray();
                    return new DataNamespaceSchema(baseId, baseName, lightTables);
                }

                var tableTasks = tableDescriptors.Select(async descriptor =>
                {
                    await concurrency.WaitAsync(cancellationToken);
                    try
                    {
                        var tableId = descriptor.Id!;
                        var fieldsTask = client.ReadFieldsAsync(tableId, cancellationToken);
                        var viewsTask = client.ReadViewsAsync(tableId, cancellationToken);
                        await Task.WhenAll(fieldsTask, viewsTask);
                        var fields = (await fieldsTask).Select(MapField).OfType<DataFieldSchema>().ToArray();
                        var views = (await viewsTask).Select(MapView).OfType<DataViewSchema>().ToArray();
                        return new DataTableSchema(tableId, descriptor.Name ?? tableId, baseId, fields, views);
                    }
                    finally
                    {
                        concurrency.Release();
                    }
                }).ToArray();

                var tables = await Task.WhenAll(tableTasks);
                return new DataNamespaceSchema(baseId, baseName, tables);
            }).ToArray();

            var namespaces = await Task.WhenAll(namespaceTasks);
            return new(profile.ConnectionId, ProviderType, DateTimeOffset.UtcNow, namespaces);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (TaskCanceledException)
        {
            throw new InvalidOperationException("Teable 目录读取超时，请检查实例地址或网络。");
        }
        catch (Exception ex) when (ex is ArgumentException or HttpRequestException or JsonException or InvalidOperationException)
        {
            throw new InvalidOperationException(SanitizeError(ex.Message, profile.Secret));
        }
    }

    public async Task<DataQueryResult> QueryAsync(
        DataConnectionProfile profile,
        QueryDefinition query,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(profile);
        ArgumentNullException.ThrowIfNull(query);

        var timer = Stopwatch.StartNew();
        var requests = 0;
        var timeZoneName = string.IsNullOrWhiteSpace(query.DateFilter?.TimeZone)
            ? "Asia/Shanghai"
            : query.DateFilter.TimeZone.Trim();
        var businessDateText = FormatBusinessDateText(query.DateFilter);
        var executionPath = query.Aggregation is null
            ? "detail_records"
            : (Capabilities.SupportsServerAggregation ? "server_aggregation" : "provider_fallback");

        if (!ValidateQuery(query, out var validationError, out var normalizedAgg))
        {
            return FailureResult(
                "invalid_query",
                validationError,
                executionPath,
                businessDateText,
                timeZoneName,
                timer.ElapsedMilliseconds,
                requests);
        }

        try
        {
            var timeZone = ResolveTimeZone(timeZoneName);
            var filterJson = BuildDateFilterJson(query.DateFilter, timeZone, timeZoneName);
            var projection = BuildProjection(query);
            using var client = _clientFactory(profile);

            if (query.Aggregation is null)
            {
                return await ExecuteDetailQueryAsync(
                    client,
                    query,
                    projection,
                    filterJson,
                    timeZone,
                    timeZoneName,
                    businessDateText,
                    timer,
                    cancellationToken);
            }

            if (Capabilities.SupportsServerAggregation)
            {
                try
                {
                    return await ExecuteServerAggregationAsync(
                        client,
                        query,
                        normalizedAgg,
                        projection,
                        filterJson,
                        timeZone,
                        timeZoneName,
                        businessDateText,
                        timer,
                        count => requests = count,
                        cancellationToken);
                }
                catch (HttpRequestException ex) when (ex.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.MethodNotAllowed or HttpStatusCode.NotImplemented)
                {
                    // 服务端聚合端点不可用时自动降级到 Provider 内分页聚合兜底路径。
                    executionPath = "provider_fallback";
                }
            }

            return await ExecuteFallbackAggregationAsync(
                client,
                query,
                normalizedAgg,
                projection,
                filterJson,
                timeZone,
                timeZoneName,
                businessDateText,
                timer,
                requests,
                cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (TaskCanceledException)
        {
            return FailureResult(
                "timeout",
                "Teable 查询超时，请检查网络连接后重试。",
                executionPath,
                businessDateText,
                timeZoneName,
                timer.ElapsedMilliseconds,
                requests);
        }
        catch (Exception ex) when (ex is ArgumentException or HttpRequestException or JsonException or InvalidOperationException or FormatException)
        {
            return FailureResult(
                "error",
                SanitizeError(ex.Message, profile.Secret),
                executionPath,
                businessDateText,
                timeZoneName,
                timer.ElapsedMilliseconds,
                requests);
        }
    }

    public async Task<DataWriteResult> WriteAsync(
        DataConnectionProfile profile,
        DataWriteCommand command,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(profile);
        ArgumentNullException.ThrowIfNull(command);
        if (command.FieldsByFieldId.Count == 0)
            return new(false, "写入至少需要一个映射字段。");

        try
        {
            var fields = new JsonObject();
            foreach (var pair in command.FieldsByFieldId)
            {
                if (string.IsNullOrWhiteSpace(pair.Key))
                    return new(false, "写入字段标识不能为空。");
                fields[pair.Key] = pair.Value is JsonNode node
                    ? node.DeepClone()
                    : JsonSerializer.SerializeToNode(pair.Value);
            }

            using var client = _clientFactory(profile);
            if (string.IsNullOrWhiteSpace(command.RecordId))
            {
                var created = await client.CreateRecordAsync(command.TableId, fields, cancellationToken);
                var recordId = created["records"]?[0]?["id"]?.GetValue<string>();
                return new(true, "记录已写入。", recordId);
            }

            await client.UpdateRecordAsync(command.TableId, command.RecordId, fields, cancellationToken);
            return new(true, "记录已局部更新。", command.RecordId);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (TaskCanceledException)
        {
            return new(false, "Teable 写入超时，请核对目标记录后再操作。");
        }
        catch (Exception ex) when (ex is ArgumentException or HttpRequestException or JsonException or InvalidOperationException)
        {
            return new(false, SanitizeError(ex.Message, profile.Secret));
        }
    }

    private async Task<DataQueryResult> ExecuteServerAggregationAsync(
        TeableClient client,
        QueryDefinition query,
        string normalizedAgg,
        IReadOnlyList<string> projection,
        string? filterJson,
        TimeZoneInfo timeZone,
        string timeZoneName,
        string? businessDateText,
        Stopwatch timer,
        Action<int> reportRequests,
        CancellationToken cancellationToken)
    {
        var requests = 0;
        requests++;
        reportRequests(requests);
        var rowCountJson = await client.ReadRowCountAsync(query.TableId, query.ViewId, filterJson, cancellationToken);
        var rowCount = ParseRowCount(rowCountJson);

        if (rowCount == 0)
        {
            return new(
                Succeeded: true,
                Status: "empty",
                Message: FormatEmptyMessage(query.DateFilter),
                Value: null,
                RowCount: 0,
                Unit: null,
                DecimalPlaces: null,
                SampleRecords: query.IncludeSampleRecords ? [] : null,
                Metadata: new("server_aggregation", businessDateText, timeZoneName, timer.ElapsedMilliseconds, requests));
        }

        double? value;
        var valueFieldId = query.Aggregation!.FieldId?.Trim() ?? string.Empty;
        if (normalizedAgg == BusinessDataAggregations.Count && string.IsNullOrWhiteSpace(valueFieldId))
        {
            value = rowCount;
        }
        else
        {
            var teableStat = MapTeableStatFunction(normalizedAgg);
            requests++;
            reportRequests(requests);
            var aggJson = await client.ReadAggregationAsync(query.TableId, valueFieldId, teableStat, query.ViewId, filterJson, cancellationToken);
            value = ParseAggregationValue(aggJson, valueFieldId);
        }

        IReadOnlyList<DataSampleRecord>? sampleRecords = null;
        if (query.IncludeSampleRecords)
        {
            var sampleTake = Math.Clamp(query.SampleLimit, 1, 100);
            requests++;
            reportRequests(requests);
            var sampleJson = await client.ReadFilteredRecordsAsync(
                query.TableId,
                projection,
                sampleTake,
                skip: 0,
                viewId: query.ViewId,
                filterJson: filterJson,
                cancellationToken: cancellationToken);
            var rows = ParseRecordObjects(sampleJson);
            sampleRecords = BuildSampleRecords(rows, query.DateFilter?.FieldId, valueFieldId, timeZone, sampleTake);
        }

        return new(
            Succeeded: true,
            Status: "ok",
            Message: "查询成功。",
            Value: value,
            RowCount: rowCount,
            Unit: null,
            DecimalPlaces: null,
            SampleRecords: sampleRecords,
            Metadata: new("server_aggregation", businessDateText, timeZoneName, timer.ElapsedMilliseconds, requests));
    }

    private async Task<DataQueryResult> ExecuteFallbackAggregationAsync(
        TeableClient client,
        QueryDefinition query,
        string normalizedAgg,
        IReadOnlyList<string> projection,
        string? filterJson,
        TimeZoneInfo timeZone,
        string timeZoneName,
        string? businessDateText,
        Stopwatch timer,
        int initialRequests,
        CancellationToken cancellationToken)
    {
        var maxFallbackRows = query.MaxFallbackRows > 0 ? query.MaxFallbackRows : DefaultMaxFallbackRows;
        var (exceeded, rows, requests) = await FetchAllFilteredRecordsAsync(
            client,
            query.TableId,
            projection,
            query.ViewId,
            filterJson,
            maxFallbackRows,
            initialRequests,
            cancellationToken);

        if (exceeded)
        {
            return new(
                Succeeded: false,
                Status: "row_limit_exceeded",
                Message: $"匹配记录超过 {maxFallbackRows} 条安全上限，已中断汇总以避免静默截断。",
                Value: null,
                RowCount: maxFallbackRows,
                Unit: null,
                DecimalPlaces: null,
                SampleRecords: null,
                Metadata: new("provider_fallback", businessDateText, timeZoneName, timer.ElapsedMilliseconds, requests),
                Truncated: true);
        }

        if (rows.Count == 0)
        {
            return new(
                Succeeded: true,
                Status: "empty",
                Message: FormatEmptyMessage(query.DateFilter),
                Value: null,
                RowCount: 0,
                Unit: null,
                DecimalPlaces: null,
                SampleRecords: query.IncludeSampleRecords ? [] : null,
                Metadata: new("provider_fallback", businessDateText, timeZoneName, timer.ElapsedMilliseconds, requests));
        }

        var valueFieldId = query.Aggregation!.FieldId?.Trim() ?? string.Empty;
        var value = ComputeFallbackAggregation(rows, valueFieldId, normalizedAgg);
        IReadOnlyList<DataSampleRecord>? sampleRecords = query.IncludeSampleRecords
            ? BuildSampleRecords(rows, query.DateFilter?.FieldId, valueFieldId, timeZone, Math.Clamp(query.SampleLimit, 1, 100))
            : null;

        return new(
            Succeeded: true,
            Status: "ok",
            Message: "查询成功。",
            Value: value,
            RowCount: rows.Count,
            Unit: null,
            DecimalPlaces: null,
            SampleRecords: sampleRecords,
            Metadata: new("provider_fallback", businessDateText, timeZoneName, timer.ElapsedMilliseconds, requests));
    }

    private async Task<DataQueryResult> ExecuteDetailQueryAsync(
        TeableClient client,
        QueryDefinition query,
        IReadOnlyList<string> projection,
        string? filterJson,
        TimeZoneInfo timeZone,
        string timeZoneName,
        string? businessDateText,
        Stopwatch timer,
        CancellationToken cancellationToken)
    {
        var requests = 1;
        var schemaNodes = await client.ReadFieldsAsync(query.TableId, cancellationToken);
        var allColumns = schemaNodes.Select(MapField).OfType<DataFieldSchema>().ToArray();
        var columns = projection.Count == 0
            ? allColumns
            : allColumns.Where(c => projection.Contains(c.FieldId, StringComparer.Ordinal)).ToArray();

        var orderByJson = BuildOrderByJson(query.SortFieldId, query.SortDescending);

        if (query.DetailLimit is > 0)
        {
            var limit = query.DetailLimit.Value;
            var (rows, truncated, totalRequests) = await FetchBoundedRecordsAsync(
                client,
                query.TableId,
                projection,
                query.ViewId,
                filterJson,
                orderByJson,
                limit,
                requests,
                cancellationToken,
                query.SearchKeyword);

            var limitedRecords = rows
                .Select(row => NormalizeRecordFields(row["fields"]?.AsObject(), timeZone))
                .ToArray();

            return new(
                Succeeded: true,
                Status: limitedRecords.Length == 0 ? "empty" : "ok",
                Message: limitedRecords.Length == 0 ? FormatEmptyMessage(query.DateFilter, query.SearchKeyword) : "查询成功。",
                Value: null,
                RowCount: limitedRecords.Length,
                Unit: null,
                DecimalPlaces: null,
                SampleRecords: null,
                Metadata: new("detail_records", businessDateText, timeZoneName, timer.ElapsedMilliseconds, totalRequests),
                Columns: columns,
                Records: limitedRecords,
                Truncated: truncated);
        }

        var maxFallbackRows = query.MaxFallbackRows > 0 ? query.MaxFallbackRows : DefaultMaxFallbackRows;
        var (exceeded, rawRows, allRequests) = await FetchAllFilteredRecordsAsync(
            client,
            query.TableId,
            projection,
            query.ViewId,
            filterJson,
            maxFallbackRows,
            requests,
            cancellationToken,
            orderByJson,
            query.SearchKeyword);

        if (exceeded)
        {
            return new(
                Succeeded: false,
                Status: "row_limit_exceeded",
                Message: $"匹配记录超过 {maxFallbackRows} 条安全上限，已中断明细读取以避免静默截断。",
                Value: null,
                RowCount: maxFallbackRows,
                Unit: null,
                DecimalPlaces: null,
                SampleRecords: null,
                Metadata: new("detail_records", businessDateText, timeZoneName, timer.ElapsedMilliseconds, allRequests),
                Columns: columns,
                Truncated: true);
        }

        var normalizedRecords = rawRows
            .Select(row => NormalizeRecordFields(row["fields"]?.AsObject(), timeZone))
            .ToArray();

        return new(
            Succeeded: true,
            Status: normalizedRecords.Length == 0 ? "empty" : "ok",
            Message: normalizedRecords.Length == 0 ? FormatEmptyMessage(query.DateFilter, query.SearchKeyword) : "查询成功。",
            Value: null,
            RowCount: normalizedRecords.Length,
            Unit: null,
            DecimalPlaces: null,
            SampleRecords: null,
            Metadata: new("detail_records", businessDateText, timeZoneName, timer.ElapsedMilliseconds, allRequests),
            Columns: columns,
            Records: normalizedRecords);
    }

    private async Task<(List<JsonObject> Rows, bool Truncated, int Requests)> FetchBoundedRecordsAsync(
        TeableClient client,
        string tableId,
        IReadOnlyList<string> projection,
        string? viewId,
        string? filterJson,
        string? orderByJson,
        int limit,
        int initialRequests,
        CancellationToken cancellationToken,
        string? searchKeyword = null)
    {
        var rows = new List<JsonObject>(Math.Min(limit, Capabilities.MaxPageSize));
        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        var requests = initialRequests;

        for (var skip = 0; ;)
        {
            var remainingPlusProbe = limit + 1 - rows.Count;
            var take = Math.Clamp(remainingPlusProbe, 1, Capabilities.MaxPageSize);
            requests++;
            var response = await client.ReadFilteredRecordsAsync(
                tableId,
                projection,
                take,
                skip,
                viewId,
                filterJson,
                orderByJson,
                searchKeyword,
                cancellationToken);
            var page = ParseRecordObjects(response);

            foreach (var record in page)
            {
                var id = record["id"]?.GetValue<string>()
                    ?? throw new InvalidOperationException("Teable 记录缺少 ID。");
                if (!seenIds.Add(id))
                    continue;

                if (rows.Count >= limit)
                    return (rows, true, requests);

                rows.Add(record);
            }

            if (page.Count < take)
                return (rows, false, requests);

            skip += page.Count;
        }
    }

    private static string? BuildOrderByJson(string? sortFieldId, bool descending)
    {
        if (string.IsNullOrWhiteSpace(sortFieldId))
            return null;

        return JsonSerializer.Serialize(new[]
        {
            new { fieldId = sortFieldId.Trim(), order = descending ? "desc" : "asc" }
        });
    }

    private async Task<(bool Exceeded, List<JsonObject> Rows, int Requests)> FetchAllFilteredRecordsAsync(
        TeableClient client,
        string tableId,
        IReadOnlyList<string> projection,
        string? viewId,
        string? filterJson,
        int maxRows,
        int initialRequests,
        CancellationToken cancellationToken,
        string? orderByJson = null,
        string? searchKeyword = null)
    {
        var pageSize = Capabilities.MaxPageSize;
        var rows = new List<JsonObject>();
        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        var requests = initialRequests;

        for (var skip = 0; ; skip += pageSize)
        {
            requests++;
            var response = await client.ReadFilteredRecordsAsync(
                tableId,
                projection,
                pageSize,
                skip,
                viewId,
                filterJson,
                orderByJson,
                searchKeyword,
                cancellationToken);
            var page = ParseRecordObjects(response);

            foreach (var record in page)
            {
                var id = record["id"]?.GetValue<string>()
                    ?? throw new InvalidOperationException("Teable 记录缺少 ID。");
                if (!seenIds.Add(id))
                    throw new InvalidOperationException("Teable 分页出现重复记录，已停止统计。");

                if (rows.Count >= maxRows)
                    return (true, rows, requests);

                rows.Add(record);
            }

            if (page.Count < pageSize)
                return (false, rows, requests);

            if (rows.Count == maxRows)
            {
                requests++;
                var probe = await client.ReadFilteredRecordsAsync(
                    tableId,
                    projection,
                    take: 1,
                    skip: rows.Count,
                    viewId: viewId,
                    filterJson: filterJson,
                    searchKeyword: searchKeyword,
                    cancellationToken: cancellationToken);
                var probeRows = ParseRecordObjects(probe);
                return (probeRows.Count > 0, rows, requests);
            }
        }
    }

    internal static string? BuildDateFilterJson(QueryDateFilter? dateFilter, TimeZoneInfo timeZone, string timeZoneName)
    {
        if (dateFilter is null) return null;

        if (dateFilter.StartDate == dateFilter.EndDate)
        {
            var iso = FormatLocalDateTimeOffset(dateFilter.StartDate, TimeOnly.MinValue, timeZone);
            var filter = new JsonObject
            {
                ["conjunction"] = "and",
                ["filterSet"] = new JsonArray
                {
                    new JsonObject
                    {
                        ["fieldId"] = dateFilter.FieldId,
                        ["operator"] = "is",
                        ["value"] = new JsonObject
                        {
                            ["mode"] = "exactDate",
                            ["exactDate"] = iso,
                            ["timeZone"] = timeZoneName
                        }
                    }
                }
            };
            return filter.ToJsonString();
        }

        var startIso = FormatLocalDateTimeOffset(dateFilter.StartDate, TimeOnly.MinValue, timeZone);
        var endIso = FormatLocalDateTimeOffset(dateFilter.EndDate, new TimeOnly(23, 59, 59), timeZone);
        var rangeFilter = new JsonObject
        {
            ["conjunction"] = "and",
            ["filterSet"] = new JsonArray
            {
                new JsonObject
                {
                    ["fieldId"] = dateFilter.FieldId,
                    ["operator"] = "isOnOrAfter",
                    ["value"] = new JsonObject
                    {
                        ["mode"] = "exactDate",
                        ["exactDate"] = startIso,
                        ["timeZone"] = timeZoneName
                    }
                },
                new JsonObject
                {
                    ["fieldId"] = dateFilter.FieldId,
                    ["operator"] = "isOnOrBefore",
                    ["value"] = new JsonObject
                    {
                        ["mode"] = "exactDate",
                        ["exactDate"] = endIso,
                        ["timeZone"] = timeZoneName
                    }
                }
            }
        };
        return rangeFilter.ToJsonString();
    }

    public static TimeZoneInfo ResolveTimeZone(string timeZoneName)
    {
        if (TimeZoneInfo.TryFindSystemTimeZoneById(timeZoneName, out var resolved))
            return resolved;
        if (string.Equals(timeZoneName, "Asia/Shanghai", StringComparison.OrdinalIgnoreCase) &&
            TimeZoneInfo.TryFindSystemTimeZoneById("China Standard Time", out var chinaTz))
            return chinaTz;
        throw new ArgumentException($"不支持的业务时区：{timeZoneName}。");
    }

    private static string FormatLocalDateTimeOffset(DateOnly date, TimeOnly time, TimeZoneInfo timeZone)
    {
        var local = date.ToDateTime(time, DateTimeKind.Unspecified);
        var offset = timeZone.GetUtcOffset(local);
        return new DateTimeOffset(local, offset).ToString("yyyy-MM-ddTHH:mm:sszzz", CultureInfo.InvariantCulture);
    }

    private static bool ValidateQuery(QueryDefinition query, out string error, out string normalizedAgg)
    {
        normalizedAgg = string.Empty;
        if (string.IsNullOrWhiteSpace(query.TableId))
        {
            error = "查询缺少目标表 ID。";
            return false;
        }

        if (query.DateFilter is { } filter)
        {
            if (string.IsNullOrWhiteSpace(filter.FieldId))
            {
                error = "日期过滤缺少日期字段 ID。";
                return false;
            }
            if (filter.StartDate > filter.EndDate)
            {
                error = "开始日期不能晚于结束日期。";
                return false;
            }
        }

        if (query.Aggregation is { } aggregation)
        {
            if (!BusinessDataAggregations.TryNormalize(aggregation.Function, out normalizedAgg))
            {
                error = $"不支持的统计方式：{aggregation.Function}。";
                return false;
            }
            if (BusinessDataAggregations.RequiresNumericValueField(normalizedAgg) &&
                string.IsNullOrWhiteSpace(aggregation.FieldId))
            {
                error = $"统计方式 {normalizedAgg} 必须指定数值字段 ID。";
                return false;
            }
        }

        error = string.Empty;
        return true;
    }

    private static IReadOnlyList<string> BuildProjection(QueryDefinition query)
    {
        // 明细模式未显式指定投影列时返回全表列，不能被 DateFilter 自动收窄为仅日期列。
        if (query.Aggregation is null && (query.ProjectionFieldIds is null || query.ProjectionFieldIds.Count == 0))
            return [];

        var ids = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);

        void AddIfValid(string? id)
        {
            if (!string.IsNullOrWhiteSpace(id) && seen.Add(id.Trim()))
                ids.Add(id.Trim());
        }

        if (query.ProjectionFieldIds is not null)
        {
            foreach (var id in query.ProjectionFieldIds)
                AddIfValid(id);
        }

        AddIfValid(query.DateFilter?.FieldId);
        AddIfValid(query.Aggregation?.FieldId);
        return ids;
    }

    private static string MapTeableStatFunction(string normalizedAgg) => normalizedAgg switch
    {
        BusinessDataAggregations.Sum => "sum",
        BusinessDataAggregations.Avg => "average",
        BusinessDataAggregations.Min => "min",
        BusinessDataAggregations.Max => "max",
        BusinessDataAggregations.Count => "filled",
        _ => throw new ArgumentException($"不支持的统计方式：{normalizedAgg}。")
    };

    private static int ParseRowCount(JsonObject response)
    {
        var node = response["rowCount"] ?? throw new InvalidOperationException("Teable 行数聚合响应缺少 rowCount。");
        if (node is JsonValue value)
        {
            if (value.TryGetValue<int>(out var intVal)) return intVal;
            if (value.TryGetValue<long>(out var longVal)) return checked((int)longVal);
            if (value.TryGetValue<double>(out var doubleVal)) return checked((int)Math.Round(doubleVal));
        }
        throw new InvalidOperationException("Teable rowCount 格式无效。");
    }

    private static double? ParseAggregationValue(JsonObject response, string fieldId)
    {
        var aggregations = response["aggregations"]?.AsArray()
            ?? throw new InvalidOperationException("Teable 聚合响应缺少 aggregations 数组。");
        var target = aggregations
            .OfType<JsonObject>()
            .FirstOrDefault(item => string.Equals(item["fieldId"]?.GetValue<string>(), fieldId, StringComparison.Ordinal))
            ?? aggregations.OfType<JsonObject>().FirstOrDefault();

        var valueNode = target?["total"]?["value"];
        return TryReadNumericNode(valueNode);
    }

    private static double? ComputeFallbackAggregation(
        IReadOnlyList<JsonObject> rows,
        string valueFieldId,
        string normalizedAgg)
    {
        if (normalizedAgg == BusinessDataAggregations.Count)
        {
            if (string.IsNullOrWhiteSpace(valueFieldId))
                return rows.Count;
            var filled = rows.Count(row => IsFilledNode(row["fields"]?[valueFieldId]));
            return filled;
        }

        var numbers = new List<double>(rows.Count);
        foreach (var row in rows)
        {
            var number = TryReadNumericNode(row["fields"]?[valueFieldId]);
            if (number.HasValue)
                numbers.Add(number.Value);
        }

        if (numbers.Count == 0)
            return null;

        return normalizedAgg switch
        {
            BusinessDataAggregations.Sum => numbers.Sum(),
            BusinessDataAggregations.Avg => numbers.Average(),
            BusinessDataAggregations.Min => numbers.Min(),
            BusinessDataAggregations.Max => numbers.Max(),
            _ => throw new ArgumentException($"不支持的统计方式：{normalizedAgg}。")
        };
    }

    private static bool IsFilledNode(JsonNode? node)
    {
        if (node is null) return false;
        if (node is JsonValue value && value.TryGetValue<string>(out var text))
            return !string.IsNullOrWhiteSpace(text);
        if (node is JsonArray array)
            return array.Count > 0;
        return true;
    }

    private static List<JsonObject> ParseRecordObjects(JsonObject response)
    {
        var recordsArray = response["records"]?.AsArray()
            ?? throw new InvalidOperationException("Teable 记录响应缺少 records 数组。");
        var list = new List<JsonObject>(recordsArray.Count);
        foreach (var item in recordsArray)
        {
            if (item is JsonObject obj)
                list.Add(obj);
        }
        return list;
    }

    private static IReadOnlyList<DataSampleRecord> BuildSampleRecords(
        IReadOnlyList<JsonObject> rows,
        string? dateFieldId,
        string? valueFieldId,
        TimeZoneInfo timeZone,
        int sampleLimit)
    {
        var samples = new List<DataSampleRecord>(Math.Min(rows.Count, sampleLimit));
        foreach (var row in rows.Take(sampleLimit))
        {
            var recordId = row["id"]?.GetValue<string>() ?? string.Empty;
            var fieldsObj = row["fields"]?.AsObject();
            var normalizedFields = NormalizeRecordFields(fieldsObj, timeZone);

            string? dateText = null;
            if (!string.IsNullOrWhiteSpace(dateFieldId) &&
                fieldsObj?[dateFieldId] is { } dateNode)
            {
                dateText = FormatDateCell(dateNode, timeZone);
            }

            double? numericValue = !string.IsNullOrWhiteSpace(valueFieldId)
                ? TryReadNumericNode(fieldsObj?[valueFieldId])
                : null;

            samples.Add(new(recordId, dateText, numericValue, normalizedFields));
        }
        return samples;
    }

    private static IReadOnlyDictionary<string, object?> NormalizeRecordFields(JsonObject? fieldsObj, TimeZoneInfo timeZone)
    {
        if (fieldsObj is null)
            return new Dictionary<string, object?>(StringComparer.Ordinal);

        var result = new Dictionary<string, object?>(fieldsObj.Count, StringComparer.Ordinal);
        foreach (var pair in fieldsObj)
            result[pair.Key] = NormalizeScalarValue(pair.Value, timeZone);
        return result;
    }

    private static object? NormalizeScalarValue(JsonNode? node, TimeZoneInfo timeZone)
    {
        if (node is null) return null;
        if (node is JsonValue value)
        {
            if (value.TryGetValue<double>(out var number)) return number;
            if (value.TryGetValue<bool>(out var boolean)) return boolean;
            if (value.TryGetValue<string>(out var text))
            {
                if (LooksLikeIsoTimestamp(text) &&
                    DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var dto))
                {
                    var local = TimeZoneInfo.ConvertTime(dto, timeZone);
                    return local.TimeOfDay == TimeSpan.Zero
                        ? local.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
                        : local.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
                }
                return text;
            }
            return value.ToJsonString();
        }
        if (node is JsonArray array)
            return string.Join(", ", array.Select(item => item?["title"]?.GetValue<string>() ?? item?["name"]?.GetValue<string>() ?? item?.ToJsonString() ?? string.Empty)
                .Where(s => !string.IsNullOrEmpty(s)));
        if (node is JsonObject obj)
            return obj["title"]?.GetValue<string>() ?? obj["name"]?.GetValue<string>() ?? obj.ToJsonString();
        return null;
    }

    private static string? FormatDateCell(JsonNode node, TimeZoneInfo timeZone)
    {
        if (node is not JsonValue value || !value.TryGetValue<string>(out var raw) || string.IsNullOrWhiteSpace(raw))
            return null;
        if (DateTimeOffset.TryParse(raw, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var dto))
        {
            var local = TimeZoneInfo.ConvertTime(dto, timeZone);
            return local.TimeOfDay == TimeSpan.Zero
                ? local.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
                : local.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
        }
        return raw;
    }

    private static bool LooksLikeIsoTimestamp(string text) =>
        text.Length >= 19 && text[4] == '-' && text[7] == '-' && text[10] == 'T';

    private static double? TryReadNumericNode(JsonNode? node)
    {
        if (node is null) return null;
        if (node is JsonValue value)
        {
            if (value.TryGetValue<double>(out var number))
                return double.IsNaN(number) || double.IsInfinity(number) ? null : number;
            if (value.TryGetValue<decimal>(out var dec))
                return (double)dec;
            if (value.TryGetValue<long>(out var longVal))
                return longVal;
            if (value.TryGetValue<string>(out var text) &&
                double.TryParse(text, NumberStyles.Float | NumberStyles.AllowThousands, CultureInfo.InvariantCulture, out var parsed) &&
                !double.IsNaN(parsed) && !double.IsInfinity(parsed))
                return parsed;
        }
        return null;
    }

    private static string? FormatBusinessDateText(QueryDateFilter? filter)
    {
        if (filter is null) return null;
        return filter.StartDate == filter.EndDate
            ? filter.StartDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
            : $"{filter.StartDate:yyyy-MM-dd}..{filter.EndDate:yyyy-MM-dd}";
    }

    private static string FormatEmptyMessage(QueryDateFilter? filter, string? searchKeyword = null)
    {
        if (filter is null)
            return string.IsNullOrWhiteSpace(searchKeyword) ? "暂无记录。" : "未找到匹配的记录。";
        return filter.StartDate == filter.EndDate
            ? "当日无匹配记录。"
            : "所选日期范围内无匹配记录。";
    }

    private static DataQueryResult FailureResult(
        string status,
        string message,
        string executionPath,
        string? businessDateText,
        string timeZoneName,
        long elapsedMilliseconds,
        int requests) =>
        new(
            Succeeded: false,
            Status: status,
            Message: message,
            Value: null,
            RowCount: 0,
            Unit: null,
            DecimalPlaces: null,
            SampleRecords: null,
            Metadata: new(executionPath, businessDateText, timeZoneName, elapsedMilliseconds, requests));

    internal static DataFieldSchema? MapField(JsonNode? node)
    {
        var id = node?["id"]?.GetValue<string>();
        if (string.IsNullOrWhiteSpace(id)) return null;
        var name = node?["name"]?.GetValue<string>() ?? id;
        var rawType = node?["type"]?.GetValue<string>() ?? string.Empty;
        var cellValueType = node?["cellValueType"]?.GetValue<string>();
        var isPrimary = node?["isPrimary"]?.GetValue<bool>() == true;
        var foreignTableId = node?["options"]?["foreignTableId"]?.GetValue<string>();

        var normalizedType = NormalizeFieldType(rawType);
        var isNumeric = rawType is "number" or "rating" or "autoNumber" ||
                        (rawType is "formula" or "rollup" && string.Equals(cellValueType, "number", StringComparison.OrdinalIgnoreCase));
        var isDate = rawType is "date" or "createdTime" or "lastModifiedTime" ||
                     (rawType is "formula" or "rollup" && string.Equals(cellValueType, "dateTime", StringComparison.OrdinalIgnoreCase));

        return new(id, name, normalizedType, rawType, isNumeric, isDate, isPrimary, foreignTableId);
    }

    internal static DataViewSchema? MapView(JsonNode? node)
    {
        var id = node?["id"]?.GetValue<string>();
        if (string.IsNullOrWhiteSpace(id)) return null;
        var name = node?["name"]?.GetValue<string>() ?? id;
        var viewType = node?["type"]?.GetValue<string>() ?? "grid";
        return new(id, name, viewType);
    }

    internal static string NormalizeFieldType(string rawType) => rawType switch
    {
        "singleLineText" or "longText" or "user" or "createdBy" or "lastModifiedBy" => "text",
        "number" or "rating" or "autoNumber" => "number",
        "date" or "createdTime" or "lastModifiedTime" => "date",
        "checkbox" => "boolean",
        "singleSelect" or "multipleSelect" => "select",
        "link" => "relation",
        "formula" => "formula",
        "rollup" => "rollup",
        _ => "other"
    };

    public static string SanitizeError(string message, string? secret)
    {
        if (string.IsNullOrWhiteSpace(message)) return "Teable 请求失败。";
        var sanitized = string.IsNullOrEmpty(secret)
            ? message
            : message.Replace(secret, "***", StringComparison.Ordinal);
        sanitized = BearerTokenRegex.Replace(sanitized, "Bearer ***");
        sanitized = TeableTokenRegex.Replace(sanitized, "***");
        return sanitized;
    }
}
