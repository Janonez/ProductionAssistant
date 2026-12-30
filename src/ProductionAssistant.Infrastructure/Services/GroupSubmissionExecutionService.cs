using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed class GroupSubmissionExecutionException(string code, string message, Exception? innerException = null)
    : InvalidOperationException(message, innerException)
{
    public string Code { get; } = code;
}

public sealed class GroupSubmissionExecutionService
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private sealed record WorkerWriteResult(
        GroupSubmissionBlockingError? BlockingError,
        bool ClosedPreviewWindow,
        Dictionary<string, WorkerWriteItemResult> ItemsByBusinessId);

    private sealed record WorkerWriteItemResult(
        string BusinessId,
        string Status,
        string? WriteStage,
        string? ErrorCode,
        string? ErrorMessage,
        GroupSubmissionPlanExistingCell? VerifiedAfter,
        string? RawErrorCode,
        string? RawErrorMessage,
        bool? RecoveredByReadback);

    private readonly Func<JsonObject, CancellationToken, Task<JsonElement>> _workerCall;
    private readonly GroupSubmissionPlanStore _planStore;
    private readonly GroupSubmissionRunsStore _runsStore;
    private readonly Func<long> _currentConfigRevisionResolver;
    private readonly Func<string, int?> _currentDocumentRevisionResolver;
    private readonly Func<DateTimeOffset> _utcNowProvider;
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _runLocks = new(StringComparer.Ordinal);

    public GroupSubmissionExecutionService(
        Func<JsonObject, CancellationToken, Task<JsonElement>> workerCall,
        GroupSubmissionPlanStore planStore,
        GroupSubmissionRunsStore runsStore,
        Func<long> currentConfigRevisionResolver,
        Func<string, int?> currentDocumentRevisionResolver,
        Func<DateTimeOffset>? utcNowProvider = null)
    {
        _workerCall = workerCall ?? throw new ArgumentNullException(nameof(workerCall));
        _planStore = planStore ?? throw new ArgumentNullException(nameof(planStore));
        _runsStore = runsStore ?? throw new ArgumentNullException(nameof(runsStore));
        _currentConfigRevisionResolver = currentConfigRevisionResolver ?? throw new ArgumentNullException(nameof(currentConfigRevisionResolver));
        _currentDocumentRevisionResolver = currentDocumentRevisionResolver ?? throw new ArgumentNullException(nameof(currentDocumentRevisionResolver));
        _utcNowProvider = utcNowProvider ?? (() => DateTimeOffset.UtcNow);
    }

    public async Task<GroupSubmissionRunRecord> ExecuteRunAsync(
        GroupSubmissionExecuteRunRequest request,
        CancellationToken cancellationToken = default,
        bool persistToStore = true)
    {
        ArgumentNullException.ThrowIfNull(request);

        var currentConfigRevision = _currentConfigRevisionResolver();
        if (!_planStore.TryAcquireExecutionLock(
                request.PlanToken,
                currentConfigRevision,
                _currentDocumentRevisionResolver,
                out var stored,
                out var lockCode,
                out var lockMessage))
        {
            throw new GroupSubmissionExecutionException(lockCode!, lockMessage!);
        }

        var consumePlan = true;
        try
        {
            var plan = stored!.Plan;
            var mergedDecisions = new Dictionary<string, string>(
                stored.ConflictDecisions ?? new Dictionary<string, string>(StringComparer.Ordinal),
                StringComparer.Ordinal);

            if (request.ConflictDecisions is { Count: > 0 })
            {
                var itemsById = plan.Items.ToDictionary(i => i.BusinessId, StringComparer.Ordinal);
                foreach (var (rawId, rawDecision) in request.ConflictDecisions)
                {
                    var id = rawId?.Trim() ?? string.Empty;
                    var decision = rawDecision?.Trim().ToLowerInvariant() ?? string.Empty;
                    if (decision is not ("overwrite" or "skip"))
                    {
                        consumePlan = false;
                        throw new GroupSubmissionExecutionException("InvalidDecision", $"业务「{id}」的授权决定无效（仅允许 overwrite 或 skip）。");
                    }
                    if (!itemsById.TryGetValue(id, out var targetItem))
                    {
                        consumePlan = false;
                        throw new GroupSubmissionExecutionException("ItemNotFound", $"预检方案中找不到业务「{id}」。");
                    }
                    if (!GroupSubmissionPlanStore.IsAuthorizableConflictItem(targetItem, out var rejectMsg))
                    {
                        consumePlan = false;
                        throw new GroupSubmissionExecutionException("NotAuthorizable", rejectMsg);
                    }
                    mergedDecisions[id] = decision;
                }
            }

            var startedAt = _utcNowProvider();
            var startedIso = startedAt.ToString("O", CultureInfo.InvariantCulture);

            var runItems = new GroupSubmissionRunItem[plan.Items.Length];
            var writePayloads = new List<JsonObject>();

            for (var i = 0; i < plan.Items.Length; i++)
            {
                var item = plan.Items[i];
                var baseValueText = item.SourceValue?.Text;
                var baseNumericValue = item.SourceValue?.RawNumber;

                if (item.Existing?.HasFormula == true)
                {
                    runItems[i] = CreateNonWrittenItem(item, "blocked", null, null, "TargetCellHasFormula", "目标单元格包含公式，禁止覆盖写入。");
                    continue;
                }

                if (string.Equals(item.Status, "ready_to_write", StringComparison.Ordinal) &&
                    string.Equals(item.Action, "write", StringComparison.Ordinal))
                {
                    if (item.Target is null || string.IsNullOrWhiteSpace(baseValueText) || string.IsNullOrWhiteSpace(item.OriginalFingerprint))
                    {
                        runItems[i] = CreateNonWrittenItem(item, "blocked", null, null, "PositionInvalid", "缺少写入所需的目标坐标、待填文本或指纹。");
                        continue;
                    }

                    writePayloads.Add(BuildWorkerWriteItem(item.BusinessId, item.BusinessName, baseValueText, baseNumericValue, item.Target, item.OriginalFingerprint));
                    runItems[i] = new GroupSubmissionRunItem(
                        BusinessId: item.BusinessId,
                        BusinessName: item.BusinessName,
                        Status: "pending",
                        ConflictDecision: null,
                        AuthorizedAt: null,
                        ValueText: baseValueText,
                        NumericValue: baseNumericValue,
                        Target: item.Target,
                        ExistingBefore: item.Existing,
                        VerifiedAfter: null,
                        OriginalFingerprint: item.OriginalFingerprint,
                        WriteStage: "PRE_INPUT",
                        ErrorCode: null,
                        ErrorMessage: null);
                    continue;
                }

                if (string.Equals(item.Status, "conflict", StringComparison.Ordinal) &&
                    string.Equals(item.Action, "ask_overwrite", StringComparison.Ordinal))
                {
                    if (mergedDecisions.TryGetValue(item.BusinessId, out var decision))
                    {
                        if (string.Equals(decision, "overwrite", StringComparison.Ordinal))
                        {
                            writePayloads.Add(BuildWorkerWriteItem(item.BusinessId, item.BusinessName, baseValueText!, baseNumericValue, item.Target!, item.OriginalFingerprint!));
                            runItems[i] = new GroupSubmissionRunItem(
                                BusinessId: item.BusinessId,
                                BusinessName: item.BusinessName,
                                Status: "pending",
                                ConflictDecision: "overwrite",
                                AuthorizedAt: startedIso,
                                ValueText: baseValueText,
                                NumericValue: baseNumericValue,
                                Target: item.Target,
                                ExistingBefore: item.Existing,
                                VerifiedAfter: null,
                                OriginalFingerprint: item.OriginalFingerprint,
                                WriteStage: "PRE_INPUT",
                                ErrorCode: null,
                                ErrorMessage: null);
                        }
                        else
                        {
                            runItems[i] = CreateNonWrittenItem(item, "skipped", "skip", startedIso, "ConflictAuthorizedSkip", "已授权跳过冲突单元格。");
                        }
                    }
                    else
                    {
                        runItems[i] = CreateNonWrittenItem(item, "conflict_pending", null, null, item.Reason?.Code ?? "ValueConflict", item.Reason?.Message ?? "目标单元格已有不同内容，等待人工授权覆盖或跳过。");
                    }
                    continue;
                }

                if (string.Equals(item.Status, "conflict", StringComparison.Ordinal))
                {
                    runItems[i] = CreateNonWrittenItem(item, "skipped", null, null, "ConflictPolicySkip", item.Reason?.Message ?? "依据冲突策略已跳过写入。");
                    continue;
                }

                if (string.Equals(item.Status, "already_same", StringComparison.Ordinal))
                {
                    runItems[i] = CreateNonWrittenItem(item, "already_same", null, null, item.Reason?.Code ?? "AlreadySame", item.Reason?.Message);
                    continue;
                }

                if (string.Equals(item.Status, "missing_data", StringComparison.Ordinal))
                {
                    runItems[i] = CreateNonWrittenItem(item, "missing_data", null, null, item.Reason?.Code ?? "MissingData", item.Reason?.Message);
                    continue;
                }

                runItems[i] = CreateNonWrittenItem(item, "blocked", null, null, item.Reason?.Code ?? "Blocked", item.Reason?.Message);
            }

            GroupSubmissionBlockingError? blockingError = plan.BlockingError;
            var closedPreviewWindow = false;

            if (writePayloads.Count > 0)
            {
                var docUrl = plan.Document?.DocumentUrl;
                if (string.IsNullOrWhiteSpace(docUrl))
                {
                    blockingError = new GroupSubmissionBlockingError("DocumentUnconfigured", "缺少目标文档链接，无法执行写入。");
                    MarkPendingItemsFailed(runItems, blockingError.Code, blockingError.Message);
                }
                else
                {
                    try
                    {
                        var workerRequest = new JsonObject
                        {
                            ["operation"] = "executeWritePlan",
                            ["documentUrl"] = docUrl,
                            ["targetDate"] = stored.TargetDate,
                            ["items"] = new JsonArray(writePayloads.Cast<JsonNode?>().ToArray()),
                        };
                        var workerElement = await _workerCall(workerRequest, cancellationToken);
                        var workerResult = ParseWorkerWriteResult(workerElement);
                        closedPreviewWindow = workerResult.ClosedPreviewWindow;
                        if (workerResult.BlockingError is not null)
                            blockingError = workerResult.BlockingError;

                        ApplyWorkerResults(runItems, workerResult, blockingError);
                    }
                    catch (OperationCanceledException)
                    {
                        throw;
                    }
                    catch (Exception ex)
                    {
                        var code = ex is TencentSheetPreflightException
                            ? "PreflightFailed"
                            : ex is TencentProfileBusyException
                                ? "ProfileBusy"
                                : ex is TencentOperationBusyException
                                    ? "OperationBusy"
                                    : "WriteFailed";
                        blockingError = new GroupSubmissionBlockingError(code, ex.Message);
                        var statusOnCrash = code is "ProfileBusy" or "OperationBusy" or "RecorderBusy" ? "failed" : "uncertain";
                        MarkPendingItemsOnException(runItems, statusOnCrash, code, ex.Message);
                    }
                }
            }

            var finishedIso = _utcNowProvider().ToString("O", CultureInfo.InvariantCulture);
            var summary = Summarize(runItems);
            var overallStatus = DeriveOverallStatus(summary, blockingError);
            var failureAttribution = string.Equals(overallStatus, "completed", StringComparison.Ordinal)
                ? null
                : GroupSubmissionSameDayStateDeriver.BuildFailureAttribution(runItems, blockingError);
            var runId = $"run-{startedAt:yyyyMMddHHmmss}-{Guid.NewGuid():N}"[..31];

            var record = new GroupSubmissionRunRecord(
                RunId: runId,
                PlanToken: stored.PlanToken,
                ConfigurationRevision: stored.ConfigurationRevision,
                DocumentId: stored.DocumentId,
                DocumentRevision: stored.DocumentRevision,
                DocumentUrl: plan.Document?.DocumentUrl,
                DocumentName: plan.Document?.DocumentName,
                TargetDate: stored.TargetDate,
                BusinessDateMode: plan.BusinessDateMode,
                ConflictPolicy: plan.ConflictPolicy,
                Trigger: stored.Trigger,
                Status: overallStatus,
                StartedAt: startedIso,
                FinishedAt: finishedIso,
                BlockingError: blockingError,
                Summary: summary,
                Diagnostics: new GroupSubmissionRunDiagnostics(closedPreviewWindow),
                Items: runItems,
                UpdatedAt: finishedIso,
                FailureAttribution: failureAttribution);

            return persistToStore ? _runsStore.Append(record) : record;
        }
        finally
        {
            if (stored is not null)
            {
                if (consumePlan)
                    _planStore.Consume(stored.PlanToken);
                else
                    _planStore.ReleaseExecutionLock(stored.PlanToken);
            }
        }
    }

    public async Task<GroupSubmissionAuthorizeConflictResult> AuthorizeConflictAsync(
        GroupSubmissionAuthorizeConflictRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var hasPlanToken = !string.IsNullOrWhiteSpace(request.PlanToken);
        var hasRunId = !string.IsNullOrWhiteSpace(request.RunId);
        if (hasPlanToken == hasRunId)
            throw new GroupSubmissionExecutionException("InvalidTarget", "请明确指定 planToken 或 runId 其中之一。");

        var normalizedDecisions = NormalizeRequestedDecisions(request);

        if (hasPlanToken)
        {
            if (!_planStore.UpdateConflictDecisions(
                    request.PlanToken,
                    _currentConfigRevisionResolver(),
                    _currentDocumentRevisionResolver,
                    normalizedDecisions,
                    out var updatedPlan,
                    out var errCode,
                    out var errMessage))
            {
                throw new GroupSubmissionExecutionException(errCode!, errMessage!);
            }

            return new GroupSubmissionAuthorizeConflictResult(
                Mode: "plan_updated",
                PlanToken: updatedPlan!.PlanToken,
                RunId: null,
                ConflictDecisions: new Dictionary<string, string>(
                    updatedPlan.ConflictDecisions ?? new Dictionary<string, string>(StringComparer.Ordinal),
                    StringComparer.Ordinal),
                Run: null);
        }

        var runId = request.RunId!.Trim();
        var runLock = _runLocks.GetOrAdd(runId, _ => new SemaphoreSlim(1, 1));
        await runLock.WaitAsync(cancellationToken);
        try
        {
            var run = _runsStore.GetById(runId)
                ?? throw new GroupSubmissionExecutionException("RunNotFound", $"找不到执行记录（{runId}）。");

            var itemsById = run.Items.ToDictionary(i => i.BusinessId, StringComparer.Ordinal);
            var overwritePayloads = new List<JsonObject>();
            var targetIds = new HashSet<string>(StringComparer.Ordinal);

            foreach (var (businessId, decision) in normalizedDecisions)
            {
                if (!itemsById.TryGetValue(businessId, out var runItem))
                    throw new GroupSubmissionExecutionException("ItemNotFound", $"执行记录中找不到业务「{businessId}」。");

                if (!string.Equals(runItem.Status, "conflict_pending", StringComparison.Ordinal))
                    throw new GroupSubmissionExecutionException("NotAuthorizable", $"业务「{runItem.BusinessName}」当前状态为 {runItem.Status}，仅允许对待确认冲突项授权。");

                if (runItem.ExistingBefore?.HasFormula == true)
                    throw new GroupSubmissionExecutionException("NotAuthorizable", $"业务「{runItem.BusinessName}」目标格包含公式，严禁授权覆盖。");

                if (string.Equals(decision, "overwrite", StringComparison.Ordinal))
                {
                    if (runItem.Target is null || string.IsNullOrWhiteSpace(runItem.ValueText) || string.IsNullOrWhiteSpace(runItem.OriginalFingerprint))
                        throw new GroupSubmissionExecutionException("NotAuthorizable", $"业务「{runItem.BusinessName}」缺少目标坐标、待填值或原始指纹，无法授权覆盖。");

                    overwritePayloads.Add(BuildWorkerWriteItem(
                        runItem.BusinessId,
                        runItem.BusinessName,
                        runItem.ValueText,
                        runItem.NumericValue,
                        runItem.Target,
                        runItem.OriginalFingerprint));
                }

                targetIds.Add(businessId);
            }

            WorkerWriteResult? workerResult = null;
            GroupSubmissionBlockingError? workerBlockingError = null;
            if (overwritePayloads.Count > 0)
            {
                if (_currentDocumentRevisionResolver(run.DocumentId) != run.DocumentRevision)
                    throw new GroupSubmissionExecutionException("PlanStale", "绑定文档版本已变更，无法直接覆盖历史待确认项，请重新预检。");

                if (string.IsNullOrWhiteSpace(run.DocumentUrl))
                    throw new GroupSubmissionExecutionException("DocumentUnconfigured", "执行记录缺少文档链接，无法写入覆盖。");

                var workerRequest = new JsonObject
                {
                    ["operation"] = "executeWritePlan",
                    ["documentUrl"] = run.DocumentUrl,
                    ["targetDate"] = run.TargetDate,
                    ["items"] = new JsonArray(overwritePayloads.Cast<JsonNode?>().ToArray()),
                };

                try
                {
                    var workerElement = await _workerCall(workerRequest, cancellationToken);
                    workerResult = ParseWorkerWriteResult(workerElement);
                    workerBlockingError = workerResult.BlockingError;
                }
                catch (OperationCanceledException)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    var code = ex is TencentSheetPreflightException
                        ? "PreflightFailed"
                        : ex is TencentProfileBusyException
                            ? "ProfileBusy"
                            : ex is TencentOperationBusyException
                                ? "OperationBusy"
                                : "WriteFailed";
                    workerBlockingError = new GroupSubmissionBlockingError(code, ex.Message);
                }
            }

            var authTime = _utcNowProvider().ToString("O", CultureInfo.InvariantCulture);
            var updatedRun = _runsStore.Update(runId, latest =>
            {
                var updatedItems = new GroupSubmissionRunItem[latest.Items.Length];
                for (var i = 0; i < latest.Items.Length; i++)
                {
                    var current = latest.Items[i];
                    if (!normalizedDecisions.TryGetValue(current.BusinessId, out var decision) ||
                        !string.Equals(current.Status, "conflict_pending", StringComparison.Ordinal))
                    {
                        updatedItems[i] = current;
                        continue;
                    }

                    if (string.Equals(decision, "skip", StringComparison.Ordinal))
                    {
                        updatedItems[i] = current with
                        {
                            Status = "skipped",
                            ConflictDecision = "skip",
                            AuthorizedAt = authTime,
                            ErrorCode = "ConflictAuthorizedSkip",
                            ErrorMessage = "已授权跳过冲突单元格。",
                        };
                        continue;
                    }

                    // Overwrite authorized.
                    if (workerResult is not null &&
                        workerResult.ItemsByBusinessId.TryGetValue(current.BusinessId, out var workerItem))
                    {
                        updatedItems[i] = current with
                        {
                            Status = MapWorkerItemStatus(workerItem.Status),
                            ConflictDecision = "overwrite",
                            AuthorizedAt = authTime,
                            WriteStage = workerItem.WriteStage ?? current.WriteStage,
                            ErrorCode = workerItem.ErrorCode,
                            ErrorMessage = workerItem.ErrorMessage,
                            VerifiedAfter = workerItem.VerifiedAfter ?? current.VerifiedAfter,
                            RawErrorCode = workerItem.RawErrorCode ?? current.RawErrorCode,
                            RawErrorMessage = workerItem.RawErrorMessage ?? current.RawErrorMessage,
                            RecoveredByReadback = workerItem.RecoveredByReadback ?? current.RecoveredByReadback,
                        };
                    }
                    else
                    {
                        var errCode = workerBlockingError?.Code ?? "WriteFailed";
                        var errMsg = workerBlockingError?.Message ?? "授权覆盖执行失败。";
                        var nextStatus = errCode is "ProfileBusy" or "OperationBusy" or "RecorderBusy" or "LoginRequired"
                            ? "failed"
                            : "uncertain";
                        updatedItems[i] = current with
                        {
                            Status = nextStatus,
                            ConflictDecision = "overwrite",
                            AuthorizedAt = authTime,
                            ErrorCode = errCode,
                            ErrorMessage = errMsg,
                        };
                    }
                }

                var summary = Summarize(updatedItems);
                var overallBlocking = workerBlockingError ?? latest.BlockingError;
                if (summary.Uncertain == 0 && summary.Failed == 0 && workerBlockingError is null)
                    overallBlocking = null;
                var overallStatus = DeriveOverallStatus(summary, overallBlocking);
                var failureAttribution = string.Equals(overallStatus, "completed", StringComparison.Ordinal)
                    ? null
                    : GroupSubmissionSameDayStateDeriver.BuildFailureAttribution(updatedItems, overallBlocking);

                return latest with
                {
                    Status = overallStatus,
                    FinishedAt = authTime,
                    UpdatedAt = authTime,
                    BlockingError = overallBlocking,
                    Summary = summary,
                    Diagnostics = latest.Diagnostics with
                    {
                        ClosedPreviewWindow = latest.Diagnostics.ClosedPreviewWindow || (workerResult?.ClosedPreviewWindow ?? false)
                    },
                    Items = updatedItems,
                    FailureAttribution = failureAttribution,
                };
            });

            if (updatedRun is null)
                throw new GroupSubmissionExecutionException("RunNotFound", $"执行记录（{runId}）已不存在。");

            return new GroupSubmissionAuthorizeConflictResult(
                Mode: "executed_run",
                PlanToken: null,
                RunId: updatedRun.RunId,
                ConflictDecisions: normalizedDecisions,
                Run: updatedRun);
        }
        finally
        {
            runLock.Release();
        }
    }

    private static Dictionary<string, string> NormalizeRequestedDecisions(GroupSubmissionAuthorizeConflictRequest request)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        if (request.Decisions is { Count: > 0 })
        {
            foreach (var (rawId, rawDecision) in request.Decisions)
            {
                var id = rawId?.Trim() ?? string.Empty;
                var decision = rawDecision?.Trim().ToLowerInvariant() ?? string.Empty;
                if (string.IsNullOrEmpty(id))
                    throw new GroupSubmissionExecutionException("InvalidTarget", "冲突授权业务标识不能为空。");
                if (decision is not ("overwrite" or "skip"))
                    throw new GroupSubmissionExecutionException("InvalidDecision", $"业务「{id}」的授权决定无效（仅允许 overwrite 或 skip）。");
                result[id] = decision;
            }
            return result;
        }

        if (!string.IsNullOrWhiteSpace(request.BusinessId) && !string.IsNullOrWhiteSpace(request.Decision))
        {
            var id = request.BusinessId.Trim();
            var decision = request.Decision.Trim().ToLowerInvariant();
            if (decision is not ("overwrite" or "skip"))
                throw new GroupSubmissionExecutionException("InvalidDecision", $"业务「{id}」的授权决定无效（仅允许 overwrite 或 skip）。");
            result[id] = decision;
            return result;
        }

        throw new GroupSubmissionExecutionException("InvalidDecision", "请至少提供一个冲突授权决定。");
    }

    private static GroupSubmissionRunItem CreateNonWrittenItem(
        GroupSubmissionPlanItem item,
        string status,
        string? conflictDecision,
        string? authorizedAt,
        string? errorCode,
        string? errorMessage) =>
        new(
            BusinessId: item.BusinessId,
            BusinessName: item.BusinessName,
            Status: status,
            ConflictDecision: conflictDecision,
            AuthorizedAt: authorizedAt,
            ValueText: item.SourceValue?.Text,
            NumericValue: item.SourceValue?.RawNumber,
            Target: item.Target,
            ExistingBefore: item.Existing,
            VerifiedAfter: null,
            OriginalFingerprint: item.OriginalFingerprint,
            WriteStage: null,
            ErrorCode: errorCode,
            ErrorMessage: errorMessage);

    private static JsonObject BuildWorkerWriteItem(
        string businessId,
        string businessName,
        string valueText,
        double? numericValue,
        GroupSubmissionPlanTarget target,
        string originalFingerprint)
    {
        var targetObj = new JsonObject
        {
            ["sheetId"] = target.SheetId,
            ["sheetName"] = target.SheetName,
            ["row"] = target.Row,
            ["col"] = target.Col,
            ["address"] = target.Address,
        };

        var obj = new JsonObject
        {
            ["businessId"] = businessId,
            ["businessName"] = businessName,
            ["valueText"] = valueText,
            ["originalFingerprint"] = originalFingerprint,
            ["target"] = targetObj,
        };
        if (numericValue is { } num && double.IsFinite(num))
            obj["numericValue"] = num;
        return obj;
    }

    private static WorkerWriteResult ParseWorkerWriteResult(JsonElement root)
    {
        GroupSubmissionBlockingError? blockingError = null;
        if (root.TryGetProperty("blockingError", out var blockingEl) && blockingEl.ValueKind == JsonValueKind.Object)
            blockingError = blockingEl.Deserialize<GroupSubmissionBlockingError>(JsonOptions);

        var closedPreviewWindow = root.TryGetProperty("closedPreviewWindow", out var closedEl) && closedEl.ValueKind == JsonValueKind.True;
        var map = new Dictionary<string, WorkerWriteItemResult>(StringComparer.Ordinal);

        if (root.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var itemEl in itemsEl.EnumerateArray())
            {
                if (itemEl.ValueKind != JsonValueKind.Object) continue;
                var businessId = itemEl.TryGetProperty("businessId", out var idEl) ? idEl.GetString() ?? string.Empty : string.Empty;
                if (string.IsNullOrWhiteSpace(businessId)) continue;

                var status = itemEl.TryGetProperty("status", out var stEl) ? stEl.GetString() ?? "failed" : "failed";
                var writeStage = itemEl.TryGetProperty("writeStage", out var wsEl) && wsEl.ValueKind == JsonValueKind.String ? wsEl.GetString() : null;
                var errorCode = itemEl.TryGetProperty("errorCode", out var ecEl) && ecEl.ValueKind == JsonValueKind.String ? ecEl.GetString() : null;
                var errorMessage = itemEl.TryGetProperty("errorMessage", out var emEl) && emEl.ValueKind == JsonValueKind.String ? emEl.GetString() : null;
                var rawErrorCode = itemEl.TryGetProperty("rawErrorCode", out var recEl) && recEl.ValueKind == JsonValueKind.String ? recEl.GetString() : null;
                var rawErrorMessage = itemEl.TryGetProperty("rawErrorMessage", out var remEl) && remEl.ValueKind == JsonValueKind.String ? remEl.GetString() : null;
                bool? recoveredByReadback = itemEl.TryGetProperty("recoveredByReadback", out var rbrEl) && rbrEl.ValueKind is JsonValueKind.True or JsonValueKind.False
                    ? rbrEl.GetBoolean()
                    : null;

                GroupSubmissionPlanExistingCell? verifiedAfter = null;
                if (itemEl.TryGetProperty("verifiedAfter", out var vaEl) && vaEl.ValueKind == JsonValueKind.Object)
                    verifiedAfter = vaEl.Deserialize<GroupSubmissionPlanExistingCell>(JsonOptions);

                map[businessId] = new WorkerWriteItemResult(
                    businessId,
                    status,
                    writeStage,
                    errorCode,
                    errorMessage,
                    verifiedAfter,
                    rawErrorCode,
                    rawErrorMessage,
                    recoveredByReadback);
            }
        }

        return new WorkerWriteResult(blockingError, closedPreviewWindow, map);
    }

    private static string MapWorkerItemStatus(string workerStatus) => workerStatus switch
    {
        "completed" => "completed",
        "uncertain" => "uncertain",
        _ => "failed",
    };

    private static void ApplyWorkerResults(
        GroupSubmissionRunItem[] runItems,
        WorkerWriteResult workerResult,
        GroupSubmissionBlockingError? blockingError)
    {
        for (var i = 0; i < runItems.Length; i++)
        {
            var current = runItems[i];
            if (!string.Equals(current.Status, "pending", StringComparison.Ordinal))
                continue;

            if (workerResult.ItemsByBusinessId.TryGetValue(current.BusinessId, out var workerItem))
            {
                runItems[i] = current with
                {
                    Status = MapWorkerItemStatus(workerItem.Status),
                    WriteStage = workerItem.WriteStage ?? current.WriteStage,
                    ErrorCode = workerItem.ErrorCode,
                    ErrorMessage = workerItem.ErrorMessage,
                    VerifiedAfter = workerItem.VerifiedAfter,
                    RawErrorCode = workerItem.RawErrorCode,
                    RawErrorMessage = workerItem.RawErrorMessage,
                    RecoveredByReadback = workerItem.RecoveredByReadback,
                };
            }
            else
            {
                runItems[i] = current with
                {
                    Status = "failed",
                    ErrorCode = blockingError?.Code ?? "MissingWorkerResult",
                    ErrorMessage = blockingError?.Message ?? "未收到写入结果回报。",
                };
            }
        }
    }

    private static void MarkPendingItemsFailed(GroupSubmissionRunItem[] runItems, string code, string message)
    {
        for (var i = 0; i < runItems.Length; i++)
        {
            if (string.Equals(runItems[i].Status, "pending", StringComparison.Ordinal))
            {
                runItems[i] = runItems[i] with
                {
                    Status = "failed",
                    ErrorCode = code,
                    ErrorMessage = message,
                };
            }
        }
    }

    private static void MarkPendingItemsOnException(GroupSubmissionRunItem[] runItems, string status, string code, string message)
    {
        for (var i = 0; i < runItems.Length; i++)
        {
            if (string.Equals(runItems[i].Status, "pending", StringComparison.Ordinal))
            {
                runItems[i] = runItems[i] with
                {
                    Status = status,
                    ErrorCode = code,
                    ErrorMessage = message,
                };
            }
        }
    }

    internal static GroupSubmissionRunSummary Summarize(GroupSubmissionRunItem[] items)
    {
        var attempted = 0;
        var completed = 0;
        var alreadySame = 0;
        var conflictPending = 0;
        var conflictSkipped = 0;
        var missingData = 0;
        var blocked = 0;
        var failed = 0;
        var uncertain = 0;

        foreach (var item in items)
        {
            switch (item.Status)
            {
                case "completed":
                    attempted++;
                    completed++;
                    break;
                case "failed":
                    attempted++;
                    failed++;
                    break;
                case "uncertain":
                    attempted++;
                    uncertain++;
                    break;
                case "already_same":
                    alreadySame++;
                    break;
                case "conflict_pending":
                    conflictPending++;
                    break;
                case "skipped":
                    conflictSkipped++;
                    break;
                case "missing_data":
                    missingData++;
                    break;
                default:
                    blocked++;
                    break;
            }
        }

        return new GroupSubmissionRunSummary(
            Total: items.Length,
            Attempted: attempted,
            Completed: completed,
            AlreadySame: alreadySame,
            ConflictPending: conflictPending,
            ConflictSkipped: conflictSkipped,
            MissingData: missingData,
            Blocked: blocked,
            Failed: failed,
            Uncertain: uncertain);
    }

    internal static string DeriveOverallStatus(GroupSubmissionRunSummary summary, GroupSubmissionBlockingError? blockingError)
    {
        if (summary.Uncertain > 0)
            return "uncertain";

        if (summary.Failed > 0)
            return summary.Completed > 0 || summary.AlreadySame > 0 ? "partial" : "failed";

        if (blockingError is not null)
            return summary.Completed > 0 || summary.AlreadySame > 0 ? "partial" : "blocked";

        if (summary.ConflictPending > 0 || summary.MissingData > 0 || (summary.Blocked > 0 && summary.Completed > 0))
            return "partial";

        if (summary.Blocked > 0 && summary.Completed == 0 && summary.AlreadySame == 0 && summary.ConflictSkipped == 0 && summary.MissingData == 0)
            return "blocked";

        return "completed";
    }
}
