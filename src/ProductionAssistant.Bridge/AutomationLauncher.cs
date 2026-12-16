namespace ProductionAssistant;

public static class AutomationLauncher
{
    public static async Task RunAsync(string taskType, string taskId)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(taskType) || string.IsNullOrWhiteSpace(taskId))
                Environment.ExitCode = (int)Models.DailyReportExitCode.JobNotFound;
            else if (string.Equals(taskType, Services.TencentSheetTaskScheduler.GroupSubmissionTaskType, StringComparison.Ordinal))
                Environment.ExitCode = await AppServices.RunGroupSubmissionScheduledTaskAsync(taskId);
            else
                Environment.ExitCode = (await AppServices.AutomationTasks.RunAsync(taskType, taskId)).Result.ExitCode;
        }
        catch
        {
            Environment.ExitCode = (int)Models.DailyReportExitCode.JobNotFound;
        }
        finally { await ShutdownAsync(); }
    }

    public static Task ShutdownAsync() => AppServices.TencentSheetTasks.Service.DisposeAsync().AsTask();
}
