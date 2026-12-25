using System.Diagnostics;
using System.Text;
using System.Text.Json;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed class FineReportCollector
{
    private static readonly string[] StaleProxyEnvVars =
    [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy"
    ];

    private readonly Func<string>? _runnerPathResolver;
    private readonly Func<string>? _nodeModulesResolver;
    private readonly FineReportSessionGate _sessionGate;

    public FineReportCollector()
        : this(null, null, null)
    {
    }

    internal FineReportCollector(
        Func<string>? runnerPathResolver = null,
        Func<string>? nodeModulesResolver = null,
        FineReportSessionGate? sessionGate = null)
    {
        _runnerPathResolver = runnerPathResolver;
        _nodeModulesResolver = nodeModulesResolver;
        _sessionGate = sessionGate ?? FineReportSessionGate.Shared;
    }

    public bool HasAuthenticationState => File.Exists(ReportCenterConfigStore.AuthStatePath);

    public Task CaptureAuthenticationAsync(ReportCenterConfig config, CancellationToken cancellationToken) =>
        RunNodeAsync("auth", config, [], null, cancellationToken);

    public async Task<ReportCollectionResult> CollectAsync(
        IReadOnlyList<DateOnly> reportDates,
        ReportCenterConfig config,
        IProgress<ReportRunProgress>? progress,
        CancellationToken cancellationToken)
    {
        if (!HasAuthenticationState) throw new InvalidOperationException("FineReport 登录状态尚未建立，请先点击“建立登录状态”。");
        var output = await RunNodeAsync("collect", config, reportDates, progress, cancellationToken);
        return JsonSerializer.Deserialize<ReportCollectionResult>(output, new JsonSerializerOptions(JsonSerializerDefaults.Web))
            ?? throw new InvalidOperationException("FineReport 自动化没有返回执行结果。");
    }

    internal static void ConfigureProcessEnvironment(ProcessStartInfo info, string? reportUrl)
    {
        foreach (var key in StaleProxyEnvVars)
            info.Environment.Remove(key);

        var bypassHosts = new List<string>();
        if (Uri.TryCreate((reportUrl ?? string.Empty).Trim(), UriKind.Absolute, out var uri) &&
            !string.IsNullOrWhiteSpace(uri.Host))
        {
            bypassHosts.Add(uri.Host);
        }
        bypassHosts.Add("localhost");
        bypassHosts.Add("127.0.0.1");

        var noProxy = string.Join(",", bypassHosts.Distinct(StringComparer.OrdinalIgnoreCase));
        info.Environment["NO_PROXY"] = noProxy;
        info.Environment["no_proxy"] = noProxy;
    }

    internal static string SanitizeDiagnosticText(string? text, string? password)
    {
        if (string.IsNullOrWhiteSpace(text)) return string.Empty;
        var sanitized = text.Trim();
        if (!string.IsNullOrEmpty(password))
        {
            sanitized = sanitized.Replace(password, "[REDACTED]", StringComparison.Ordinal);
            var escaped = Uri.EscapeDataString(password);
            if (!string.IsNullOrEmpty(escaped) && !string.Equals(escaped, password, StringComparison.Ordinal))
                sanitized = sanitized.Replace(escaped, "[REDACTED]", StringComparison.Ordinal);
        }
        const int maxLength = 600;
        return sanitized.Length <= maxLength ? sanitized : sanitized[..maxLength] + "...";
    }

    private Task<string> RunNodeAsync(
        string mode,
        ReportCenterConfig config,
        IReadOnlyList<DateOnly> dates,
        IProgress<ReportRunProgress>? progress,
        CancellationToken cancellationToken) =>
        _sessionGate.ExecuteAsync(
            ct => RunNodeCoreAsync(mode, config, dates, progress, ct),
            cancellationToken);

    private async Task<string> RunNodeCoreAsync(
        string mode,
        ReportCenterConfig config,
        IReadOnlyList<DateOnly> dates,
        IProgress<ReportRunProgress>? progress,
        CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        var credentials = ReportCenterCredentialsStore.Load();
        var info = new ProcessStartInfo("node")
        {
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false),
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
            CreateNoWindow = true
        };
        info.ArgumentList.Add((_runnerPathResolver ?? ResolveRunner)());
        var payload = JsonSerializer.Serialize(new
        {
            mode,
            reportUrl = config.ReportUrl,
            reportPath = config.ReportPath,
            sourceRoot = config.SourceRoot,
            rawFolder = config.RawFolder,
            headless = true,
            queryTimeoutSeconds = config.QueryTimeoutSeconds,
            downloadTimeoutSeconds = config.DownloadTimeoutSeconds,
            retryCount = config.RetryCount,
            authStatePath = ReportCenterConfigStore.AuthStatePath,
            reportDates = dates.Select(date => date.ToString("yyyy-MM-dd")),
            username = credentials.Username,
            password = credentials.Password
        });
        ConfigureProcessEnvironment(info, config.ReportUrl);
        info.Environment["NODE_PATH"] = (_nodeModulesResolver ?? ResolveNodeModules)();

        using var process = Process.Start(info) ?? throw new InvalidOperationException("无法启动 Node.js，请确认已安装 Node.js。");
        using var cancellation = cancellationToken.Register(() =>
        {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
        });

        try
        {
            await process.StandardInput.WriteAsync(payload);
            process.StandardInput.Close();

            var errorTask = process.StandardError.ReadToEndAsync(cancellationToken);
            string? result = null;
            var otherStdout = new List<string>();
            while (await process.StandardOutput.ReadLineAsync(cancellationToken) is { } line)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try
                {
                    using var message = JsonDocument.Parse(line);
                    var root = message.RootElement;
                    var type = root.TryGetProperty("type", out var typeEl) ? typeEl.GetString() : null;
                    if (type == "progress" && root.TryGetProperty("data", out var progressEl))
                    {
                        var value = progressEl.Deserialize<ReportRunProgress>(new JsonSerializerOptions(JsonSerializerDefaults.Web));
                        if (value is not null) progress?.Report(value);
                    }
                    else if (type == "result" && root.TryGetProperty("data", out var resultEl))
                    {
                        result = resultEl.GetRawText();
                    }
                    else
                    {
                        AddTailLine(otherStdout, line);
                    }
                }
                catch (JsonException)
                {
                    AddTailLine(otherStdout, line);
                }
            }

            await process.WaitForExitAsync(cancellationToken);
            var error = await errorTask;
            stopwatch.Stop();

            var sanitizedError = SanitizeDiagnosticText(error, credentials.Password);
            var sanitizedStdout = SanitizeDiagnosticText(string.Join(" | ", otherStdout), credentials.Password);

            if (process.ExitCode != 0)
            {
                var detail = BuildDiagnosticSummary(process.ExitCode, stopwatch.ElapsedMilliseconds, sanitizedError, sanitizedStdout);
                throw new InvalidOperationException(
                    string.IsNullOrEmpty(sanitizedError)
                        ? $"FineReport 自动化执行失败（{detail}）。"
                        : $"{sanitizedError}（{detail}）");
            }

            if (result is null)
            {
                var detail = BuildDiagnosticSummary(process.ExitCode, stopwatch.ElapsedMilliseconds, sanitizedError, sanitizedStdout);
                throw new InvalidOperationException($"FineReport 自动化没有返回执行结果（{detail}）。");
            }

            return result;
        }
        finally
        {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
        }
    }

    private static void AddTailLine(List<string> lines, string line)
    {
        if (lines.Count >= 10) lines.RemoveAt(0);
        lines.Add(line);
    }

    private static string BuildDiagnosticSummary(int exitCode, long elapsedMs, string stderr, string stdout)
    {
        var parts = new List<string>
        {
            $"ExitCode={exitCode}",
            $"ElapsedMs={elapsedMs}"
        };
        if (!string.IsNullOrEmpty(stderr)) parts.Add($"stderr={stderr}");
        if (!string.IsNullOrEmpty(stdout)) parts.Add($"stdout={stdout}");
        return string.Join("; ", parts);
    }

    internal static string ResolveRunner()
    {
        var root = FindRepositoryRoot();
        var candidates = new[]
        {
            Path.Combine(AppContext.BaseDirectory, "Assets", "ReportCenter", "finereport-runner.cjs"),
            root is null ? string.Empty : Path.Combine(root, "src", "ProductionAssistant.Assets", "ReportCenter", "finereport-runner.cjs")
        };
        return candidates.FirstOrDefault(File.Exists) ?? throw new InvalidOperationException("未找到 FineReport 自动化脚本。");
    }

    internal static string ResolveNodeModules()
    {
        var root = FindRepositoryRoot();
        var candidates = new[]
        {
            Path.Combine(AppContext.BaseDirectory, "Assets", "ReportCenter", "node_modules"),
            root is null ? string.Empty : Path.Combine(root, "tools", "experiments", "machining_summary", "playwright_test", "FineReportTest", "node_modules")
        };
        return candidates.FirstOrDefault(path => Directory.Exists(Path.Combine(path, "playwright")))
            ?? throw new InvalidOperationException("未找到 Playwright Node 依赖，请在报表中心自动化目录执行 npm install。");
    }

    private static string? FindRepositoryRoot()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
            if (File.Exists(Path.Combine(directory.FullName, "ProductionAssistant.sln"))) return directory.FullName;
        return null;
    }
}

public sealed record ReportCollectionItem(DateOnly ReportDate, string Path);
public sealed record ReportCollectionFailure(DateOnly ReportDate, string Error);
public sealed record ReportCollectionResult(
    IReadOnlyList<ReportCollectionItem> Succeeded,
    IReadOnlyList<ReportCollectionFailure> Failures);
