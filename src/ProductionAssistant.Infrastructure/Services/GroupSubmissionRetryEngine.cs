using System.Globalization;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed record GroupSubmissionMissedRunDetected(
    string DocumentId,
    string TargetDate,
    string ScheduledDate,
    string ScheduledTime,
    DateTimeOffset DetectedAt);

public sealed class GroupSubmissionRetryEngine
{
    public static readonly TimeSpan DefaultScheduledStartGracePeriod = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan StaleRunningThreshold = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan CrossProcessMutexWaitTimeout = TimeSpan.FromMilliseconds(200);

    private static readonly HashSet<string> NonRetryableErrorCodes = new(StringComparer.Ordinal)
    {
        "DataSourceNeedsRebind",
        "LoginRequired",
        "AccountLoginRequired",
        "AccessDenied",
        "DocumentUnconfigured",
        "InvalidDocumentUrl",
        "NoBusinesses",
        "SheetNotFound",
        "SheetMissing",
        "CellProtected",
        "PermissionDenied",
        "PermissionUnverified",
        "TargetCellHasFormula",
        "ValueConflict",
        "ConflictPolicySkip",
        "ConflictAuthorizedSkip",
        "WriteStateUncertain",
        "PositionUnconfigured",
        "PositionInvalid",
        "PositionVerificationError",
        "DateColumnNotFound",
        "RoundTripMismatch",
    };

    private static readonly HashSet<string> RetryableErrorCodes = new(StringComparer.Ordinal)
    {
        "MissingData",
        "CatalogUnavailable",
        "DataFetchFailed",
        "OperationBusy",
        "ProfileBusy",
        "PlanExecuting",
        "RecorderBusy",
        "LocalCommitMismatch",
        "AbortedAfterUncertainWrite",
    };

    private readonly Func<CancellationToken, Task<(GroupSubmissionConfigurationView Configuration, GroupSubmissionDocument? Document, string? DocumentUrl, string? DocumentName)>> _contextLoader;
    private readonly Func<GroupSubmissionPrepareRunRequest, GroupSubmissionConfigurationView, GroupSubmissionDocument?, string?, CancellationToken, Task<GroupSubmissionPrepareRunResult>> _prepareRunAsync;
    private readonly Func<GroupSubmissionExecuteRunRequest, CancellationToken, Task<GroupSubmissionRunRecord>> _executeRunAsync;
    private readonly GroupSubmissionRunsStore _runsStore;
    private readonly Func<Func<CancellationToken, Task<GroupSubmissionRunRecord>>, CancellationToken, Task<GroupSubmissionRunRecord>> _exclusiveExecuteGate;
    private readonly TimeProvider _timeProvider;
    private readonly TimeZoneInfo _timeZone;
    private readonly Action<string> _diagnostic;
    private readonly Func<bool> _isWindowsTaskSchedulerAvailable;
    private readonly TimeSpan _scheduledStartGracePeriod;
    private readonly string _environmentName;
    private readonly object _missedRunGate = new();
    private readonly HashSet<string> _emittedMissedRuns = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim _tickLock = new(1, 1);

    public event Action<GroupSubmissionMissedRunDetected>? MissedRunDetected;
    public event Action<GroupSubmissionRunRecord>? ScheduledRunCompleted;
    public event Action<GroupSubmissionRunRecord, string>? ScheduledRunCompletedWithReason;

    public GroupSubmissionRetryEngine(
        Func<CancellationToken, Task<(GroupSubmissionConfigurationView Configuration, GroupSubmissionDocument? Document, string? DocumentUrl, string? DocumentName)>> contextLoader,
        Func<GroupSubmissionPrepareRunRequest, GroupSubmissionConfigurationView, GroupSubmissionDocument?, string?, CancellationToken, Task<GroupSubmissionPrepareRunResult>> prepareRunAsync,
        Func<GroupSubmissionExecuteRunRequest, CancellationToken, Task<GroupSubmissionRunRecord>> executeRunAsync,
        GroupSubmissionRunsStore runsStore,
        Func<Func<CancellationToken, Task<GroupSubmissionRunRecord>>, CancellationToken, Task<GroupSubmissionRunRecord>>? exclusiveExecuteGate = null,
        TimeProvider? timeProvider = null,
        TimeZoneInfo? timeZone = null,
        Action<string>? diagnostic = null,
        Func<bool>? isWindowsTaskSchedulerAvailable = null,
        TimeSpan? scheduledStartGracePeriod = null,
        string? environmentName = null)
    {
        _contextLoader = contextLoader ?? throw new ArgumentNullException(nameof(contextLoader));
        _prepareRunAsync = prepareRunAsync ?? throw new ArgumentNullException(nameof(prepareRunAsync));
        _executeRunAsync = executeRunAsync ?? throw new ArgumentNullException(nameof(executeRunAsync));
        _runsStore = runsStore ?? throw new ArgumentNullException(nameof(runsStore));
        _exclusiveExecuteGate = exclusiveExecuteGate ?? ((action, ct) => action(ct));
        _timeProvider = timeProvider ?? TimeProvider.System;
        _timeZone = timeZone ?? TimeZoneInfo.Local;
        _diagnostic = diagnostic ?? (_ => { });
        _isWindowsTaskSchedulerAvailable = isWindowsTaskSchedulerAvailable ?? (() => TencentSheetTaskScheduler.IsAvailable);
        _scheduledStartGracePeriod = scheduledStartGracePeriod ?? DefaultScheduledStartGracePeriod;
        _environmentName = string.IsNullOrWhiteSpace(environmentName) ? RuntimeEnvironment.Current.Name : environmentName.Trim();
    }

    public static string BuildCrossProcessMutexName(string environmentName, string documentId) =>
        $"Local\\ProductionAssistant-{environmentName.Trim()}-GroupSubmission-{documentId.Trim()}";

    public static bool IsItemRetryable(GroupSubmissionRunItem item)
    {
        ArgumentNullException.ThrowIfNull(item);

        if (item.Status is "completed" or "already_same" or "conflict_pending" or "skipped" or "uncertain")
            return false;

        if (!string.IsNullOrWhiteSpace(item.ErrorCode) && NonRetryableErrorCodes.Contains(item.ErrorCode.Trim()))
            return false;

        if (string.Equals(item.Status, "missing_data", StringComparison.Ordinal))
            return true;

        if (string.Equals(item.Status, "blocked", StringComparison.Ordinal))
            return !string.IsNullOrWhiteSpace(item.ErrorCode) && RetryableErrorCodes.Contains(item.ErrorCode.Trim());

        if (string.Equals(item.Status, "failed", StringComparison.Ordinal))
            return true;

        return false;
    }

    public static bool IsBlockingErrorRetryable(GroupSubmissionBlockingError? blockingError)
    {
        if (blockingError is null || string.IsNullOrWhiteSpace(blockingError.Code))
            return false;

        var code = blockingError.Code.Trim();
        if (NonRetryableErrorCodes.Contains(code))
            return false;

        if (RetryableErrorCodes.Contains(code))
            return true;

        return code is "WriteFailed" or "PreflightFailed";
    }

    public static string[] GetRetryableBusinessIds(GroupSubmissionRunRecord run)
    {
        ArgumentNullException.ThrowIfNull(run);
        return run.Items
            .Where(IsItemRetryable)
            .Select(item => item.BusinessId)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
    }

    public async Task TickAsync(CancellationToken cancellationToken = default)
    {
        if (!await _tickLock.WaitAsync(0, cancellationToken))
            return;

        try
        {
            var (configuration, document, documentUrl, documentName) = await _contextLoader(cancellationToken);
            if (document is null || !configuration.Rules.Automatic)
                return;

            var nowUtc = _timeProvider.GetUtcNow();
            var nowLocal = TimeZoneInfo.ConvertTime(nowUtc, _timeZone);
            var todayLocal = DateOnly.FromDateTime(nowLocal.DateTime);
            var rules = configuration.Rules;

            var existingRuns = _runsStore.ReadAll()
                .Where(r => string.Equals(r.DocumentId?.Trim(), document.Id, StringComparison.Ordinal))
                .ToArray();

            // 1. Handle due retries or expire runs past RetryCutoffTime.
            foreach (var run in existingRuns)
            {
                if (!string.Equals(run.Trigger, "scheduled", StringComparison.OrdinalIgnoreCase) ||
                    string.IsNullOrWhiteSpace(run.NextRetryAt))
                {
                    continue;
                }

                if (!DateTimeOffset.TryParse(run.NextRetryAt, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var nextRetryAt))
                {
                    _runsStore.ClearNextRetryAt(run.RunId);
                    continue;
                }

                var runScheduledDate = ResolveRunScheduledDate(run, todayLocal);
                var cutoff = ResolveInclusiveCutoffUtc(runScheduledDate, rules.RetryUntil);
                if (cutoff is null || nowUtc > cutoff.Value)
                {
                    _runsStore.ClearNextRetryAt(run.RunId);
                    continue;
                }

                if (nowUtc >= nextRetryAt)
                {
                    var derived = GroupSubmissionSameDayStateDeriver.Derive(
                        document.Id,
                        run.TargetDate,
                        existingRuns,
                        IsItemRetryable,
                        IsBlockingErrorRetryable);

                    if (derived.IsCompleted || !derived.ShouldContinueRetry)
                    {
                        _runsStore.ClearNextRetryAt(run.RunId);
                        continue;
                    }

                    var uncertainItemsToReconcile = derived.UncertainBusinessIds
                        .Select(id => derived.EffectiveItemsByBusinessId[id])
                        .ToArray();

                    await RunScheduledAttemptInternalAsync(
                        configuration,
                        document,
                        documentUrl,
                        documentName,
                        run.TargetDate,
                        derived.RetryableBusinessIds.Length > 0 ? derived.RetryableBusinessIds : null,
                        triggerReason: "retry",
                        scheduledDate: runScheduledDate,
                        cancellationToken,
                        uncertainItemsToReconcile);
                    return;
                }
            }

            // 2. Check scheduled start for today.
            if (rules.Weekdays.Contains((int)todayLocal.DayOfWeek))
            {
                var scheduledAt = ResolveLocalTimeOnDate(todayLocal, rules.Time);
                var cutoffAt = ResolveInclusiveCutoffUtc(todayLocal, rules.RetryUntil);
                var targetDateText = ResolveTargetDate(todayLocal, rules.BusinessDateMode)
                    .ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

                var hasScheduledForToday = existingRuns.Any(r =>
                    string.Equals(r.Trigger, "scheduled", StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(r.TargetDate?.Trim(), targetDateText, StringComparison.Ordinal));

                var effectiveScheduledAt = scheduledAt is null
                    ? (DateTimeOffset?)null
                    : _isWindowsTaskSchedulerAvailable()
                        ? scheduledAt.Value.Add(_scheduledStartGracePeriod)
                        : scheduledAt.Value;

                if (!hasScheduledForToday &&
                    effectiveScheduledAt is not null &&
                    cutoffAt is not null &&
                    nowUtc >= effectiveScheduledAt.Value &&
                    nowUtc <= cutoffAt.Value)
                {
                    await RunScheduledAttemptInternalAsync(
                        configuration,
                        document,
                        documentUrl,
                        documentName,
                        targetDateText,
                        businessIds: null,
                        triggerReason: "scheduled",
                        scheduledDate: todayLocal,
                        cancellationToken);
                    return;
                }
            }

            // 3. Missed-run watcher.
            EvaluateMissedRun(configuration, document, nowUtc);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            _diagnostic($"group-submission-scheduler-tick-error:{ex.GetType().Name}");
        }
        finally
        {
            _tickLock.Release();
        }
    }

    public async Task<GroupSubmissionRunRecord> RunSafeRetryAsync(
        string? documentId,
        string targetDate,
        string[]? requestedBusinessIds = null,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(targetDate) ||
            !DateOnly.TryParseExact(targetDate.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
        {
            throw new ArgumentException("目标日期必须是有效的 yyyy-MM-dd 字符串。", nameof(targetDate));
        }

        var normalizedDate = targetDate.Trim();
        var (configuration, document, documentUrl, documentName) = await _contextLoader(cancellationToken);
        if (document is null)
            throw new GroupSubmissionExecutionException("DocumentUnconfigured", "尚未绑定目标文档，无法执行安全重试。");

        if (!string.IsNullOrWhiteSpace(documentId) &&
            !string.Equals(documentId.Trim(), document.Id, StringComparison.Ordinal))
        {
            throw new GroupSubmissionExecutionException("DocumentNotFound", "目标文档已变更，请回到桌面端刷新后重试。");
        }

        var allRuns = _runsStore.ReadAll();
        var sameDayRuns = allRuns
            .Where(r =>
                string.Equals(r.DocumentId?.Trim(), document.Id, StringComparison.Ordinal) &&
                string.Equals(r.TargetDate?.Trim(), normalizedDate, StringComparison.Ordinal))
            .ToArray();

        var configuredIds = configuration.Businesses
            .Select(b => b.Id)
            .ToHashSet(StringComparer.Ordinal);
        var requestedSet = requestedBusinessIds is { Length: > 0 }
            ? requestedBusinessIds
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => id.Trim())
                .Where(configuredIds.Contains)
                .ToHashSet(StringComparer.Ordinal)
            : null;

        var nowLocal = TimeZoneInfo.ConvertTime(_timeProvider.GetUtcNow(), _timeZone);
        var todayLocal = DateOnly.FromDateTime(nowLocal.DateTime);

        if (sameDayRuns.Length == 0)
        {
            var initialIds = requestedSet is not null
                ? requestedSet.ToArray()
                : null;
            if (initialIds is { Length: 0 })
                return BuildSkippedRecord(configuration, document, documentUrl, documentName, normalizedDate, _timeProvider.GetUtcNow());

            return await RunScheduledAttemptInternalAsync(
                configuration,
                document,
                documentUrl,
                documentName,
                normalizedDate,
                initialIds,
                triggerReason: "feishu_retry",
                scheduledDate: todayLocal,
                cancellationToken);
        }

        var derived = GroupSubmissionSameDayStateDeriver.Derive(
            document.Id,
            normalizedDate,
            sameDayRuns,
            IsItemRetryable,
            IsBlockingErrorRetryable);

        if (derived.IsCompleted)
        {
            var completedItems = derived.EffectiveItemsByBusinessId.Values.ToArray();
            var completedRecord = new GroupSubmissionRunRecord(
                RunId: $"run-{_timeProvider.GetUtcNow():yyyyMMddHHmmss}-{Guid.NewGuid():N}"[..31],
                PlanToken: string.Empty,
                ConfigurationRevision: configuration.Revision,
                DocumentId: document.Id,
                DocumentRevision: document.Revision,
                DocumentUrl: documentUrl,
                DocumentName: documentName,
                TargetDate: normalizedDate,
                BusinessDateMode: configuration.Rules.BusinessDateMode,
                ConflictPolicy: configuration.Rules.ConflictPolicy,
                Trigger: "scheduled",
                Status: "completed",
                StartedAt: _timeProvider.GetUtcNow().ToString("O", CultureInfo.InvariantCulture),
                FinishedAt: _timeProvider.GetUtcNow().ToString("O", CultureInfo.InvariantCulture),
                BlockingError: null,
                Summary: GroupSubmissionExecutionService.Summarize(completedItems),
                Diagnostics: new GroupSubmissionRunDiagnostics(false),
                Items: completedItems,
                UpdatedAt: _timeProvider.GetUtcNow().ToString("O", CultureInfo.InvariantCulture),
                FailureAttribution: null);
            ScheduledRunCompleted?.Invoke(completedRecord);
            ScheduledRunCompletedWithReason?.Invoke(completedRecord, "feishu_retry");
            return completedRecord;
        }

        var uncertainItemsToReconcile = derived.UncertainBusinessIds
            .Select(id => derived.EffectiveItemsByBusinessId[id])
            .ToArray();

        string[]? writeBusinessIds;
        if (derived.RetryableBusinessIds.Length > 0)
        {
            var safeIds = derived.RetryableBusinessIds
                .Where(configuredIds.Contains)
                .Where(id => requestedSet is null || requestedSet.Contains(id))
                .ToArray();
            writeBusinessIds = safeIds;
        }
        else if (derived.EffectiveItemsByBusinessId.Count == 0 && IsBlockingErrorRetryable(sameDayRuns[^1].BlockingError))
        {
            writeBusinessIds = requestedSet is not null ? requestedSet.ToArray() : null;
        }
        else
        {
            writeBusinessIds = [];
        }

        return await RunScheduledAttemptInternalAsync(
            configuration,
            document,
            documentUrl,
            documentName,
            normalizedDate,
            writeBusinessIds,
            triggerReason: "feishu_retry",
            scheduledDate: todayLocal,
            cancellationToken,
            uncertainItemsToReconcile);
    }

    public async Task<GroupSubmissionRunRecord> RunScheduledAttemptAsync(
        string? targetDate = null,
        string[]? businessIds = null,
        string triggerReason = "scheduled",
        CancellationToken cancellationToken = default)
    {
        var (configuration, document, documentUrl, documentName) = await _contextLoader(cancellationToken);
        if (document is null)
            throw new GroupSubmissionExecutionException("DocumentUnconfigured", "尚未绑定目标文档，无法执行自动填报。");

        var nowLocal = TimeZoneInfo.ConvertTime(_timeProvider.GetUtcNow(), _timeZone);
        var todayLocal = DateOnly.FromDateTime(nowLocal.DateTime);
        var resolvedTargetDate = string.IsNullOrWhiteSpace(targetDate)
            ? ResolveTargetDate(todayLocal, configuration.Rules.BusinessDateMode).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
            : targetDate.Trim();

        return await RunScheduledAttemptInternalAsync(
            configuration,
            document,
            documentUrl,
            documentName,
            resolvedTargetDate,
            businessIds,
            triggerReason,
            todayLocal,
            cancellationToken);
    }

    public GroupSubmissionMissedRunDetected? EvaluateMissedRun(
        GroupSubmissionConfigurationView configuration,
        GroupSubmissionDocument? document,
        DateTimeOffset? nowOverride = null)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        if (document is null || !configuration.Rules.Automatic)
            return null;

        var nowUtc = nowOverride ?? _timeProvider.GetUtcNow();
        var nowLocal = TimeZoneInfo.ConvertTime(nowUtc, _timeZone);
        var todayLocal = DateOnly.FromDateTime(nowLocal.DateTime);
        var rules = configuration.Rules;

        if (!rules.Weekdays.Contains((int)todayLocal.DayOfWeek))
            return null;

        var scheduledAt = ResolveLocalTimeOnDate(todayLocal, rules.Time);
        if (scheduledAt is null)
            return null;

        var alertAt = scheduledAt.Value.AddMinutes(Math.Max(0, rules.MissedRunAlertDelayMinutes));
        if (nowUtc < alertAt)
            return null;

        var targetDateText = ResolveTargetDate(todayLocal, rules.BusinessDateMode)
            .ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        var hasAnyRunForTargetDate = _runsStore.ReadAll().Any(run =>
            string.Equals(run.DocumentId?.Trim(), document.Id, StringComparison.Ordinal) &&
            string.Equals(run.TargetDate?.Trim(), targetDateText, StringComparison.Ordinal));

        if (hasAnyRunForTargetDate)
            return null;

        var scheduledDateText = todayLocal.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var dedupeKey = $"{document.Id}\0{scheduledDateText}";
        lock (_missedRunGate)
        {
            if (!_emittedMissedRuns.Add(dedupeKey))
                return null;
        }

        var evt = new GroupSubmissionMissedRunDetected(
            DocumentId: document.Id,
            TargetDate: targetDateText,
            ScheduledDate: scheduledDateText,
            ScheduledTime: rules.Time,
            DetectedAt: nowUtc);
        MissedRunDetected?.Invoke(evt);
        return evt;
    }

    private async Task<GroupSubmissionRunRecord> RunScheduledAttemptInternalAsync(
        GroupSubmissionConfigurationView configuration,
        GroupSubmissionDocument document,
        string? documentUrl,
        string? documentName,
        string targetDateText,
        string[]? businessIds,
        string triggerReason,
        DateOnly scheduledDate,
        CancellationToken cancellationToken,
        GroupSubmissionRunItem[]? uncertainItemsToReconcile = null)
    {
        var startedAt = _timeProvider.GetUtcNow();
        var startedIso = startedAt.ToString("O", CultureInfo.InvariantCulture);

        var claim = TryClaimScheduledSlot(
            configuration,
            document,
            documentUrl,
            documentName,
            targetDateText,
            startedAt,
            startedIso);
        if (!claim.Claimed)
        {
            return claim.ExistingRecord ?? BuildSkippedRecord(
                configuration,
                document,
                documentUrl,
                documentName,
                targetDateText,
                startedAt);
        }

        GroupSubmissionRunRecord record;
        try
        {
            try
            {
                record = await _exclusiveExecuteGate(async ct =>
                {
                    var hasConfiguredBusinesses = configuration.Businesses.Length > 0;
                    var configuredIds = hasConfiguredBusinesses
                        ? configuration.Businesses.Select(b => b.Id).ToHashSet(StringComparer.Ordinal)
                        : null;

                    var reconciledItems = new List<GroupSubmissionRunItem>();
                    if (uncertainItemsToReconcile is { Length: > 0 })
                    {
                        var reconcilableUncertain = new List<GroupSubmissionRunItem>();
                        foreach (var item in uncertainItemsToReconcile)
                        {
                            if (configuredIds is not null && !configuredIds.Contains(item.BusinessId))
                            {
                                var deletedResult = GroupSubmissionReconciler.ReconcileItem(item, currentPlanItem: null);
                                reconciledItems.Add(GroupSubmissionReconciler.ApplyReconciliation(item, deletedResult));
                            }
                            else
                            {
                                reconcilableUncertain.Add(item);
                            }
                        }

                        if (reconcilableUncertain.Count > 0)
                        {
                            // Strictly read-only preflight for uncertain items; NEVER pass this PlanToken to _executeRunAsync.
                            var reconcilePlan = await _prepareRunAsync(
                                new GroupSubmissionPrepareRunRequest(
                                    TargetDate: targetDateText,
                                    BusinessIds: reconcilableUncertain.Select(i => i.BusinessId).ToArray(),
                                    Trigger: "scheduled",
                                    DocumentId: document.Id),
                                configuration,
                                document,
                                documentUrl,
                                ct);

                            var planItemsById = reconcilePlan.Items.ToDictionary(p => p.BusinessId, StringComparer.Ordinal);
                            foreach (var item in reconcilableUncertain)
                            {
                                planItemsById.TryGetValue(item.BusinessId, out var currentPlanItem);
                                var reconciled = GroupSubmissionReconciler.ReconcileItem(item, currentPlanItem);
                                reconciledItems.Add(GroupSubmissionReconciler.ApplyReconciliation(item, reconciled));
                            }
                        }
                    }

                    var filteredWriteIds = configuredIds is not null && businessIds is not null
                        ? businessIds.Where(configuredIds.Contains).ToArray()
                        : businessIds;
                    GroupSubmissionRunRecord? writeRecord = null;
                    if (filteredWriteIds is null || filteredWriteIds.Length > 0)
                    {
                        var plan = await _prepareRunAsync(
                            new GroupSubmissionPrepareRunRequest(
                                TargetDate: targetDateText,
                                BusinessIds: filteredWriteIds,
                                Trigger: "scheduled",
                                DocumentId: document.Id),
                            configuration,
                            document,
                            documentUrl,
                            ct);

                        if (string.IsNullOrWhiteSpace(plan.PlanToken))
                        {
                            var finishedAt = _timeProvider.GetUtcNow();
                            writeRecord = BuildRecordFromPlan(
                                plan,
                                configuration.Revision,
                                document,
                                documentUrl,
                                documentName,
                                startedAt,
                                finishedAt);
                        }
                        else
                        {
                            // Scheduled runs never auto-overwrite conflicts; conflict_ask items become conflict_pending.
                            writeRecord = await _executeRunAsync(
                                new GroupSubmissionExecuteRunRequest(plan.PlanToken, ConflictDecisions: null),
                                ct);
                        }
                    }

                    return CombineReconciledAndWriteRecord(
                        reconciledItems,
                        writeRecord,
                        configuration,
                        document,
                        documentUrl,
                        documentName,
                        targetDateText,
                        startedAt,
                        _timeProvider.GetUtcNow());
                }, cancellationToken);
            }
            catch (Exception ex) when (IsBusyException(ex))
            {
                var finishedAt = _timeProvider.GetUtcNow();
                var finishedIso = finishedAt.ToString("O", CultureInfo.InvariantCulture);
                var blocking = new GroupSubmissionBlockingError("OperationBusy", ex.Message);
                record = new GroupSubmissionRunRecord(
                    RunId: $"run-{startedAt:yyyyMMddHHmmss}-{Guid.NewGuid():N}"[..31],
                    PlanToken: string.Empty,
                    ConfigurationRevision: configuration.Revision,
                    DocumentId: document.Id,
                    DocumentRevision: document.Revision,
                    DocumentUrl: documentUrl,
                    DocumentName: documentName,
                    TargetDate: targetDateText,
                    BusinessDateMode: configuration.Rules.BusinessDateMode,
                    ConflictPolicy: configuration.Rules.ConflictPolicy,
                    Trigger: "scheduled",
                    Status: "failed",
                    StartedAt: startedIso,
                    FinishedAt: finishedIso,
                    BlockingError: blocking,
                    Summary: new GroupSubmissionRunSummary(0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
                    Diagnostics: new GroupSubmissionRunDiagnostics(false),
                    Items: [],
                    UpdatedAt: finishedIso);
            }
        }
        catch
        {
            RestoreClaimedSlotOnUnhandledException(claim.ClaimedRunId, claim.PreviousStatus);
            throw;
        }

        var nowUtc = _timeProvider.GetUtcNow();
        var nextRetryAt = ComputeNextRetryAt(record, configuration.Rules, scheduledDate, nowUtc);
        var attempt = BuildAttempt(record, startedIso, triggerReason);

        var persisted = _runsStore.UpsertScheduledRun(record, attempt, nextRetryAt);
        ScheduledRunCompleted?.Invoke(persisted);
        ScheduledRunCompletedWithReason?.Invoke(persisted, triggerReason);
        return persisted;
    }

    private sealed record ScheduledSlotClaimResult(
        bool Claimed,
        string? ClaimedRunId,
        string? PreviousStatus,
        GroupSubmissionRunRecord? ExistingRecord);

    private ScheduledSlotClaimResult TryClaimScheduledSlot(
        GroupSubmissionConfigurationView configuration,
        GroupSubmissionDocument document,
        string? documentUrl,
        string? documentName,
        string targetDateText,
        DateTimeOffset startedAt,
        string startedIso)
    {
        using var mutex = new Mutex(initiallyOwned: false, name: BuildCrossProcessMutexName(_environmentName, document.Id));
        var acquired = false;
        try
        {
            try
            {
                acquired = mutex.WaitOne(CrossProcessMutexWaitTimeout);
            }
            catch (AbandonedMutexException)
            {
                acquired = true;
            }

            if (!acquired)
            {
                _diagnostic("group-submission-scheduled-slot-mutex-busy");
                return new ScheduledSlotClaimResult(false, null, null, null);
            }

            var existing = _runsStore.ReadAll().FirstOrDefault(r =>
                string.Equals(r.DocumentId?.Trim(), document.Id, StringComparison.Ordinal) &&
                string.Equals(r.TargetDate?.Trim(), targetDateText, StringComparison.Ordinal) &&
                string.Equals(r.Trigger, "scheduled", StringComparison.OrdinalIgnoreCase));

            if (existing is not null && (IsActiveRunning(existing, startedAt) || IsSucceededStatus(existing)))
            {
                _diagnostic($"group-submission-scheduled-slot-skipped:{existing.Status}");
                return new ScheduledSlotClaimResult(false, null, existing.Status, existing);
            }

            if (existing is null)
            {
                var placeholderId = $"run-{startedAt:yyyyMMddHHmmss}-{Guid.NewGuid():N}"[..31];
                var placeholder = new GroupSubmissionRunRecord(
                    RunId: placeholderId,
                    PlanToken: string.Empty,
                    ConfigurationRevision: configuration.Revision,
                    DocumentId: document.Id,
                    DocumentRevision: document.Revision,
                    DocumentUrl: documentUrl,
                    DocumentName: documentName,
                    TargetDate: targetDateText,
                    BusinessDateMode: configuration.Rules.BusinessDateMode,
                    ConflictPolicy: configuration.Rules.ConflictPolicy,
                    Trigger: "scheduled",
                    Status: "running",
                    StartedAt: startedIso,
                    FinishedAt: string.Empty,
                    BlockingError: null,
                    Summary: new GroupSubmissionRunSummary(0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
                    Diagnostics: new GroupSubmissionRunDiagnostics(false),
                    Items: [],
                    UpdatedAt: startedIso,
                    Attempts: []);
                _runsStore.Append(placeholder);
                return new ScheduledSlotClaimResult(true, placeholderId, null, null);
            }

            var previousStatus = existing.Status;
            _runsStore.Update(existing.RunId, current => current with
            {
                Status = "running",
                UpdatedAt = startedIso,
            });
            return new ScheduledSlotClaimResult(true, existing.RunId, previousStatus, existing);
        }
        finally
        {
            if (acquired)
            {
                try { mutex.ReleaseMutex(); }
                catch (ApplicationException) { }
            }
        }
    }

    private void RestoreClaimedSlotOnUnhandledException(string? claimedRunId, string? previousStatus)
    {
        if (string.IsNullOrWhiteSpace(claimedRunId))
            return;

        try
        {
            var fallbackStatus = string.IsNullOrWhiteSpace(previousStatus) ? "failed" : previousStatus;
            var nowIso = _timeProvider.GetUtcNow().ToString("O", CultureInfo.InvariantCulture);
            _runsStore.Update(claimedRunId, current =>
                string.Equals(current.Status, "running", StringComparison.OrdinalIgnoreCase)
                    ? current with { Status = fallbackStatus, UpdatedAt = nowIso }
                    : current);
        }
        catch
        {
        }
    }

    private static bool IsActiveRunning(GroupSubmissionRunRecord record, DateTimeOffset nowUtc)
    {
        if (!string.Equals(record.Status, "running", StringComparison.OrdinalIgnoreCase))
            return false;

        var rawTimestamp = string.IsNullOrWhiteSpace(record.UpdatedAt) ? record.StartedAt : record.UpdatedAt;
        if (!DateTimeOffset.TryParse(rawTimestamp, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var ts))
            return false;

        return nowUtc - ts <= StaleRunningThreshold;
    }

    private static bool IsSucceededStatus(GroupSubmissionRunRecord record) =>
        string.Equals(record.Status, "completed", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(record.Status, "succeeded", StringComparison.OrdinalIgnoreCase);

    private static GroupSubmissionRunRecord BuildSkippedRecord(
        GroupSubmissionConfigurationView configuration,
        GroupSubmissionDocument document,
        string? documentUrl,
        string? documentName,
        string targetDateText,
        DateTimeOffset nowUtc)
    {
        var iso = nowUtc.ToString("O", CultureInfo.InvariantCulture);
        return new GroupSubmissionRunRecord(
            RunId: $"run-{nowUtc:yyyyMMddHHmmss}-{Guid.NewGuid():N}"[..31],
            PlanToken: string.Empty,
            ConfigurationRevision: configuration.Revision,
            DocumentId: document.Id,
            DocumentRevision: document.Revision,
            DocumentUrl: documentUrl,
            DocumentName: documentName,
            TargetDate: targetDateText,
            BusinessDateMode: configuration.Rules.BusinessDateMode,
            ConflictPolicy: configuration.Rules.ConflictPolicy,
            Trigger: "scheduled",
            Status: "skipped",
            StartedAt: iso,
            FinishedAt: iso,
            BlockingError: null,
            Summary: new GroupSubmissionRunSummary(0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
            Diagnostics: new GroupSubmissionRunDiagnostics(false),
            Items: [],
            UpdatedAt: iso);
    }

    private string? ComputeNextRetryAt(
        GroupSubmissionRunRecord latestAttemptRecord,
        GroupSubmissionRules rules,
        DateOnly scheduledDate,
        DateTimeOffset nowUtc)
    {
        var sameDayRuns = _runsStore.ReadAll()
            .Where(r =>
                string.Equals(r.DocumentId?.Trim(), latestAttemptRecord.DocumentId?.Trim(), StringComparison.Ordinal) &&
                string.Equals(r.TargetDate?.Trim(), latestAttemptRecord.TargetDate?.Trim(), StringComparison.Ordinal))
            .Append(latestAttemptRecord)
            .ToArray();

        var derived = GroupSubmissionSameDayStateDeriver.Derive(
            latestAttemptRecord.DocumentId ?? string.Empty,
            latestAttemptRecord.TargetDate ?? string.Empty,
            sameDayRuns,
            IsItemRetryable,
            IsBlockingErrorRetryable);

        if (!derived.ShouldContinueRetry)
            return null;

        var cutoffUtc = ResolveInclusiveCutoffUtc(scheduledDate, rules.RetryUntil);
        if (cutoffUtc is null)
            return null;

        var candidate = nowUtc.AddMinutes(Math.Max(1, rules.RetryMinutes));
        if (candidate > cutoffUtc.Value)
            return null;

        return candidate.ToString("O", CultureInfo.InvariantCulture);
    }

    private static GroupSubmissionRunRecord CombineReconciledAndWriteRecord(
        List<GroupSubmissionRunItem> reconciledItems,
        GroupSubmissionRunRecord? writeRecord,
        GroupSubmissionConfigurationView configuration,
        GroupSubmissionDocument document,
        string? documentUrl,
        string? documentName,
        string targetDateText,
        DateTimeOffset startedAt,
        DateTimeOffset finishedAt)
    {
        if (reconciledItems.Count == 0 && writeRecord is not null)
            return writeRecord;

        var combinedItems = new List<GroupSubmissionRunItem>(reconciledItems.Count + (writeRecord?.Items.Length ?? 0));
        var seenIds = new HashSet<string>(StringComparer.Ordinal);

        if (writeRecord is not null)
        {
            foreach (var item in writeRecord.Items)
            {
                if (seenIds.Add(item.BusinessId))
                    combinedItems.Add(item);
            }
        }

        foreach (var item in reconciledItems)
        {
            if (seenIds.Add(item.BusinessId))
                combinedItems.Add(item);
        }

        var itemsArray = combinedItems.ToArray();
        var summary = GroupSubmissionExecutionService.Summarize(itemsArray);
        var rawBlockingError = writeRecord?.BlockingError;
        var effectiveBlocking = summary.Uncertain == 0 && summary.Failed == 0 && rawBlockingError is null
            ? null
            : rawBlockingError;
        var overallStatus = GroupSubmissionExecutionService.DeriveOverallStatus(summary, effectiveBlocking);
        var attribution = string.Equals(overallStatus, "completed", StringComparison.Ordinal)
            ? null
            : GroupSubmissionSameDayStateDeriver.BuildFailureAttribution(itemsArray, effectiveBlocking);

        if (writeRecord is not null)
        {
            return writeRecord with
            {
                Status = overallStatus,
                BlockingError = effectiveBlocking,
                Summary = summary,
                Items = itemsArray,
                FailureAttribution = attribution,
            };
        }

        var startedIso = startedAt.ToString("O", CultureInfo.InvariantCulture);
        var finishedIso = finishedAt.ToString("O", CultureInfo.InvariantCulture);
        return new GroupSubmissionRunRecord(
            RunId: $"run-{startedAt:yyyyMMddHHmmss}-{Guid.NewGuid():N}"[..31],
            PlanToken: string.Empty,
            ConfigurationRevision: configuration.Revision,
            DocumentId: document.Id,
            DocumentRevision: document.Revision,
            DocumentUrl: documentUrl,
            DocumentName: documentName,
            TargetDate: targetDateText,
            BusinessDateMode: configuration.Rules.BusinessDateMode,
            ConflictPolicy: configuration.Rules.ConflictPolicy,
            Trigger: "scheduled",
            Status: overallStatus,
            StartedAt: startedIso,
            FinishedAt: finishedIso,
            BlockingError: effectiveBlocking,
            Summary: summary,
            Diagnostics: new GroupSubmissionRunDiagnostics(false),
            Items: itemsArray,
            UpdatedAt: finishedIso,
            FailureAttribution: attribution);
    }

    private static GroupSubmissionRunAttempt BuildAttempt(
        GroupSubmissionRunRecord record,
        string startedIso,
        string triggerReason)
    {
        var written = record.Items
            .Where(item => string.Equals(item.Status, "completed", StringComparison.Ordinal))
            .Select(item => item.BusinessName)
            .ToArray();

        var pending = record.Items
            .Where(item => item.Status is "missing_data" or "conflict_pending" or "failed" or "blocked" or "uncertain")
            .Select(item => item.BusinessName)
            .ToArray();

        return new GroupSubmissionRunAttempt(
            AttemptIndex: 1,
            StartedAt: startedIso,
            FinishedAt: record.FinishedAt,
            TriggerReason: triggerReason,
            WrittenItems: written,
            PendingItems: pending,
            BlockingError: record.BlockingError);
    }

    private static GroupSubmissionRunRecord BuildRecordFromPlan(
        GroupSubmissionPrepareRunResult plan,
        long configurationRevision,
        GroupSubmissionDocument document,
        string? documentUrl,
        string? documentName,
        DateTimeOffset startedAt,
        DateTimeOffset finishedAt)
    {
        var startedIso = startedAt.ToString("O", CultureInfo.InvariantCulture);
        var finishedIso = finishedAt.ToString("O", CultureInfo.InvariantCulture);

        var items = plan.Items.Select(item =>
        {
            var status = item.Status switch
            {
                "already_same" => "already_same",
                "missing_data" => "missing_data",
                "conflict" => string.Equals(item.Action, "ask_overwrite", StringComparison.Ordinal)
                    ? "conflict_pending"
                    : "skipped",
                _ => "blocked",
            };

            return new GroupSubmissionRunItem(
                BusinessId: item.BusinessId,
                BusinessName: item.BusinessName,
                Status: status,
                ConflictDecision: null,
                AuthorizedAt: null,
                ValueText: item.SourceValue?.Text,
                NumericValue: item.SourceValue?.RawNumber,
                Target: item.Target,
                ExistingBefore: item.Existing,
                VerifiedAfter: null,
                OriginalFingerprint: item.OriginalFingerprint,
                WriteStage: null,
                ErrorCode: item.Reason?.Code,
                ErrorMessage: item.Reason?.Message);
        }).ToArray();

        var summary = GroupSubmissionExecutionService.Summarize(items);
        var overallStatus = GroupSubmissionExecutionService.DeriveOverallStatus(summary, plan.BlockingError);

        return new GroupSubmissionRunRecord(
            RunId: $"run-{startedAt:yyyyMMddHHmmss}-{Guid.NewGuid():N}"[..31],
            PlanToken: plan.PlanToken ?? string.Empty,
            ConfigurationRevision: configurationRevision,
            DocumentId: document.Id,
            DocumentRevision: document.Revision,
            DocumentUrl: plan.Document?.DocumentUrl ?? documentUrl,
            DocumentName: plan.Document?.DocumentName ?? documentName,
            TargetDate: plan.TargetDate,
            BusinessDateMode: plan.BusinessDateMode,
            ConflictPolicy: plan.ConflictPolicy,
            Trigger: "scheduled",
            Status: overallStatus,
            StartedAt: startedIso,
            FinishedAt: finishedIso,
            BlockingError: plan.BlockingError,
            Summary: summary,
            Diagnostics: new GroupSubmissionRunDiagnostics(false),
            Items: items,
            UpdatedAt: finishedIso);
    }

    private static bool IsBusyException(Exception ex) =>
        ex is TencentOperationBusyException ||
        (ex is GroupSubmissionExecutionException gex && gex.Code is "OperationBusy" or "ProfileBusy" or "PlanExecuting" or "RecorderBusy") ||
        (ex is InvalidOperationException && string.Equals(ex.Message, "该操作正在进行中，请等待完成。", StringComparison.Ordinal));

    private DateOnly ResolveRunScheduledDate(GroupSubmissionRunRecord run, DateOnly fallback)
    {
        if (DateTimeOffset.TryParse(run.StartedAt, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var started))
            return DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(started, _timeZone).DateTime);
        return fallback;
    }

    private DateTimeOffset? ResolveInclusiveCutoffUtc(DateOnly date, string timeText) =>
        ResolveLocalTimeOnDate(date, timeText)?.AddSeconds(59).AddMilliseconds(999);

    private DateTimeOffset? ResolveLocalTimeOnDate(DateOnly date, string timeText)
    {
        if (!TimeOnly.TryParseExact(timeText, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var time))
            return null;

        var local = date.ToDateTime(time);
        if (_timeZone.IsInvalidTime(local))
            return null;

        var offset = _timeZone.IsAmbiguousTime(local)
            ? _timeZone.GetAmbiguousTimeOffsets(local).Max()
            : _timeZone.GetUtcOffset(local);
        return new DateTimeOffset(local, offset);
    }

    private static DateOnly ResolveTargetDate(DateOnly localDate, string businessDateMode) =>
        string.Equals(businessDateMode, "today", StringComparison.OrdinalIgnoreCase)
            ? localDate
            : localDate.AddDays(-1);
}
