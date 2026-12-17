using System.Xml.Linq;
using ProductionAssistant.Services;

namespace ProductionAssistant.Tests;

internal sealed record StoredScheduledTask(
    string TaskName,
    string Xml,
    string? Command = null,
    string? Arguments = null,
    string? WorkingDirectory = null,
    TimeSpan? DailyTime = null,
    string? UserName = null,
    bool? WakeToRun = null,
    bool? StartWhenAvailable = null);

internal sealed record ScheduledTaskCallRecord(string Operation, string TaskName, DateTimeOffset Timestamp);

internal sealed class InMemoryTaskSchedulerBackend : ISystemTaskSchedulerBackend
{
    private readonly object _gate = new();
    private readonly Dictionary<string, StoredScheduledTask> _tasks = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<ScheduledTaskCallRecord> _calls = [];

    public IReadOnlyDictionary<string, StoredScheduledTask> Tasks
    {
        get
        {
            lock (_gate) return new Dictionary<string, StoredScheduledTask>(_tasks, StringComparer.OrdinalIgnoreCase);
        }
    }

    public IReadOnlyList<ScheduledTaskCallRecord> Calls
    {
        get
        {
            lock (_gate) return _calls.ToArray();
        }
    }

    public void Seed(string taskName, string xml)
    {
        _ = XDocument.Parse(xml);
        lock (_gate)
        {
            _tasks[taskName] = new StoredScheduledTask(taskName, xml);
        }
    }

    public Task<SystemTaskSchedulerOperationResult> CreateOrUpdateFromXmlAsync(
        string taskName,
        string xml,
        string successMessage = "",
        CancellationToken cancellationToken = default)
    {
        var doc = XDocument.Parse(xml);
        var command = doc.Descendants().FirstOrDefault(e => e.Name.LocalName == "Command")?.Value;
        var arguments = doc.Descendants().FirstOrDefault(e => e.Name.LocalName == "Arguments")?.Value;
        var workingDir = doc.Descendants().FirstOrDefault(e => e.Name.LocalName == "WorkingDirectory")?.Value;
        var startWhenAvailable = bool.TryParse(
            doc.Descendants().FirstOrDefault(e => e.Name.LocalName == "StartWhenAvailable")?.Value,
            out var swa)
            ? swa
            : (bool?)null;

        lock (_gate)
        {
            _calls.Add(new ScheduledTaskCallRecord("CreateOrUpdateFromXml", taskName, DateTimeOffset.UtcNow));
            _tasks[taskName] = new StoredScheduledTask(
                taskName,
                xml,
                Command: command,
                Arguments: arguments,
                WorkingDirectory: workingDir,
                StartWhenAvailable: startWhenAvailable);
        }

        return Task.FromResult(new SystemTaskSchedulerOperationResult(true, successMessage));
    }

    public Task<SystemTaskSchedulerOperationResult> CreateOrUpdateDailyTaskAsync(
        SystemScheduledTaskCreateRequest request,
        string successMessage = "",
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var xml = LocalFileTaskSchedulerBackend.BuildDailyTaskXml(request);
        lock (_gate)
        {
            _calls.Add(new ScheduledTaskCallRecord("CreateOrUpdateDailyTask", request.TaskName, DateTimeOffset.UtcNow));
            _tasks[request.TaskName] = new StoredScheduledTask(
                request.TaskName,
                xml,
                Command: request.Command,
                Arguments: request.Arguments,
                WorkingDirectory: request.WorkingDirectory,
                DailyTime: request.DailyTime,
                UserName: request.UserName,
                WakeToRun: request.WakeToRun,
                StartWhenAvailable: request.StartWhenAvailable);
        }

        return Task.FromResult(new SystemTaskSchedulerOperationResult(true, successMessage));
    }

    public Task<SystemTaskSchedulerOperationResult> DeleteAsync(
        string taskName,
        string successMessage = "",
        CancellationToken cancellationToken = default)
    {
        bool removed;
        lock (_gate)
        {
            _calls.Add(new ScheduledTaskCallRecord("Delete", taskName, DateTimeOffset.UtcNow));
            removed = _tasks.Remove(taskName);
        }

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
        lock (_gate)
        {
            _calls.Add(new ScheduledTaskCallRecord("GetTaskXml", taskName, DateTimeOffset.UtcNow));
            return _tasks.TryGetValue(taskName, out var stored)
                ? new SystemScheduledTaskQueryResult(true, stored.Xml)
                : new SystemScheduledTaskQueryResult(false, string.Empty);
        }
    }

    public void RegisterTaskXml(string taskName, string xml)
    {
        _ = XDocument.Parse(xml);
        lock (_gate)
        {
            _calls.Add(new ScheduledTaskCallRecord("RegisterTaskXml", taskName, DateTimeOffset.UtcNow));
            _tasks[taskName] = new StoredScheduledTask(taskName, xml);
        }
    }
}
