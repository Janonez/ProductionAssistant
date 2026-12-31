using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;
using ProductionAssistant.Services;

namespace ProductionAssistant;

public sealed partial class OperationDispatcher
{
    internal sealed record LiveTableEntry(
        string TableId,
        string Name,
        string BaseId,
        string BaseName,
        string Path,
        DataTableSchema? Schema);

    private static readonly (string Name, string[] AcceptedTypes)[] CuttingBaseColumnSpecs =
    [
        ("业务", ["singleLineText", "formula", "singleSelect", "longText"]),
        ("下料（吨）", ["number", "formula", "rollup"]),
        ("数量（张）", ["number", "formula", "rollup"]),
        ("日期", ["date", "createdTime", "lastModifiedTime"]),
        ("所属月份", ["link"])
    ];

    private static readonly TimeSpan ProductionTableListCatalogTtl = TimeSpan.FromSeconds(60);
    private readonly object _productionTableListCatalogLock = new();
    private (string CacheKey, DateTimeOffset CachedAtUtc, DataCatalog Catalog)? _productionTableListCatalogCache;
    private readonly Dictionary<string, Task<DataCatalog>> _productionTableListCatalogInFlight = new(StringComparer.Ordinal);

    internal void InvalidateProductionTableListCatalogCache()
    {
        lock (_productionTableListCatalogLock)
        {
            _productionTableListCatalogCache = null;
            _productionTableListCatalogInFlight.Clear();
        }
    }

    private Task<DataCatalog> GetProductionTableListCatalogAsync(
        DataConnectionProfile profile,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null,
        bool forceRefresh = false)
    {
        var provider = (providers ?? AppServices.DataProviders).Get(profile.ProviderType);
        // Custom/stub providers in tests do not share production cache and call GetTableListCatalogAsync directly.
        if (providers is not null)
            return provider.GetTableListCatalogAsync(profile, cancellationToken);

        var cacheKey = $"{profile.ConnectionId}|{profile.Endpoint}|{profile.Secret}";
        Task<DataCatalog> fetchTask;
        lock (_productionTableListCatalogLock)
        {
            if (!forceRefresh &&
                _productionTableListCatalogCache is { } cached &&
                string.Equals(cached.CacheKey, cacheKey, StringComparison.Ordinal) &&
                DateTimeOffset.UtcNow - cached.CachedAtUtc <= ProductionTableListCatalogTtl)
            {
                return Task.FromResult(cached.Catalog);
            }

            if (forceRefresh || !_productionTableListCatalogInFlight.TryGetValue(cacheKey, out fetchTask!))
            {
                fetchTask = FetchAndCacheProductionCatalogAsync(cacheKey, profile, provider);
                _productionTableListCatalogInFlight[cacheKey] = fetchTask;
            }
        }

        return cancellationToken.CanBeCanceled ? fetchTask.WaitAsync(cancellationToken) : fetchTask;
    }

    private async Task<DataCatalog> FetchAndCacheProductionCatalogAsync(
        string cacheKey,
        DataConnectionProfile profile,
        IDataProvider provider)
    {
        try
        {
            var catalog = await provider.GetTableListCatalogAsync(profile, CancellationToken.None);
            lock (_productionTableListCatalogLock)
            {
                _productionTableListCatalogCache = (cacheKey, DateTimeOffset.UtcNow, catalog);
            }
            return catalog;
        }
        finally
        {
            lock (_productionTableListCatalogLock)
            {
                _productionTableListCatalogInFlight.Remove(cacheKey);
            }
        }
    }

    internal Task<object> GetProductionBindingsAsync(
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null) =>
        GetProductionBindingsCoreAsync(liveCatalog: true, cancellationToken, providers);

    internal Task<object> GetProductionBindingsAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {
        var liveCatalog = payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("liveCatalog", out var liveEl) &&
            liveEl.ValueKind == JsonValueKind.True;
        return GetProductionBindingsCoreAsync(liveCatalog, cancellationToken, providers);
    }

    private async Task<object> GetProductionBindingsCoreAsync(
        bool liveCatalog,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {

        var settings = BusinessDatabaseSettingsStore.Load();
        var (configured, profile) = ResolveDatabaseProfile();
        var tables = new List<LiveTableEntry>();
        var catalogStatus = configured
            ? (liveCatalog ? "live" : (settings.CachedDataSources.Count > 0 ? "cached" : "stale"))
            : "unconfigured";
        var catalogError = string.Empty;

        if (configured && profile is not null && liveCatalog)
        {
            try
            {
                var catalog = await GetProductionTableListCatalogAsync(profile, cancellationToken, providers);
                tables.AddRange(FlattenCatalogTables(catalog));
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                catalogStatus = "stale";
                catalogError = DataErrorSanitizer.Sanitize(ex.Message, profile.Secret);
            }
        }

        var cuttingTarget = FindTarget(settings, ProductionMessageKinds.CuttingModuleKey);
        var towerDailyTarget = FindTarget(settings, ProductionMessageKinds.TowerDailyModuleKey);
        var projectMasterId = settings.ProjectMasterTableId?.Trim() ?? string.Empty;
        var projectMasterMatch = tables.FirstOrDefault(t => string.Equals(t.TableId, projectMasterId, StringComparison.Ordinal));
        var resolvedProjectMasterName = !string.IsNullOrWhiteSpace(projectMasterMatch?.Name)
            ? projectMasterMatch.Name
            : settings.ProjectMasterTableName ?? string.Empty;

        var fallbackCatalog = DatabaseSourceCatalog.Create(AppServices.DatabaseProvider.GetSources());
        var usesBusinessSections = catalogStatus == "live" ? false : fallbackCatalog.UsesBusinessSections;
        var businessSections = catalogStatus == "live" ? Array.Empty<string>() : fallbackCatalog.BusinessSections.ToArray();
        var sources = catalogStatus == "live"
            ? tables.Select(t => new
            {
                id = t.TableId,
                name = t.Name,
                path = t.Path,
                businessSection = t.BaseName
            }).ToArray()
            : fallbackCatalog.Sources.Select(source => new
            {
                id = source.Id,
                name = source.Name,
                path = source.Path,
                businessSection = source.BusinessSection
            }).ToArray();

        var selectedCutting = ResolveSelectedTableId(cuttingTarget?.Id, tables, settings.CachedDataSources);
        var selectedTower = ResolveSelectedTableId(towerDailyTarget?.Id, tables, settings.CachedDataSources);
        var projectMasterBound = !string.IsNullOrWhiteSpace(projectMasterId) &&
            (tables.Count == 0 || projectMasterMatch is not null ||
             settings.CachedDataSources.Any(source => string.Equals(source.Id, projectMasterId, StringComparison.Ordinal)));

        return new
        {
            configured,
            catalogStatus,
            catalogError,
            cutting = ToProductionBindingTarget(cuttingTarget, tables, settings.CachedDataSources),
            towerDaily = ToProductionBindingTarget(towerDailyTarget, tables, settings.CachedDataSources),
            projectMaster = new
            {
                bound = projectMasterBound,
                tableId = projectMasterId,
                name = resolvedProjectMasterName,
                baseId = projectMasterMatch?.BaseId ?? string.Empty,
                baseName = projectMasterMatch?.BaseName ?? string.Empty
            },
            projectMasterTableId = projectMasterId,
            projectMasterTableName = resolvedProjectMasterName,
            projectFieldMappings = new Dictionary<string, string>(settings.ProjectFieldMappings, StringComparer.Ordinal),
            tables = tables.Select(t => new
            {
                tableId = t.TableId,
                name = t.Name,
                baseId = t.BaseId,
                baseName = t.BaseName,
                path = t.Path
            }).ToArray(),
            usesBusinessSections,
            businessSections,
            sources,
            selected = new Dictionary<string, string>
            {
                ["cutting"] = selectedCutting,
                ["towerDaily"] = selectedTower,
                ["projectMaster"] = projectMasterId
            }
        };
    }

    internal async Task<object> SaveProductionBindingsAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {
        var settings = BusinessDatabaseSettingsStore.Load();
        var (configured, profile) = ResolveDatabaseProfile();
        if (!configured || profile is null)
            throw new InvalidOperationException("请先在设置中配置数据库连接。");

        var hasCutting = payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("cutting", out _);
        var hasTowerDaily = payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("towerDaily", out _);
        var hasProjectMaster = payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("projectMasterTableId", out _);
        JsonElement mappingsEl = default;
        var hasProjectFieldMappings = payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("projectFieldMappings", out mappingsEl) &&
            mappingsEl.ValueKind == JsonValueKind.Object;

        var cuttingId = ReadString(payload, "cutting").Trim();
        var towerDailyId = ReadString(payload, "towerDaily").Trim();
        var projectMasterId = ReadString(payload, "projectMasterTableId").Trim();
        var projectMasterName = ReadString(payload, "projectMasterTableName").Trim();

        if (hasTowerDaily && string.IsNullOrWhiteSpace(towerDailyId))
            throw new InvalidOperationException("请选择塔筒产线主数据库。");

        var liveTables = new List<LiveTableEntry>();
        try
        {
            var catalog = await GetProductionTableListCatalogAsync(profile, cancellationToken, providers, forceRefresh: true);
            liveTables.AddRange(FlattenCatalogTables(catalog));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            // Offline fallback: validate against CachedDataSources or valid Teable table IDs.
        }

        LiveTableEntry? ResolveTableEntry(string tableId)
        {
            var live = liveTables.FirstOrDefault(t => string.Equals(t.TableId, tableId, StringComparison.Ordinal));
            if (live is not null) return live;
            var cached = settings.CachedDataSources.FirstOrDefault(s => string.Equals(s.Id, tableId, StringComparison.Ordinal));
            if (cached is not null)
                return new LiveTableEntry(cached.Id, cached.Name, cached.DatabaseId, string.Empty, cached.Path, null);
            if (tableId.StartsWith("tbl", StringComparison.Ordinal) && tableId.Length > 3)
                return new LiveTableEntry(tableId, tableId, string.Empty, string.Empty, tableId, null);
            return null;
        }

        if (hasCutting)
        {
            if (string.IsNullOrWhiteSpace(cuttingId))
            {
                settings.Targets.RemoveAll(target => target.ModuleKey == ProductionMessageKinds.CuttingModuleKey);
            }
            else
            {
                var entry = ResolveTableEntry(cuttingId)
                    ?? throw new InvalidOperationException("选择的下料目标表不在可用目录中，请先刷新数据库数据源。");
                var target = await BuildProductionTargetAsync(
                    settings.Token,
                    entry,
                    ProductionMessageKinds.CuttingModuleKey,
                    "生产消息 · 下料日报库",
                    ProductionMessageKind.MaterialCutting,
                    cancellationToken);
                UpsertTarget(settings, target);
            }
        }

        if (hasTowerDaily)
        {
            var entry = ResolveTableEntry(towerDailyId)
                ?? throw new InvalidOperationException("选择的塔筒产线表不在可用目录中，请先刷新数据库数据源。");
            var target = await BuildProductionTargetAsync(
                settings.Token,
                entry,
                ProductionMessageKinds.TowerDailyModuleKey,
                "生产消息 · 塔筒产线日报库",
                ProductionMessageKind.TowerLineDaily,
                cancellationToken);
            UpsertTarget(settings, target);
            settings.Targets.RemoveAll(target => target.ModuleKey is ProductionMessageKinds.TowerMonthlyModuleKey or ProductionMessageKinds.TowerYearlyModuleKey);
        }

        if (hasProjectMaster)
        {
            if (string.IsNullOrWhiteSpace(projectMasterId))
            {
                settings.ProjectMasterTableId = string.Empty;
                settings.ProjectMasterTableName = string.Empty;
            }
            else
            {
                var entry = ResolveTableEntry(projectMasterId)
                    ?? throw new InvalidOperationException("选择的项目主表不在可用目录中，请先刷新数据库数据源。");
                settings.ProjectMasterTableId = entry.TableId;
                settings.ProjectMasterTableName = string.IsNullOrWhiteSpace(projectMasterName) ? entry.Name : projectMasterName;
            }
        }

        if (hasProjectFieldMappings)
        {
            var updated = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var prop in mappingsEl.EnumerateObject())
            {
                var value = prop.Value.GetString()?.Trim();
                if (!string.IsNullOrWhiteSpace(value))
                    updated[prop.Name] = value;
            }
            settings.ProjectFieldMappings = updated;
        }

        if (liveTables.Count > 0)
        {
            settings.CachedDataSources = liveTables
                .Select(t => new DatabaseDataSourceOption(t.TableId, t.Name, t.Path, DatabaseId: t.BaseId))
                .ToList();
            settings.DataSourcesCachedAtUtc = DateTime.UtcNow;
        }

        settings.TeableConfigured = true;
        BusinessDatabaseSettingsStore.Save(settings);
        InvalidateProductionTableListCatalogCache();
        return new { saved = true };
    }

    internal Task<object> CheckProductionSchemaAsync(
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null,
        Func<DataConnectionProfile, string, CancellationToken, Task<JsonArray>>? readFieldsOverride = null,
        string? syncConfigPath = null,
        Func<DataConnectionProfile, string, IReadOnlyList<string>, int, int, CancellationToken, Task<JsonObject>>? readRecordsOverride = null) =>
        CheckProductionSchemaAsync(
            default,
            cancellationToken,
            providers,
            readFieldsOverride,
            syncConfigPath,
            readRecordsOverride);

    internal async Task<object> CheckProductionSchemaAsync(
        JsonElement payload,
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null,
        Func<DataConnectionProfile, string, CancellationToken, Task<JsonArray>>? readFieldsOverride = null,
        string? syncConfigPath = null,
        Func<DataConnectionProfile, string, IReadOnlyList<string>, int, int, CancellationToken, Task<JsonObject>>? readRecordsOverride = null)
    {
        var includeProjects = payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("includeProjects", out var includeEl) &&
            includeEl.ValueKind == JsonValueKind.True;

        var resolvedSyncPath = string.IsNullOrWhiteSpace(syncConfigPath)
            ? IntranetSyncConfigStore.ConfigPath
            : syncConfigPath;
        var intranetConfigExists = File.Exists(resolvedSyncPath);
        string? intranetConfigSummary = null;
        string? intranetConfigError = null;
        IntranetSyncConfig? parsedSyncConfig = null;
        if (intranetConfigExists)
        {
            try
            {
                parsedSyncConfig = IntranetSyncConfigStore.Load(resolvedSyncPath);
                intranetConfigSummary = parsedSyncConfig.Businesses.TryGetValue("cutting", out var cuttingCfg) &&
                    !string.IsNullOrWhiteSpace(cuttingCfg.DisplayName)
                    ? cuttingCfg.DisplayName
                    : "滨海公司-下料";
            }
            catch (Exception ex)
            {
                intranetConfigError = ex.Message;
            }
        }
        else
        {
            parsedSyncConfig = IntranetSyncConfigStore.CreateDefaultConfig();
            intranetConfigSummary = parsedSyncConfig.Businesses.TryGetValue("cutting", out var cuttingCfg) &&
                !string.IsNullOrWhiteSpace(cuttingCfg.DisplayName)
                ? cuttingCfg.DisplayName
                : "滨海公司-下料";
        }

        object? syncRuleSummary = null;
        if (parsedSyncConfig is not null &&
            parsedSyncConfig.Businesses.TryGetValue("cutting", out var cuttingRule))
        {
            syncRuleSummary = new
            {
                enabled = cuttingRule.Enabled,
                displayName = cuttingRule.DisplayName,
                reportPath = cuttingRule.Target.ReportPath.ToArray(),
                offsetDays = cuttingRule.DateRule.OffsetDays,
                skipIfUnchanged = cuttingRule.WritePolicy.SkipIfUnchanged,
                fields = cuttingRule.Fields.Select(f => new
                {
                    cell = f.Cell,
                    label = f.Label,
                    source = f.Source,
                    format = f.Format,
                    onEmpty = f.OnEmpty
                }).ToArray(),
                configPath = resolvedSyncPath,
                validationError = intranetConfigError
            };
        }
        else if (!string.IsNullOrWhiteSpace(intranetConfigError))
        {
            syncRuleSummary = new
            {
                enabled = false,
                displayName = "滨海公司-下料",
                reportPath = Array.Empty<string>(),
                offsetDays = 0,
                skipIfUnchanged = true,
                fields = Array.Empty<object>(),
                configPath = resolvedSyncPath,
                validationError = intranetConfigError
            };
        }

        object BuildSchemaResponse(
            string state,
            string message,
            IReadOnlyList<object> cuttingColumns,
            IReadOnlyList<object> projectColumns,
            object? resolvedProjectFields = null,
            object? derivedProjectTable = null,
            object[]? projects = null,
            string? projectsUpdatedAt = null,
            string? projectLoadError = null) => new
        {
            state,
            bindingState = state,
            message,
            cuttingColumns,
            projectColumns,
            resolvedProjectFields,
            derivedProjectTable,
            syncRuleSummary,
            projects,
            projectsUpdatedAt,
            projectLoadError,
            intranetConfigExists,
            intranetConfigSummary,
            intranetConfigError
        };

        var (configured, profile) = ResolveDatabaseProfile();
        if (!configured || profile is null)
        {
            return BuildSchemaResponse(
                "cache_stale",
                "尚未配置数据库连接，请先前往设置完成连接配置。",
                Array.Empty<object>(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? "尚未配置数据库连接，无法加载项目列表。" : null);
        }

        DataCatalog catalog;
        try
        {
            catalog = await GetProductionTableListCatalogAsync(profile, cancellationToken, providers);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            var errMsg = $"无法拉取数据库目录：{DataErrorSanitizer.Sanitize(ex.Message, profile.Secret)}。请点击「刷新数据源」重试。";
            return BuildSchemaResponse(
                "cache_stale",
                errMsg,
                Array.Empty<object>(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? errMsg : null);
        }

        var settings = BusinessDatabaseSettingsStore.Load();
        var cuttingTargetId = FindTarget(settings, ProductionMessageKinds.CuttingModuleKey)?.Id ?? string.Empty;
        if (string.IsNullOrWhiteSpace(cuttingTargetId))
        {
            return BuildSchemaResponse(
                "unbound",
                "请先选择并绑定下料目标数据表。",
                Array.Empty<object>(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? "尚未绑定下料目标数据表。" : null);
        }

        var tables = FlattenCatalogTables(catalog);
        var cuttingEntry = tables.FirstOrDefault(t => string.Equals(t.TableId, cuttingTargetId, StringComparison.Ordinal));
        if (cuttingEntry is null)
        {
            const string msg = "已绑定的下料表在当前数据库目录中不可访问，请检查表权限或刷新数据源。";
            return BuildSchemaResponse(
                "visibility_or_base_limited",
                msg,
                Array.Empty<object>(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? msg : null);
        }

        using var sharedTeableClient = readFieldsOverride is null
            ? new TeableClient(profile.Endpoint, profile.Secret)
            : null;

        JsonArray cuttingFields;
        try
        {
            if (readFieldsOverride is not null)
            {
                cuttingFields = await readFieldsOverride(profile, cuttingEntry.TableId, cancellationToken);
            }
            else
            {
                cuttingFields = await sharedTeableClient!.ReadFieldsAsync(cuttingEntry.TableId, cancellationToken);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            var errMsg = $"读取下料表字段失败：{DataErrorSanitizer.Sanitize(ex.Message, profile.Secret)}";
            return BuildSchemaResponse(
                "cache_stale",
                errMsg,
                Array.Empty<object>(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? errMsg : null);
        }

        var linkFieldObj = FindProjectLinkField(cuttingFields);
        var linkFieldId = linkFieldObj?["id"]?.GetValue<string>() ?? string.Empty;
        var linkFieldName = linkFieldObj?["name"]?.GetValue<string>() ?? string.Empty;
        var foreignTableId = linkFieldObj?["options"]?["foreignTableId"]?.GetValue<string>()?.Trim() ?? string.Empty;

        if (string.IsNullOrWhiteSpace(foreignTableId))
        {
            var partialCutting = EvaluateCuttingColumns(cuttingFields, string.Empty);
            const string msg = "下料表缺少指向项目表的「项目」关联列（Link），无法自动推导项目表。";
            return BuildSchemaResponse(
                "missing_columns",
                msg,
                partialCutting.Select(r => (object)r.Payload).ToArray(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? msg : null);
        }

        var projectEntry = tables.FirstOrDefault(t => string.Equals(t.TableId, foreignTableId, StringComparison.Ordinal));
        if (projectEntry is null)
        {
            var partialCutting = EvaluateCuttingColumns(cuttingFields, foreignTableId);
            var msg = $"自动推导的关联项目表（{foreignTableId}）在当前数据库目录中不可访问，请检查表权限或刷新数据源。";
            return BuildSchemaResponse(
                "visibility_or_base_limited",
                msg,
                partialCutting.Select(r => (object)r.Payload).ToArray(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? msg : null);
        }

        if (!string.Equals(cuttingEntry.BaseId, projectEntry.BaseId, StringComparison.Ordinal))
        {
            var partialCutting = EvaluateCuttingColumns(cuttingFields, foreignTableId);
            var msg = $"下料表（{cuttingEntry.BaseName}）与自动推导的项目表（{projectEntry.BaseName}）不在同一数据空间，无法建立项目关联。";
            return BuildSchemaResponse(
                "visibility_or_base_limited",
                msg,
                partialCutting.Select(r => (object)r.Payload).ToArray(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? msg : null);
        }

        JsonArray projectFields;
        try
        {
            if (readFieldsOverride is not null)
            {
                projectFields = await readFieldsOverride(profile, projectEntry.TableId, cancellationToken);
            }
            else
            {
                projectFields = await sharedTeableClient!.ReadFieldsAsync(projectEntry.TableId, cancellationToken);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            var errMsg = $"读取关联项目表字段失败：{DataErrorSanitizer.Sanitize(ex.Message, profile.Secret)}";
            return BuildSchemaResponse(
                "cache_stale",
                errMsg,
                Array.Empty<object>(),
                Array.Empty<object>(),
                projectLoadError: includeProjects ? errMsg : null);
        }

        var cuttingResults = EvaluateCuttingColumns(cuttingFields, projectEntry.TableId);
        var projectResults = EvaluateProjectMasterRoles(
            projectFields,
            settings.ProjectFieldMappings,
            out var resolvedProjectFields,
            out var resolvedRoleRefs);

        var derivedProjectTable = new
        {
            tableId = projectEntry.TableId,
            tableName = projectEntry.Name,
            baseId = projectEntry.BaseId,
            baseName = projectEntry.BaseName,
            linkFieldId,
            linkFieldName,
            resolvedRoles = resolvedRoleRefs
        };

        object[]? projectedProjects = null;
        string? projectsUpdatedAt = null;
        string? projectLoadError = null;
        if (includeProjects)
        {
            (projectedProjects, projectsUpdatedAt, projectLoadError) = await LoadAllProjectsFromTeableAsync(
                profile,
                projectEntry.TableId,
                resolvedRoleRefs,
                readRecordsOverride,
                cancellationToken);
        }

        var allReady = cuttingResults.All(item => item.Ready) && projectResults.All(item => item.Ready);
        var finalState = allReady ? "ready" : "missing_columns";
        var finalMessage = allReady
            ? "下料表 10 列与关联项目表原子列全部就绪。"
            : "部分列缺失、类型不符或单选选项不全，请核对下方明细。";

        return BuildSchemaResponse(
            finalState,
            finalMessage,
            cuttingResults.Select(r => (object)r.Payload).ToArray(),
            projectResults.Select(r => (object)r.Payload).ToArray(),
            resolvedProjectFields,
            derivedProjectTable,
            projectedProjects,
            projectsUpdatedAt,
            projectLoadError);
    }

    internal object OpenIntranetSyncConfig(
        string? syncConfigPath = null,
        Action<string>? revealFile = null)
    {
        var path = IntranetSyncConfigStore.EnsureDefaultFileExists(syncConfigPath);
        if (revealFile is not null)
        {
            revealFile(path);
        }
        else
        {
            using var _ = Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{path}\"")
            {
                UseShellExecute = true
            });
        }
        return new { ok = true, path };
    }

    internal object GetProductionLexicon(ProductionMessageLexiconStore? storeOverride = null)
    {
        var store = storeOverride ?? new ProductionMessageLexiconStore();
        var lexicon = store.Load();
        return new { lexicon, path = store.FilePath };
    }

    internal object SaveProductionLexicon(JsonElement payload, ProductionMessageLexiconStore? storeOverride = null)
    {
        if (payload.ValueKind != JsonValueKind.Object)
            throw new InvalidOperationException("词库保存请求格式无效：需要 JSON 对象。");

        JsonElement targetElement;
        if (payload.TryGetProperty("lexicon", out var nestedEl))
        {
            if (nestedEl.ValueKind != JsonValueKind.Object)
                throw new InvalidOperationException("词库保存请求格式无效：lexicon 必须为 JSON 对象。");
            targetElement = nestedEl;
        }
        else if (payload.TryGetProperty("aliases", out _) ||
                 payload.TryGetProperty("stopwords", out _) ||
                 payload.TryGetProperty("schemaVersion", out _))
        {
            targetElement = payload;
        }
        else
        {
            throw new InvalidOperationException("词库保存请求缺少 lexicon 字段。");
        }

        ProductionMessageLexicon? parsed;
        try
        {
            parsed = JsonSerializer.Deserialize<ProductionMessageLexicon>(targetElement.GetRawText(), JsonOptions);
        }
        catch (JsonException ex)
        {
            throw new InvalidOperationException($"词库 JSON 结构无效：{ex.Message}", ex);
        }

        if (parsed is null)
            throw new InvalidOperationException("词库保存请求解析为空。");

        var store = storeOverride ?? new ProductionMessageLexiconStore();
        var saved = store.Save(parsed);
        return new { lexicon = saved, path = store.FilePath };
    }

    private static async Task<object> WriteProductionAsync(
        JsonElement payload,
        CancellationToken cancellationToken)
    {
        var isCuttingV2 = payload.ValueKind == JsonValueKind.Object &&
            (string.Equals(ReadString(payload, "mode"), "cutting_v2", StringComparison.Ordinal) ||
             (payload.TryGetProperty("rows", out var rowsEl) && rowsEl.ValueKind == JsonValueKind.Array));

        if (!isCuttingV2)
        {
            return await ImportAsync(payload, checkOnly: false, cancellationToken);
        }

        var (configured, profile) = ResolveDatabaseProfile();
        if (!configured || profile is null)
            throw new InvalidOperationException("请先在设置中配置数据库连接。");

        var settings = BusinessDatabaseSettingsStore.Load();
        var cuttingTableId = FindTarget(settings, ProductionMessageKinds.CuttingModuleKey)?.Id ?? string.Empty;
        if (string.IsNullOrWhiteSpace(cuttingTableId))
            throw new InvalidOperationException("尚未绑定下料目标数据表，请先在配置中完成设置。");

        var autoSync = payload.TryGetProperty("autoSync", out var autoSyncEl) &&
            autoSyncEl.ValueKind == JsonValueKind.True;

        var rows = new List<ProductionCuttingWriteRowInput>();
        if (payload.TryGetProperty("rows", out var rowsArray) && rowsArray.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in rowsArray.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var rowId = ReadString(item, "rowId");
                var date = ReadString(item, "date");
                var biz = ReadString(item, "biz");
                var shift = ReadString(item, "shift");
                var projId = ReadString(item, "projId");
                var proj = ReadString(item, "proj");
                var n = ReadInt(item, "n");
                var w = ReadDouble(item, "w");
                var rawMessage = item.TryGetProperty("rawMessage", out var rawEl) && rawEl.ValueKind == JsonValueKind.String
                    ? rawEl.GetString()
                    : null;
                var manual = item.TryGetProperty("manual", out var manualEl) && manualEl.ValueKind == JsonValueKind.True;
                Dictionary<string, string>? conflictResolutions = null;
                if (item.TryGetProperty("conflictResolutions", out var resEl) && resEl.ValueKind == JsonValueKind.Object)
                {
                    conflictResolutions = new Dictionary<string, string>(StringComparer.Ordinal);
                    foreach (var prop in resEl.EnumerateObject())
                    {
                        if (prop.Value.ValueKind == JsonValueKind.String)
                        {
                            var val = prop.Value.GetString()?.Trim();
                            if (!string.IsNullOrWhiteSpace(val))
                                conflictResolutions[prop.Name] = val;
                        }
                    }
                }
                rows.Add(new ProductionCuttingWriteRowInput(rowId, date, biz, shift, projId, proj, n, w, rawMessage, manual, conflictResolutions));
            }
        }

        var service = new ProductionCuttingWriteService();
        return await service.WriteAsync(
            profile,
            cuttingTableId,
            new ProductionCuttingWriteRequest(autoSync, rows),
            cancellationToken);
    }

    private static async Task<object> SyncIntranetRowAsync(
        JsonElement payload,
        CancellationToken cancellationToken)
    {
        var (configured, profile) = ResolveDatabaseProfile();
        if (!configured || profile is null)
            throw new InvalidOperationException("请先在设置中配置数据库连接。");

        var settings = BusinessDatabaseSettingsStore.Load();
        var cuttingTableId = FindTarget(settings, ProductionMessageKinds.CuttingModuleKey)?.Id ?? string.Empty;
        if (string.IsNullOrWhiteSpace(cuttingTableId))
            throw new InvalidOperationException("尚未绑定下料目标数据表，请先在配置中完成设置。");

        var recordIds = new List<string>();
        if (payload.ValueKind == JsonValueKind.Object)
        {
            if (payload.TryGetProperty("recordIds", out var idsEl) && idsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in idsEl.EnumerateArray())
                {
                    if (item.ValueKind == JsonValueKind.String)
                    {
                        var val = item.GetString()?.Trim();
                        if (!string.IsNullOrWhiteSpace(val)) recordIds.Add(val);
                    }
                }
            }
            var singleId = ReadString(payload, "recordId").Trim();
            if (!string.IsNullOrWhiteSpace(singleId))
                recordIds.Add(singleId);
        }

        var confirmUncertain = payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("confirmUncertain", out var confirmEl) &&
            confirmEl.ValueKind == JsonValueKind.True;
        var isAutoRelay = payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("isAutoRelay", out var relayEl) &&
            relayEl.ValueKind == JsonValueKind.True;

        var service = new IntranetSyncService();
        return await service.SyncAsync(
            profile,
            cuttingTableId,
            new IntranetSyncRequest(recordIds, confirmUncertain, isAutoRelay),
            cancellationToken);
    }

    private static async Task<object> ListProductionRecordsAsync(
        JsonElement payload,
        CancellationToken cancellationToken)
    {
        var (configured, profile) = ResolveDatabaseProfile();
        if (!configured || profile is null)
            throw new InvalidOperationException("请先在设置中配置数据库连接。");

        var settings = BusinessDatabaseSettingsStore.Load();
        var cuttingTableId = FindTarget(settings, ProductionMessageKinds.CuttingModuleKey)?.Id ?? string.Empty;
        if (string.IsNullOrWhiteSpace(cuttingTableId))
            throw new InvalidOperationException("尚未绑定下料目标数据表，请先在配置中完成设置。");

        int? limit = null;
        if (payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("limit", out var limitEl))
        {
            var parsed = ReadInt(payload, "limit");
            if (parsed > 0)
                limit = parsed;
        }

        var service = new ProductionCuttingRecordsService();
        return await service.ListAsync(profile, cuttingTableId, limit, cancellationToken);
    }

    private static int ReadInt(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out var val))
            return 0;
        if (val.ValueKind == JsonValueKind.Number && val.TryGetInt32(out var i))
            return i;
        if (val.ValueKind == JsonValueKind.String && int.TryParse(val.GetString(), out var parsed))
            return parsed;
        return 0;
    }

    private static double ReadDouble(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out var val))
            return 0;
        if (val.ValueKind == JsonValueKind.Number && val.TryGetDouble(out var d))
            return d;
        if (val.ValueKind == JsonValueKind.String && double.TryParse(val.GetString(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var parsed))
            return parsed;
        return 0;
    }

    private static (bool Configured, DataConnectionProfile? Profile) ResolveDatabaseProfile()
    {
        var connections = AppServices.CreateDataConnectionStore();
        if (connections.TryGetRuntimeProfile(DataConnectionStore.DefaultConnectionId, out var profile) &&
            profile is not null &&
            !string.IsNullOrWhiteSpace(profile.Endpoint) &&
            !string.IsNullOrWhiteSpace(profile.Secret))
        {
            return (true, profile);
        }

        var fallback = DataConnectionStore.LoadDefaultProfile();
        if (!string.IsNullOrWhiteSpace(fallback.Endpoint) && !string.IsNullOrWhiteSpace(fallback.Secret))
        {
            return (true, fallback);
        }

        return (false, null);
    }

    private static List<LiveTableEntry> FlattenCatalogTables(DataCatalog catalog)
    {
        var list = new List<LiveTableEntry>();
        foreach (var ns in catalog.Namespaces)
        {
            foreach (var table in ns.Tables)
            {
                list.Add(new LiveTableEntry(
                    table.TableId,
                    table.DisplayName,
                    ns.NamespaceId,
                    ns.DisplayName,
                    $"{ns.DisplayName}/{table.DisplayName}",
                    table));
            }
        }
        return list;
    }

    private static string ResolveSelectedTableId(
        string? targetId,
        IReadOnlyList<LiveTableEntry> liveTables,
        IReadOnlyList<DatabaseDataSourceOption> cachedSources)
    {
        if (string.IsNullOrWhiteSpace(targetId)) return string.Empty;
        if (liveTables.Count > 0)
            return liveTables.Any(t => string.Equals(t.TableId, targetId, StringComparison.Ordinal)) ? targetId : string.Empty;
        return cachedSources.Any(s => string.Equals(s.Id, targetId, StringComparison.Ordinal)) ? targetId : string.Empty;
    }

    private static object ToProductionBindingTarget(
        DatabaseTargetSettings? target,
        IReadOnlyList<LiveTableEntry> liveTables,
        IReadOnlyList<DatabaseDataSourceOption> cachedSources)
    {
        var liveMatch = target is null
            ? null
            : liveTables.FirstOrDefault(t => string.Equals(t.TableId, target.Id, StringComparison.Ordinal));
        var bound = target is not null &&
            (liveMatch is not null ||
             (liveTables.Count == 0 && cachedSources.Any(s => string.Equals(s.Id, target.Id, StringComparison.Ordinal))));
        return new
        {
            bound,
            tableId = target?.Id ?? string.Empty,
            name = liveMatch?.Name ?? target?.Name ?? string.Empty,
            path = liveMatch?.Path ?? target?.Path ?? string.Empty
        };
    }

    private static async Task<DatabaseTargetSettings> BuildProductionTargetAsync(
        string token,
        LiveTableEntry entry,
        string moduleKey,
        string moduleName,
        ProductionMessageKind kind,
        CancellationToken cancellationToken)
    {
        if (entry.Schema is not null && entry.Schema.Fields.Count > 0)
        {
            var properties = entry.Schema.Fields.Select(f => new DatabasePropertyOption(
                f.DisplayName,
                f.IsPrimary ? "title" : f.NormalizedType,
                f.ForeignTableId ?? string.Empty,
                f.FieldId)).ToArray();

            var title = properties.FirstOrDefault(p => p.Type == "title") ?? properties.FirstOrDefault();
            var date = properties.FirstOrDefault(p => p.Type == "date" &&
                (p.Name.Contains("日期", StringComparison.Ordinal) || p.Name.Contains("时间", StringComparison.Ordinal)))
                ?? properties.FirstOrDefault(p => p.Type == "date");
            if (title is null || date is null)
                throw new InvalidOperationException($"{entry.Name} 缺少主键或日期字段。");

            var mapping = ProductionMessageMapping.AutoMap(properties, kind);
            AddDynamicPropertyMappings(mapping, properties, title.Name, date.Name);
            if (kind == ProductionMessageKind.MaterialCutting)
            {
                var monthly = properties.FirstOrDefault(p =>
                    p.Type == "relation" && p.Name.Contains("月份", StringComparison.Ordinal));
                if (monthly is not null) mapping[ProductionMessageFields.MonthlySummaryRelation] = monthly.Name;
            }

            return new DatabaseTargetSettings
            {
                ModuleKey = moduleKey,
                ModuleName = moduleName,
                Id = entry.TableId,
                Name = entry.Name,
                Path = entry.Path,
                TitleProperty = title.Name,
                DateProperty = date.Name,
                PropertyMappings = mapping
            };
        }

        return await BuildBindingAsync(
            token,
            new DatabaseDataSourceOption(entry.TableId, entry.Name, entry.Path, DatabaseId: entry.BaseId),
            moduleKey,
            moduleName,
            kind,
            cancellationToken);
    }

    private static void UpsertTarget(DatabaseSettings settings, DatabaseTargetSettings target)
    {
        var index = settings.Targets.FindIndex(item => item.ModuleKey == target.ModuleKey);
        if (index < 0) settings.Targets.Add(target);
        else settings.Targets[index] = target;
    }

    private sealed record ColumnCheckEvaluation(bool Ready, object Payload);

    private static List<ColumnCheckEvaluation> EvaluateCuttingColumns(JsonArray fields, string projectMasterTableId)
    {
        var results = new List<ColumnCheckEvaluation>(10);
        var byName = new Dictionary<string, JsonObject>(StringComparer.Ordinal);
        foreach (var node in fields)
        {
            if (node is not JsonObject obj) continue;
            var name = obj["name"]?.GetValue<string>();
            if (!string.IsNullOrWhiteSpace(name) && !byName.ContainsKey(name))
                byName[name] = obj;
        }

        foreach (var (colName, acceptedTypes) in CuttingBaseColumnSpecs)
        {
            if (!byName.TryGetValue(colName, out var fieldObj))
            {
                results.Add(new ColumnCheckEvaluation(false, new
                {
                    name = colName,
                    column = colName,
                    group = "business",
                    status = "missing",
                    present = false,
                    expectedType = string.Join(" / ", acceptedTypes),
                    actualType = (string?)null,
                    missingOptions = Array.Empty<string>(),
                    detail = $"缺少列「{colName}」"
                }));
                continue;
            }

            var actualType = fieldObj["type"]?.GetValue<string>() ?? string.Empty;
            var typeMatched = acceptedTypes.Contains(actualType, StringComparer.Ordinal);
            results.Add(new ColumnCheckEvaluation(typeMatched, new
            {
                name = colName,
                column = colName,
                group = "business",
                status = typeMatched ? "ready" : "type_mismatch",
                present = true,
                expectedType = string.Join(" / ", acceptedTypes),
                actualType,
                missingOptions = Array.Empty<string>(),
                detail = typeMatched ? "就绪" : $"列「{colName}」类型应为 {string.Join(" / ", acceptedTypes)}，实际为 {actualType}"
            }));
        }

        foreach (var spec in ProductionMessageMapping.CuttingIncrementalColumnSpecs)
        {
            var group = spec.ColumnName is "原始消息" or "同步状态" or "同步说明" ? "metadata" : "business";
            if (!byName.TryGetValue(spec.ColumnName, out var fieldObj))
            {
                results.Add(new ColumnCheckEvaluation(false, new
                {
                    name = spec.ColumnName,
                    column = spec.ColumnName,
                    group,
                    status = "missing",
                    present = false,
                    expectedType = string.Join(" / ", spec.AcceptedRawTypes),
                    actualType = (string?)null,
                    missingOptions = spec.RequiredSelectOptions ?? Array.Empty<string>(),
                    detail = $"缺少列「{spec.ColumnName}」"
                }));
                continue;
            }

            var actualType = fieldObj["type"]?.GetValue<string>() ?? string.Empty;
            if (!spec.AcceptedRawTypes.Contains(actualType, StringComparer.Ordinal))
            {
                results.Add(new ColumnCheckEvaluation(false, new
                {
                    name = spec.ColumnName,
                    column = spec.ColumnName,
                    group,
                    status = "type_mismatch",
                    present = true,
                    expectedType = string.Join(" / ", spec.AcceptedRawTypes),
                    actualType,
                    missingOptions = Array.Empty<string>(),
                    detail = $"列「{spec.ColumnName}」类型应为 {string.Join(" / ", spec.AcceptedRawTypes)}，实际为 {actualType}"
                }));
                continue;
            }

            if (!string.IsNullOrWhiteSpace(spec.ExpectedRelationship))
            {
                var relationship = fieldObj["options"]?["relationship"]?.GetValue<string>() ?? string.Empty;
                var foreignTableId = fieldObj["options"]?["foreignTableId"]?.GetValue<string>() ?? string.Empty;
                if (!string.Equals(relationship, spec.ExpectedRelationship, StringComparison.Ordinal) ||
                    (!string.IsNullOrWhiteSpace(foreignTableId) &&
                     !string.Equals(foreignTableId, projectMasterTableId, StringComparison.Ordinal)))
                {
                    results.Add(new ColumnCheckEvaluation(false, new
                    {
                        name = spec.ColumnName,
                        column = spec.ColumnName,
                        group,
                        status = "type_mismatch",
                        present = true,
                        expectedType = $"{spec.AcceptedRawTypes[0]}({spec.ExpectedRelationship})",
                        actualType = string.IsNullOrWhiteSpace(relationship) ? actualType : $"{actualType}({relationship})",
                        missingOptions = Array.Empty<string>(),
                        detail = $"列「{spec.ColumnName}」未正确关联到已选项目主表（需 {spec.ExpectedRelationship}）"
                    }));
                    continue;
                }
            }

            if (spec.RequiredSelectOptions is { Count: > 0 })
            {
                var existingChoices = new HashSet<string>(StringComparer.Ordinal);
                if (fieldObj["options"]?["choices"] is JsonArray choicesArray)
                {
                    foreach (var choice in choicesArray)
                    {
                        var choiceName = choice?["name"]?.GetValue<string>();
                        if (!string.IsNullOrWhiteSpace(choiceName))
                            existingChoices.Add(choiceName);
                    }
                }

                var missingOptions = spec.RequiredSelectOptions
                    .Where(opt => !existingChoices.Contains(opt))
                    .ToArray();
                if (missingOptions.Length > 0)
                {
                    results.Add(new ColumnCheckEvaluation(false, new
                    {
                        name = spec.ColumnName,
                        column = spec.ColumnName,
                        group,
                        status = "options_missing",
                        present = true,
                        expectedType = spec.AcceptedRawTypes[0],
                        actualType,
                        missingOptions,
                        detail = $"缺少选项：{string.Join("、", missingOptions)}"
                    }));
                    continue;
                }
            }

            results.Add(new ColumnCheckEvaluation(true, new
            {
                name = spec.ColumnName,
                column = spec.ColumnName,
                group,
                status = "ready",
                present = true,
                expectedType = string.Join(" / ", spec.AcceptedRawTypes),
                actualType,
                missingOptions = Array.Empty<string>(),
                detail = "就绪"
            }));
        }

        return results;
    }

    private sealed record ResolvedProjectRoleRef(string fieldId, string fieldName);

    private static JsonObject? FindProjectLinkField(JsonArray cuttingFields)
    {
        foreach (var node in cuttingFields)
        {
            if (node is not JsonObject obj) continue;
            var name = obj["name"]?.GetValue<string>();
            var type = obj["type"]?.GetValue<string>();
            if (string.Equals(name, "项目", StringComparison.Ordinal) &&
                string.Equals(type, "link", StringComparison.Ordinal))
            {
                return obj;
            }
        }
        return null;
    }

    private static async Task<(object[]? Projects, string? UpdatedAt, string? Error)> LoadAllProjectsFromTeableAsync(
        DataConnectionProfile profile,
        string projectTableId,
        IReadOnlyDictionary<string, ResolvedProjectRoleRef> resolvedRoles,
        Func<DataConnectionProfile, string, IReadOnlyList<string>, int, int, CancellationToken, Task<JsonObject>>? readRecordsOverride,
        CancellationToken cancellationToken)
    {
        if (!resolvedRoles.TryGetValue(ProductionMessageMapping.ProjectMasterRoles.ProjectName, out var nameRole) ||
            string.IsNullOrWhiteSpace(nameRole.fieldId))
        {
            return (null, null, "项目表缺少「项目」主字段，无法加载项目列表。");
        }

        var workOrderFieldId = resolvedRoles.TryGetValue(ProductionMessageMapping.ProjectMasterRoles.WorkOrder, out var wo) ? wo.fieldId : null;
        var customerFieldId = resolvedRoles.TryGetValue(ProductionMessageMapping.ProjectMasterRoles.Customer, out var cust) ? cust.fieldId : null;
        var productFieldId = resolvedRoles.TryGetValue(ProductionMessageMapping.ProjectMasterRoles.Product, out var prod) ? prod.fieldId : null;
        var statusFieldId = resolvedRoles.TryGetValue(ProductionMessageMapping.ProjectMasterRoles.Status, out var st) ? st.fieldId : null;

        var fieldIds = new[] { nameRole.fieldId, workOrderFieldId, customerFieldId, productFieldId, statusFieldId }
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Select(id => id!)
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        const int pageSize = 200;
        const int maxRecords = 50000;
        var results = new List<object>();
        var seenIds = new HashSet<string>(StringComparer.Ordinal);

        try
        {
            using var client = readRecordsOverride is null
                ? new TeableClient(profile.Endpoint, profile.Secret)
                : null;

            var skip = 0;
            while (skip < maxRecords)
            {
                var page = readRecordsOverride is not null
                    ? await readRecordsOverride(profile, projectTableId, fieldIds, pageSize, skip, cancellationToken)
                    : await client!.ReadFilteredRecordsAsync(
                        projectTableId,
                        fieldIds,
                        take: pageSize,
                        skip: skip,
                        cancellationToken: cancellationToken);

                var records = page["records"] as JsonArray;
                if (records is null || records.Count == 0)
                    break;

                foreach (var node in records)
                {
                    if (node is not JsonObject rowObj) continue;
                    var recordId = rowObj["id"]?.GetValue<string>()?.Trim();
                    if (string.IsNullOrWhiteSpace(recordId) || !recordId.StartsWith("rec", StringComparison.Ordinal))
                        continue;

                    if (rowObj["fields"] is not JsonObject fieldsObj)
                        continue;

                    var name = ExtractTeableScalarText(fieldsObj[nameRole.fieldId]);
                    if (string.IsNullOrWhiteSpace(name))
                        continue;

                    if (!seenIds.Add(recordId))
                        continue;

                    var workOrder = !string.IsNullOrWhiteSpace(workOrderFieldId)
                        ? ExtractTeableScalarText(fieldsObj[workOrderFieldId])
                        : string.Empty;
                    var customer = !string.IsNullOrWhiteSpace(customerFieldId)
                        ? ExtractTeableScalarText(fieldsObj[customerFieldId])
                        : string.Empty;
                    var product = !string.IsNullOrWhiteSpace(productFieldId)
                        ? ExtractTeableScalarText(fieldsObj[productFieldId])
                        : string.Empty;
                    var status = !string.IsNullOrWhiteSpace(statusFieldId)
                        ? ExtractTeableScalarText(fieldsObj[statusFieldId])
                        : string.Empty;

                    results.Add(new
                    {
                        id = recordId,
                        name,
                        workOrder = string.IsNullOrWhiteSpace(workOrder) ? null : workOrder,
                        customer = string.IsNullOrWhiteSpace(customer) ? null : customer,
                        product = string.IsNullOrWhiteSpace(product) ? null : product,
                        status = string.IsNullOrWhiteSpace(status) ? null : status
                    });
                }

                if (records.Count < pageSize)
                    break;

                skip += records.Count;
            }

            return (results.ToArray(), DateTime.UtcNow.ToString("O"), null);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            return (null, null, $"读取项目表失败：{DataErrorSanitizer.Sanitize(ex.Message, profile.Secret)}");
        }
    }

    private static string ExtractTeableScalarText(JsonNode? node)
    {
        if (node is null) return string.Empty;
        if (node is JsonValue val)
        {
            if (val.TryGetValue<string>(out var s)) return s.Trim();
            if (val.TryGetValue<double>(out var d)) return d.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if (val.TryGetValue<bool>(out var b)) return b ? "true" : "false";
            return val.ToString().Trim();
        }
        if (node is JsonArray arr)
        {
            foreach (var item in arr)
            {
                var text = ExtractTeableScalarText(item);
                if (!string.IsNullOrWhiteSpace(text)) return text;
            }
            return string.Empty;
        }
        if (node is JsonObject obj)
        {
            foreach (var key in new[] { "title", "name", "label", "value" })
            {
                if (obj.TryGetPropertyValue(key, out var prop))
                {
                    var text = ExtractTeableScalarText(prop);
                    if (!string.IsNullOrWhiteSpace(text)) return text;
                }
            }
        }
        return string.Empty;
    }

    private static List<ColumnCheckEvaluation> EvaluateProjectMasterRoles(
        JsonArray fields,
        IReadOnlyDictionary<string, string>? explicitOverrides,
        out Dictionary<string, string> resolvedFields,
        out Dictionary<string, ResolvedProjectRoleRef> resolvedRoleRefs)
    {
        var options = new List<DatabasePropertyOption>(fields.Count);
        foreach (var node in fields)
        {
            if (node is not JsonObject obj) continue;
            var id = obj["id"]?.GetValue<string>();
            var name = obj["name"]?.GetValue<string>();
            var type = obj["type"]?.GetValue<string>() ?? string.Empty;
            if (!string.IsNullOrWhiteSpace(id) && !string.IsNullOrWhiteSpace(name))
                options.Add(new DatabasePropertyOption(name, type, string.Empty, id));
        }

        var matched = ProductionMessageMapping.ResolveProjectMasterFields(options, explicitOverrides);
        resolvedFields = new Dictionary<string, string>(StringComparer.Ordinal);
        resolvedRoleRefs = new Dictionary<string, ResolvedProjectRoleRef>(StringComparer.Ordinal);
        var results = new List<ColumnCheckEvaluation>(ProductionMessageMapping.ProjectMasterRoles.All.Count);

        var roleLabels = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            [ProductionMessageMapping.ProjectMasterRoles.ProjectName] = "项目名称（项目）",
            [ProductionMessageMapping.ProjectMasterRoles.WorkOrder] = "工作令",
            [ProductionMessageMapping.ProjectMasterRoles.Customer] = "用户名称（用户）",
            [ProductionMessageMapping.ProjectMasterRoles.Product] = "产品名称（产品）",
            [ProductionMessageMapping.ProjectMasterRoles.Status] = "项目状态（状态）"
        };

        foreach (var role in ProductionMessageMapping.ProjectMasterRoles.All)
        {
            var label = roleLabels[role];
            var isRequired = ProductionMessageMapping.ProjectMasterRoles.Required.Contains(role);
            if (matched.TryGetValue(role, out var field))
            {
                resolvedFields[role] = field.Name;
                resolvedRoleRefs[role] = new ResolvedProjectRoleRef(field.Id, field.Name);
                results.Add(new ColumnCheckEvaluation(true, new
                {
                    role,
                    name = label,
                    column = field.Name,
                    fieldId = field.Id,
                    fieldName = field.Name,
                    group = "project",
                    status = "ready",
                    present = true,
                    expectedType = field.Type,
                    actualType = field.Type,
                    missingOptions = Array.Empty<string>(),
                    detail = $"已映射「{field.Name}」"
                }));
            }
            else if (!isRequired)
            {
                results.Add(new ColumnCheckEvaluation(true, new
                {
                    role,
                    name = label,
                    column = label,
                    fieldId = (string?)null,
                    fieldName = (string?)null,
                    group = "project",
                    status = "ready",
                    present = false,
                    expectedType = "singleSelect",
                    actualType = (string?)null,
                    missingOptions = Array.Empty<string>(),
                    detail = "可选加权列（未配置）"
                }));
            }
            else
            {
                results.Add(new ColumnCheckEvaluation(false, new
                {
                    role,
                    name = label,
                    column = label,
                    fieldId = (string?)null,
                    fieldName = (string?)null,
                    group = "project",
                    status = "missing",
                    present = false,
                    expectedType = "text",
                    actualType = (string?)null,
                    missingOptions = Array.Empty<string>(),
                    detail = $"项目主表缺少「{label}」对应列"
                }));
            }
        }

        return results;
    }
}
