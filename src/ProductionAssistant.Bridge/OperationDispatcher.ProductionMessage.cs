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

    internal async Task<object> GetProductionBindingsAsync(
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null)
    {
        var settings = BusinessDatabaseSettingsStore.Load();
        var (configured, profile) = ResolveTeableProfile();
        var tables = new List<LiveTableEntry>();
        var catalogStatus = configured ? "live" : "unconfigured";
        var catalogError = string.Empty;

        if (configured && profile is not null)
        {
            try
            {
                var catalog = await (providers ?? AppServices.DataProviders)
                    .Get(profile.ProviderType)
                    .GetCatalogAsync(profile, cancellationToken);
                tables.AddRange(FlattenCatalogTables(catalog));
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                catalogStatus = "stale";
                catalogError = TeableDataProvider.SanitizeError(ex.Message, profile.Secret);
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
        var (configured, profile) = ResolveTeableProfile();
        if (!configured || profile is null)
            throw new InvalidOperationException("请先在设置中配置 Teable 连接。");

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
            var catalog = await (providers ?? AppServices.DataProviders)
                .Get(profile.ProviderType)
                .GetCatalogAsync(profile, cancellationToken);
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
                    ?? throw new InvalidOperationException("选择的下料目标表不在可用目录中，请先刷新 Teable 数据源。");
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
                ?? throw new InvalidOperationException("选择的塔筒产线表不在可用目录中，请先刷新 Teable 数据源。");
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
                    ?? throw new InvalidOperationException("选择的项目主表不在可用目录中，请先刷新 Teable 数据源。");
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
                .Select(t => new NotionDataSourceOption(t.TableId, t.Name, t.Path, DatabaseId: t.BaseId))
                .ToList();
            settings.DataSourcesCachedAtUtc = DateTime.UtcNow;
        }

        settings.TeableConfigured = true;
        BusinessDatabaseSettingsStore.Save(settings);
        return new { saved = true };
    }

    internal async Task<object> CheckProductionSchemaAsync(
        CancellationToken cancellationToken,
        DataProviderRegistry? providers = null,
        Func<DataConnectionProfile, string, CancellationToken, Task<JsonArray>>? readFieldsOverride = null,
        string? syncConfigPath = null)
    {
        var resolvedSyncPath = string.IsNullOrWhiteSpace(syncConfigPath)
            ? IntranetSyncConfigStore.ConfigPath
            : syncConfigPath;
        var intranetConfigExists = File.Exists(resolvedSyncPath);
        string? intranetConfigSummary = null;
        string? intranetConfigError = null;
        if (intranetConfigExists)
        {
            try
            {
                var cfg = IntranetSyncConfigStore.Load(resolvedSyncPath);
                intranetConfigSummary = cfg.Businesses.TryGetValue("cutting", out var cuttingCfg) &&
                    !string.IsNullOrWhiteSpace(cuttingCfg.DisplayName)
                    ? cuttingCfg.DisplayName
                    : "滨海公司-下料";
            }
            catch (Exception ex)
            {
                intranetConfigError = ex.Message;
            }
        }

        object BuildSchemaResponse(
            string state,
            string message,
            IReadOnlyList<object> cuttingColumns,
            IReadOnlyList<object> projectColumns,
            object? resolvedProjectFields = null) => new
        {
            state,
            bindingState = state,
            message,
            cuttingColumns,
            projectColumns,
            resolvedProjectFields,
            intranetConfigExists,
            intranetConfigSummary,
            intranetConfigError
        };

        var (configured, profile) = ResolveTeableProfile();
        if (!configured || profile is null)
        {
            return BuildSchemaResponse(
                "cache_stale",
                "尚未配置 Teable 连接，请先前往设置完成连接配置。",
                Array.Empty<object>(),
                Array.Empty<object>());
        }

        DataCatalog catalog;
        try
        {
            catalog = await (providers ?? AppServices.DataProviders)
                .Get(profile.ProviderType)
                .GetCatalogAsync(profile, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            return BuildSchemaResponse(
                "cache_stale",
                $"无法拉取 Teable 目录：{TeableDataProvider.SanitizeError(ex.Message, profile.Secret)}。请点击「刷新数据源」重试。",
                Array.Empty<object>(),
                Array.Empty<object>());
        }

        var settings = BusinessDatabaseSettingsStore.Load();
        var cuttingTargetId = FindTarget(settings, ProductionMessageKinds.CuttingModuleKey)?.Id ?? string.Empty;
        var projectMasterId = settings.ProjectMasterTableId?.Trim() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(cuttingTargetId) || string.IsNullOrWhiteSpace(projectMasterId))
        {
            return BuildSchemaResponse(
                "unbound",
                "请先选择并绑定下料目标数据表与项目主表。",
                Array.Empty<object>(),
                Array.Empty<object>());
        }

        var tables = FlattenCatalogTables(catalog);
        var cuttingEntry = tables.FirstOrDefault(t => string.Equals(t.TableId, cuttingTargetId, StringComparison.Ordinal));
        var projectEntry = tables.FirstOrDefault(t => string.Equals(t.TableId, projectMasterId, StringComparison.Ordinal));
        if (cuttingEntry is null || projectEntry is null)
        {
            return BuildSchemaResponse(
                "visibility_or_base_limited",
                "已绑定的下料表或项目主表在当前 Teable 目录中不可访问，请检查表权限或刷新数据源。",
                Array.Empty<object>(),
                Array.Empty<object>());
        }

        if (!string.Equals(cuttingEntry.BaseId, projectEntry.BaseId, StringComparison.Ordinal))
        {
            return BuildSchemaResponse(
                "visibility_or_base_limited",
                $"下料表（{cuttingEntry.BaseName}）与项目主表（{projectEntry.BaseName}）不在同一数据空间，无法建立项目关联列。",
                Array.Empty<object>(),
                Array.Empty<object>());
        }

        JsonArray cuttingFields;
        JsonArray projectFields;
        try
        {
            if (readFieldsOverride is not null)
            {
                cuttingFields = await readFieldsOverride(profile, cuttingEntry.TableId, cancellationToken);
                projectFields = await readFieldsOverride(profile, projectEntry.TableId, cancellationToken);
            }
            else
            {
                using var client = new TeableClient(profile.Endpoint, profile.Secret);
                cuttingFields = await client.ReadFieldsAsync(cuttingEntry.TableId, cancellationToken);
                projectFields = await client.ReadFieldsAsync(projectEntry.TableId, cancellationToken);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            return BuildSchemaResponse(
                "cache_stale",
                $"读取表字段失败：{TeableDataProvider.SanitizeError(ex.Message, profile.Secret)}",
                Array.Empty<object>(),
                Array.Empty<object>());
        }

        var cuttingResults = EvaluateCuttingColumns(cuttingFields, projectEntry.TableId);
        var projectResults = EvaluateProjectMasterRoles(projectFields, settings.ProjectFieldMappings, out var resolvedProjectFields);

        var allReady = cuttingResults.All(item => item.Ready) && projectResults.All(item => item.Ready);
        var finalState = allReady ? "ready" : "missing_columns";
        var finalMessage = allReady
            ? "下料表 10 列与项目主表 3 角色列全部就绪。"
            : "部分列缺失、类型不符或单选选项不全，请核对下方明细。";

        return BuildSchemaResponse(
            finalState,
            finalMessage,
            cuttingResults.Select(r => (object)r.Payload).ToArray(),
            projectResults.Select(r => (object)r.Payload).ToArray(),
            resolvedProjectFields);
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

    private static (bool Configured, DataConnectionProfile? Profile) ResolveTeableProfile()
    {
        var connections = AppServices.CreateDataConnectionStore();
        if (connections.TryGetRuntimeProfile(DataConnectionStore.DefaultTeableConnectionId, out var profile) &&
            profile is not null &&
            !string.IsNullOrWhiteSpace(profile.Endpoint) &&
            !string.IsNullOrWhiteSpace(profile.Secret))
        {
            return (true, profile);
        }

        var teable = TeableSettingsStore.Load();
        if (!string.IsNullOrWhiteSpace(teable.ServerUrl) && !string.IsNullOrWhiteSpace(teable.Token))
        {
            return (true, new DataConnectionProfile(
                DataConnectionStore.DefaultTeableConnectionId,
                "Teable",
                "teable",
                teable.ServerUrl.Trim(),
                teable.Token.Trim()));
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
        IReadOnlyList<NotionDataSourceOption> cachedSources)
    {
        if (string.IsNullOrWhiteSpace(targetId)) return string.Empty;
        if (liveTables.Count > 0)
            return liveTables.Any(t => string.Equals(t.TableId, targetId, StringComparison.Ordinal)) ? targetId : string.Empty;
        return cachedSources.Any(s => string.Equals(s.Id, targetId, StringComparison.Ordinal)) ? targetId : string.Empty;
    }

    private static object ToProductionBindingTarget(
        NotionTargetSettings? target,
        IReadOnlyList<LiveTableEntry> liveTables,
        IReadOnlyList<NotionDataSourceOption> cachedSources)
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

    private static async Task<NotionTargetSettings> BuildProductionTargetAsync(
        string token,
        LiveTableEntry entry,
        string moduleKey,
        string moduleName,
        ProductionMessageKind kind,
        CancellationToken cancellationToken)
    {
        if (entry.Schema is not null && entry.Schema.Fields.Count > 0)
        {
            var properties = entry.Schema.Fields.Select(f => new NotionPropertyOption(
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

            return new NotionTargetSettings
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
            new NotionDataSourceOption(entry.TableId, entry.Name, entry.Path, DatabaseId: entry.BaseId),
            moduleKey,
            moduleName,
            kind,
            cancellationToken);
    }

    private static void UpsertTarget(NotionSettings settings, NotionTargetSettings target)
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

    private static List<ColumnCheckEvaluation> EvaluateProjectMasterRoles(
        JsonArray fields,
        IReadOnlyDictionary<string, string>? explicitOverrides,
        out Dictionary<string, string> resolvedFields)
    {
        var options = new List<NotionPropertyOption>(fields.Count);
        foreach (var node in fields)
        {
            if (node is not JsonObject obj) continue;
            var id = obj["id"]?.GetValue<string>();
            var name = obj["name"]?.GetValue<string>();
            var type = obj["type"]?.GetValue<string>() ?? string.Empty;
            if (!string.IsNullOrWhiteSpace(id) && !string.IsNullOrWhiteSpace(name))
                options.Add(new NotionPropertyOption(name, type, string.Empty, id));
        }

        var matched = ProductionMessageMapping.ResolveProjectMasterFields(options, explicitOverrides);
        resolvedFields = new Dictionary<string, string>(StringComparer.Ordinal);
        var results = new List<ColumnCheckEvaluation>(3);

        var roleLabels = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            [ProductionMessageMapping.ProjectMasterRoles.ProjectName] = "项目名称（项目）",
            [ProductionMessageMapping.ProjectMasterRoles.WorkOrder] = "工作令",
            [ProductionMessageMapping.ProjectMasterRoles.Customer] = "用户名称（用户）"
        };

        foreach (var role in ProductionMessageMapping.ProjectMasterRoles.All)
        {
            var label = roleLabels[role];
            if (matched.TryGetValue(role, out var field))
            {
                resolvedFields[role] = field.Name;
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
