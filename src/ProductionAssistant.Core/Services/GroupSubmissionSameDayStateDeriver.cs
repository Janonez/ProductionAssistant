using System.Globalization;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed record GroupSubmissionSameDayDerivedState(
    string DocumentId,
    string TargetDate,
    bool IsCompleted,
    string EffectiveStatus,
    IReadOnlyDictionary<string, GroupSubmissionRunItem> EffectiveItemsByBusinessId,
    string[] RetryableBusinessIds,
    string[] UncertainBusinessIds,
    bool ShouldContinueRetry,
    GroupSubmissionFailureAttribution? FailureAttribution);

/// <summary>
/// Pure read-time state deriver across all same-day runs (manual + scheduled)
/// and pure-Chinese 3-category failure attribution builder.
/// </summary>
public static class GroupSubmissionSameDayStateDeriver
{
    public static GroupSubmissionFailureAttribution? BuildFailureAttribution(
        IEnumerable<GroupSubmissionRunItem> items,
        GroupSubmissionBlockingError? blockingError = null)
    {
        ArgumentNullException.ThrowIfNull(items);

        var pendingNames = new List<string>();
        var pendingLabels = new List<string>();
        var notWrittenNames = new List<string>();
        var notWrittenLabels = new List<string>();
        var preWriteNames = new List<string>();
        var preWriteLabels = new List<string>();

        var seenPending = new HashSet<string>(StringComparer.Ordinal);
        var seenNotWritten = new HashSet<string>(StringComparer.Ordinal);
        var seenPreWrite = new HashSet<string>(StringComparer.Ordinal);

        foreach (var item in items)
        {
            if (item.Status is "completed" or "already_same" or "skipped")
                continue;

            var name = string.IsNullOrWhiteSpace(item.BusinessName) ? item.BusinessId : item.BusinessName.Trim();
            var label = FormatDisplayLabel(name, item.Target?.Address);

            if (string.Equals(item.Status, "uncertain", StringComparison.Ordinal))
            {
                if (seenPending.Add(name))
                    pendingNames.Add(name);
                if (!pendingLabels.Contains(label, StringComparer.Ordinal))
                    pendingLabels.Add(label);
                continue;
            }

            if (string.Equals(item.Status, "failed", StringComparison.Ordinal) &&
                (string.Equals(item.ErrorCode, "AbortedAfterUncertainWrite", StringComparison.Ordinal) ||
                 string.Equals(item.RawErrorCode, "AbortedAfterUncertainWrite", StringComparison.Ordinal)))
            {
                if (seenNotWritten.Add(name))
                    notWrittenNames.Add(name);
                if (!notWrittenLabels.Contains(label, StringComparer.Ordinal))
                    notWrittenLabels.Add(label);
                continue;
            }

            if (seenPreWrite.Add(name))
                preWriteNames.Add(name);
            if (!preWriteLabels.Contains(label, StringComparer.Ordinal))
                preWriteLabels.Add(label);
        }

        if (pendingNames.Count == 0 && notWrittenNames.Count == 0 && preWriteNames.Count == 0)
        {
            if (blockingError is null)
                return null;

            return new GroupSubmissionFailureAttribution(
                PendingVerificationItems: [],
                NotWrittenItems: [],
                PreWriteFailedItems: [],
                SummaryText: "写入前校验或连接受阻，本次未完成填报，请稍后重试或检查文档连接状态。");
        }

        var parts = new List<string>(3);
        if (pendingLabels.Count > 0)
            parts.Add($"待核实项：{string.Join("、", pendingLabels)}");
        if (notWrittenLabels.Count > 0)
            parts.Add($"未填报项：{string.Join("、", notWrittenLabels)}");
        if (preWriteLabels.Count > 0)
            parts.Add($"写入前失败项：{string.Join("、", preWriteLabels)}");

        return new GroupSubmissionFailureAttribution(
            PendingVerificationItems: pendingNames.ToArray(),
            NotWrittenItems: notWrittenNames.ToArray(),
            PreWriteFailedItems: preWriteNames.ToArray(),
            SummaryText: string.Join("；", parts));
    }

    public static GroupSubmissionSameDayDerivedState Derive(
        string documentId,
        string targetDate,
        IEnumerable<GroupSubmissionRunRecord> allRuns,
        Func<GroupSubmissionRunItem, bool> isItemRetryable,
        Func<GroupSubmissionBlockingError?, bool>? isBlockingErrorRetryable = null)
    {
        ArgumentNullException.ThrowIfNull(allRuns);
        ArgumentNullException.ThrowIfNull(isItemRetryable);

        var normalizedDocId = documentId?.Trim() ?? string.Empty;
        var normalizedDate = targetDate?.Trim() ?? string.Empty;

        var sameDayRuns = allRuns
            .Where(r =>
                string.Equals(r.DocumentId?.Trim(), normalizedDocId, StringComparison.Ordinal) &&
                string.Equals(r.TargetDate?.Trim(), normalizedDate, StringComparison.Ordinal) &&
                !(string.Equals(r.Status, "running", StringComparison.OrdinalIgnoreCase) &&
                  r.Items.Length == 0 &&
                  r.BlockingError is null))
            .Select(r => (Run: r, Ticks: ResolveSortTicks(r)))
            .OrderBy(x => x.Ticks)
            .ThenBy(x => x.Run.RunId, StringComparer.Ordinal)
            .Select(x => x.Run)
            .ToArray();

        var effectiveItems = new Dictionary<string, GroupSubmissionRunItem>(StringComparer.Ordinal);
        var orderedIds = new List<string>();
        GroupSubmissionBlockingError? latestBlockingError = null;
        string? latestRunStatus = null;

        foreach (var run in sameDayRuns)
        {
            latestBlockingError = run.BlockingError;
            latestRunStatus = run.Status;

            foreach (var item in run.Items)
            {
                if (string.IsNullOrWhiteSpace(item.BusinessId))
                    continue;

                if (!effectiveItems.TryGetValue(item.BusinessId, out var existing))
                {
                    effectiveItems[item.BusinessId] = item;
                    orderedIds.Add(item.BusinessId);
                    continue;
                }

                if (IsConverged(existing))
                {
                    // Protect already-converged items from regressing; allow completed to supersede already_same.
                    if (string.Equals(item.Status, "completed", StringComparison.Ordinal) ||
                        (string.Equals(item.Status, "already_same", StringComparison.Ordinal) &&
                         string.Equals(existing.Status, "already_same", StringComparison.Ordinal)))
                    {
                        effectiveItems[item.BusinessId] = item;
                    }
                    continue;
                }

                effectiveItems[item.BusinessId] = item;
            }
        }

        var orderedItems = orderedIds.Select(id => effectiveItems[id]).ToArray();
        var retryableIds = orderedItems
            .Where(isItemRetryable)
            .Select(i => i.BusinessId)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        var uncertainIds = orderedItems
            .Where(i => string.Equals(i.Status, "uncertain", StringComparison.Ordinal))
            .Select(i => i.BusinessId)
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        var completedCount = 0;
        var alreadySameCount = 0;
        var conflictPendingCount = 0;
        var skippedCount = 0;
        var missingDataCount = 0;
        var blockedCount = 0;
        var failedCount = 0;
        var uncertainCount = 0;

        foreach (var item in orderedItems)
        {
            switch (item.Status)
            {
                case "completed":
                    completedCount++;
                    break;
                case "already_same":
                    alreadySameCount++;
                    break;
                case "conflict_pending":
                    conflictPendingCount++;
                    break;
                case "skipped":
                    skippedCount++;
                    break;
                case "missing_data":
                    missingDataCount++;
                    break;
                case "failed":
                    failedCount++;
                    break;
                case "uncertain":
                    uncertainCount++;
                    break;
                default:
                    blockedCount++;
                    break;
            }
        }

        var effectiveBlockingError = uncertainCount == 0 && failedCount == 0 && orderedItems.Length > 0 &&
                                     conflictPendingCount == 0 && missingDataCount == 0 && blockedCount == 0
            ? null
            : latestBlockingError;

        var isCompleted = orderedItems.Length > 0 &&
                          effectiveBlockingError is null &&
                          uncertainCount == 0 &&
                          failedCount == 0 &&
                          conflictPendingCount == 0 &&
                          missingDataCount == 0 &&
                          blockedCount == 0;

        string effectiveStatus;
        if (orderedItems.Length == 0)
        {
            effectiveStatus = effectiveBlockingError is not null
                ? "blocked"
                : string.IsNullOrWhiteSpace(latestRunStatus) ? "blocked" : latestRunStatus;
        }
        else if (uncertainCount > 0)
        {
            effectiveStatus = "uncertain";
        }
        else if (failedCount > 0)
        {
            effectiveStatus = completedCount > 0 || alreadySameCount > 0 ? "partial" : "failed";
        }
        else if (effectiveBlockingError is not null)
        {
            effectiveStatus = completedCount > 0 || alreadySameCount > 0 ? "partial" : "blocked";
        }
        else if (conflictPendingCount > 0 || missingDataCount > 0 || (blockedCount > 0 && completedCount > 0))
        {
            effectiveStatus = "partial";
        }
        else if (blockedCount > 0 && completedCount == 0 && alreadySameCount == 0 && skippedCount == 0 && missingDataCount == 0)
        {
            effectiveStatus = "blocked";
        }
        else
        {
            effectiveStatus = "completed";
        }

        var shouldContinueRetry = !isCompleted &&
                                  (retryableIds.Length > 0 ||
                                   (orderedItems.Length == 0 &&
                                    effectiveBlockingError is not null &&
                                    (isBlockingErrorRetryable?.Invoke(effectiveBlockingError) ?? false)));

        var attribution = isCompleted
            ? null
            : BuildFailureAttribution(orderedItems, effectiveBlockingError);

        return new GroupSubmissionSameDayDerivedState(
            DocumentId: normalizedDocId,
            TargetDate: normalizedDate,
            IsCompleted: isCompleted,
            EffectiveStatus: effectiveStatus,
            EffectiveItemsByBusinessId: effectiveItems,
            RetryableBusinessIds: retryableIds,
            UncertainBusinessIds: uncertainIds,
            ShouldContinueRetry: shouldContinueRetry,
            FailureAttribution: attribution);
    }

    private static bool IsConverged(GroupSubmissionRunItem item) =>
        item.Status is "completed" or "already_same";

    private static string FormatDisplayLabel(string businessName, string? address)
    {
        if (string.IsNullOrWhiteSpace(address))
            return businessName;

        return $"{businessName}（{address.Trim()}）";
    }

    private static long ResolveSortTicks(GroupSubmissionRunRecord run)
    {
        foreach (var raw in new[] { run.UpdatedAt, run.FinishedAt, run.StartedAt })
        {
            if (!string.IsNullOrWhiteSpace(raw) &&
                DateTimeOffset.TryParse(raw, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed))
            {
                return parsed.UtcTicks;
            }
        }

        return 0L;
    }
}
