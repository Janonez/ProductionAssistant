using System.Text.RegularExpressions;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public static partial class GroupSubmissionNotificationDispatcher
{
    [GeneratedRegex(@"\b(LOCAL_COMMIT|PRE_INPUT|CLOUD_SYNC|RELOAD_VERIFY|WriteStateUncertain|AbortedAfterUncertainWrite|LocalCommitMismatch|LocalCommitTimeout|CloudSyncTimeout|ReloadVerifyFailed|MissingData|rawErrorCode|rawErrorMessage)\b", RegexOptions.IgnoreCase)]
    private static partial Regex TechnicalJargonPattern();

    public static Task NotifyMissedRunAsync(
        NotificationService notificationService,
        GroupSubmissionMissedRunDetected missedRun,
        CancellationToken cancellationToken = default) =>
        NotifyMissedRunAsync(notificationService, missedRun, stateStore: null, forceNotify: false, timeProvider: null, cancellationToken);

    public static async Task NotifyMissedRunAsync(
        NotificationService notificationService,
        GroupSubmissionMissedRunDetected missedRun,
        GroupSubmissionNotificationStateStore? stateStore,
        bool forceNotify = false,
        TimeProvider? timeProvider = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(notificationService);
        ArgumentNullException.ThrowIfNull(missedRun);

        var resolvedStore = stateStore ?? new GroupSubmissionNotificationStateStore();
        var utcNow = (timeProvider ?? TimeProvider.System).GetUtcNow();
        var fingerprint = BuildFingerprint("missed_run", attribution: null, blockingCategory: "missed", canRetry: true);

        if (!resolvedStore.ShouldSendAlert(missedRun.DocumentId, missedRun.TargetDate, fingerprint, forceNotify))
            return;

        var body = string.Join("\n",
            $"**业务日期**：{missedRun.TargetDate}",
            $"**计划时间**：{missedRun.ScheduledDate} {missedRun.ScheduledTime}",
            "**原因**：已超过计划执行宽限期但今日尚无自动填报记录，请检查桌面端状态或点击下方立即重试。");

        var sendResult = await notificationService.NotifyCardAsync(
            NotificationEvents.GroupSubmissionMissedRun,
            "集团填报未按时运行",
            body,
            levelOverride: "warning",
            retryAction: new FeishuRetryAction("group_submission_retry", missedRun.DocumentId, missedRun.TargetDate),
            cancellationToken);

        if (sendResult.Succeeded && sendResult.Attempts > 0)
            resolvedStore.RecordAlertSent(missedRun.DocumentId, missedRun.TargetDate, "missed_run", fingerprint, utcNow);
    }

    public static Task NotifyScheduledRunAsync(
        NotificationService notificationService,
        GroupSubmissionRunRecord run,
        CancellationToken cancellationToken = default) =>
        NotifyScheduledRunAsync(notificationService, run, stateStore: null, forceNotify: false, timeProvider: null, cancellationToken);

    public static async Task NotifyScheduledRunAsync(
        NotificationService notificationService,
        GroupSubmissionRunRecord run,
        GroupSubmissionNotificationStateStore? stateStore,
        bool forceNotify = false,
        TimeProvider? timeProvider = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(notificationService);
        ArgumentNullException.ThrowIfNull(run);

        var resolvedStore = stateStore ?? new GroupSubmissionNotificationStateStore();
        var utcNow = (timeProvider ?? TimeProvider.System).GetUtcNow();

        if (IsLoginRequired(run))
        {
            var fingerprint = BuildFingerprint("login_required", attribution: null, blockingCategory: "login", canRetry: false);
            if (!resolvedStore.ShouldSendAlert(run.DocumentId, run.TargetDate, fingerprint, forceNotify))
                return;

            var body = string.Join("\n",
                $"**业务日期**：{run.TargetDate}",
                "**原因**：腾讯文档登录状态已失效。",
                "请回到桌面端重新扫码登录腾讯文档后重试。");

            var res = await notificationService.NotifyCardAsync(
                NotificationEvents.WeChatDocumentLoginRequired,
                "需要重新登录",
                body,
                levelOverride: "error",
                retryAction: null,
                cancellationToken);
            if (res.Succeeded && res.Attempts > 0)
                resolvedStore.RecordAlertSent(run.DocumentId, run.TargetDate, "login_required", fingerprint, utcNow);
            return;
        }

        var attribution = run.FailureAttribution
            ?? GroupSubmissionSameDayStateDeriver.BuildFailureAttribution(run.Items, run.BlockingError);

        if (IsUncertain(run))
        {
            var retryableIds = GroupSubmissionRetryEngine.GetRetryableBusinessIds(run);
            var canRetry = retryableIds.Length > 0;
            var fingerprint = BuildFingerprint("uncertain", attribution, ClassifyBlockingCategory(run.BlockingError), canRetry);
            if (!resolvedStore.ShouldSendAlert(run.DocumentId, run.TargetDate, fingerprint, forceNotify))
                return;

            var lines = new List<string> { $"**业务日期**：{run.TargetDate}" };
            AppendAttributionLines(lines, attribution, fallbackLabel: "部分业务项");
            lines.Add(canRetry
                ? "点击下方按钮将先只读核对表格状态（绝不自动重填待核实项），并仅安全补填确认未填报且为空的指标。"
                : "请回到桌面端点击「核实并补填」对照表格确认结果，系统已禁止自动重填。");

            var res = await notificationService.NotifyCardAsync(
                NotificationEvents.GroupSubmissionUncertain,
                "集团填报结果不确定",
                string.Join("\n", lines),
                levelOverride: "warning",
                retryAction: canRetry
                    ? new FeishuRetryAction("group_submission_retry", run.DocumentId, run.TargetDate, retryableIds)
                    : null,
                cancellationToken);
            if (res.Succeeded && res.Attempts > 0)
                resolvedStore.RecordAlertSent(run.DocumentId, run.TargetDate, "uncertain", fingerprint, utcNow);
            return;
        }

        if (string.Equals(run.Status, "failed", StringComparison.Ordinal))
        {
            var retryableIds = GroupSubmissionRetryEngine.GetRetryableBusinessIds(run);
            var canRetry = retryableIds.Length > 0 ||
                           (run.Items.Length == 0 && GroupSubmissionRetryEngine.IsBlockingErrorRetryable(run.BlockingError));
            var fingerprint = BuildFingerprint("failed", attribution, ClassifyBlockingCategory(run.BlockingError), canRetry);
            if (!resolvedStore.ShouldSendAlert(run.DocumentId, run.TargetDate, fingerprint, forceNotify))
                return;

            var title = IsDataFetchFailure(run) ? "集团填报取数失败" : "集团填报写入失败";
            var lines = new List<string> { $"**业务日期**：{run.TargetDate}" };
            if (attribution is not null &&
                (attribution.PendingVerificationItems.Length > 0 ||
                 attribution.NotWrittenItems.Length > 0 ||
                 attribution.PreWriteFailedItems.Length > 0))
            {
                AppendAttributionLines(lines, attribution, fallbackLabel: null);
            }
            else
            {
                var rawReason = run.BlockingError?.Message
                    ?? run.Items.FirstOrDefault(item => !string.IsNullOrWhiteSpace(item.ErrorMessage))?.ErrorMessage;
                var reason = SanitizeBusinessReason(rawReason, run.BlockingError?.Code, "自动填报未能完成，请检查后重试。");
                lines.Add($"**原因**：{reason}");
            }

            lines.Add(canRetry
                ? "可点击下方按钮立即安全重试。"
                : "该异常需要人工处理（如数据源重新绑定或配置修正），请回到桌面端查看。");

            var res = await notificationService.NotifyCardAsync(
                NotificationEvents.GroupSubmissionFetchFailed,
                title,
                string.Join("\n", lines),
                levelOverride: "error",
                retryAction: canRetry
                    ? new FeishuRetryAction("group_submission_retry", run.DocumentId, run.TargetDate, retryableIds)
                    : null,
                cancellationToken);
            if (res.Succeeded && res.Attempts > 0)
                resolvedStore.RecordAlertSent(run.DocumentId, run.TargetDate, "failed", fingerprint, utcNow);
            return;
        }

        if (string.Equals(run.Status, "partial", StringComparison.Ordinal))
        {
            var retryableIds = GroupSubmissionRetryEngine.GetRetryableBusinessIds(run);
            var canRetry = retryableIds.Length > 0;
            var fingerprint = BuildFingerprint("partial", attribution, ClassifyBlockingCategory(run.BlockingError), canRetry);
            if (!resolvedStore.ShouldSendAlert(run.DocumentId, run.TargetDate, fingerprint, forceNotify))
                return;

            var lines = new List<string>
            {
                $"**业务日期**：{run.TargetDate}",
                $"**已写入**：{run.Summary.Completed} 项 · **已一致**：{run.Summary.AlreadySame} 项 · **待处理**：{run.Summary.MissingData + run.Summary.ConflictPending + run.Summary.Failed + run.Summary.Blocked} 项"
            };
            AppendAttributionLines(lines, attribution, fallbackLabel: null);
            lines.Add(canRetry
                ? "存在可重试的缺数或未填报项，可点击下方按钮立即安全重试。"
                : "剩余待处理项为冲突或需人工介入项，请回到桌面端处理。");

            var res = await notificationService.NotifyCardAsync(
                NotificationEvents.GroupSubmissionPartial,
                "集团填报部分完成",
                string.Join("\n", lines),
                levelOverride: "warning",
                retryAction: canRetry
                    ? new FeishuRetryAction("group_submission_retry", run.DocumentId, run.TargetDate, retryableIds)
                    : null,
                cancellationToken);
            if (res.Succeeded && res.Attempts > 0)
                resolvedStore.RecordAlertSent(run.DocumentId, run.TargetDate, "partial", fingerprint, utcNow);
            return;
        }

        if (string.Equals(run.Status, "completed", StringComparison.Ordinal))
        {
            if (resolvedStore.TryConsumeRecovery(run.DocumentId, run.TargetDate, utcNow))
            {
                var recoveryBody = string.Join("\n",
                    $"**业务日期**：{run.TargetDate}",
                    $"**结果**：共 {run.Summary.Total} 项（写入 {run.Summary.Completed} 项，已一致 {run.Summary.AlreadySame} 项），此前告警项已全部完成。");

                await notificationService.NotifyCardAsync(
                    NotificationEvents.TaskSucceeded,
                    "集团填报已恢复完成",
                    recoveryBody,
                    levelOverride: "info",
                    retryAction: null,
                    cancellationToken,
                    ignoreRuleToggle: true);
                return;
            }

            var body = string.Join("\n",
                $"**业务日期**：{run.TargetDate}",
                $"**结果**：共 {run.Summary.Total} 项（写入 {run.Summary.Completed} 项，已一致 {run.Summary.AlreadySame} 项）");

            await notificationService.NotifyCardAsync(
                NotificationEvents.TaskSucceeded,
                "集团填报执行成功",
                body,
                levelOverride: "info",
                retryAction: null,
                cancellationToken);
        }
    }

    internal static string BuildFingerprint(
        string alertKind,
        GroupSubmissionFailureAttribution? attribution,
        string blockingCategory,
        bool canRetry)
    {
        var pending = attribution is null
            ? string.Empty
            : string.Join(",", attribution.PendingVerificationItems.OrderBy(x => x, StringComparer.Ordinal));
        var notWritten = attribution is null
            ? string.Empty
            : string.Join(",", attribution.NotWrittenItems.OrderBy(x => x, StringComparer.Ordinal));
        var preWrite = attribution is null
            ? string.Empty
            : string.Join(",", attribution.PreWriteFailedItems.OrderBy(x => x, StringComparer.Ordinal));

        return $"{alertKind}|{pending}|{notWritten}|{preWrite}|{blockingCategory}|{(canRetry ? "1" : "0")}";
    }

    private static void AppendAttributionLines(
        List<string> lines,
        GroupSubmissionFailureAttribution? attribution,
        string? fallbackLabel)
    {
        if (attribution is null)
        {
            if (!string.IsNullOrWhiteSpace(fallbackLabel))
                lines.Add($"**待核实项**：{fallbackLabel}");
            return;
        }

        if (attribution.PendingVerificationItems.Length > 0)
            lines.Add($"**待核实项**：{string.Join("、", attribution.PendingVerificationItems)}");
        if (attribution.NotWrittenItems.Length > 0)
            lines.Add($"**未填报项**：{string.Join("、", attribution.NotWrittenItems)}");
        if (attribution.PreWriteFailedItems.Length > 0)
            lines.Add($"**写入前失败项**：{string.Join("、", attribution.PreWriteFailedItems)}");
    }

    private static string ClassifyBlockingCategory(GroupSubmissionBlockingError? blockingError)
    {
        var code = blockingError?.Code?.Trim();
        if (string.IsNullOrWhiteSpace(code))
            return "none";
        if (code is "LoginRequired" or "AccountLoginRequired")
            return "login";
        if (code is "CatalogUnavailable" or "DataFetchFailed" or "DataSourceNeedsRebind")
            return "catalog";
        if (code is "AccessDenied" or "DocumentReadOnly" or "CellProtected" or "PermissionDenied" or "PermissionUnverified")
            return "permission";
        if (code is "OperationBusy" or "ProfileBusy" or "PlanExecuting" or "RecorderBusy")
            return "busy";
        return "write";
    }

    private static bool IsDataFetchFailure(GroupSubmissionRunRecord run)
    {
        if (run.BlockingError?.Code is "CatalogUnavailable" or "DataFetchFailed" or "DataSourceNeedsRebind")
            return true;

        return run.Items.Length > 0 &&
               run.Items.All(item => item.ErrorCode is "CatalogUnavailable" or "DataFetchFailed" or "DataSourceNeedsRebind" or "MissingData");
    }

    private static string SanitizeBusinessReason(string? rawReason, string? errorCode, string fallback)
    {
        if (!string.IsNullOrWhiteSpace(rawReason) && !TechnicalJargonPattern().IsMatch(rawReason))
            return rawReason.Trim();

        return errorCode?.Trim() switch
        {
            "CatalogUnavailable" or "DataFetchFailed" => "无法连接数据源目录或读取业务数据，请检查数据库连接后重试。",
            "DataSourceNeedsRebind" => "数据表或字段已变更，无法自动恢复，请回到桌面端重新绑定数据来源。",
            "LocalCommitMismatch" => "表格当前仍为原值，本次未写入成功。",
            "AbortedAfterUncertainWrite" => "前序指标结果待确认，后续指标已安全中止且未写入。",
            "WriteStateUncertain" => "写入结果未能确认，请对照表格核实。",
            "OperationBusy" or "ProfileBusy" or "PlanExecuting" or "RecorderBusy" => "当前有其他表格操作正在进行，请稍后重试。",
            _ => fallback
        };
    }

    private static bool IsLoginRequired(GroupSubmissionRunRecord run)
    {
        if (run.BlockingError?.Code is "LoginRequired" or "AccountLoginRequired")
            return true;
        return run.Items.Any(item => item.ErrorCode is "LoginRequired" or "AccountLoginRequired");
    }

    private static bool IsUncertain(GroupSubmissionRunRecord run)
    {
        if (string.Equals(run.Status, "uncertain", StringComparison.Ordinal))
            return true;
        if (string.Equals(run.BlockingError?.Code, "WriteStateUncertain", StringComparison.Ordinal))
            return true;
        return run.Items.Any(item =>
            string.Equals(item.Status, "uncertain", StringComparison.Ordinal) ||
            string.Equals(item.ErrorCode, "WriteStateUncertain", StringComparison.Ordinal));
    }
}
