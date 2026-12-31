using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Automation;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;

namespace ProductionAssistant;

public sealed partial class OperationDispatcher
{
    private static async Task<object> TencentSheetAsync(string operation, JsonElement payload, CancellationToken cancellationToken)
    {
        var handler = AppServices.TencentSheetTasks;
        if (operation == "create")
        {
            var config = new JsonObject { ["documentUrl"] = TencentSessionService.ValidateDocumentUrl(ReadString(payload, "documentUrl")) };
            var requestId = ReadString(payload, "requestId");
            if (!string.IsNullOrEmpty(requestId) && !Guid.TryParseExact(requestId, "N", out _))
                throw new InvalidOperationException("创建请求编号无效。");
            var id = string.IsNullOrEmpty(requestId) ? Guid.NewGuid().ToString("N") : requestId;
            var existing = TencentSheetTaskHandler.Load().OfType<JsonObject>().FirstOrDefault(item => (string?)item["id"] == id);
            if (existing is not null)
            {
                if ((string?)existing["config"]?["documentUrl"] != (string?)config["documentUrl"])
                    throw new InvalidOperationException("创建请求已用于其他文档，请先回读配置。");
                return new { id };
            }
            config["fields"] = new JsonArray();
            config["rules"] = new JsonObject();
            TencentSheetService.ValidateExecutionRules(config.AsObject());
            var validated = await handler.Service.CallAsync(new() { ["operation"] = "validate", ["config"] = config.DeepClone().AsObject() }, cancellationToken);
            TencentSheetTaskHandler.Save(new() { ["id"] = id, ["name"] = "腾讯文档填报", ["config"] = JsonNode.Parse(validated.GetProperty("config").GetRawText())! });
            return new { id };
        }
        var job = TencentSheetTaskHandler.Find(ReadString(payload, "id"));
        if (operation == "get") return TencentSheetPresentation(job);
        if (operation == "runs") return new { runs = job["runs"] ?? new JsonArray() };
        if (operation == "sources") return new { sources = AppServices.DatabaseProvider.GetSources() };
        if (operation is "schema" or "views")
        {
            var sourceId = ReadString(payload, "sourceId");
            if (!AppServices.DatabaseProvider.GetSources().Any(source => source.Id == sourceId)) throw new InvalidOperationException("请选择现有数据库。");
            if (operation == "views") return new { views = await AppServices.DatabaseProvider.GetDatasetsAsync(sourceId, cancellationToken) };
            var schema = await AppServices.DatabaseProvider.GetSchemaAsync(sourceId, cancellationToken);
            if (!schema.Succeeded) throw new InvalidOperationException(schema.Message);
            return new { fields = schema.Fields };
        }
        if (operation == "save")
        {
            var previousDocument = TencentConnectionDocument.FromJob(job);
            var expectedRevision = payload.TryGetProperty("configRevision", out var revision) ? revision.GetInt32() : 0;
            if (expectedRevision != ((int?)job["configRevision"] ?? 0))
                throw new InvalidOperationException("任务配置已变化，请重新打开后再修改。");
            if (payload.TryGetProperty("jobRevision", out var jobRevision) && jobRevision.GetInt32() != TencentSheetTaskHandler.JobRevision(job))
                throw new InvalidOperationException("任务配置已变化，请重新打开后再修改。");
            var config = job["config"]!.DeepClone().AsObject();
            // Recording and field flows own controls, positions and data bindings.
            foreach (var key in new[] { "documentUrl", "sheetReferenceName", "businessDateRule", "executionSchedule" })
                if (payload.GetProperty("config").TryGetProperty(key, out var value)) config[key] = JsonNode.Parse(value.GetRawText());
            config["documentUrl"] = TencentSessionService.ValidateDocumentUrl((string?)config["documentUrl"]);
            TencentSheetService.ValidateExecutionRules(config);
            var validated = await handler.Service.CallAsync(new() { ["operation"] = "validate", ["config"] = config }, cancellationToken);
            job["config"] = JsonNode.Parse(validated.GetProperty("config").GetRawText())!;
            job["validated"] = false;
            TencentSheetTaskHandler.Save(job);
            if (TencentConnectionDocument.FromJob(job) is { } document && document != previousDocument)
                handler.Service.Connections.TryApply(new(DateTimeOffset.UtcNow, document, TencentConnectionInvalidation.DocumentChanged));
            return TencentSheetPresentation(job);
        }
        throw new InvalidOperationException("不允许的界面请求。");
    }

    private static JsonObject TencentSheetPresentation(JsonObject job)
    {
        var result = job.DeepClone().AsObject();
        result["jobRevision"] = TencentSheetTaskHandler.JobRevision(job);
        result["config"] = job["config"]!.DeepClone().AsObject();
        result["businessDate"] = TencentSheetService.ResolveBusinessDate(DateTimeOffset.Now, job["config"]!.AsObject()).ToString("yyyy-MM-dd");
        return result;
    }

    private static object GetTencentConnectionSummary(JsonElement payload)
    {
        var document = TencentConnectionDocument.FromJob(TencentSheetTaskHandler.Find(ReadString(payload, "id")))
            ?? throw new InvalidOperationException("文档链接无效。");
        var summary = AppServices.TencentSheetTasks.Service.Connections.Read(document);
        var (outcome, requiresSettingsRedirect) = TencentDocumentAuthService.ClassifySummary(summary);
        return new { summary.Document.ConfigRevision, summary.State, summary.ConfirmedAt, summary.Reason, summary.DocumentName,
            summary.LoginExpiresAt, summary.LastDiagnostic, summary.LastDiagnosticAt,
            documentAuthOutcome = outcome.ToString(), requiresSettingsRedirect };
    }

    private static object ImportTencentConnectionSummaries(JsonElement payload)
    {
        if (!payload.TryGetProperty("entries", out var entries) || entries.ValueKind != JsonValueKind.Array)
            throw new InvalidOperationException("旧连接摘要格式无效。");
        var legacy = entries.Deserialize<TencentLegacyConnection[]>(JsonOptions)
            ?? throw new InvalidOperationException("旧连接摘要格式无效。");
        var documents = TencentSheetTaskHandler.Load().OfType<JsonObject>()
            .Select(TencentConnectionDocument.FromJob).OfType<TencentConnectionDocument>();
        AppServices.TencentSheetTasks.Service.Connections.ImportLegacy(legacy, documents);
        return new { acknowledged = true };
    }

    private const string GroupSubmissionDiskCacheFileName = "group-submission-catalog-cache.json";
    private static readonly TimeSpan GroupSubmissionCatalogCacheTtl = TimeSpan.FromMinutes(5);
    private readonly object _groupSubmissionCatalogLock = new();
    private (string CacheKey, DateTimeOffset CachedAtUtc, GroupSubmissionCatalogContext Context)? _groupSubmissionCatalogCache;
    private GroupSubmissionRetryEngine? _groupSubmissionRetryEngine;
    private WeldMonthReminderNotifier? _weldMonthReminderNotifier;
    private readonly NotificationService _groupSubmissionNotifications = new();

    private sealed record GroupSubmissionDiskCatalogCache(
        string CacheKey,
        DateTimeOffset CachedAtUtc,
        IReadOnlyList<GroupSubmissionSource> Sources,
        IReadOnlyList<GroupSubmissionCatalogTable> CatalogTables,
        string? ConnectionName);

    internal void InvalidateGroupSubmissionCatalogCache()
    {
        lock (_groupSubmissionCatalogLock)
        {
            _groupSubmissionCatalogCache = null;
            try
            {
                var path = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionDiskCacheFileName);
                if (File.Exists(path)) File.Delete(path);
            }
            catch
            {
                // Best-effort cleanup for local cache file.
            }
        }
    }

    internal async Task<object> GroupSubmissionConfigurationAsync(
        JsonElement payload,
        bool save,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {
        var isNonSourceMutatingSave = save &&
            payload.ValueKind == JsonValueKind.Object &&
            !payload.TryGetProperty("business", out _) &&
            !payload.TryGetProperty("businesses", out _);
        var allowCatalogCache = !save || isNonSourceMutatingSave;
        var catalog = await ResolveGroupSubmissionCatalogAsync(allowCatalogCache, cancellationToken, providers);
        var id = ReadString(payload, "documentId");
        var job = string.IsNullOrEmpty(id) ? null : TencentSheetTaskHandler.Load().OfType<JsonObject>()
            .FirstOrDefault(item => (string?)item["id"] == id);
        var document = job is null ? null : new GroupSubmissionDocument(id, (int?)job["configRevision"] ?? 0);
        var store = new GroupSubmissionConfigurationStore(Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName), _host.Mark);
        if (!save)
            return store.Read(document, catalog);

        var result = store.Save(payload, document, catalog);
        if (result.Configuration is { } savedConfig &&
            payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("rules", out _) &&
            TencentSheetTaskScheduler.IsAvailable)
        {
            await TencentSheetTaskScheduler.SyncGroupSubmissionScheduleAsync(document?.Id, savedConfig.Rules, _taskSchedulerBackend);
        }
        return result;
    }

    internal object GetGroupSubmissionRuns(JsonElement payload)
    {
        var documentId = string.Empty;
        if (payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("documentId", out var docEl) &&
            docEl.ValueKind != JsonValueKind.Null)
        {
            if (docEl.ValueKind != JsonValueKind.String)
                throw new ArgumentException("文档标识必须是字符串。");
            documentId = docEl.GetString()?.Trim() ?? string.Empty;
        }

        var limit = GroupSubmissionRunsStore.DefaultLimit;
        if (payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("limit", out var limitEl) &&
            limitEl.ValueKind != JsonValueKind.Null)
        {
            if (limitEl.ValueKind != JsonValueKind.Number || !limitEl.TryGetInt32(out var parsedLimit))
                throw new ArgumentException("记录条数限制必须是有效整数。");
            limit = Math.Clamp(parsedLimit, 1, GroupSubmissionRunsStore.MaxLimit);
        }

        var path = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionRunsStore.FileName);
        return new
        {
            runs = GroupSubmissionRunsStore.Read(path, string.IsNullOrEmpty(documentId) ? null : documentId, limit)
        };
    }

    internal async Task<ProductionAssistant.Models.GroupSubmissionPrepareRunResult> PrepareGroupSubmissionRunAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null,
        Func<string, DataConnectionProfile?>? profileResolver = null,
        Func<JsonObject, CancellationToken, Task<JsonElement>>? workerCall = null,
        GroupSubmissionPlanStore? planStore = null,
        Func<DateTimeOffset>? nowProvider = null)
    {
        string? documentId = null;
        string? targetDate = null;
        string[]? businessIds = null;
        var trigger = "manual";

        if (payload.ValueKind == JsonValueKind.Object)
        {
            if (payload.TryGetProperty("documentId", out var docEl) && docEl.ValueKind != JsonValueKind.Null)
            {
                if (docEl.ValueKind != JsonValueKind.String)
                    throw new ArgumentException("文档标识必须是字符串。");
                documentId = docEl.GetString()?.Trim();
            }

            if (payload.TryGetProperty("targetDate", out var dateEl) && dateEl.ValueKind != JsonValueKind.Null)
            {
                if (dateEl.ValueKind != JsonValueKind.String)
                    throw new ArgumentException("目标日期必须是字符串（yyyy-MM-dd）。");
                targetDate = dateEl.GetString()?.Trim();
            }

            if (payload.TryGetProperty("trigger", out var triggerEl) && triggerEl.ValueKind != JsonValueKind.Null)
            {
                if (triggerEl.ValueKind != JsonValueKind.String)
                    throw new ArgumentException("触发方式必须是字符串。");
                trigger = triggerEl.GetString()?.Trim() ?? "manual";
            }

            if (payload.TryGetProperty("businessIds", out var idsEl) && idsEl.ValueKind != JsonValueKind.Null)
            {
                if (idsEl.ValueKind != JsonValueKind.Array)
                    throw new ArgumentException("业务筛选列表必须是字符串数组。");
                var parsedIds = new List<string>();
                foreach (var item in idsEl.EnumerateArray())
                {
                    if (item.ValueKind != JsonValueKind.String)
                        throw new ArgumentException("业务筛选列表中的每项必须是字符串。");
                    parsedIds.Add(item.GetString() ?? string.Empty);
                }
                businessIds = parsedIds.ToArray();
            }
        }
        else if (payload.ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null))
        {
            throw new ArgumentException("请求参数必须是 JSON 对象。");
        }

        var jobs = TencentSheetTaskHandler.Load().OfType<JsonObject>().ToArray();
        var job = !string.IsNullOrWhiteSpace(documentId)
            ? jobs.FirstOrDefault(item => string.Equals((string?)item["id"], documentId, StringComparison.Ordinal))
            : jobs.FirstOrDefault(item => !string.IsNullOrWhiteSpace((string?)item["config"]?["documentUrl"]));

        var resolvedDocId = (string?)job?["id"];
        var resolvedDocUrl = (string?)job?["config"]?["documentUrl"];
        var document = job is null || string.IsNullOrWhiteSpace(resolvedDocId)
            ? null
            : new GroupSubmissionDocument(resolvedDocId, (int?)job["configRevision"] ?? 0);

        var catalog = await ResolveGroupSubmissionCatalogAsync(allowCache: false, cancellationToken, providers, profileResolver);
        var store = new GroupSubmissionConfigurationStore(
            Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName),
            _host.Mark);
        var configuration = store.Read(document, catalog);

        var service = AppServices.CreateGroupSubmissionPreflightService(
            providers: providers,
            profileResolver: profileResolver,
            workerCall: workerCall,
            planStore: planStore,
            nowProvider: nowProvider);

        return await service.PrepareRunAsync(
            new ProductionAssistant.Models.GroupSubmissionPrepareRunRequest(
                TargetDate: targetDate,
                BusinessIds: businessIds,
                Trigger: trigger,
                DocumentId: resolvedDocId),
            configuration,
            document,
            resolvedDocUrl,
            catalog.LiveCatalog,
            cancellationToken);
    }

    internal async Task<ProductionAssistant.Models.GroupSubmissionRunRecord> ExecuteGroupSubmissionRunAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        Func<JsonObject, CancellationToken, Task<JsonElement>>? workerCall = null,
        GroupSubmissionPlanStore? planStore = null,
        GroupSubmissionRunsStore? runsStore = null,
        Func<long>? currentConfigRevisionResolver = null,
        Func<string, int?>? currentDocumentRevisionResolver = null,
        Func<DateTimeOffset>? utcNowProvider = null)
    {
        if (payload.ValueKind != JsonValueKind.Object)
            throw new ArgumentException("请求参数必须是 JSON 对象。");

        if (payload.TryGetProperty("mode", out var modeEl) &&
            modeEl.ValueKind == JsonValueKind.String &&
            string.Equals(modeEl.GetString()?.Trim(), "feishu_safe_retry", StringComparison.Ordinal))
        {
            string? documentId = null;
            if (payload.TryGetProperty("documentId", out var docEl) && docEl.ValueKind != JsonValueKind.Null)
            {
                if (docEl.ValueKind != JsonValueKind.String)
                    throw new ArgumentException("文档标识必须是字符串。");
                documentId = docEl.GetString()?.Trim();
            }

            var targetDate = ReadString(payload, "targetDate").Trim();
            if (string.IsNullOrWhiteSpace(targetDate))
                throw new ArgumentException("缺少目标日期（targetDate）。");

            string[]? businessIds = null;
            if (payload.TryGetProperty("businessIds", out var idsEl) && idsEl.ValueKind != JsonValueKind.Null)
            {
                if (idsEl.ValueKind != JsonValueKind.Array)
                    throw new ArgumentException("业务筛选列表必须是字符串数组。");
                var parsedIds = new List<string>();
                foreach (var item in idsEl.EnumerateArray())
                {
                    if (item.ValueKind != JsonValueKind.String)
                        throw new ArgumentException("业务筛选列表中的每项必须是字符串。");
                    var val = item.GetString()?.Trim();
                    if (!string.IsNullOrEmpty(val))
                        parsedIds.Add(val);
                }
                businessIds = parsedIds.ToArray();
            }

            var engine = CreateGroupSubmissionRetryEngine(useOuterExclusiveLease: true);
            return await engine.RunSafeRetryAsync(documentId, targetDate, businessIds, cancellationToken);
        }

        var planToken = ReadString(payload, "planToken").Trim();
        if (string.IsNullOrWhiteSpace(planToken))
            throw new ArgumentException("缺少有效的预检方案令牌（planToken）。");

        Dictionary<string, string>? conflictDecisions = null;
        if (payload.TryGetProperty("conflictDecisions", out var decisionsEl) && decisionsEl.ValueKind != JsonValueKind.Null)
        {
            conflictDecisions = ParseDecisionMap(decisionsEl, "conflictDecisions");
        }

        var service = AppServices.CreateGroupSubmissionExecutionService(
            workerCall: workerCall,
            planStore: planStore,
            runsStore: runsStore,
            currentConfigRevisionResolver: currentConfigRevisionResolver,
            currentDocumentRevisionResolver: currentDocumentRevisionResolver,
            utcNowProvider: utcNowProvider,
            diagnostic: _host.Mark);

        return await service.ExecuteRunAsync(
            new ProductionAssistant.Models.GroupSubmissionExecuteRunRequest(planToken, conflictDecisions),
            cancellationToken);
    }

    internal async Task<ProductionAssistant.Models.GroupSubmissionAuthorizeConflictResult> AuthorizeGroupSubmissionConflictAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        Func<JsonObject, CancellationToken, Task<JsonElement>>? workerCall = null,
        GroupSubmissionPlanStore? planStore = null,
        GroupSubmissionRunsStore? runsStore = null,
        Func<long>? currentConfigRevisionResolver = null,
        Func<string, int?>? currentDocumentRevisionResolver = null,
        Func<DateTimeOffset>? utcNowProvider = null)
    {
        if (payload.ValueKind != JsonValueKind.Object)
            throw new ArgumentException("请求参数必须是 JSON 对象。");

        string? planToken = null;
        if (payload.TryGetProperty("planToken", out var ptEl) && ptEl.ValueKind != JsonValueKind.Null)
        {
            if (ptEl.ValueKind != JsonValueKind.String)
                throw new ArgumentException("planToken 必须是字符串。");
            planToken = ptEl.GetString()?.Trim();
        }

        string? runId = null;
        if (payload.TryGetProperty("runId", out var runEl) && runEl.ValueKind != JsonValueKind.Null)
        {
            if (runEl.ValueKind != JsonValueKind.String)
                throw new ArgumentException("runId 必须是字符串。");
            runId = runEl.GetString()?.Trim();
        }

        string? businessId = null;
        if (payload.TryGetProperty("businessId", out var bEl) && bEl.ValueKind != JsonValueKind.Null)
        {
            if (bEl.ValueKind != JsonValueKind.String)
                throw new ArgumentException("businessId 必须是字符串。");
            businessId = bEl.GetString()?.Trim();
        }

        string? decision = null;
        if (payload.TryGetProperty("decision", out var dEl) && dEl.ValueKind != JsonValueKind.Null)
        {
            if (dEl.ValueKind != JsonValueKind.String)
                throw new ArgumentException("decision 必须是字符串。");
            decision = dEl.GetString()?.Trim();
        }

        Dictionary<string, string>? decisions = null;
        if (payload.TryGetProperty("decisions", out var mapEl) && mapEl.ValueKind != JsonValueKind.Null)
        {
            decisions = ParseDecisionMap(mapEl, "decisions");
        }

        var service = AppServices.CreateGroupSubmissionExecutionService(
            workerCall: workerCall,
            planStore: planStore,
            runsStore: runsStore,
            currentConfigRevisionResolver: currentConfigRevisionResolver,
            currentDocumentRevisionResolver: currentDocumentRevisionResolver,
            utcNowProvider: utcNowProvider,
            diagnostic: _host.Mark);

        return await service.AuthorizeConflictAsync(
            new ProductionAssistant.Models.GroupSubmissionAuthorizeConflictRequest(
                PlanToken: planToken,
                RunId: runId,
                BusinessId: businessId,
                Decision: decision,
                Decisions: decisions),
            cancellationToken);
    }

    private static Dictionary<string, string> ParseDecisionMap(JsonElement element, string fieldName)
    {
        if (element.ValueKind != JsonValueKind.Object)
            throw new ArgumentException($"{fieldName} 必须是对象。");

        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var prop in element.EnumerateObject())
        {
            if (prop.Value.ValueKind != JsonValueKind.String)
                throw new ArgumentException($"{fieldName}.{prop.Name} 的值必须是字符串。");
            map[prop.Name] = prop.Value.GetString() ?? string.Empty;
        }
        return map;
    }

    private async Task<GroupSubmissionCatalogContext> ResolveGroupSubmissionCatalogAsync(
        bool allowCache,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers,
        Func<string, DataConnectionProfile?>? profileResolver = null)
    {
        var resolvedProviders = providers ?? AppServices.DataProviders;
        DataConnectionProfile? profile = null;
        var hasProfile = false;
        if (profileResolver is not null)
        {
            profile = profileResolver(DataConnectionStore.DefaultConnectionId);
            hasProfile = profile is not null &&
                         !string.IsNullOrWhiteSpace(profile.Endpoint) &&
                         (!string.Equals(profile.ProviderType, AppServices.DefaultDataProviderType, StringComparison.OrdinalIgnoreCase) ||
                          !string.IsNullOrWhiteSpace(profile.Secret));
        }
        else
        {
            var connections = AppServices.CreateDataConnectionStore();
            hasProfile = connections.TryGetRuntimeProfile(DataConnectionStore.DefaultConnectionId, out profile) &&
                         profile is not null &&
                         !string.IsNullOrWhiteSpace(profile.Endpoint) &&
                         (!string.Equals(profile.ProviderType, AppServices.DefaultDataProviderType, StringComparison.OrdinalIgnoreCase) ||
                          !string.IsNullOrWhiteSpace(profile.Secret));
        }

        var resolver = GroupSubmissionBusinessDataReferenceInspector.CreateDefault().ResolveSourceModuleKey;
        if (!hasProfile)
        {
            var legacy = LoadLegacyQuerySettingsSafely();
            if (legacy?.Sources is { Count: > 0 } legacySources)
            {
                var fallbackSources = legacySources.SelectMany(source => source.Fields.Select(field =>
                    new GroupSubmissionSource(
                        Value: $"{source.Id}/{field.Id}",
                        Label: $"{source.Name} · {field.Name}",
                        SourceId: source.Id,
                        FieldId: field.Id,
                        TableName: source.Name,
                        FieldName: field.Name,
                        FieldType: field.Type,
                        Aggregation: BusinessDataAggregations.Sum))).ToArray();
                var fallbackTables = legacySources
                    .Where(source => source.Fields.Count > 0)
                    .Select(source => new GroupSubmissionCatalogTable(
                        TableId: source.Id,
                        TableName: source.Name,
                        NamespaceId: string.Empty,
                        NamespaceName: string.Empty,
                        Fields: source.Fields.Select(field => new GroupSubmissionCatalogField(
                            field.Id,
                            field.Name,
                            field.Type,
                            IsNumeric: true,
                            IsDate: false)).ToArray(),
                        DateFields: [],
                        Views: (source.Views ?? []).Select(v => new GroupSubmissionCatalogView(v.Id, v.Name)).ToArray()))
                    .ToArray();
                return new GroupSubmissionCatalogContext(
                    fallbackSources,
                    CatalogStatus: "ready",
                    LegacyMapping: legacy,
                    CatalogTables: fallbackTables,
                    ResolveSourceModuleKey: resolver);
            }

            return new GroupSubmissionCatalogContext(
                [],
                CatalogStatus: "unconfigured",
                CatalogError: null,
                ConnectionName: profile?.DisplayName,
                ResolveSourceModuleKey: resolver);
        }

        var cacheKey = $"{profile!.ConnectionId}\0{profile.ProviderType}\0{profile.Endpoint}";
        var provider = resolvedProviders.Get(profile.ProviderType);
        if (providers is null && allowCache)
        {
            lock (_groupSubmissionCatalogLock)
            {
                if (_groupSubmissionCatalogCache is { } cached &&
                    string.Equals(cached.CacheKey, cacheKey, StringComparison.Ordinal) &&
                    DateTimeOffset.UtcNow - cached.CachedAtUtc < GroupSubmissionCatalogCacheTtl)
                {
                    return cached.Context;
                }
            }

            if (TryLoadDiskCatalogCache(cacheKey, resolver) is { } diskContext)
            {
                lock (_groupSubmissionCatalogLock)
                {
                    _groupSubmissionCatalogCache = (cacheKey, DateTimeOffset.UtcNow, diskContext);
                }
                _ = RefreshGroupSubmissionCatalogInBackgroundAsync(cacheKey, profile, provider, resolver);
                return diskContext;
            }
        }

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
            var sanitized = DataErrorSanitizer.Sanitize(ex.Message, profile.Secret);
            return new GroupSubmissionCatalogContext(
                [],
                CatalogStatus: "error",
                CatalogError: sanitized,
                ConnectionName: profile.DisplayName);
        }

        var context = BuildCatalogContext(catalog, profile, resolver);

        if (providers is null)
        {
            lock (_groupSubmissionCatalogLock)
            {
                _groupSubmissionCatalogCache = (cacheKey, DateTimeOffset.UtcNow, context);
            }
            SaveDiskCatalogCache(cacheKey, context);
        }

        return context;
    }

    private GroupSubmissionCatalogContext BuildCatalogContext(
        DataCatalog catalog,
        DataConnectionProfile profile,
        Func<string?, string?> resolver)
    {
        var visibility = AppServices.CreateDataTableVisibilityStore().ReconcileWithCatalog(catalog);
        var visibleSet = visibility.VisibleTableIds.ToHashSet(StringComparer.Ordinal);
        var sources = new List<GroupSubmissionSource>();
        var catalogTables = new List<GroupSubmissionCatalogTable>();

        foreach (var ns in catalog.Namespaces)
        {
            foreach (var table in ns.Tables)
            {
                if (!visibleSet.Contains(table.TableId))
                    continue;

                var dateField = PickPreferredDateField(table);
                var numericFields = table.Fields
                    .Where(field => field.IsNumeric && !string.Equals(field.RawType, "autoNumber", StringComparison.OrdinalIgnoreCase))
                    .ToArray();
                if (numericFields.Length == 0)
                    continue;

                var dateFields = table.Fields
                    .Where(field => field.IsDate)
                    .OrderByDescending(field => string.Equals(field.RawType, "date", StringComparison.OrdinalIgnoreCase))
                    .Select(field => new GroupSubmissionCatalogField(
                        field.FieldId,
                        field.DisplayName,
                        field.NormalizedType,
                        field.IsNumeric,
                        field.IsDate))
                    .ToArray();

                var selectableFields = numericFields
                    .Select(field => new GroupSubmissionCatalogField(
                        field.FieldId,
                        field.DisplayName,
                        field.NormalizedType,
                        field.IsNumeric,
                        field.IsDate))
                    .ToArray();

                var views = table.Views
                    .Select(view => new GroupSubmissionCatalogView(view.ViewId, view.DisplayName))
                    .ToArray();

                catalogTables.Add(new GroupSubmissionCatalogTable(
                    TableId: table.TableId,
                    TableName: table.DisplayName,
                    NamespaceId: ns.NamespaceId,
                    NamespaceName: ns.DisplayName,
                    Fields: selectableFields,
                    DateFields: dateFields,
                    Views: views));

                foreach (var field in numericFields)
                {
                    sources.Add(new GroupSubmissionSource(
                        Value: $"{table.TableId}/{field.FieldId}",
                        Label: $"{table.DisplayName} · {field.DisplayName}",
                        SourceId: table.TableId,
                        FieldId: field.FieldId,
                        ConnectionId: catalog.ConnectionId,
                        ProviderType: catalog.ProviderType,
                        NamespaceId: ns.NamespaceId,
                        NamespaceName: ns.DisplayName,
                        TableName: table.DisplayName,
                        FieldName: field.DisplayName,
                        DateFieldId: dateField?.FieldId,
                        DateFieldName: dateField?.DisplayName,
                        FieldType: field.NormalizedType,
                        Aggregation: BusinessDataAggregations.Sum));
                }
            }
        }

        // 将含日期列的业务表排在前面，同时保持各自空间内的原始顺序
        var orderedCatalogTables = catalogTables
            .OrderByDescending(t => t.DateFields.Count > 0)
            .ToArray();

        return new GroupSubmissionCatalogContext(
            Sources: sources,
            CatalogStatus: "ready",
            CatalogError: null,
            ConnectionName: profile.DisplayName,
            LiveCatalog: catalog,
            VisibleTableIds: visibleSet,
            LegacyMapping: LoadLegacyQuerySettingsSafely(),
            CatalogTables: orderedCatalogTables,
            ResolveSourceModuleKey: resolver);
    }

    private GroupSubmissionCatalogContext? TryLoadDiskCatalogCache(
        string cacheKey,
        Func<string?, string?> resolver)
    {
        try
        {
            var path = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionDiskCacheFileName);
            if (!File.Exists(path)) return null;
            var json = File.ReadAllText(path);
            var disk = JsonSerializer.Deserialize<GroupSubmissionDiskCatalogCache>(json, JsonOptions);
            if (disk is null ||
                !string.Equals(disk.CacheKey, cacheKey, StringComparison.Ordinal) ||
                disk.Sources is null ||
                disk.CatalogTables is null)
            {
                return null;
            }
            return new GroupSubmissionCatalogContext(
                Sources: disk.Sources,
                CatalogStatus: "ready",
                CatalogError: null,
                ConnectionName: disk.ConnectionName,
                LegacyMapping: LoadLegacyQuerySettingsSafely(),
                CatalogTables: disk.CatalogTables,
                ResolveSourceModuleKey: resolver);
        }
        catch
        {
            return null;
        }
    }

    private void SaveDiskCatalogCache(string cacheKey, GroupSubmissionCatalogContext context)
    {
        try
        {
            var path = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionDiskCacheFileName);
            var disk = new GroupSubmissionDiskCatalogCache(
                cacheKey,
                DateTimeOffset.UtcNow,
                context.Sources,
                context.CatalogTables ?? [],
                context.ConnectionName);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var tempPath = $"{path}.{Guid.NewGuid():N}.tmp";
            File.WriteAllText(tempPath, JsonSerializer.Serialize(disk, JsonOptions));
            File.Move(tempPath, path, overwrite: true);
        }
        catch
        {
            // Non-fatal: disk cache is only an optimization for cold-start configuration reads.
        }
    }

    private async Task RefreshGroupSubmissionCatalogInBackgroundAsync(
        string cacheKey,
        DataConnectionProfile profile,
        IDataProvider provider,
        Func<string?, string?> resolver)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            var liveCatalog = await provider.GetCatalogAsync(profile, cts.Token);
            var refreshed = BuildCatalogContext(liveCatalog, profile, resolver);
            lock (_groupSubmissionCatalogLock)
            {
                _groupSubmissionCatalogCache = (cacheKey, DateTimeOffset.UtcNow, refreshed);
            }
            SaveDiskCatalogCache(cacheKey, refreshed);
        }
        catch
        {
            // Background refresh failures never disrupt cached reads.
        }
    }

    private static TeableQuerySettings? LoadLegacyQuerySettingsSafely()
    {
        try
        {
            return TeableQuerySettingsStore.Load();
        }
        catch
        {
            return null;
        }
    }

    private static async Task<JsonElement> TencentPositionAsync(string operation, JsonElement payload, CancellationToken cancellationToken)
    {
        var service = AppServices.TencentSheetTasks.Service;
        if (operation == "positionRecordCancel")
        {
            string? sessionId = null;
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("sessionId", out var sid) && sid.ValueKind != JsonValueKind.Null)
            {
                if (sid.ValueKind != JsonValueKind.String || (sid.GetString()?.Length ?? 0) > 100)
                    throw new InvalidOperationException("录制会话标识无效。");
                sessionId = sid.GetString();
            }
            var cancelReq = new JsonObject { ["operation"] = "positionRecordCancel" };
            if (!string.IsNullOrEmpty(sessionId)) cancelReq["sessionId"] = sessionId;
            return await service.CallAsync(cancelReq, cancellationToken);
        }

        if (operation == "positionPreview" && payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("clear", out var clearEl) && clearEl.ValueKind == JsonValueKind.True)
        {
            return await service.CallAsync(new JsonObject { ["operation"] = "positionPreview", ["clear"] = true }, cancellationToken);
        }

        if (payload.ValueKind != JsonValueKind.Object)
            throw new InvalidOperationException("请求参数无效。");

        var id = ReadString(payload, "id").Trim();
        if (string.IsNullOrEmpty(id))
            throw new InvalidOperationException("请指定腾讯文档配置标识。");
        var job = TencentSheetTaskHandler.Find(id);
        var actualRevision = (int?)job["configRevision"] ?? 0;
        if (payload.TryGetProperty("configRevision", out var revEl) && revEl.ValueKind != JsonValueKind.Null)
        {
            if (revEl.ValueKind != JsonValueKind.Number || !revEl.TryGetInt32(out var expectedRevision) || expectedRevision != actualRevision)
                throw new InvalidOperationException("文档配置已变化，请刷新后再试。");
        }

        var request = new JsonObject
        {
            ["operation"] = operation,
            ["jobId"] = (string)job["id"]!,
            ["configRevision"] = actualRevision,
            ["config"] = job["config"]!.DeepClone().AsObject()
        };

        if (operation == "positionRecordStart")
        {
            if (!payload.TryGetProperty("steps", out var stepsEl) || stepsEl.ValueKind != JsonValueKind.Array ||
                stepsEl.GetArrayLength() is < 1 or > 50)
                throw new InvalidOperationException("请提供 1 至 50 个要录制的业务。");
            var seenIds = new HashSet<string>(StringComparer.Ordinal);
            var steps = new JsonArray();
            foreach (var item in stepsEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                    throw new InvalidOperationException("录制业务列表项无效。");
                var businessId = ReadString(item, "businessId").Trim();
                var name = ReadString(item, "name").Trim();
                if (string.IsNullOrEmpty(businessId) || businessId.Length > 100 || !seenIds.Add(businessId) ||
                    string.IsNullOrEmpty(name) || name.Length > 100)
                    throw new InvalidOperationException("录制业务列表包含无效或重复的业务标识。");
                steps.Add(new JsonObject { ["businessId"] = businessId, ["name"] = name });
            }
            request["steps"] = steps;
            if (payload.TryGetProperty("referenceDate", out var refDateEl) && refDateEl.ValueKind != JsonValueKind.Null)
            {
                var refDate = refDateEl.ValueKind == JsonValueKind.String ? refDateEl.GetString() : null;
                if (string.IsNullOrEmpty(refDate) || !DateOnly.TryParseExact(refDate, "yyyy-MM-dd", out _))
                    throw new InvalidOperationException("请提供有效的业务日期（yyyy-MM-dd）。");
                request["referenceDate"] = refDate;
            }
            return await service.CallAsync(request, cancellationToken);
        }

        if (operation == "positionRecordStatus")
        {
            var sessionId = ReadString(payload, "sessionId").Trim();
            if (string.IsNullOrEmpty(sessionId) || sessionId.Length > 100)
                throw new InvalidOperationException("录制会话标识无效。");
            request["sessionId"] = sessionId;
            if (payload.TryGetProperty("sinceEventSeq", out var seqEl) && seqEl.ValueKind != JsonValueKind.Null)
            {
                if (seqEl.ValueKind != JsonValueKind.Number || !seqEl.TryGetInt32(out var seq) || seq < 0)
                    throw new InvalidOperationException("事件序号参数无效。");
                request["sinceEventSeq"] = seq;
            }
            return await service.CallAsync(request, cancellationToken);
        }

        if (operation == "positionRecordAction")
        {
            var sessionId = ReadString(payload, "sessionId").Trim();
            var action = ReadString(payload, "action").Trim();
            if (string.IsNullOrEmpty(sessionId) || sessionId.Length > 100)
                throw new InvalidOperationException("录制会话标识无效。");
            if (action is not ("prev" or "skip" or "retry"))
                throw new InvalidOperationException("不支持的录制控制动作。");
            request["sessionId"] = sessionId;
            request["action"] = action;
            if (payload.TryGetProperty("sinceEventSeq", out var seqEl) && seqEl.ValueKind != JsonValueKind.Null)
            {
                if (seqEl.ValueKind != JsonValueKind.Number || !seqEl.TryGetInt32(out var seq) || seq < 0)
                    throw new InvalidOperationException("事件序号参数无效。");
                request["sinceEventSeq"] = seq;
            }
            return await service.CallAsync(request, cancellationToken);
        }

        if (operation == "positionPreview")
        {
            if (!payload.TryGetProperty("items", out var itemsEl) || itemsEl.ValueKind != JsonValueKind.Array ||
                itemsEl.GetArrayLength() is < 1 or > 50)
                throw new InvalidOperationException("请提供 1 至 50 个要预览的业务位置。");
            var items = new JsonArray();
            foreach (var item in itemsEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                    throw new InvalidOperationException("预览业务列表项无效。");
                var businessId = ReadString(item, "businessId").Trim();
                if (string.IsNullOrEmpty(businessId) || businessId.Length > 100 ||
                    !item.TryGetProperty("position", out var posEl) || posEl.ValueKind != JsonValueKind.Object)
                    throw new InvalidOperationException("预览业务条目缺少有效的业务标识或位置对象。");
                var entry = new JsonObject
                {
                    ["businessId"] = businessId,
                    ["position"] = JsonNode.Parse(posEl.GetRawText())!
                };
                var name = ReadString(item, "name").Trim();
                if (!string.IsNullOrEmpty(name)) entry["name"] = name[..Math.Min(name.Length, 100)];
                items.Add(entry);
            }
            request["items"] = items;
            if (payload.TryGetProperty("date", out var dateEl) && dateEl.ValueKind != JsonValueKind.Null)
            {
                var date = dateEl.ValueKind == JsonValueKind.String ? dateEl.GetString() : null;
                if (string.IsNullOrEmpty(date) || !DateOnly.TryParseExact(date, "yyyy-MM-dd", out _))
                    throw new InvalidOperationException("请提供有效的预览日期（yyyy-MM-dd）。");
                request["date"] = date;
            }
            if (payload.TryGetProperty("highlight", out var highlightEl) && highlightEl.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                request["highlight"] = highlightEl.GetBoolean();
            }
            return await service.CallAsync(request, cancellationToken);
        }

        throw new InvalidOperationException("不支持的位置录制操作。");
    }

    private readonly ConcurrentDictionary<int, Task> _pendingNotifications = new();
    private int _pendingNotificationSeq;

    private void TrackNotification(Func<Task> sendAsync, string label)
    {
        var id = Interlocked.Increment(ref _pendingNotificationSeq);
        var task = Task.Run(async () =>
        {
            try
            {
                await sendAsync();
            }
            catch (Exception ex)
            {
                _host.Mark($"group-submission-notification-failed:{label}:{ex.GetType().Name}");
            }
        });
        _pendingNotifications[id] = task;
        _ = task.ContinueWith(
            _ => _pendingNotifications.TryRemove(id, out Task? _),
            CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
    }

    public async Task DrainPendingNotificationsAsync(TimeSpan timeout, CancellationToken cancellationToken = default)
    {
        var deadline = DateTime.UtcNow + (timeout <= TimeSpan.Zero ? TimeSpan.Zero : timeout);
        while (true)
        {
            var pending = _pendingNotifications.Values.ToArray();
            if (pending.Length == 0)
                return;

            var remaining = deadline - DateTime.UtcNow;
            if (remaining <= TimeSpan.Zero)
            {
                _host.Mark($"group-submission-notification-drain-timeout:{timeout.TotalSeconds:0.#}s");
                return;
            }

            try
            {
                var allTask = Task.WhenAll(pending);
                var completed = await Task.WhenAny(allTask, Task.Delay(remaining, cancellationToken));
                if (completed != allTask)
                {
                    _host.Mark($"group-submission-notification-drain-timeout:{timeout.TotalSeconds:0.#}s");
                    return;
                }
            }
            catch (OperationCanceledException)
            {
                _host.Mark("group-submission-notification-drain-cancelled");
                return;
            }
        }
    }

    internal GroupSubmissionRetryEngine CreateGroupSubmissionRetryEngine(
        TimeProvider? timeProvider = null,
        TimeZoneInfo? timeZone = null,
        Func<GroupSubmissionMissedRunDetected, Task>? notifyMissedRunAsync = null,
        Func<GroupSubmissionRunRecord, Task>? notifyScheduledRunAsync = null,
        bool useOuterExclusiveLease = false,
        GroupSubmissionNotificationStateStore? notificationStateStore = null)
    {
        var runsStore = AppServices.CreateGroupSubmissionRunsStore(diagnostic: _host.Mark);
        DataCatalog? lastLiveCatalog = null;

        var engine = new GroupSubmissionRetryEngine(
            contextLoader: async ct =>
            {
                var jobs = TencentSheetTaskHandler.Load().OfType<JsonObject>().ToArray();
                var job = jobs.FirstOrDefault(item => !string.IsNullOrWhiteSpace((string?)item["config"]?["documentUrl"]));
                var docId = (string?)job?["id"];
                var docUrl = (string?)job?["config"]?["documentUrl"];
                var docName = (string?)job?["name"];
                var document = job is null || string.IsNullOrWhiteSpace(docId)
                    ? null
                    : new GroupSubmissionDocument(docId, (int?)job["configRevision"] ?? 0);

                var configPath = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName);
                var store = new GroupSubmissionConfigurationStore(configPath, _host.Mark);
                var quickView = store.Read(document, []);
                if (document is null || !quickView.Rules.Automatic)
                {
                    lastLiveCatalog = null;
                    return (quickView, document, docUrl, docName);
                }

                var catalog = await ResolveGroupSubmissionCatalogAsync(allowCache: false, ct, providers: null);
                lastLiveCatalog = catalog.LiveCatalog;
                var fullView = store.Read(document, catalog);
                return (fullView, document, docUrl, docName);
            },
            prepareRunAsync: async (req, configView, doc, docUrl, ct) =>
            {
                var preflight = AppServices.CreateGroupSubmissionPreflightService();
                return await preflight.PrepareRunAsync(req, configView, doc, docUrl, lastLiveCatalog, ct);
            },
            executeRunAsync: async (req, ct) =>
            {
                var execution = AppServices.CreateGroupSubmissionExecutionService(runsStore: runsStore, diagnostic: _host.Mark);
                return await execution.ExecuteRunAsync(req, ct, persistToStore: false);
            },
            runsStore: runsStore,
            exclusiveExecuteGate: useOuterExclusiveLease
                ? (action, ct) => action(ct)
                : async (action, ct) =>
                {
                    using var lease = _registry.Begin(
                        $"sched-{Guid.NewGuid():N}",
                        "groupSubmission.executeRun",
                        exclusive: true);
                    using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, lease.Token);
                    return await action(linked.Token);
                },
            timeProvider: timeProvider,
            timeZone: timeZone,
            diagnostic: _host.Mark);

        var resolvedStateStore = notificationStateStore ?? new GroupSubmissionNotificationStateStore(diagnostic: _host.Mark);

        engine.MissedRunDetected += missed =>
        {
            TrackNotification(
                () => (notifyMissedRunAsync ?? (m => GroupSubmissionNotificationDispatcher.NotifyMissedRunAsync(_groupSubmissionNotifications, m, resolvedStateStore, forceNotify: false, timeProvider: timeProvider)))(missed),
                "missed-run");
        };

        engine.ScheduledRunCompletedWithReason += (run, triggerReason) =>
        {
            var forceNotify = string.Equals(triggerReason, "feishu_retry", StringComparison.Ordinal);
            TrackNotification(
                () => (notifyScheduledRunAsync ?? (r => GroupSubmissionNotificationDispatcher.NotifyScheduledRunAsync(_groupSubmissionNotifications, r, resolvedStateStore, forceNotify: forceNotify, timeProvider: timeProvider)))(run),
                "scheduled-run");
        };

        return engine;
    }

    public async Task ReconcileGroupSubmissionScheduleOnStartupAsync(CancellationToken cancellationToken = default)
    {
        if (!TencentSheetTaskScheduler.IsAvailable)
            return;

        try
        {
            var jobs = TencentSheetTaskHandler.Load().OfType<JsonObject>().ToArray();
            var job = jobs.FirstOrDefault(item => !string.IsNullOrWhiteSpace((string?)item["config"]?["documentUrl"]));
            var docId = (string?)job?["id"];
            if (job is null || string.IsNullOrWhiteSpace(docId))
                return;

            var document = new GroupSubmissionDocument(docId, (int?)job["configRevision"] ?? 0);
            var configPath = Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName);
            var store = new GroupSubmissionConfigurationStore(configPath, _host.Mark);
            var quickView = store.Read(document, []);

            await TencentSheetTaskScheduler.ReconcileGroupSubmissionScheduleAsync(
                document.Id,
                quickView.Rules,
                _taskSchedulerBackend,
                _host.Mark,
                cancellationToken: cancellationToken);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            _host.Mark($"group-submission-schedule-reconcile-failed:{ex.GetType().Name}");
        }
    }

    public async Task TickGroupSubmissionSchedulerAsync(CancellationToken cancellationToken = default)
    {
        _groupSubmissionRetryEngine ??= CreateGroupSubmissionRetryEngine();
        await _groupSubmissionRetryEngine.TickAsync(cancellationToken);

        _weldMonthReminderNotifier ??= new WeldMonthReminderNotifier();
        try
        {
            await _weldMonthReminderNotifier.CheckAndNotifyAsync(
                async (tableId, dateFieldId, startDate, endDate, ct) =>
                {
                    var json = JsonSerializer.Serialize(new
                    {
                        tableId,
                        dateFieldId,
                        startDate,
                        endDate,
                        limit = string.IsNullOrWhiteSpace(startDate) ? 1 : 100
                    });
                    using var doc = JsonDocument.Parse(json);
                    return await QueryDataTableAsync(doc.RootElement, ct);
                },
                _groupSubmissionNotifications,
                cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            // 焊接月分解提醒巡检异常不得中断调度器
        }
    }
}
