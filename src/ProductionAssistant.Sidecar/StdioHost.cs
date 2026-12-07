using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace ProductionAssistant.Sidecar;

internal sealed class StdioHost : IBridgeHost
{
    internal static readonly HashSet<string> AllowedOperations = new(StringComparer.Ordinal)
    {
        "production.cancel",
        "production.parse",
        "production.check",
        "production.getBindings",
        "weld.getState",
        "weld.generate",
        "weld.check",
        "database.getState",
        "database.getSchema",
        "database.inspect",
        "tencentSheet.get",
        "tencentSheet.create",
        "tencentSheet.save",
        "groupSubmission.getConfiguration",
        "groupSubmission.saveConfiguration",
        "groupSubmission.getRuns",
        "groupSubmission.prepareRun",
        "groupSubmission.executeRun",
        "groupSubmission.authorizeConflict",
        "tencentSheet.getConnectionSummary",
        "tencentSheet.importConnectionSummaries",
        "tencentSheet.runs",
        "tencentSheet.sources",
        "tencentSheet.schema",
        "tencentSheet.views",
        "tencentSheet.sessionStatus",
        "tencentSheet.sessionOpen",
        "tencentSheet.sessionVerify",
        "tencentSheet.sessionClose",
        "tencentSheet.sessionClear",
        "tencentSheet.sessionLoginBegin",
        "tencentSheet.sessionLoginStatus",
        "tencentSheet.sessionLoginRefresh",
        "tencentSheet.sessionLoginCancel",
        "tencentSheet.sessionLoginConsent",
        "tencentSheet.sessionLoginAgreement",
        "tencentSheet.positionRecordStart",
        "tencentSheet.positionRecordStatus",
        "tencentSheet.positionRecordAction",
        "tencentSheet.positionRecordCancel",
        "tencentSheet.positionPreview",
        "notionFill.runs",
        "settings.open",
        "settings.saveConnection",
        "settings.refreshDataSources",
        "settings.saveNotification",
        "settings.saveNotificationRules",
        "data.listConnections",
        "data.testConnection",
        "data.getCatalog",
        "data.saveVisibleTables",
        "data.queryTable",
        "data.quickLookup",
        "data.openConnection",
        "automation.list",
        "daily.list",
        "daily.create",
        "daily.get",
        "daily.saveTemplate",
        "daily.runs",
        "report.getState"
    };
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
            _dispatcher.CancelAll();
            var completion = Task.WhenAll(tasks);
            if (await Task.WhenAny(completion, Task.Delay(TimeSpan.FromSeconds(10))) != completion)
                Mark("等待在途请求超过 10 秒，宿主结束。");
            await AutomationLauncher.ShutdownAsync();
        }
        return 0;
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
