using System.Globalization;

namespace ProductionAssistant;

public static class AutomationLauncher
{
    public static string? ParseTargetDateOverride(string? rawTargetDate)
    {
        if (string.IsNullOrWhiteSpace(rawTargetDate))
            return null;

        var trimmed = rawTargetDate.Trim();
        if (!DateOnly.TryParseExact(trimmed, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
            throw new ArgumentException($"无效的 --target-date 参数“{rawTargetDate}”，格式必须为 yyyy-MM-dd。", nameof(rawTargetDate));

        return trimmed;
    }

    public static string? ReadTargetDateArgument(IReadOnlyList<string> arguments)
    {
        ArgumentNullException.ThrowIfNull(arguments);
        for (var index = 0; index < arguments.Count; index++)
        {
            const string prefix = "--target-date=";
            if (arguments[index].StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                return ParseTargetDateOverride(arguments[index][prefix.Length..]);

            if (string.Equals(arguments[index], "--target-date", StringComparison.OrdinalIgnoreCase))
            {
                if (index + 1 >= arguments.Count || string.IsNullOrWhiteSpace(arguments[index + 1]))
                    throw new ArgumentException("缺少 --target-date 参数值，格式必须为 yyyy-MM-dd。", nameof(arguments));
                return ParseTargetDateOverride(arguments[index + 1]);
            }
        }

        return null;
    }

    public static async Task RunAsync(string taskType, string taskId, string? targetDate = null)
    {
        try
        {
            AppServices.TencentSheetTasks.Service.ProfileLeaseWaitTimeout = TimeSpan.FromSeconds(25);
            var normalizedTargetDate = ParseTargetDateOverride(targetDate);
            if (string.IsNullOrWhiteSpace(taskType) || string.IsNullOrWhiteSpace(taskId))
                Environment.ExitCode = (int)Models.DailyReportExitCode.JobNotFound;
            else if (string.Equals(taskType, Services.TencentSheetTaskScheduler.GroupSubmissionTaskType, StringComparison.Ordinal))
                Environment.ExitCode = await AppServices.RunGroupSubmissionScheduledTaskAsync(taskId, normalizedTargetDate);
            else
                Environment.ExitCode = (await AppServices.AutomationTasks.RunAsync(taskType, taskId)).Result.ExitCode;
        }
        catch (ArgumentException ex)
        {
            Console.Error.WriteLine(ex.Message);
            Environment.ExitCode = 2;
        }
        catch
        {
            Environment.ExitCode = (int)Models.DailyReportExitCode.JobNotFound;
        }
        finally { await ShutdownAsync(); }
    }

    public static async Task ShutdownAsync()
    {
        try
        {
            await AppServices.TencentSheetTasks.Service.DisposeAsync();
        }
        catch
        {
        }

        try
        {
            await Services.NodeFineReportWriteRunner.Shared.DisposeAsync();
        }
        catch
        {
        }
    }
}
