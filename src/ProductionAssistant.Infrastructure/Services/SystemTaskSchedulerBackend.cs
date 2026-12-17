using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Xml.Linq;

namespace ProductionAssistant.Services;

public sealed record SystemScheduledTaskCreateRequest(
    string TaskName,
    string Command,
    string Arguments,
    string? WorkingDirectory,
    TimeSpan DailyTime,
    string UserName,
    bool WakeToRun = true,
    bool StartWhenAvailable = true);

public sealed record SystemScheduledTaskQueryResult(bool Exists, string Xml);

public sealed record SystemTaskSchedulerOperationResult(bool Succeeded, string Message);

public interface ISystemTaskSchedulerBackend
{
    Task<SystemTaskSchedulerOperationResult> CreateOrUpdateFromXmlAsync(
        string taskName,
        string xml,
        string successMessage = "",
        CancellationToken cancellationToken = default);

    Task<SystemTaskSchedulerOperationResult> CreateOrUpdateDailyTaskAsync(
        SystemScheduledTaskCreateRequest request,
        string successMessage = "",
        CancellationToken cancellationToken = default);

    Task<SystemTaskSchedulerOperationResult> DeleteAsync(
        string taskName,
        string successMessage = "",
        CancellationToken cancellationToken = default);

    Task<SystemScheduledTaskQueryResult> QueryTaskXmlAsync(
        string taskName,
        CancellationToken cancellationToken = default);

    SystemScheduledTaskQueryResult GetTaskXml(string taskName);

    void RegisterTaskXml(string taskName, string xml);
}

public static class SystemTaskScheduler
{
    private static readonly object Gate = new();
    private static ISystemTaskSchedulerBackend _default = WindowsTaskSchedulerBackend.Instance;

    public static ISystemTaskSchedulerBackend Default
    {
        get
        {
            lock (Gate) return _default;
        }
    }

    public static void Configure(ISystemTaskSchedulerBackend backend)
    {
        ArgumentNullException.ThrowIfNull(backend);
        lock (Gate) _default = backend;
    }

    public static IDisposable UseScoped(ISystemTaskSchedulerBackend backend)
    {
        ArgumentNullException.ThrowIfNull(backend);
        ISystemTaskSchedulerBackend previous;
        lock (Gate)
        {
            previous = _default;
            _default = backend;
        }
        return new Scope(previous);
    }

    private sealed class Scope(ISystemTaskSchedulerBackend previous) : IDisposable
    {
        private int _disposed;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
            lock (Gate) _default = previous;
        }
    }
}

public sealed class WindowsTaskSchedulerBackend : ISystemTaskSchedulerBackend
{
    public static WindowsTaskSchedulerBackend Instance { get; } = new();

    private WindowsTaskSchedulerBackend() { }

    public async Task<SystemTaskSchedulerOperationResult> CreateOrUpdateFromXmlAsync(
        string taskName,
        string xml,
        string successMessage = "",
        CancellationToken cancellationToken = default)
    {
        var path = Path.Combine(Path.GetTempPath(), "pa-schedule-" + Guid.NewGuid().ToString("N") + ".xml");
        try
        {
            // schtasks needs a BOM to preserve non-ASCII executable and working-directory paths.
            await File.WriteAllTextAsync(path, xml, Encoding.Unicode, cancellationToken);
            return await RunSchtasksAsync(["/Create", "/TN", taskName, "/XML", path, "/F"], successMessage, cancellationToken);
        }
        finally
        {
            try
            {
                if (File.Exists(path)) File.Delete(path);
            }
            catch
            {
            }
        }
    }

    public async Task<SystemTaskSchedulerOperationResult> CreateOrUpdateDailyTaskAsync(
        SystemScheduledTaskCreateRequest request,
        string successMessage = "",
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var command = string.IsNullOrWhiteSpace(request.Arguments)
            ? $"\"{request.Command}\""
            : $"\"{request.Command}\" {request.Arguments}";
        var result = await RunSchtasksAsync([
            "/Create", "/TN", request.TaskName, "/TR", command,
            "/SC", "DAILY", "/ST", request.DailyTime.ToString(@"hh\:mm", CultureInfo.InvariantCulture),
            "/F", "/IT", "/RL", "LIMITED", "/RU", request.UserName
        ], successMessage, cancellationToken);

        if (result.Succeeded)
            EnableWakeAndCatchUp(request.TaskName, request.WorkingDirectory, request.WakeToRun, request.StartWhenAvailable);

        return result;
    }

    public Task<SystemTaskSchedulerOperationResult> DeleteAsync(
        string taskName,
        string successMessage = "",
        CancellationToken cancellationToken = default) =>
        RunSchtasksAsync(["/Delete", "/TN", taskName, "/F"], successMessage, cancellationToken);

    public Task<SystemScheduledTaskQueryResult> QueryTaskXmlAsync(
        string taskName,
        CancellationToken cancellationToken = default) =>
        Task.Run(() => GetTaskXml(taskName), cancellationToken);

    public SystemScheduledTaskQueryResult GetTaskXml(string taskName) =>
        WithTaskFolder(folder =>
        {
            object task;
            try
            {
                task = ((dynamic)folder).GetTask(taskName);
            }
            catch (FileNotFoundException)
            {
                return new SystemScheduledTaskQueryResult(false, string.Empty);
            }
            catch (COMException ex) when (ex.HResult == unchecked((int)0x80070002))
            {
                return new SystemScheduledTaskQueryResult(false, string.Empty);
            }

            try
            {
                var xml = (string)((dynamic)task).Xml;
                _ = XDocument.Parse(xml);
                return new SystemScheduledTaskQueryResult(true, xml);
            }
            finally
            {
                ReleaseCom(task);
            }
        });

    public void RegisterTaskXml(string taskName, string xml) =>
        WithTaskFolder(folder =>
        {
            object registered = ((dynamic)folder).RegisterTask(taskName, xml, 6, null, null, 3, null);
            ReleaseCom(registered);
            return true;
        });

    private static async Task<SystemTaskSchedulerOperationResult> RunSchtasksAsync(
        IReadOnlyList<string> arguments,
        string successMessage,
        CancellationToken cancellationToken)
    {
        try
        {
            using var process = new Process
            {
                StartInfo = new ProcessStartInfo
                {
                    FileName = Path.Combine(Environment.SystemDirectory, "schtasks.exe"),
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                }
            };
            foreach (var argument in arguments) process.StartInfo.ArgumentList.Add(argument);
            if (!process.Start())
                return new(false, "无法启动 Windows 任务计划工具。");

            var outputTask = process.StandardOutput.ReadToEndAsync(cancellationToken);
            var errorTask = process.StandardError.ReadToEndAsync(cancellationToken);
            await Task.WhenAll(outputTask, errorTask);
            await process.WaitForExitAsync(cancellationToken);
            var output = await outputTask;
            var error = await errorTask;
            return process.ExitCode == 0
                ? new(true, string.IsNullOrWhiteSpace(successMessage) ? output.Trim() : successMessage)
                : new(false, string.IsNullOrWhiteSpace(error) ? output.Trim() : error.Trim());
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new(false, $"任务计划操作失败：{ex.Message}");
        }
    }

    private static void EnableWakeAndCatchUp(string taskName, string? workingDirectory, bool wakeToRun, bool startWhenAvailable)
    {
        try
        {
            WithTaskFolder(folder =>
            {
                object? task = null;
                object? registered = null;
                try
                {
                    task = ((dynamic)folder).GetTask(taskName);
                    dynamic definition = ((dynamic)task).Definition;
                    definition.Settings.WakeToRun = wakeToRun;
                    definition.Settings.StartWhenAvailable = startWhenAvailable;
                    if (!string.IsNullOrWhiteSpace(workingDirectory))
                    {
                        foreach (dynamic action in definition.Actions)
                            if (action.Type == 0) action.WorkingDirectory = workingDirectory;
                    }
                    registered = ((dynamic)folder).RegisterTaskDefinition(taskName, definition, 6, null, null, 3, null);
                    return true;
                }
                finally
                {
                    if (registered is not null) ReleaseCom(registered);
                    if (task is not null) ReleaseCom(task);
                }
            });
        }
        catch
        {
        }
    }

    private static T WithTaskFolder<T>(Func<object, T> action)
    {
        var serviceType = Type.GetTypeFromProgID("Schedule.Service")
            ?? throw new InvalidOperationException("无法查询 Windows 任务计划服务。");
        var service = Activator.CreateInstance(serviceType)!;
        object? folder = null;
        try
        {
            ((dynamic)service).Connect();
            folder = ((dynamic)service).GetFolder("\\");
            return action(folder);
        }
        finally
        {
            if (folder is not null) ReleaseCom(folder);
            ReleaseCom(service);
        }
    }

    private static void ReleaseCom(object value)
    {
        if (Marshal.IsComObject(value)) Marshal.FinalReleaseComObject(value);
    }
}

public sealed class LocalFileTaskSchedulerBackend : ISystemTaskSchedulerBackend
{
    private readonly AtomicJsonStore<Dictionary<string, string>> _store;

    public LocalFileTaskSchedulerBackend(string storePath, Action<string>? diagnostic = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(storePath);
        _store = new AtomicJsonStore<Dictionary<string, string>>(
            storePath,
            defaults: () => new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase),
            isValid: map => map is not null,
            diagnostic: diagnostic ?? (_ => { }));
    }

    public Task<SystemTaskSchedulerOperationResult> CreateOrUpdateFromXmlAsync(
        string taskName,
        string xml,
        string successMessage = "",
        CancellationToken cancellationToken = default)
    {
        _ = XDocument.Parse(xml);
        RegisterTaskXml(taskName, xml);
        return Task.FromResult(new SystemTaskSchedulerOperationResult(true, successMessage));
    }

    public Task<SystemTaskSchedulerOperationResult> CreateOrUpdateDailyTaskAsync(
        SystemScheduledTaskCreateRequest request,
        string successMessage = "",
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var xml = BuildDailyTaskXml(request);
        RegisterTaskXml(request.TaskName, xml);
        return Task.FromResult(new SystemTaskSchedulerOperationResult(true, successMessage));
    }

    public Task<SystemTaskSchedulerOperationResult> DeleteAsync(
        string taskName,
        string successMessage = "",
        CancellationToken cancellationToken = default)
    {
        var removed = _store.Update(existing =>
        {
            var next = new Dictionary<string, string>(existing, StringComparer.OrdinalIgnoreCase);
            var didRemove = next.Remove(taskName);
            return (next, didRemove);
        });

        return Task.FromResult(removed
            ? new SystemTaskSchedulerOperationResult(true, successMessage)
            : new SystemTaskSchedulerOperationResult(false, "系统找不到指定的文件。"));
    }

    public Task<SystemScheduledTaskQueryResult> QueryTaskXmlAsync(
        string taskName,
        CancellationToken cancellationToken = default) =>
        Task.FromResult(GetTaskXml(taskName));

    public SystemScheduledTaskQueryResult GetTaskXml(string taskName)
    {
        var map = _store.Read();
        var match = map.FirstOrDefault(kv => string.Equals(kv.Key, taskName, StringComparison.OrdinalIgnoreCase));
        if (string.IsNullOrEmpty(match.Value))
            return new SystemScheduledTaskQueryResult(false, string.Empty);

        return new SystemScheduledTaskQueryResult(true, match.Value);
    }

    public void RegisterTaskXml(string taskName, string xml)
    {
        _ = XDocument.Parse(xml);
        _store.Update(existing =>
        {
            var next = new Dictionary<string, string>(existing, StringComparer.OrdinalIgnoreCase)
            {
                [taskName] = xml
            };
            return (next, true);
        });
    }

    internal static string BuildDailyTaskXml(SystemScheduledTaskCreateRequest request)
    {
        XNamespace ns = "http://schemas.microsoft.com/windows/2004/02/mit/task";
        XElement E(string name, params object[] content) => new(ns + name, content);
        var timeText = request.DailyTime.ToString(@"hh\:mm", CultureInfo.InvariantCulture);
        var workingDir = string.IsNullOrWhiteSpace(request.WorkingDirectory)
            ? Path.GetDirectoryName(request.Command) ?? string.Empty
            : request.WorkingDirectory;

        return new XDocument(E("Task", new XAttribute("version", "1.2"),
            E("Triggers", E("CalendarTrigger",
                E("StartBoundary", $"2026-01-01T{timeText}:00+08:00"),
                E("Enabled", "true"),
                E("ScheduleByDay", E("DaysInterval", "1")))),
            E("Principals", E("Principal", new XAttribute("id", "Author"),
                E("UserId", request.UserName),
                E("LogonType", "InteractiveToken"),
                E("RunLevel", "LeastPrivilege"))),
            E("Settings",
                E("MultipleInstancesPolicy", "IgnoreNew"),
                E("DisallowStartIfOnBatteries", "false"),
                E("StopIfGoingOnBatteries", "false"),
                E("WakeToRun", request.WakeToRun ? "true" : "false"),
                E("StartWhenAvailable", request.StartWhenAvailable ? "true" : "false"),
                E("Enabled", "true"),
                E("ExecutionTimeLimit", "PT15M")),
            E("Actions", new XAttribute("Context", "Author"), E("Exec",
                E("Command", request.Command),
                E("Arguments", request.Arguments),
                E("WorkingDirectory", workingDir))))).ToString();
    }
}
