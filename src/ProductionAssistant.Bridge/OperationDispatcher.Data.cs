using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using ProductionAssistant.Data;
using ProductionAssistant.Services;

namespace ProductionAssistant;

public sealed partial class OperationDispatcher
{
    internal object ListDataConnections(DataProviderRegistry? providers = null)
    {
        var resolvedProviders = providers ?? AppServices.DataProviders;
        var connections = AppServices.CreateDataConnectionStore();
        var teable = TeableSettingsStore.Load();

        var items = connections.ListProfiles().Select(profile =>
        {
            var isDefaultTeable = string.Equals(
                profile.ConnectionId,
                DataConnectionStore.DefaultTeableConnectionId,
                StringComparison.OrdinalIgnoreCase);
            var configured = isDefaultTeable
                ? !string.IsNullOrWhiteSpace(teable.ServerUrl) && !string.IsNullOrWhiteSpace(teable.Token)
                : !string.IsNullOrWhiteSpace(profile.Endpoint);
            var capabilities = resolvedProviders.TryGet(profile.ProviderType, out var provider) && provider is not null
                ? provider.Capabilities
                : null;

            return new
            {
                connectionId = profile.ConnectionId,
                displayName = profile.DisplayName,
                providerType = profile.ProviderType,
                endpoint = profile.Endpoint,
                configured,
                capabilities
            };
        }).ToArray();

        return new { connections = items };
    }

    internal async Task<DataConnectionTestResult> TestDataConnectionAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {
        var resolvedProviders = providers ?? AppServices.DataProviders;
        var connections = AppServices.CreateDataConnectionStore();

        var connectionId = ReadString(payload, "connectionId").Trim();
        if (string.IsNullOrWhiteSpace(connectionId))
            connectionId = DataConnectionStore.DefaultTeableConnectionId;

        connections.TryGetRuntimeProfile(connectionId, out var storedProfile);

        var providerType = FirstNonEmpty(
            ReadString(payload, "providerType"),
            storedProfile?.ProviderType,
            "teable");
        var endpoint = FirstNonEmpty(
            ReadString(payload, "serverUrl"),
            ReadString(payload, "endpoint"),
            storedProfile?.Endpoint);
        var rawToken = ReadString(payload, "token");
        var tokenChanged = payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("tokenChanged", out var tokenChangedEl) &&
            tokenChangedEl.ValueKind == JsonValueKind.True;
        var secret = tokenChanged && string.IsNullOrWhiteSpace(rawToken)
            ? string.Empty
            : FirstNonEmpty(
                IsCredentialMaskOrEmpty(rawToken) ? string.Empty : rawToken,
                storedProfile?.Secret);
        var displayName = FirstNonEmpty(storedProfile?.DisplayName, providerType);

        var provider = resolvedProviders.Get(providerType);
        var profile = new DataConnectionProfile(
            connectionId,
            displayName,
            provider.ProviderType,
            endpoint,
            secret);

        return await provider.TestConnectionAsync(profile, cancellationToken);
    }

    internal object OpenDataConnection(JsonElement payload, Action<Uri>? launcher = null)
    {
        var connectionId = ReadString(payload, "connectionId").Trim();
        if (string.IsNullOrWhiteSpace(connectionId))
            connectionId = DataConnectionStore.DefaultTeableConnectionId;

        var connections = AppServices.CreateDataConnectionStore();
        var profile = RequireRuntimeProfile(connections, connectionId);

        if (!Uri.TryCreate(profile.Endpoint.Trim(), UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new InvalidOperationException("数据库连接地址无效，请检查连接设置。");
        }

        if (launcher is not null)
        {
            launcher(uri);
        }
        else
        {
            using var process = Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }

        return new { opened = true };
    }

    internal async Task<object> GetDataCatalogAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {
        var resolvedProviders = providers ?? AppServices.DataProviders;
        var connections = AppServices.CreateDataConnectionStore();
        var visibilityStore = AppServices.CreateDataTableVisibilityStore();

        var connectionId = ReadString(payload, "connectionId").Trim();
        if (string.IsNullOrWhiteSpace(connectionId))
            connectionId = DataConnectionStore.DefaultTeableConnectionId;

        var profile = RequireRuntimeProfile(connections, connectionId);
        var provider = resolvedProviders.Get(profile.ProviderType);

        DataCatalog catalog;
        try
        {
            catalog = await provider.GetCatalogAsync(profile, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            throw new InvalidOperationException(TeableDataProvider.SanitizeError(ex.Message, profile.Secret));
        }

        var visibility = visibilityStore.ReconcileWithCatalog(catalog);
        return new
        {
            connectionId = catalog.ConnectionId,
            providerType = catalog.ProviderType,
            fetchedAtUtc = catalog.FetchedAtUtc,
            namespaces = catalog.Namespaces,
            visibility = new
            {
                mode = visibility.Mode,
                visibleTableIds = visibility.VisibleTableIds,
                missingTables = visibility.MissingTables
            }
        };
    }

    internal object SaveVisibleTables(JsonElement payload)
    {
        var connectionId = ReadString(payload, "connectionId").Trim();
        if (string.IsNullOrWhiteSpace(connectionId))
            connectionId = DataConnectionStore.DefaultTeableConnectionId;

        var mode = DataTableVisibilityModes.Normalize(ReadString(payload, "mode"));
        var entries = new List<VisibleTableEntry>();
        if (payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("tables", out var tablesEl) &&
            tablesEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in tablesEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var tableId = ReadString(item, "tableId").Trim();
                if (string.IsNullOrWhiteSpace(tableId)) continue;
                entries.Add(new VisibleTableEntry(
                    TableId: tableId,
                    TableName: ReadString(item, "tableName").Trim(),
                    NamespaceId: ReadString(item, "namespaceId").Trim(),
                    NamespaceName: ReadString(item, "namespaceName").Trim()));
            }
        }

        var store = AppServices.CreateDataTableVisibilityStore();
        var saved = store.SaveForConnection(connectionId, mode, entries);
        InvalidateGroupSubmissionCatalogCache();
        var visibleTableIds = saved.VisibleTables.Select(t => t.TableId).ToArray();
        var message = saved.Mode == DataTableVisibilityModes.All
            ? "已设为全部数据表对业务模块可见。"
            : $"已保存可见数据表（共 {visibleTableIds.Length} 张）。";

        return new
        {
            connectionId = saved.ConnectionId,
            mode = saved.Mode,
            visibleTableIds,
            message
        };
    }

    internal async Task<DataQueryResult> QueryDataTableAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {
        var tableId = ReadString(payload, "tableId").Trim();
        if (string.IsNullOrWhiteSpace(tableId))
            throw new ArgumentException("请选择要查询的数据表。");

        var connectionId = ReadString(payload, "connectionId").Trim();
        if (string.IsNullOrWhiteSpace(connectionId))
            connectionId = DataConnectionStore.DefaultTeableConnectionId;

        var dateFieldId = ReadString(payload, "dateFieldId").Trim();
        var startText = ReadString(payload, "startDate").Trim();
        var endText = ReadString(payload, "endDate").Trim();

        QueryDateFilter? dateFilter = null;
        if (!string.IsNullOrWhiteSpace(startText) || !string.IsNullOrWhiteSpace(endText))
        {
            if (string.IsNullOrWhiteSpace(dateFieldId))
                throw new ArgumentException("按日期查询时请先选择日期列。");

            var resolvedStartText = string.IsNullOrWhiteSpace(startText) ? endText : startText;
            var resolvedEndText = string.IsNullOrWhiteSpace(endText) ? startText : endText;

            if (!DateOnly.TryParseExact(resolvedStartText, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var startDate) ||
                !DateOnly.TryParseExact(resolvedEndText, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var endDate))
            {
                throw new InvalidOperationException("请选择有效的查询日期。");
            }

            if (startDate > endDate)
                throw new InvalidOperationException("开始日期不能晚于结束日期。");

            dateFilter = new QueryDateFilter(dateFieldId, startDate, endDate, "Asia/Shanghai");
        }

        var limit = Math.Clamp(ReadInt(payload, "limit", defaultValue: 50), 1, 200);
        var search = ReadString(payload, "search").Trim();
        var aggregationText = ReadString(payload, "aggregation").Trim();
        var valueFieldId = ReadString(payload, "valueFieldId").Trim();
        var viewId = ReadString(payload, "viewId").Trim();
        var resolvedProviders = providers ?? AppServices.DataProviders;
        var connections = AppServices.CreateDataConnectionStore();
        var profile = RequireRuntimeProfile(connections, connectionId);
        var provider = resolvedProviders.Get(profile.ProviderType);

        if (!string.IsNullOrWhiteSpace(aggregationText))
        {
            if (!BusinessDataAggregations.TryNormalize(aggregationText, out var normalizedAgg))
                throw new ArgumentException($"不支持的统计方式：{aggregationText}。");

            if (BusinessDataAggregations.RequiresNumericValueField(normalizedAgg) && string.IsNullOrWhiteSpace(valueFieldId))
                throw new ArgumentException("请选择要汇总的数值字段。");

            var includeSampleRecords = !(payload.ValueKind == JsonValueKind.Object &&
                payload.TryGetProperty("includeSampleRecords", out var sampleEl) &&
                sampleEl.ValueKind == JsonValueKind.False);
            var sampleLimit = Math.Clamp(ReadInt(payload, "sampleLimit", defaultValue: 20), 1, 20);
            var projection = new[] { dateFieldId, valueFieldId }
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Distinct(StringComparer.Ordinal)
                .ToArray();

            var aggQuery = new QueryDefinition(
                ConnectionId: connectionId,
                ProviderType: provider.ProviderType,
                TableId: tableId,
                ViewId: string.IsNullOrWhiteSpace(viewId) ? null : viewId,
                ProjectionFieldIds: projection,
                DateFilter: dateFilter,
                Aggregation: new QueryAggregation(valueFieldId, normalizedAgg),
                IncludeSampleRecords: includeSampleRecords,
                SampleLimit: sampleLimit,
                MaxFallbackRows: 5000);

            var result = await provider.QueryAsync(profile, aggQuery, cancellationToken);
            if (!result.Succeeded && result.Status == "error")
            {
                var rebindDiagnosis = await TryDiagnoseAggregationRebindAsync(
                    provider,
                    profile,
                    tableId,
                    valueFieldId,
                    normalizedAgg,
                    dateFilter?.FieldId,
                    cancellationToken);
                if (rebindDiagnosis is not null)
                    return result with { Status = "needs_rebind", Message = rebindDiagnosis };
            }

            return result;
        }

        var query = new QueryDefinition(
            ConnectionId: connectionId,
            ProviderType: provider.ProviderType,
            TableId: tableId,
            ViewId: string.IsNullOrWhiteSpace(viewId) ? null : viewId,
            ProjectionFieldIds: [],
            DateFilter: dateFilter,
            Aggregation: null,
            IncludeSampleRecords: false,
            SampleLimit: 20,
            MaxFallbackRows: 5000,
            DetailLimit: limit,
            SortFieldId: string.IsNullOrWhiteSpace(dateFieldId) ? null : dateFieldId,
            SortDescending: true,
            SearchKeyword: string.IsNullOrWhiteSpace(search) ? null : search);

        return await provider.QueryAsync(profile, query, cancellationToken);
    }

    private static async Task<string?> TryDiagnoseAggregationRebindAsync(
        IDataProvider provider,
        DataConnectionProfile profile,
        string tableId,
        string valueFieldId,
        string normalizedAgg,
        string? dateFieldId,
        CancellationToken cancellationToken)
    {
        DataCatalog catalog;
        try
        {
            catalog = await provider.GetCatalogAsync(profile, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            return null;
        }

        var table = catalog.Namespaces
            .SelectMany(ns => ns.Tables)
            .FirstOrDefault(t => string.Equals(t.TableId, tableId, StringComparison.Ordinal));
        if (table is null)
            return "原数据表已删除或不可访问，请重新选择数据来源。";

        if (!string.IsNullOrWhiteSpace(valueFieldId))
        {
            var field = table.Fields.FirstOrDefault(f => string.Equals(f.FieldId, valueFieldId, StringComparison.Ordinal));
            if (field is null)
                return $"表「{table.DisplayName}」的绑定字段已删除，请重新选择数据来源。";

            if (BusinessDataAggregations.RequiresNumericValueField(normalizedAgg) &&
                (!field.IsNumeric || string.Equals(field.RawType, "autoNumber", StringComparison.OrdinalIgnoreCase)))
            {
                return $"表「{table.DisplayName}」的字段「{field.DisplayName}」类型已变更，不支持数值汇总，请重新选择。";
            }
        }

        if (!string.IsNullOrWhiteSpace(dateFieldId))
        {
            var dateField = table.Fields.FirstOrDefault(f => string.Equals(f.FieldId, dateFieldId, StringComparison.Ordinal));
            if (dateField is null || !dateField.IsDate)
                return $"表「{table.DisplayName}」的日期列已变更或删除，请刷新目录后重试。";
        }

        return null;
    }

    internal async Task<object> QuickLookupAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {
        var timer = Stopwatch.StartNew();
        var connectionId = ReadString(payload, "connectionId").Trim();
        if (string.IsNullOrWhiteSpace(connectionId))
            connectionId = DataConnectionStore.DefaultTeableConnectionId;

        var modeText = ReadString(payload, "mode").Trim().ToLowerInvariant();
        var mode = string.IsNullOrWhiteSpace(modeText) ? "keyword" : modeText;
        if (mode is not ("keyword" or "date"))
            throw new ArgumentException($"不支持的速查模式：{mode}。");

        var keyword = ReadString(payload, "keyword").Trim();
        DateOnly startDate = default;
        DateOnly endDate = default;
        if (mode == "keyword")
        {
            if (string.IsNullOrWhiteSpace(keyword))
                throw new ArgumentException("请输入要查询的关键词。");
        }
        else
        {
            var startText = ReadString(payload, "startDate").Trim();
            var endText = ReadString(payload, "endDate").Trim();
            if (string.IsNullOrWhiteSpace(startText) && string.IsNullOrWhiteSpace(endText))
                throw new ArgumentException("请选择查询日期。");

            var resolvedStart = string.IsNullOrWhiteSpace(startText) ? endText : startText;
            var resolvedEnd = string.IsNullOrWhiteSpace(endText) ? startText : endText;
            if (!DateOnly.TryParseExact(resolvedStart, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out startDate) ||
                !DateOnly.TryParseExact(resolvedEnd, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out endDate))
            {
                throw new InvalidOperationException("请选择有效的查询日期。");
            }
            if (startDate > endDate)
                throw new InvalidOperationException("开始日期不能晚于结束日期。");
        }

        var tableId = ReadString(payload, "tableId").Trim();
        var requestedDateFieldId = ReadString(payload, "dateFieldId").Trim();
        var isSingleTable = !string.IsNullOrWhiteSpace(tableId);
        var defaultLimit = isSingleTable ? 30 : 10;
        var rawLimit = ReadInt(payload, "perTableLimit", defaultValue: defaultLimit);
        var perTableLimit = Math.Clamp(rawLimit > 0 ? rawLimit : defaultLimit, 1, 50);

        var resolvedProviders = providers ?? AppServices.DataProviders;
        var connections = AppServices.CreateDataConnectionStore();
        var profile = RequireRuntimeProfile(connections, connectionId);
        var provider = resolvedProviders.Get(profile.ProviderType);

        DataCatalog catalog;
        try
        {
            catalog = await provider.GetCatalogAsync(profile, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            throw new InvalidOperationException(TeableDataProvider.SanitizeError(ex.Message, profile.Secret));
        }

        var targets = BuildQuickLookupTargets(
            catalog,
            mode,
            tableId,
            requestedDateFieldId);

        var outcomes = new QuickLookupTargetOutcome[targets.Count];
        using var gate = new SemaphoreSlim(6, 6);
        await Task.WhenAll(targets.Select(async (target, index) =>
        {
            await gate.WaitAsync(cancellationToken);
            try
            {
                var dateFilter = mode == "date" && target.DateField is not null
                    ? new QueryDateFilter(target.DateField.FieldId, startDate, endDate, "Asia/Shanghai")
                    : null;

                var query = new QueryDefinition(
                    ConnectionId: connectionId,
                    ProviderType: provider.ProviderType,
                    TableId: target.Table.TableId,
                    ViewId: null,
                    ProjectionFieldIds: [],
                    DateFilter: dateFilter,
                    Aggregation: null,
                    IncludeSampleRecords: false,
                    SampleLimit: 20,
                    MaxFallbackRows: 5000,
                    DetailLimit: perTableLimit,
                    SortFieldId: target.DateField?.FieldId,
                    SortDescending: true,
                    SearchKeyword: mode == "keyword" ? keyword : null);

                var result = await provider.QueryAsync(profile, query, cancellationToken);
                outcomes[index] = new QuickLookupTargetOutcome(target, result, ErrorMessage: null);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                var message = TeableDataProvider.SanitizeError(ex.Message, profile.Secret);
                outcomes[index] = new QuickLookupTargetOutcome(target, Result: null, ErrorMessage: message);
            }
            finally
            {
                gate.Release();
            }
        }));

        if (isSingleTable && outcomes.Length == 1)
        {
            var single = outcomes[0];
            if (single.ErrorMessage is not null)
                throw new InvalidOperationException(single.ErrorMessage);
            if (single.Result is not null && !single.Result.Succeeded)
                throw new InvalidOperationException(TeableDataProvider.SanitizeError(single.Result.Message, profile.Secret));
        }

        var groups = new List<QuickLookupGroupDto>();
        var warnings = new List<QuickLookupWarningDto>();
        var matchedRecordCount = 0;

        foreach (var outcome in outcomes)
        {
            if (outcome.ErrorMessage is not null)
            {
                warnings.Add(new(outcome.Target.Table.TableId, outcome.Target.Table.DisplayName, outcome.ErrorMessage));
                continue;
            }

            var result = outcome.Result!;
            if (!result.Succeeded)
            {
                warnings.Add(new(
                    outcome.Target.Table.TableId,
                    outcome.Target.Table.DisplayName,
                    TeableDataProvider.SanitizeError(result.Message, profile.Secret)));
                continue;
            }

            if (result.RowCount <= 0 || result.Records is null || result.Records.Count == 0)
                continue;

            matchedRecordCount += result.RowCount;
            groups.Add(new(
                TableId: outcome.Target.Table.TableId,
                TableName: outcome.Target.Table.DisplayName,
                NamespaceName: outcome.Target.NamespaceName,
                DateFieldName: outcome.Target.DateField?.DisplayName,
                RowCount: result.RowCount,
                Truncated: result.Truncated,
                Columns: result.Columns ?? outcome.Target.Table.Fields,
                Records: result.Records));
        }

        return new
        {
            mode,
            connectionId,
            scannedTableCount = targets.Count,
            matchedTableCount = groups.Count,
            matchedRecordCount,
            elapsedMilliseconds = timer.ElapsedMilliseconds,
            groups,
            warnings
        };
    }

    private static List<QuickLookupTarget> BuildQuickLookupTargets(
        DataCatalog catalog,
        string mode,
        string tableId,
        string requestedDateFieldId)
    {
        var allTables = catalog.Namespaces
            .SelectMany(ns => ns.Tables.Select(table => (ns.DisplayName, Table: table)))
            .ToList();

        if (!string.IsNullOrWhiteSpace(tableId))
        {
            var match = allTables.FirstOrDefault(item =>
                string.Equals(item.Table.TableId, tableId, StringComparison.Ordinal));
            if (match.Table is null)
                throw new InvalidOperationException("所选数据表不存在或已删除，请刷新目录后重试。");

            var dateField = !string.IsNullOrWhiteSpace(requestedDateFieldId)
                ? match.Table.Fields.FirstOrDefault(f =>
                    string.Equals(f.FieldId, requestedDateFieldId, StringComparison.Ordinal) && f.IsDate)
                : PickPreferredDateField(match.Table);

            if (mode == "date" && dateField is null)
                throw new InvalidOperationException("该数据表没有日期字段，无法按日期查询。");

            return [new QuickLookupTarget(match.DisplayName, match.Table, dateField)];
        }

        var targets = new List<QuickLookupTarget>();
        foreach (var (namespaceName, table) in allTables)
        {
            var dateField = PickPreferredDateField(table);
            if (mode == "date" && dateField is null)
                continue;

            targets.Add(new QuickLookupTarget(namespaceName, table, dateField));
        }
        return targets;
    }

    internal static DataFieldSchema? PickPreferredDateField(DataTableSchema table) =>
        table.Fields.FirstOrDefault(f => f.IsDate && string.Equals(f.RawType, "date", StringComparison.OrdinalIgnoreCase))
        ?? table.Fields.FirstOrDefault(f => f.IsDate);

    private sealed record QuickLookupTarget(
        string NamespaceName,
        DataTableSchema Table,
        DataFieldSchema? DateField);

    private sealed record QuickLookupTargetOutcome(
        QuickLookupTarget Target,
        DataQueryResult? Result,
        string? ErrorMessage);

    private sealed record QuickLookupGroupDto(
        string TableId,
        string TableName,
        string NamespaceName,
        string? DateFieldName,
        int RowCount,
        bool Truncated,
        IReadOnlyList<DataFieldSchema> Columns,
        IReadOnlyList<IReadOnlyDictionary<string, object?>> Records);

    private sealed record QuickLookupWarningDto(
        string TableId,
        string TableName,
        string Message);

    private static DataConnectionProfile RequireRuntimeProfile(DataConnectionStore connections, string connectionId)
    {
        if (!connections.TryGetRuntimeProfile(connectionId, out var profile) ||
            profile is null ||
            string.IsNullOrWhiteSpace(profile.Endpoint) ||
            (string.Equals(profile.ProviderType, "teable", StringComparison.OrdinalIgnoreCase) &&
             string.IsNullOrWhiteSpace(profile.Secret)))
        {
            throw new InvalidOperationException("请先在“连接”设置中配置并保存数据库连接。");
        }

        return profile;
    }

    private static string FirstNonEmpty(params string?[] candidates)
    {
        foreach (var candidate in candidates)
        {
            if (!string.IsNullOrWhiteSpace(candidate))
                return candidate.Trim();
        }
        return string.Empty;
    }

    private static int ReadInt(JsonElement element, string name, int defaultValue)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out var prop))
            return defaultValue;

        return prop.ValueKind == JsonValueKind.Number && prop.TryGetInt32(out var value)
            ? value
            : defaultValue;
    }
}
