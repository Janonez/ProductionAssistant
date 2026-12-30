using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;
using ProductionAssistant.Models;

namespace ProductionAssistant.Sidecar;

internal sealed class StdioHost : IBridgeHost
{
    internal static IReadOnlySet<string> AllowedOperations => PrototypeBridgeProtocol.AllowedOperations;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };
    private readonly TextReader _input;
    private readonly TextWriter _output;
    private readonly TextWriter _diagnostics;
    private readonly object _outputGate = new();
    private readonly object _diagnosticGate = new();
    private readonly OperationDispatcher _dispatcher;
    private bool _outputClosed;
    private readonly string _startupId;

    internal StdioHost(TextReader input, TextWriter output, TextWriter diagnostics, string? startupId = null)
    {
        _input = input;
        _output = output;
        _diagnostics = diagnostics;
        _startupId = startupId ?? Guid.NewGuid().ToString("N");
        _dispatcher = new OperationDispatcher(this);
    }

    public async Task<int> RunAsync()
    {
        StartupTrace.WriteLifecycle(_output, _startupId, "Ready");
        var tasks = new List<Task>();
        using var schedulerCts = new CancellationTokenSource();
        var schedulerTask = RunGroupSubmissionSchedulerLoopAsync(schedulerCts.Token);
        try
        {
            while (await _input.ReadLineAsync() is { } line)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                tasks.RemoveAll(task => task.IsCompleted);
                var requestLine = line;
                tasks.Add(Task.Run(() => HandleLineAsync(requestLine)));
            }
        }
        catch (IOException)
        {
            Mark("标准输入已关闭。");
        }
        finally
        {
            schedulerCts.Cancel();
            if (_dispatcher.HasActiveOperation("intranet.syncRow"))
            {
                Mark("检测到在途内网同步任务，等待当前同步完成回写（最多 15 秒）。");
                var drainDeadline = DateTime.UtcNow + TimeSpan.FromSeconds(15);
                while (_dispatcher.HasActiveOperation("intranet.syncRow") && DateTime.UtcNow < drainDeadline)
                {
                    await Task.Delay(100);
                }
            }
            _dispatcher.CancelAll();
            tasks.Add(schedulerTask);
            var completion = Task.WhenAll(tasks);
            if (await Task.WhenAny(completion, Task.Delay(TimeSpan.FromSeconds(6))) != completion)
                Mark("等待在途请求超过 6 秒，准备排空通知。");
            await _dispatcher.DrainPendingNotificationsAsync(TimeSpan.FromSeconds(4), CancellationToken.None);
            await AutomationLauncher.ShutdownAsync();
        }
        return 0;
    }

    private async Task RunGroupSubmissionSchedulerLoopAsync(CancellationToken cancellationToken)
    {
        try
        {
            await _dispatcher.ReconcileGroupSubmissionScheduleOnStartupAsync(cancellationToken);
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));
            while (await timer.WaitForNextTickAsync(cancellationToken))
            {
                await _dispatcher.TickGroupSubmissionSchedulerAsync(cancellationToken);
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            Mark($"集团填报后台调度循环异常（{ex.GetType().Name}）。");
        }
    }

    private async Task HandleLineAsync(string line)
    {
        try
        {
            JsonDocument document;
            try
            {
                document = JsonDocument.Parse(line);
            }
            catch (JsonException ex)
            {
                _dispatcher.RespondFailure(string.Empty, string.Empty, ex);
                return;
            }
            using (document)
            {
                var root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object)
                {
                    _dispatcher.RespondFailure(string.Empty, string.Empty,
                        new InvalidOperationException("请求必须是 JSON 对象。"));
                    return;
                }
                var operation = ReadString(root, "operation");
                if (!AllowedOperations.Contains(operation))
                {
                    Post(JsonSerializer.Serialize(new
                    {
                        id = ReadString(root, "id"),
                        ok = false,
                        error = "该操作尚未迁移到新宿主。"
                    }, JsonOptions));
                    return;
                }
                await _dispatcher.HandleAsync(root);
            }
        }
        catch (Exception ex)
        {
            Mark($"请求处理失败（{ex.GetType().Name}）。");
        }
    }

    void IBridgeHost.Post(string json) => Post(json);

    private void Post(string json)
    {
        lock (_outputGate)
        {
            if (_outputClosed) return;
            try
            {
                _output.WriteLine(json);
                _output.Flush();
                return;
            }
            catch (IOException)
            {
                _outputClosed = true;
            }
        }
        _dispatcher.CancelAll();
    }

    nint IBridgeHost.GetWindowHandle() =>
        throw new InvalidOperationException("该操作由桌面外壳提供，当前宿主无窗口。");

    void IBridgeHost.Mark(string stage) => Mark(stage);

    private void Mark(string stage)
    {
        try
        {
            lock (_diagnosticGate)
            {
                _diagnostics.WriteLine($"[{DateTimeOffset.Now:O}] {stage}");
                _diagnostics.Flush();
            }
        }
        catch
        {
        }
    }

    string? IBridgeHost.AppVersion => typeof(StdioHost).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;

    private static string ReadString(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? string.Empty : string.Empty;
}
