using System.Diagnostics;
using System.Globalization;
using System.Xml.Linq;

namespace ProductionAssistant.Services;

public static class DatabaseFillTaskScheduler
{
    private const string TaskPrefix = "ProductionAssistant-NotionFill-";
    public static bool IsSchedulingAvailable => RuntimeEnvironment.Current.SchedulerEnabled;
    public static string TaskName(string jobId, string? environmentName = null)
    {
        var env = string.IsNullOrWhiteSpace(environmentName) ? RuntimeEnvironment.Current.Name : environmentName.Trim();
        return string.Equals(env, RuntimeEnvironment.Production, StringComparison.OrdinalIgnoreCase)
            ? TaskPrefix + jobId
            : $"ProductionAssistant-{env}-NotionFill-{jobId}";
    }

    public static string NormalizeRunTime(string value) =>
        TimeOnly.TryParseExact(value, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var time)
            ? time.ToString("HH:mm", CultureInfo.InvariantCulture)
            : throw new InvalidOperationException("执行时间无效，请使用 HH:mm 格式。");

    public static IReadOnlyList<string> CreateArguments(string jobId, string executable, string runTime)
    {
        var command = $"\"{executable}\" --environment {RuntimeEnvironment.Current.Name} " +
                      $"--run-automation-task --task-type {DatabaseFillTaskHandler.Type} --task-id {jobId}";
        return ["/Create", "/TN", TaskName(jobId), "/TR", command, "/SC", "DAILY", "/ST", NormalizeRunTime(runTime),
            "/F", "/IT", "/RL", "LIMITED", "/RU", Environment.UserName];
    }

    public static async Task<(bool Succeeded, string Message)> InstallAsync(
        string jobId,
        string runTime,
        ISystemTaskSchedulerBackend? backend = null)
    {
        if (!IsSchedulingAvailable) return (false, "Development 环境默认不启用定时填报。");
        var executable = ScheduledTaskExecutable.Resolve();
        if (string.IsNullOrWhiteSpace(executable) || !File.Exists(executable))
            return (false, "无法确定 Metis 程序路径。");
        var normalizedTime = TimeOnly.ParseExact(NormalizeRunTime(runTime), "HH:mm", CultureInfo.InvariantCulture).ToTimeSpan();
        var request = new SystemScheduledTaskCreateRequest(
            TaskName: TaskName(jobId),
            Command: executable,
            Arguments: $"--environment {RuntimeEnvironment.Current.Name} --run-automation-task --task-type {DatabaseFillTaskHandler.Type} --task-id {jobId}",
            WorkingDirectory: Path.GetDirectoryName(executable),
            DailyTime: normalizedTime,
            UserName: Environment.UserName,
            WakeToRun: true,
            StartWhenAvailable: true);
        var result = await (backend ?? SystemTaskScheduler.Default).CreateOrUpdateDailyTaskAsync(
            request,
            $"定时任务已安装；每天 {runTime} 填报前一天数据。请避免与稳定版或同类任务设在同一时间（建议错开 15 分钟以上）。");
        return (result.Succeeded, result.Message);
    }

    public static async Task<(bool Succeeded, string Message)> RemoveAsync(
        string jobId,
        ISystemTaskSchedulerBackend? backend = null)
    {
        if (!IsSchedulingAvailable)
            return (false, "Development 环境默认不启用定时填报。");
        var result = await (backend ?? SystemTaskScheduler.Default).DeleteAsync(TaskName(jobId), "定时任务已停用。");
        return (result.Succeeded, result.Message);
    }

    public static async Task<(bool Installed, string Message)> GetStatusAsync(
        string jobId,
        string runTime,
        ISystemTaskSchedulerBackend? backend = null)
    {
        if (!IsSchedulingAvailable) return (false, "Development 环境不启用定时填报");
        var result = await (backend ?? SystemTaskScheduler.Default).QueryTaskXmlAsync(TaskName(jobId));
        if (!result.Exists) return (false, "未安装");
        var executable = ExecutableFromTaskXml(result.Xml);
        return string.IsNullOrWhiteSpace(executable) || !File.Exists(executable)
            ? (true, "已安装，但原程序路径已失效，请更新任务")
            : !result.Xml.Contains($"T{NormalizeRunTime(runTime)}:00", StringComparison.Ordinal)
                ? (true, $"已安装，但执行时间不是 {runTime}，请更新任务")
                : (true, $"已安装 · 每天 {runTime} 填报前一天");
    }

    public static string ExecutableFromTaskXml(string xml)
    {
        try
        {
            return XDocument.Parse(xml).Descendants()
                .FirstOrDefault(element => element.Name.LocalName == "Command")?.Value.Trim() ?? string.Empty;
        }
        catch
        {
            return string.Empty;
        }
    }
}
