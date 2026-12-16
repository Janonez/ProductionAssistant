using System.Globalization;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public static class GroupSubmissionNotificationDispatcher
{
    public static async Task NotifyMissedRunAsync(
        NotificationService notificationService,
        GroupSubmissionMissedRunDetected missedRun,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(notificationService);
        ArgumentNullException.ThrowIfNull(missedRun);

        var body = string.Join("\n",
            $"**业务日期**：{missedRun.TargetDate}",
            $"**计划时间**：{missedRun.ScheduledDate} {missedRun.ScheduledTime}",
            "**原因**：已超过计划执行宽限期但今日尚无自动填报记录，请检查桌面端状态或点击下方立即重试。");

        await notificationService.NotifyCardAsync(
            NotificationEvents.GroupSubmissionMissedRun,
            "集团填报未按时运行",
            body,
            levelOverride: "warning",
            retryAction: new FeishuRetryAction("group_submission_retry", missedRun.DocumentId, missedRun.TargetDate),
            cancellationToken);
    }

    public static async Task NotifyScheduledRunAsync(
        NotificationService notificationService,
        GroupSubmissionRunRecord run,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(notificationService);
        ArgumentNullException.ThrowIfNull(run);

        if (IsLoginRequired(run))
        {
            var body = string.Join("\n",
                $"**业务日期**：{run.TargetDate}",
                $"**原因**：{run.BlockingError?.Message ?? "腾讯文档登录状态已失效"}",
                "请回到桌面端重新扫码登录腾讯文档后重试。");

            await notificationService.NotifyCardAsync(
                NotificationEvents.WeChatDocumentLoginRequired,
                "需要重新登录",
                body,
                levelOverride: "error",
                retryAction: null,
                cancellationToken);
            return;
        }

        if (IsUncertain(run))
        {
            var uncertainItems = run.Items
                .Where(item => string.Equals(item.Status, "uncertain", StringComparison.Ordinal) ||
                               string.Equals(item.ErrorCode, "WriteStateUncertain", StringComparison.Ordinal))
                .Select(item => item.BusinessName)
                .ToArray();
            var itemSummary = uncertainItems.Length > 0 ? string.Join("、", uncertainItems) : "部分业务项";
            var body = string.Join("\n",
                $"**业务日期**：{run.TargetDate}",
                $"**涉及业务**：{itemSummary}",
                "写入状态未能确认，请回到桌面端核对表格实际内容，切勿盲目重复写入。");

            await notificationService.NotifyCardAsync(
                NotificationEvents.GroupSubmissionUncertain,
                "集团填报结果不确定",
                body,
                levelOverride: "warning",
                retryAction: null,
                cancellationToken);
            return;
        }

        if (string.Equals(run.Status, "failed", StringComparison.Ordinal))
        {
            var retryableIds = GroupSubmissionRetryEngine.GetRetryableBusinessIds(run);
            var canRetry = retryableIds.Length > 0 ||
                           (run.Items.Length == 0 && GroupSubmissionRetryEngine.IsBlockingErrorRetryable(run.BlockingError));

            var reason = run.BlockingError?.Message
                         ?? run.Items.FirstOrDefault(item => !string.IsNullOrWhiteSpace(item.ErrorMessage))?.ErrorMessage
                         ?? "自动填报未能完成。";
            var body = string.Join("\n",
                $"**业务日期**：{run.TargetDate}",
                $"**原因**：{reason}",
                canRetry
                    ? "若数据源已补齐，可点击下方按钮立即安全重试。"
                    : "该异常需要人工处理（如数据源重新绑定或配置修正），请回到桌面端查看。");

            await notificationService.NotifyCardAsync(
                NotificationEvents.GroupSubmissionFetchFailed,
                "集团填报取数失败",
                body,
                levelOverride: "error",
                retryAction: canRetry
                    ? new FeishuRetryAction("group_submission_retry", run.DocumentId, run.TargetDate, retryableIds)
                    : null,
                cancellationToken);
            return;
        }

        if (string.Equals(run.Status, "partial", StringComparison.Ordinal))
        {
            var retryableIds = GroupSubmissionRetryEngine.GetRetryableBusinessIds(run);
            var canRetry = retryableIds.Length > 0;
            var body = string.Join("\n",
                $"**业务日期**：{run.TargetDate}",
                $"**已写入**：{run.Summary.Completed} 项 · **已一致**：{run.Summary.AlreadySame} 项 · **待处理**：{run.Summary.MissingData + run.Summary.ConflictPending + run.Summary.Failed + run.Summary.Blocked} 项",
                canRetry
                    ? "存在可重试的缺数或临时失败项，可点击下方按钮立即安全重试。"
                    : "剩余待处理项为冲突或需人工介入项，请回到桌面端处理。");

            await notificationService.NotifyCardAsync(
                NotificationEvents.GroupSubmissionPartial,
                "集团填报部分完成",
                body,
                levelOverride: "warning",
                retryAction: canRetry
                    ? new FeishuRetryAction("group_submission_retry", run.DocumentId, run.TargetDate, retryableIds)
                    : null,
                cancellationToken);
            return;
        }

        if (string.Equals(run.Status, "completed", StringComparison.Ordinal))
        {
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
