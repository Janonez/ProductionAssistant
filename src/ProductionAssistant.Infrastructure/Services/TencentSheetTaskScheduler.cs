using System.Diagnostics;
using System.Globalization;
using System.Security.Principal;
using System.Text;
using System.Text.Json.Nodes;
using System.Xml.Linq;

namespace ProductionAssistant.Services;

public static class TencentSheetTaskScheduler
{
    private sealed record WeeklySchedule(DayOfWeek[] Days, TimeOnly[] Times)
    {
        public static WeeklySchedule Create(IEnumerable<int> days, IEnumerable<string> times) =>
            new(days.Select(day => (DayOfWeek)day).ToArray(), times.Select(time => TimeOnly.ParseExact(time, "HH:mm", CultureInfo.InvariantCulture)).ToArray());

        public DateTimeOffset? Next(DateTimeOffset now, TimeZoneInfo timeZone)
        {
            var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(now, timeZone).DateTime);
            // A week can include a skipped local time at the daylight-saving transition.
            for (var day = 0; day <= 14; day++)
            {
                var date = today.AddDays(day);
                if (!Days.Contains(date.DayOfWeek)) continue;
                foreach (var time in Times.Order())
                {
                    var local = date.ToDateTime(time);
                    if (timeZone.IsInvalidTime(local)) continue;
                    var offset = timeZone.IsAmbiguousTime(local) ? timeZone.GetAmbiguousTimeOffsets(local).Max() : timeZone.GetUtcOffset(local);
                    var candidate = new DateTimeOffset(local, offset);
                    if (candidate > now) return candidate;
                }
            }
            return null;
        }
    }

    public const string GroupSubmissionTaskType = "group_submission";
    public const string StaggeredScheduleHint = "请避免与稳定版或同类任务设在同一时间（建议错开 15 分钟以上），以防并发写表或重复推送。";

    public static DateTimeOffset? NextGroupSubmissionRun(GroupSubmissionRules rules, bool hasBusiness, DateTimeOffset now, TimeZoneInfo timeZone) =>
        rules.Automatic && hasBusiness ? WeeklySchedule.Create(rules.Weekdays, [rules.Time]).Next(now, timeZone) : null;

    public static bool IsAvailableFor(RuntimeEnvironmentInfo env) =>
        env.SchedulerEnabled || env.GroupSubmissionSchedulerEnabled;

    public static bool IsAvailable => IsAvailableFor(RuntimeEnvironment.Current);

    public static string TaskName(string id, string? environmentName = null)
    {
        if (!Guid.TryParseExact(id, "N", out _)) throw new InvalidOperationException("任务标识无效。");
        var env = string.IsNullOrWhiteSpace(environmentName) ? RuntimeEnvironment.Current.Name : environmentName.Trim();
        return "ProductionAssistant-" + env + "-TencentSheet-" + id;
    }

    internal static string BuildGroupSubmissionArguments(string documentId, string? environmentName = null)
    {
        var env = string.IsNullOrWhiteSpace(environmentName) ? RuntimeEnvironment.Current.Name : environmentName.Trim();
        return $"--environment {env} --run-automation-task --task-type {GroupSubmissionTaskType} --task-id {documentId}";
    }

    public static string CreateGroupSubmissionXml(string documentId, string executable, string userId, GroupSubmissionRules rules)
    {
        _ = TaskName(documentId);
        ArgumentNullException.ThrowIfNull(rules);
        var schedule = WeeklySchedule.Create(rules.Weekdays, [rules.Time]);
        XNamespace ns = "http://schemas.microsoft.com/windows/2004/02/mit/task";
        XElement E(string name, params object[] content) => new(ns + name, content);
        return new XDocument(E("Task", new XAttribute("version", "1.2"),
            E("Triggers", schedule.Times.Select(time => E("CalendarTrigger",
                E("StartBoundary", $"2026-01-01T{time.ToString("HH:mm", CultureInfo.InvariantCulture)}:00+08:00"), E("Enabled", "true"),
                E("ScheduleByWeek", E("WeeksInterval", "1"), E("DaysOfWeek", schedule.Days.Select(day => E(day.ToString())).ToArray())))).ToArray()),
            E("Principals", E("Principal", new XAttribute("id", "Author"), E("UserId", userId), E("LogonType", "InteractiveToken"), E("RunLevel", "LeastPrivilege"))),
            E("Settings", E("MultipleInstancesPolicy", "IgnoreNew"), E("DisallowStartIfOnBatteries", "false"), E("StopIfGoingOnBatteries", "false"),
                E("StartWhenAvailable", "true"), E("Enabled", "true"), E("ExecutionTimeLimit", "PT15M")),
            E("Actions", new XAttribute("Context", "Author"), E("Exec", E("Command", executable),
                E("Arguments", BuildGroupSubmissionArguments(documentId)),
                E("WorkingDirectory", Path.GetDirectoryName(executable)!))))).ToString();
    }

    public static bool IsGroupSubmissionTaskUpToDate(
        string xml,
        string expectedExecutable,
        string expectedArguments,
        GroupSubmissionRules rules)
    {
        ArgumentNullException.ThrowIfNull(rules);
        if (string.IsNullOrWhiteSpace(xml) ||
            string.IsNullOrWhiteSpace(expectedExecutable) ||
            string.IsNullOrWhiteSpace(expectedArguments))
            return false;

        if (!TimeOnly.TryParseExact(rules.Time?.Trim(), "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var expectedTime))
            return false;

        XDocument document;
        try { document = XDocument.Parse(xml); }
        catch { return false; }

        var root = document.Root;
        if (root is null) return false;

        var exec = root.Elements().FirstOrDefault(e => e.Name.LocalName == "Actions")?
            .Elements().FirstOrDefault(e => e.Name.LocalName == "Exec");
        if (exec is null) return false;

        var actualCommand = exec.Elements().FirstOrDefault(e => e.Name.LocalName == "Command")?.Value.Trim().Trim('"');
        if (!string.Equals(actualCommand, expectedExecutable.Trim().Trim('"'), StringComparison.OrdinalIgnoreCase))
            return false;

        var actualArguments = exec.Elements().FirstOrDefault(e => e.Name.LocalName == "Arguments")?.Value.Trim();
        if (!string.Equals(actualArguments, expectedArguments.Trim(), StringComparison.Ordinal))
            return false;

        var settingsEnabled = root.Elements().FirstOrDefault(e => e.Name.LocalName == "Settings")?
            .Elements().FirstOrDefault(e => e.Name.LocalName == "Enabled")?.Value.Trim();
        if (string.Equals(settingsEnabled, "false", StringComparison.OrdinalIgnoreCase))
            return false;

        var calendarTriggers = root.Elements().FirstOrDefault(e => e.Name.LocalName == "Triggers")?
            .Elements().Where(e => e.Name.LocalName == "CalendarTrigger").ToArray();
        if (calendarTriggers is null || calendarTriggers.Length != 1)
            return false;

        var trigger = calendarTriggers[0];
        var triggerEnabled = trigger.Elements().FirstOrDefault(e => e.Name.LocalName == "Enabled")?.Value.Trim();
        if (string.Equals(triggerEnabled, "false", StringComparison.OrdinalIgnoreCase))
            return false;

        var startBoundaryText = trigger.Elements().FirstOrDefault(e => e.Name.LocalName == "StartBoundary")?.Value.Trim();
        if (!DateTimeOffset.TryParse(startBoundaryText, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var startBoundary) ||
            startBoundary.Hour != expectedTime.Hour ||
            startBoundary.Minute != expectedTime.Minute)
            return false;

        var daysElements = trigger.Elements().FirstOrDefault(e => e.Name.LocalName == "ScheduleByWeek")?
            .Elements().FirstOrDefault(e => e.Name.LocalName == "DaysOfWeek")?
            .Elements().Select(e => e.Name.LocalName).ToArray();
        if (daysElements is null || daysElements.Length == 0)
            return false;

        var expectedDays = rules.Weekdays
            .Select(day => ((DayOfWeek)day).ToString())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        return expectedDays.Count > 0 && expectedDays.SetEquals(daysElements);
    }

    public static async Task<string> ReconcileGroupSubmissionScheduleAsync(
        string? documentId,
        GroupSubmissionRules rules,
        ISystemTaskSchedulerBackend? backend = null,
        Action<string>? log = null,
        string? executableOverride = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(rules);
        if (!IsAvailable || string.IsNullOrWhiteSpace(documentId) || !Guid.TryParseExact(documentId, "N", out _))
            return "skipped";

        var resolvedBackend = backend ?? SystemTaskScheduler.Default;
        var taskName = TaskName(documentId);
        var query = await resolvedBackend.QueryTaskXmlAsync(taskName, cancellationToken);

        if (!rules.Automatic)
        {
            if (!query.Exists)
                return "unchanged";

            var deleteResult = await resolvedBackend.DeleteAsync(taskName, cancellationToken: cancellationToken);
            if (!deleteResult.Succeeded)
                throw new InvalidOperationException("Windows 定时任务操作失败：" + deleteResult.Message);

            log?.Invoke($"group-submission-schedule-reconciled:deleted:{taskName}");
            return "deleted";
        }

        var executable = string.IsNullOrWhiteSpace(executableOverride)
            ? ScheduledTaskExecutable.Resolve()
            : executableOverride;
        if (string.IsNullOrWhiteSpace(executable) || !File.Exists(executable))
            return "skipped";

        if (string.IsNullOrWhiteSpace(executableOverride) &&
            !string.Equals(Path.GetFileName(executable), ScheduledTaskExecutable.SidecarExecutableName, StringComparison.OrdinalIgnoreCase))
            return "skipped";

        var expectedArguments = BuildGroupSubmissionArguments(documentId);
        if (query.Exists && IsGroupSubmissionTaskUpToDate(query.Xml, executable, expectedArguments, rules))
            return "unchanged";

        var xml = CreateGroupSubmissionXml(documentId, executable, WindowsIdentity.GetCurrent().User!.Value, rules);
        var result = await resolvedBackend.CreateOrUpdateFromXmlAsync(taskName, xml, cancellationToken: cancellationToken);
        if (!result.Succeeded)
            throw new InvalidOperationException("Windows 定时任务操作失败：" + result.Message);

        var outcome = query.Exists ? "updated" : "created";
        log?.Invoke($"group-submission-schedule-reconciled:{outcome}:{taskName}");
        return outcome;
    }

    public static async Task SyncGroupSubmissionScheduleAsync(
        string? documentId,
        GroupSubmissionRules rules,
        ISystemTaskSchedulerBackend? backend = null)
    {
        if (!IsAvailable || string.IsNullOrWhiteSpace(documentId) || !Guid.TryParseExact(documentId, "N", out _))
            return;

        var resolvedBackend = backend ?? SystemTaskScheduler.Default;
        var taskName = TaskName(documentId);
        if (!rules.Automatic)
        {
            await resolvedBackend.DeleteAsync(taskName);
            return;
        }

        var executable = ScheduledTaskExecutable.Resolve();
        if (string.IsNullOrEmpty(executable) || !File.Exists(executable))
            throw new InvalidOperationException("程序路径无效。");

        var xml = CreateGroupSubmissionXml(documentId, executable, WindowsIdentity.GetCurrent().User!.Value, rules);
        var result = await resolvedBackend.CreateOrUpdateFromXmlAsync(taskName, xml);
        if (!result.Succeeded)
            throw new InvalidOperationException("Windows 定时任务操作失败：" + result.Message);
    }

    public static string CreateXml(string id, string executable, string userId, JsonObject config)
    {
        _ = TaskName(id);
        TencentSheetService.ValidateExecutionRules(config);
        var executionSchedule = config["executionSchedule"]?.AsObject() ?? throw new InvalidOperationException("请先保存执行星期和时刻。");
        var schedule = WeeklySchedule.Create(executionSchedule["weekdays"]!.AsArray().Select(day => (int)day!),
            executionSchedule["times"]!.AsArray().Select(time => (string)time!));
        XNamespace ns = "http://schemas.microsoft.com/windows/2004/02/mit/task";
        XElement E(string name, params object[] content) => new(ns + name, content);
        return new XDocument(E("Task", new XAttribute("version", "1.2"),
            E("Triggers", schedule.Times.Select(time => E("CalendarTrigger",
                E("StartBoundary", $"2026-01-01T{time.ToString("HH:mm", CultureInfo.InvariantCulture)}:00+08:00"), E("Enabled", "true"),
                E("ScheduleByWeek", E("WeeksInterval", "1"), E("DaysOfWeek", schedule.Days.Select(day => E(day.ToString())).ToArray())))).ToArray()),
            E("Principals", E("Principal", new XAttribute("id", "Author"), E("UserId", userId), E("LogonType", "InteractiveToken"), E("RunLevel", "LeastPrivilege"))),
            E("Settings", E("MultipleInstancesPolicy", "IgnoreNew"), E("DisallowStartIfOnBatteries", "false"), E("StopIfGoingOnBatteries", "false"),
                E("StartWhenAvailable", "false"), E("Enabled", "true"), E("ExecutionTimeLimit", "PT15M")),
            E("Actions", new XAttribute("Context", "Author"), E("Exec", E("Command", executable),
                E("Arguments", $"--environment {RuntimeEnvironment.Current.Name} --run-automation-task --task-type {TencentSheetTaskHandler.Type} --task-id {id}"),
                E("WorkingDirectory", Path.GetDirectoryName(executable)!))))).ToString();
    }

    public static async Task InstallAsync(
        string id,
        JsonObject config,
        ISystemTaskSchedulerBackend? backend = null)
    {
        if (!IsAvailable) throw new InvalidOperationException("当前环境未开放 Windows 定时任务；仍可使用前台和后台自动测试。");
        var executable = ScheduledTaskExecutable.Resolve();
        if (string.IsNullOrEmpty(executable) || !File.Exists(executable)) throw new InvalidOperationException("程序路径无效。");
        var xml = CreateXml(id, executable, WindowsIdentity.GetCurrent().User!.Value, config);
        var result = await (backend ?? SystemTaskScheduler.Default).CreateOrUpdateFromXmlAsync(TaskName(id), xml);
        if (!result.Succeeded)
            throw new InvalidOperationException("Windows 定时任务操作失败：" + result.Message);
    }

    // Removal remains possible after the environment scheduling flag is turned off.
    public static async Task RemoveAsync(string id, ISystemTaskSchedulerBackend? backend = null)
    {
        var result = await (backend ?? SystemTaskScheduler.Default).DeleteAsync(TaskName(id));
        if (!result.Succeeded)
            throw new InvalidOperationException("Windows 定时任务操作失败：" + result.Message);
    }
}
