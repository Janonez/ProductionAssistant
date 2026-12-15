using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed class GroupSubmissionPreflightService
{
    private const double EquivalenceTolerance = 1e-6;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private sealed record FetchedSourceOutcome(
        string Status,
        GroupSubmissionPlanSourceValue SourceValue,
        string? ErrorCode,
        string? ErrorMessage);

    private sealed record WorkerInspectionItem(
        string BusinessId,
        bool Ok,
        GroupSubmissionPlanTarget? Target,
        GroupSubmissionPlanExistingCell? Existing,
        GroupSubmissionPlanPermission? Permission,
        string? OriginalFingerprint,
        GroupSubmissionPlanReason? Error);

    private readonly DataProviderRegistry _providers;
    private readonly Func<string, DataConnectionProfile?> _profileResolver;
    private readonly Func<JsonObject, CancellationToken, Task<JsonElement>> _workerCall;
    private readonly GroupSubmissionPlanStore _planStore;
    private readonly Func<DateTimeOffset> _nowProvider;
    private readonly TimeZoneInfo _localTimeZone;
    private readonly Func<string?, string?>? _sourceModuleKeyResolver;

    public GroupSubmissionPreflightService(
        DataProviderRegistry providers,
        Func<string, DataConnectionProfile?> profileResolver,
        Func<JsonObject, CancellationToken, Task<JsonElement>> workerCall,
        GroupSubmissionPlanStore planStore,
        Func<DateTimeOffset>? nowProvider = null,
        TimeZoneInfo? localTimeZone = null,
        Func<string?, string?>? sourceModuleKeyResolver = null)
    {
        _providers = providers ?? throw new ArgumentNullException(nameof(providers));
        _profileResolver = profileResolver ?? throw new ArgumentNullException(nameof(profileResolver));
        _workerCall = workerCall ?? throw new ArgumentNullException(nameof(workerCall));
        _planStore = planStore ?? throw new ArgumentNullException(nameof(planStore));
        _nowProvider = nowProvider ?? (() => DateTimeOffset.Now);
        _localTimeZone = localTimeZone ?? TimeZoneInfo.Local;
        _sourceModuleKeyResolver = sourceModuleKeyResolver;
    }

    public async Task<GroupSubmissionPrepareRunResult> PrepareRunAsync(
        GroupSubmissionPrepareRunRequest request,
        GroupSubmissionConfigurationView configuration,
        GroupSubmissionDocument? document,
        string? documentUrl,
        DataCatalog? liveCatalog,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(configuration);

        var trigger = NormalizeTrigger(request.Trigger);
        var targetDate = ResolveTargetDate(request.TargetDate, configuration.Rules.BusinessDateMode);
        var targetDateText = targetDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var planDoc = new GroupSubmissionPlanDocument(
            DocumentId: document?.Id,
            DocumentRevision: document?.Revision,
            DocumentUrl: string.IsNullOrWhiteSpace(documentUrl) ? null : documentUrl,
            DocumentName: null);

        var globalBlock = DetectGlobalBlockingError(configuration, document, documentUrl);
        if (globalBlock is not null)
        {
            return BlockedResult(
                configuration,
                targetDateText,
                trigger,
                planDoc,
                globalBlock);
        }

        var selectedBusinesses = SelectBusinesses(configuration.Businesses, request.BusinessIds);
        if (selectedBusinesses.Length == 0)
        {
            return BlockedResult(
                configuration,
                targetDateText,
                trigger,
                planDoc,
                new("NoBusinesses", "未选择任何可预检的填报业务。"));
        }

        var sourceOutcomes = new FetchedSourceOutcome[selectedBusinesses.Length];
        for (var i = 0; i < selectedBusinesses.Length; i++)
        {
            sourceOutcomes[i] = await FetchSourceValueAsync(
                selectedBusinesses[i],
                targetDate,
                liveCatalog,
                cancellationToken);
        }

        var targetsPayload = new JsonArray();
        var workerTargetBusinessIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var business in selectedBusinesses)
        {
            if (string.Equals(business.Position.Status, "configured", StringComparison.Ordinal) &&
                business.Position.Mode is "identity" or "fixed")
            {
                workerTargetBusinessIds.Add(business.Id);
                targetsPayload.Add(new JsonObject
                {
                    ["businessId"] = business.Id,
                    ["businessName"] = business.Name,
                    ["position"] = JsonSerializer.SerializeToNode(business.Position, JsonOptions)!
                });
            }
        }

        string? documentName = null;
        var workerItemsById = new Dictionary<string, WorkerInspectionItem>(StringComparer.Ordinal);
        if (targetsPayload.Count > 0)
        {
            var workerRequest = new JsonObject
            {
                ["operation"] = "inspectRunTargets",
                ["jobId"] = document!.Id,
                ["configRevision"] = document.Revision,
                ["config"] = new JsonObject { ["documentUrl"] = documentUrl! },
                ["documentUrl"] = documentUrl!,
                ["targetDate"] = targetDateText,
                ["targets"] = targetsPayload
            };

            JsonElement workerResponse;
            try
            {
                workerResponse = await _workerCall(workerRequest, cancellationToken);
            }
            catch (TencentProfileBusyException ex)
            {
                return BlockedResult(configuration, targetDateText, trigger, planDoc, new("ProfileBusy", ex.Message));
            }
            catch (TencentOperationBusyException ex)
            {
                return BlockedResult(configuration, targetDateText, trigger, planDoc, new("OperationBusy", ex.Message));
            }
            catch (TencentSheetPreflightException ex)
            {
                return BlockedResult(configuration, targetDateText, trigger, planDoc, new("WorkerPreflightFailed", ex.Message));
            }

            if (workerResponse.TryGetProperty("documentName", out var docNameEl) &&
                docNameEl.ValueKind == JsonValueKind.String)
            {
                documentName = docNameEl.GetString();
            }

            if (workerResponse.TryGetProperty("blockingError", out var blockingEl) &&
                blockingEl.ValueKind == JsonValueKind.Object)
            {
                var blockCode = ReadOptionalString(blockingEl, "code") ?? "WorkerBlocked";
                var blockMessage = ReadOptionalString(blockingEl, "message") ?? "表格只读预检未通过。";
                return BlockedResult(
                    configuration,
                    targetDateText,
                    trigger,
                    planDoc with { DocumentName = documentName },
                    new(blockCode, blockMessage));
            }

            if (workerResponse.TryGetProperty("items", out var itemsEl) &&
                itemsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var itemEl in itemsEl.EnumerateArray())
                {
                    var parsed = ParseWorkerItem(itemEl);
                    if (!string.IsNullOrEmpty(parsed.BusinessId))
                        workerItemsById[parsed.BusinessId] = parsed;
                }
            }
        }

        var planItems = new GroupSubmissionPlanItem[selectedBusinesses.Length];
        for (var i = 0; i < selectedBusinesses.Length; i++)
        {
            var business = selectedBusinesses[i];
            var sourceOutcome = sourceOutcomes[i];
            workerItemsById.TryGetValue(business.Id, out var workerItem);
            var sourceModuleKey = !string.IsNullOrWhiteSpace(business.DataSource.SourceModuleKey)
                ? business.DataSource.SourceModuleKey
                : _sourceModuleKeyResolver?.Invoke(business.DataSource.SourceId);
            planItems[i] = BuildPlanItem(business, sourceOutcome, workerItem, workerTargetBusinessIds.Contains(business.Id), configuration.Rules)
                with { SourceModuleKey = sourceModuleKey };
        }

        var summary = Summarize(planItems);
        var topStatus = summary.ConflictAsk > 0 || summary.MissingData > 0 || summary.Blocked > 0
            ? "needs_attention"
            : "ready";

        var draftResult = new GroupSubmissionPrepareRunResult(
            Status: topStatus,
            PlanToken: null,
            ExpiresAt: null,
            ConfigurationRevision: configuration.Revision,
            TargetDate: targetDateText,
            BusinessDateMode: configuration.Rules.BusinessDateMode,
            ConflictPolicy: configuration.Rules.ConflictPolicy,
            Trigger: trigger,
            Document: planDoc with { DocumentName = documentName },
            BlockingError: null,
            Summary: summary,
            Items: planItems);

        if (summary.ReadyToWrite > 0 || summary.ConflictAsk > 0)
        {
            var (token, expiresAtUtc) = _planStore.Issue(draftResult, document!.Id, document.Revision);
            return draftResult with
            {
                PlanToken = token,
                ExpiresAt = expiresAtUtc.ToString("O", CultureInfo.InvariantCulture)
            };
        }

        return draftResult;
    }

    private static string NormalizeTrigger(string? trigger)
    {
        if (string.IsNullOrWhiteSpace(trigger))
            return "manual";

        var normalized = trigger.Trim().ToLowerInvariant();
        return normalized is "manual" or "scheduled"
            ? normalized
            : throw new ArgumentException("触发方式仅支持 manual 或 scheduled。", nameof(trigger));
    }

    private DateOnly ResolveTargetDate(string? explicitDate, string businessDateMode)
    {
        if (!string.IsNullOrWhiteSpace(explicitDate))
        {
            if (!DateOnly.TryParseExact(explicitDate.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed))
                throw new ArgumentException("请选择有效的目标日期（yyyy-MM-dd）。", nameof(explicitDate));
            return parsed;
        }

        var localNow = TimeZoneInfo.ConvertTime(_nowProvider(), _localTimeZone);
        var localToday = DateOnly.FromDateTime(localNow.DateTime);
        return string.Equals(businessDateMode, "today", StringComparison.Ordinal)
            ? localToday
            : localToday.AddDays(-1);
    }

    private static GroupSubmissionBlockingError? DetectGlobalBlockingError(
        GroupSubmissionConfigurationView configuration,
        GroupSubmissionDocument? document,
        string? documentUrl)
    {
        if (document is null || string.IsNullOrWhiteSpace(documentUrl))
            return new("DocumentUnconfigured", "尚未绑定目标文档，请先在网页配置中连接腾讯文档。");

        if (configuration.CatalogStatus is "unconfigured" or "error")
        {
            var message = !string.IsNullOrWhiteSpace(configuration.CatalogError)
                ? configuration.CatalogError.Trim()
                : configuration.CatalogStatus == "unconfigured"
                    ? "尚未配置数据库连接，请先在全局设置中配置并刷新数据源。"
                    : "数据源目录不可用，请检查数据库连接后刷新。";
            return new("CatalogUnavailable", message);
        }

        if (configuration.Businesses.Length == 0)
            return new("NoBusinesses", "尚未添加填报业务，请先添加业务并录制填报位置。");

        return null;
    }

    private static GroupSubmissionBusiness[] SelectBusinesses(
        GroupSubmissionBusiness[] allBusinesses,
        string[]? requestedIds)
    {
        if (requestedIds is null || requestedIds.Length == 0)
            return allBusinesses;

        var byId = allBusinesses.ToDictionary(b => b.Id, StringComparer.Ordinal);
        var selected = new List<GroupSubmissionBusiness>(requestedIds.Length);
        var seen = new HashSet<string>(StringComparer.Ordinal);

        foreach (var rawId in requestedIds)
        {
            var id = rawId?.Trim() ?? string.Empty;
            if (string.IsNullOrEmpty(id))
                throw new ArgumentException("筛选的业务标识不能为空。", nameof(requestedIds));
            if (!byId.TryGetValue(id, out var business))
                throw new ArgumentException($"找不到要预检的业务（{id}）。", nameof(requestedIds));
            if (seen.Add(id))
                selected.Add(business);
        }

        return selected.ToArray();
    }

    private async Task<FetchedSourceOutcome> FetchSourceValueAsync(
        GroupSubmissionBusiness business,
        DateOnly targetDate,
        DataCatalog? liveCatalog,
        CancellationToken cancellationToken)
    {
        var source = business.DataSource;
        if (string.Equals(business.DataSourceStatus, "needs_rebind", StringComparison.Ordinal))
        {
            var msg = string.IsNullOrWhiteSpace(business.DataSourceMessage)
                ? "数据来源已失效，请重新绑定。"
                : business.DataSourceMessage.Trim();
            return new(
                "needs_rebind",
                new("needs_rebind", null, null, 0, Message: msg),
                "DataSourceNeedsRebind",
                msg);
        }

        var connectionId = string.IsNullOrWhiteSpace(source.ConnectionId)
            ? DataConnectionStore.DefaultTeableConnectionId
            : source.ConnectionId.Trim();
        var profile = _profileResolver(connectionId);
        if (profile is null)
        {
            const string msg = "找不到对应的数据库连接配置，请检查全局数据连接设置。";
            return new("error", new("error", null, null, 0, Message: msg), "DataFetchFailed", msg);
        }

        var providerType = string.IsNullOrWhiteSpace(source.ProviderType) ? profile.ProviderType : source.ProviderType.Trim();
        if (!_providers.TryGet(providerType, out var provider) || provider is null)
        {
            var msg = $"不支持的数据源类型：{providerType}。";
            return new("error", new("error", null, null, 0, Message: msg), "DataFetchFailed", msg);
        }

        var dateFieldId = source.DateFieldId;
        if (string.IsNullOrWhiteSpace(dateFieldId) && liveCatalog is not null)
        {
            var table = liveCatalog.Namespaces
                .SelectMany(ns => ns.Tables)
                .FirstOrDefault(t => string.Equals(t.TableId, source.SourceId, StringComparison.Ordinal));
            dateFieldId = table is null ? null : PickPreferredDateField(table)?.FieldId;
        }

        if (string.IsNullOrWhiteSpace(dateFieldId))
        {
            const string msg = "数据来源缺少日期列，请重新绑定数据来源。";
            return new("needs_rebind", new("needs_rebind", null, null, 0, Message: msg), "DataSourceNeedsRebind", msg);
        }

        var aggregation = BusinessDataAggregations.TryNormalize(source.Aggregation, out var normalizedAgg)
            ? normalizedAgg
            : BusinessDataAggregations.Sum;

        var projection = new[] { dateFieldId, source.FieldId }
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        var query = new QueryDefinition(
            ConnectionId: connectionId,
            ProviderType: provider.ProviderType,
            TableId: source.SourceId,
            ViewId: string.IsNullOrWhiteSpace(source.ViewId) ? null : source.ViewId.Trim(),
            ProjectionFieldIds: projection,
            DateFilter: new QueryDateFilter(dateFieldId, targetDate, targetDate, "Asia/Shanghai"),
            Aggregation: new QueryAggregation(source.FieldId, aggregation),
            IncludeSampleRecords: false,
            SampleLimit: 1,
            MaxFallbackRows: 5000);

        DataQueryResult result;
        try
        {
            result = await provider.QueryAsync(profile, query, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            var msg = TeableDataProvider.SanitizeError(ex.Message, profile.Secret);
            return new("error", new("error", null, null, 0, Message: msg), "DataFetchFailed", msg);
        }

        if (!result.Succeeded)
        {
            var sanitized = TeableDataProvider.SanitizeError(result.Message, profile.Secret);
            if (string.Equals(result.Status, "needs_rebind", StringComparison.Ordinal))
            {
                return new(
                    "needs_rebind",
                    new("needs_rebind", null, null, result.RowCount, result.Unit, sanitized),
                    "DataSourceNeedsRebind",
                    sanitized);
            }
            return new(
                "error",
                new("error", null, null, result.RowCount, result.Unit, sanitized),
                "DataFetchFailed",
                sanitized);
        }

        // Distinguish explicit 0 (RowCount > 0 && Value == 0) from empty/unrecorded data (RowCount <= 0 or Value is null).
        if (string.Equals(result.Status, "empty", StringComparison.Ordinal) ||
            result.RowCount <= 0 ||
            result.Value is not { } number ||
            !double.IsFinite(number))
        {
            var emptyMessage = string.IsNullOrWhiteSpace(result.Message) ? "当日暂无记录或数值为空。" : result.Message;
            return new(
                "missing",
                new("missing", null, null, result.RowCount, result.Unit, emptyMessage),
                "MissingData",
                emptyMessage);
        }

        var rawText = FormatRawNumericText(number);
        return new(
            "ok",
            new("ok", number, rawText, result.RowCount, result.Unit, null),
            null,
            null);
    }

    private static DataFieldSchema? PickPreferredDateField(DataTableSchema table) =>
        table.Fields.FirstOrDefault(f => f.IsDate && string.Equals(f.RawType, "date", StringComparison.OrdinalIgnoreCase))
        ?? table.Fields.FirstOrDefault(f => f.IsDate);

    private static GroupSubmissionPlanItem BuildPlanItem(
        GroupSubmissionBusiness business,
        FetchedSourceOutcome sourceOutcome,
        WorkerInspectionItem? workerItem,
        bool expectedWorkerResult,
        GroupSubmissionRules rules)
    {
        // 1. Source binding / fetch errors always block immediately.
        if (sourceOutcome.Status == "needs_rebind")
        {
            return new(
                business.Id,
                business.Name,
                "blocked",
                sourceOutcome.SourceValue,
                workerItem?.Target,
                workerItem?.Existing,
                workerItem?.Permission,
                workerItem?.OriginalFingerprint,
                "blocked",
                new(sourceOutcome.ErrorCode ?? "DataSourceNeedsRebind", sourceOutcome.ErrorMessage ?? "数据来源需要重新绑定。"));
        }

        if (sourceOutcome.Status == "error")
        {
            return new(
                business.Id,
                business.Name,
                "blocked",
                sourceOutcome.SourceValue,
                workerItem?.Target,
                workerItem?.Existing,
                workerItem?.Permission,
                workerItem?.OriginalFingerprint,
                "blocked",
                new(sourceOutcome.ErrorCode ?? "DataFetchFailed", sourceOutcome.ErrorMessage ?? "数据源取数失败。"));
        }

        // 2. Position configuration check.
        if (string.Equals(business.Position.Status, "unconfigured", StringComparison.Ordinal))
        {
            return new(
                business.Id,
                business.Name,
                "blocked",
                sourceOutcome.SourceValue,
                null,
                null,
                null,
                null,
                "blocked",
                new("PositionUnconfigured", "尚未录制填写位置。"));
        }

        if (!string.Equals(business.Position.Status, "configured", StringComparison.Ordinal) || !expectedWorkerResult)
        {
            var code = string.Equals(business.Position.Status, "invalid", StringComparison.Ordinal)
                ? "PositionInvalid"
                : "PositionInvalid";
            var msg = string.Equals(business.Position.Status, "invalid", StringComparison.Ordinal)
                ? "填写位置已失效，请重新录制。"
                : "填写位置配置无效，请重新录制。";
            return new(
                business.Id,
                business.Name,
                "blocked",
                sourceOutcome.SourceValue,
                null,
                null,
                null,
                null,
                "blocked",
                new(code, msg));
        }

        // 3. Worker locate / round-trip / snapshot check.
        if (workerItem is null)
        {
            return new(
                business.Id,
                business.Name,
                "blocked",
                sourceOutcome.SourceValue,
                null,
                null,
                null,
                null,
                "blocked",
                new("PositionInvalid", "未能返回该业务的表格预检结果。"));
        }

        if (!workerItem.Ok || workerItem.Target is null || workerItem.Existing is null)
        {
            return new(
                business.Id,
                business.Name,
                "blocked",
                sourceOutcome.SourceValue,
                workerItem.Target,
                workerItem.Existing,
                workerItem.Permission,
                workerItem.OriginalFingerprint,
                "blocked",
                workerItem.Error ?? new("PositionInvalid", "表格定位或只读检查失败。"));
        }

        // 4. Formula cell protection (all formula cells are unconditionally blocked).
        if (workerItem.Existing.HasFormula)
        {
            return new(
                business.Id,
                business.Name,
                "blocked",
                sourceOutcome.SourceValue,
                workerItem.Target,
                workerItem.Existing,
                workerItem.Permission,
                workerItem.OriginalFingerprint,
                "blocked",
                new("TargetCellHasFormula", $"目标单元格 {workerItem.Target.Address} 包含公式，禁止覆盖写入。"));
        }

        // 5. Value-first equivalence check: even if the cell/sheet is locked (protected/readonly),
        //    an existing value that already matches the source is already_same and needs no write.
        var permission = workerItem.Permission;
        if (string.Equals(sourceOutcome.Status, "ok", StringComparison.Ordinal) &&
            !workerItem.Existing.IsEmpty &&
            sourceOutcome.SourceValue.RawNumber is { } matchedNumber &&
            AreValuesEquivalent(matchedNumber, workerItem.Existing))
        {
            return new(
                business.Id,
                business.Name,
                "already_same",
                sourceOutcome.SourceValue,
                workerItem.Target,
                workerItem.Existing,
                permission,
                workerItem.OriginalFingerprint,
                "skip_same",
                new("AlreadySame", $"目标单元格 {workerItem.Target.Address} 当前值与待填值一致，将跳过写入。"));
        }

        // 6. Live Fail-Closed permission check (only blocks when a write or unverified check is still needed).
        if (permission is null || !string.Equals(permission.Status, "writable", StringComparison.Ordinal))
        {
            var permCode = !string.IsNullOrWhiteSpace(permission?.Code)
                ? permission!.Code!
                : string.Equals(permission?.Status, "readonly", StringComparison.Ordinal)
                    ? "DocumentReadOnly"
                    : string.Equals(permission?.Status, "protected", StringComparison.Ordinal)
                        ? "CellProtected"
                        : "PermissionUnverified";
            var permMsg = !string.IsNullOrWhiteSpace(permission?.Message)
                ? permission!.Message!
                : "未能确认目标单元格的实时写入权限。";
            return new(
                business.Id,
                business.Name,
                "blocked",
                sourceOutcome.SourceValue,
                workerItem.Target,
                workerItem.Existing,
                permission,
                workerItem.OriginalFingerprint,
                "blocked",
                new(permCode, permMsg));
        }

        // 7. Missing source data (after verifying position, formula, and permission).
        if (sourceOutcome.Status == "missing")
        {
            var missingAction = string.Equals(rules.MissingData, "skip", StringComparison.Ordinal)
                ? "skip_missing"
                : "wait_missing";
            return new(
                business.Id,
                business.Name,
                "missing_data",
                sourceOutcome.SourceValue,
                workerItem.Target,
                workerItem.Existing,
                permission,
                workerItem.OriginalFingerprint,
                missingAction,
                new("MissingData", sourceOutcome.ErrorMessage ?? "当日暂无记录，数据尚未录完。"));
        }

        // 8. Empty target cell -> ready_to_write (explicit 0 + empty cell MUST enter here!).
        if (workerItem.Existing.IsEmpty)
        {
            return new(
                business.Id,
                business.Name,
                "ready_to_write",
                sourceOutcome.SourceValue,
                workerItem.Target,
                workerItem.Existing,
                permission,
                workerItem.OriginalFingerprint,
                "write",
                null);
        }

        // 9. Conflict: non-empty, no formula, different value.
        var conflictAction = string.Equals(rules.ConflictPolicy, "skip", StringComparison.Ordinal)
            ? "skip_conflict"
            : "ask_overwrite";
        var existingLabel = string.IsNullOrEmpty(workerItem.Existing.DisplayText)
            ? workerItem.Existing.RawValue
            : workerItem.Existing.DisplayText;
        return new(
            business.Id,
            business.Name,
            "conflict",
            sourceOutcome.SourceValue,
            workerItem.Target,
            workerItem.Existing,
            permission,
            workerItem.OriginalFingerprint,
            conflictAction,
            new("ValueConflict", $"目标单元格 {workerItem.Target.Address} 已有不同内容（当前「{existingLabel}」，待填「{sourceOutcome.SourceValue.Text}」）。"));
    }

    internal static string FormatRawNumericText(double value)
    {
        if (value == 0d)
            return "0";

        if (Math.Abs(value) <= 1e27d)
        {
            try
            {
                var dec = Convert.ToDecimal(value);
                if (dec == 0m)
                    return "0";
                var text = dec.ToString(CultureInfo.InvariantCulture);
                if (text.Contains('.', StringComparison.Ordinal))
                    text = text.TrimEnd('0').TrimEnd('.');
                return text;
            }
            catch (OverflowException)
            {
                // Fall back to double formatting outside decimal range.
            }
        }

        return value.ToString("G15", CultureInfo.InvariantCulture);
    }

    internal static bool AreValuesEquivalent(double sourceNumber, GroupSubmissionPlanExistingCell existing)
    {
        if (TryParseFiniteNumber(existing.RawValue, out var existingRaw))
            return Math.Abs(sourceNumber - existingRaw) < EquivalenceTolerance;

        if (TryParseFiniteNumber(existing.DisplayText, out var existingDisplay))
            return Math.Abs(sourceNumber - existingDisplay) < EquivalenceTolerance;

        return false;
    }

    private static bool TryParseFiniteNumber(string? text, out double value)
    {
        value = 0d;
        if (string.IsNullOrWhiteSpace(text))
            return false;

        var trimmed = text.Replace("\u200B", string.Empty, StringComparison.Ordinal)
            .Replace("\u200C", string.Empty, StringComparison.Ordinal)
            .Replace("\u200D", string.Empty, StringComparison.Ordinal)
            .Replace("\uFEFF", string.Empty, StringComparison.Ordinal)
            .Trim();
        if (trimmed.Length == 0)
            return false;

        // Accounting zero representation in spreadsheets (e.g., "-", "—", "–").
        if (trimmed is "-" or "—" or "–")
        {
            value = 0d;
            return true;
        }

        const NumberStyles styles = NumberStyles.Float | NumberStyles.AllowThousands;
        if (decimal.TryParse(trimmed, styles, CultureInfo.InvariantCulture, out var decValue))
        {
            value = (double)decValue;
            return double.IsFinite(value);
        }

        return double.TryParse(trimmed, styles, CultureInfo.InvariantCulture, out value) &&
               double.IsFinite(value);
    }

    private static GroupSubmissionPlanSummary Summarize(GroupSubmissionPlanItem[] items)
    {
        var readyToWrite = 0;
        var alreadySame = 0;
        var conflictAsk = 0;
        var conflictSkip = 0;
        var missingData = 0;
        var blocked = 0;

        foreach (var item in items)
        {
            switch (item.Status)
            {
                case "ready_to_write":
                    readyToWrite++;
                    break;
                case "already_same":
                    alreadySame++;
                    break;
                case "conflict":
                    if (string.Equals(item.Action, "ask_overwrite", StringComparison.Ordinal))
                        conflictAsk++;
                    else
                        conflictSkip++;
                    break;
                case "missing_data":
                    missingData++;
                    break;
                default:
                    blocked++;
                    break;
            }
        }

        return new(
            Total: items.Length,
            ReadyToWrite: readyToWrite,
            AlreadySame: alreadySame,
            ConflictAsk: conflictAsk,
            ConflictSkip: conflictSkip,
            MissingData: missingData,
            Blocked: blocked);
    }

    private static GroupSubmissionPrepareRunResult BlockedResult(
        GroupSubmissionConfigurationView configuration,
        string targetDateText,
        string trigger,
        GroupSubmissionPlanDocument document,
        GroupSubmissionBlockingError blockingError) =>
        new(
            Status: "blocked",
            PlanToken: null,
            ExpiresAt: null,
            ConfigurationRevision: configuration.Revision,
            TargetDate: targetDateText,
            BusinessDateMode: configuration.Rules.BusinessDateMode,
            ConflictPolicy: configuration.Rules.ConflictPolicy,
            Trigger: trigger,
            Document: document,
            BlockingError: blockingError,
            Summary: new(0, 0, 0, 0, 0, 0, 0),
            Items: []);

    private static WorkerInspectionItem ParseWorkerItem(JsonElement element)
    {
        var businessId = ReadOptionalString(element, "businessId") ?? string.Empty;
        var ok = element.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;

        GroupSubmissionPlanTarget? target = null;
        if (element.TryGetProperty("target", out var targetEl) && targetEl.ValueKind == JsonValueKind.Object)
        {
            target = new(
                SheetId: ReadOptionalString(targetEl, "sheetId"),
                SheetName: ReadOptionalString(targetEl, "sheetName"),
                Row: ReadOptionalInt(targetEl, "row"),
                Col: ReadOptionalInt(targetEl, "col"),
                Address: ReadOptionalString(targetEl, "address"));
        }

        GroupSubmissionPlanExistingCell? existing = null;
        if (element.TryGetProperty("existing", out var existingEl) && existingEl.ValueKind == JsonValueKind.Object)
        {
            existing = new(
                RawValue: ReadOptionalString(existingEl, "rawValue") ?? string.Empty,
                DisplayText: ReadOptionalString(existingEl, "displayText") ?? string.Empty,
                IsEmpty: existingEl.TryGetProperty("isEmpty", out var emptyEl) && emptyEl.ValueKind == JsonValueKind.True,
                HasFormula: existingEl.TryGetProperty("hasFormula", out var formulaEl) && formulaEl.ValueKind == JsonValueKind.True);
        }

        GroupSubmissionPlanPermission? permission = null;
        if (element.TryGetProperty("permission", out var permEl) && permEl.ValueKind == JsonValueKind.Object)
        {
            permission = new(
                Status: ReadOptionalString(permEl, "status") ?? "unknown",
                Code: ReadOptionalString(permEl, "code"),
                Reason: ReadOptionalString(permEl, "reason"),
                Message: ReadOptionalString(permEl, "message"));
        }

        var fingerprint = ReadOptionalString(element, "originalFingerprint");
        GroupSubmissionPlanReason? error = null;
        if (element.TryGetProperty("error", out var errorEl) && errorEl.ValueKind == JsonValueKind.Object)
        {
            error = new(
                Code: ReadOptionalString(errorEl, "code") ?? "PositionInvalid",
                Message: ReadOptionalString(errorEl, "message") ?? "表格预检失败。");
        }

        return new(businessId, ok, target, existing, permission, fingerprint, error);
    }

    private static string? ReadOptionalString(JsonElement element, string name) =>
        element.TryGetProperty(name, out var prop) && prop.ValueKind == JsonValueKind.String
            ? prop.GetString()
            : null;

    private static int? ReadOptionalInt(JsonElement element, string name) =>
        element.TryGetProperty(name, out var prop) && prop.ValueKind == JsonValueKind.Number && prop.TryGetInt32(out var value)
            ? value
            : null;
}
