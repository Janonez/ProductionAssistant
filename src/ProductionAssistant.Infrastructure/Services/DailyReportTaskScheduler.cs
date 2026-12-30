using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Xml.Linq;

namespace ProductionAssistant.Services;

public static class DailyReportTaskScheduler
{
    private const string TaskPrefix = "ProductionAssistant-DailyReport-";
    public static bool IsSchedulingAvailable => RuntimeEnvironment.Current.SchedulerEnabled;
    public static string TaskName(string jobId, string? environmentName = null)
    {
        var env = string.IsNullOrWhiteSpace(environmentName) ? RuntimeEnvironment.Current.Name : environmentName.Trim();
        return string.Equals(env, RuntimeEnvironment.Production, StringComparison.OrdinalIgnoreCase)
            ? TaskPrefix + jobId
            : $"ProductionAssistant-{env}-DailyReport-{jobId}";
    }

    public static async Task<(bool Succeeded, string Message)> InstallAsync(
        string jobId,
        TimeSpan sendTime,
        ISystemTaskSchedulerBackend? backend = null)
    {
        if (!IsSchedulingAvailable) return (false, "Development 环境默认不启用定时发送。");
        var executable = ScheduledTaskExecutable.Resolve();
        if (string.IsNullOrWhiteSpace(executable) || !File.Exists(executable))
            return (false, "无法确定 Metis 程序路径。");
        var request = new SystemScheduledTaskCreateRequest(
            TaskName: TaskName(jobId),
            Command: executable,
            Arguments: $"--environment {RuntimeEnvironment.Current.Name} --send-daily-report --job-id {jobId}",
            WorkingDirectory: Path.GetDirectoryName(executable),
            DailyTime: sendTime,
            UserName: Environment.UserName,
            WakeToRun: true,
            StartWhenAvailable: true);
        var result = await (backend ?? SystemTaskScheduler.Default).CreateOrUpdateDailyTaskAsync(
            request,
            $"定时任务已安装；每天 {sendTime:hh\\:mm} 在当前用户登录时运行。请避免与稳定版或同类任务设在同一时间（建议错开 15 分钟以上）。");
        return (result.Succeeded, result.Message);
    }

    public static async Task<(bool Succeeded, string Message)> RemoveAsync(
        string jobId,
        ISystemTaskSchedulerBackend? backend = null)
    {
        if (!IsSchedulingAvailable)
            return (false, "Development 环境默认不启用定时发送。");
        var result = await (backend ?? SystemTaskScheduler.Default).DeleteAsync(TaskName(jobId), "定时任务已停用。");
        return (result.Succeeded, result.Message);
    }

    public static async Task<(bool Installed, string Message)> GetStatusAsync(
        string jobId,
        string configuredTime,
        ISystemTaskSchedulerBackend? backend = null)
    {
        if (!IsSchedulingAvailable) return (false, "Development 环境不启用定时发送");
        var state = await CaptureAsync(jobId, backend);
        if (!state.Installed) return (false, "未安装");
        var executable = ExecutableFromTaskXml(state.Xml);
        return string.IsNullOrWhiteSpace(executable) || !File.Exists(executable)
            ? (true, "已安装，但原程序路径已失效，请更新任务")
            : !state.Xml.Contains($"T{configuredTime}:00", StringComparison.Ordinal)
                ? (true, "已安装，但发送时间已变化，请更新任务")
                : (true, $"已安装 · 每天 {configuredTime}");
    }

    internal static async Task<DailyReportScheduleState> CaptureAsync(
        string jobId,
        ISystemTaskSchedulerBackend? backend = null)
    {
        var result = await (backend ?? SystemTaskScheduler.Default).QueryTaskXmlAsync(TaskName(jobId));
        return result.Exists
            ? new DailyReportScheduleState(true, result.Xml)
            : new DailyReportScheduleState(false, string.Empty);
    }

    internal static async Task RestoreAsync(
        string jobId,
        DailyReportScheduleState original,
        ISystemTaskSchedulerBackend? backend = null)
    {
        var resolvedBackend = backend ?? SystemTaskScheduler.Default;
        var current = await CaptureAsync(jobId, resolvedBackend);
        if (SameState(original, current)) return;
        if (!original.Installed)
        {
            var removed = await RemoveAsync(jobId, resolvedBackend);
            if (!removed.Succeeded) throw new IOException(removed.Message);
            return;
        }
        await Task.Run(() =>
        {
            // Our tasks use the current user's interactive token; no stored password is needed.
            var document = XDocument.Parse(original.Xml);
            var logonType = document.Descendants().FirstOrDefault(element => element.Name.LocalName == "LogonType")?.Value;
            if (logonType != "InteractiveToken")
                throw new InvalidOperationException("原计划任务登录方式不支持安全恢复。");
            resolvedBackend.RegisterTaskXml(TaskName(jobId), original.Xml);
        });
    }

    internal static bool SameState(DailyReportScheduleState expected, DailyReportScheduleState actual)
    {
        if (expected.Installed != actual.Installed) return false;
        if (!expected.Installed) return true;
        static XDocument Comparable(string xml)
        {
            var document = XDocument.Parse(xml);
            foreach (var date in document.Descendants().Where(element =>
                element.Name.LocalName == "Date" && element.Parent?.Name.LocalName == "RegistrationInfo").ToArray())
                date.Remove();
            return document;
        }
        return XNode.DeepEquals(Comparable(expected.Xml), Comparable(actual.Xml));
    }

    internal static void EnsureRestorable(DailyReportScheduleState state)
    {
        if (!state.Installed) return;
        var document = XDocument.Parse(state.Xml);
        var principals = document.Descendants().Where(element => element.Name.LocalName == "Principal").ToArray();
        if (document.Root?.Name.LocalName != "Task" || principals.Length != 1 ||
            principals[0].Elements().SingleOrDefault(element => element.Name.LocalName == "LogonType")?.Value != "InteractiveToken")
            throw new InvalidOperationException("原计划任务登录方式不支持安全恢复。");
    }

    internal static bool IsScheduledFor(DailyReportScheduleState state, TimeSpan time)
    {
        if (!state.Installed) return false;
        var document = XDocument.Parse(state.Xml);
        if (document.Descendants().Any(element => element.Name.LocalName == "Enabled" && element.Value == "false"))
            return false;
        return document.Descendants().Any(element => element.Name.LocalName == "StartBoundary" &&
            DateTime.TryParse(element.Value, CultureInfo.InvariantCulture, DateTimeStyles.None, out var start) &&
            start.TimeOfDay == time);
    }

    public static string ExecutableFromTaskXml(string xml)
    {
        try
        {
            return XDocument.Parse(xml).Descendants()
                .FirstOrDefault(element => element.Name.LocalName == "Command")?.Value.Trim() ?? string.Empty;
        }
        catch { return string.Empty; }
    }
}

internal sealed record DailyReportScheduleState(bool Installed, string Xml);

internal interface IDailyReportScheduler
{
    bool IsAvailable { get; }
    Task<DailyReportScheduleState> CaptureAsync(string jobId);
    Task<(bool Succeeded, string Message)> InstallAsync(string jobId, TimeSpan time);
    Task<(bool Succeeded, string Message)> RemoveAsync(string jobId);
    Task RestoreAsync(string jobId, DailyReportScheduleState original);
}

internal sealed class WindowsDailyReportScheduler(ISystemTaskSchedulerBackend? backend = null) : IDailyReportScheduler
{
    private readonly ISystemTaskSchedulerBackend? _backend = backend;
    public bool IsAvailable => DailyReportTaskScheduler.IsSchedulingAvailable;
    public Task<DailyReportScheduleState> CaptureAsync(string jobId) => DailyReportTaskScheduler.CaptureAsync(jobId, _backend);
    public Task<(bool Succeeded, string Message)> InstallAsync(string jobId, TimeSpan time) =>
        DailyReportTaskScheduler.InstallAsync(jobId, time, _backend);
    public Task<(bool Succeeded, string Message)> RemoveAsync(string jobId) => DailyReportTaskScheduler.RemoveAsync(jobId, _backend);
    public Task RestoreAsync(string jobId, DailyReportScheduleState original) => DailyReportTaskScheduler.RestoreAsync(jobId, original, _backend);
}
