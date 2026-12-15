using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Text.Json;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed class ReportCenterService
{
    private const string MaskedCredentialPlaceholder = "••••••••••••";
    private readonly FineReportCollector _collector;
    private readonly MachineReportExcelService _excel = new();
    private readonly Func<HttpMessageHandler> _handlerFactory;
    private readonly object _httpLock = new();
    private HttpClient? _httpClient;

    public ReportCenterService()
        : this(null, null, subscribeNetworkChange: true)
    {
    }

    internal ReportCenterService(
        Func<HttpMessageHandler>? handlerFactory = null,
        FineReportCollector? collector = null,
        bool subscribeNetworkChange = false)
    {
        _handlerFactory = handlerFactory ?? CreateDefaultHandler;
        _collector = collector ?? new FineReportCollector();
        if (subscribeNetworkChange)
        {
            NetworkChange.NetworkAddressChanged += (_, _) => ResetNetworkHandler();
            NetworkChange.NetworkAvailabilityChanged += (_, _) => ResetNetworkHandler();
        }
    }

    private static HttpMessageHandler CreateDefaultHandler() =>
        new SocketsHttpHandler
        {
            PooledConnectionLifetime = TimeSpan.FromSeconds(30),
            UseProxy = false,
            AllowAutoRedirect = false
        };

    public void ResetNetworkHandler()
    {
        lock (_httpLock)
        {
            _httpClient = null;
        }
    }

    private HttpClient GetHttpClient()
    {
        lock (_httpLock)
        {
            _httpClient ??= new HttpClient(_handlerFactory(), disposeHandler: true);
            return _httpClient;
        }
    }

    private static string CleanReportUrl(string? reportUrl) =>
        (reportUrl ?? string.Empty).Trim().TrimEnd('/');

    public object GetState()
    {
        var config = ReportCenterConfigStore.Load();
        var credentials = ReportCenterCredentialsStore.Load();
        var hasPassword = !string.IsNullOrWhiteSpace(credentials.Password);
        var credentialsConfigured = !string.IsNullOrWhiteSpace(credentials.Username) && hasPassword;
        return new
        {
            config.Name,
            authenticated = _collector.HasAuthenticationState,
            credentialsConfigured,
            hasPassword,
            passwordConfigured = hasPassword,
            configPath = ReportCenterConfigStore.ConfigPath,
            sourceRoot = config.SourceRoot,
            outputRoot = config.OutputRoot,
            reportUrl = config.ReportUrl,
            username = credentials.Username,
            devices = config.Devices.Count
        };
    }

    public object SaveConfig(string sourceRoot, string outputRoot, string reportUrl, string username, string password)
    {
        var cleanedUrl = CleanReportUrl(reportUrl);
        if (!Uri.TryCreate(cleanedUrl, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
            throw new InvalidOperationException("请输入有效的报表网页地址。");
        if (string.IsNullOrWhiteSpace(sourceRoot) || string.IsNullOrWhiteSpace(outputRoot))
            throw new InvalidOperationException("源文件位置和输出位置不能为空。");
        Directory.CreateDirectory(sourceRoot.Trim());
        Directory.CreateDirectory(outputRoot.Trim());
        var config = ReportCenterConfigStore.Load();
        config.SourceRoot = sourceRoot.Trim();
        config.OutputRoot = outputRoot.Trim();
        config.ReportUrl = cleanedUrl;
        ReportCenterConfigStore.Save(config);
        var passwordInput = string.Equals(password, MaskedCredentialPlaceholder, StringComparison.Ordinal)
            ? string.Empty
            : (password ?? string.Empty);
        ReportCenterCredentialsStore.Save(username, passwordInput);
        if (File.Exists(ReportCenterConfigStore.AuthStatePath)) File.Delete(ReportCenterConfigStore.AuthStatePath);
        return GetState();
    }

    public object ClearSession(bool clearCredentials = false)
    {
        ResetNetworkHandler();
        if (File.Exists(ReportCenterConfigStore.AuthStatePath)) File.Delete(ReportCenterConfigStore.AuthStatePath);
        if (clearCredentials) ReportCenterCredentialsStore.Clear();
        return GetState();
    }

    public Task<object> SaveConnectionCredentialsAsync(
        string reportUrl,
        string? username,
        string? password,
        bool clearPassword,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        ResetNetworkHandler();
        var cleanedUrl = CleanReportUrl(reportUrl);
        if (!Uri.TryCreate(cleanedUrl, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
            throw new InvalidOperationException("请输入有效的内网系统或帆软地址（以 http:// 或 https:// 开头）。");

        var config = ReportCenterConfigStore.Load();
        var current = ReportCenterCredentialsStore.Load();
        var urlChanged = !string.Equals(CleanReportUrl(config.ReportUrl), cleanedUrl, StringComparison.OrdinalIgnoreCase);
        config.ReportUrl = cleanedUrl;
        ReportCenterConfigStore.Save(config);

        if (clearPassword)
        {
            ReportCenterCredentialsStore.Clear();
            if (File.Exists(ReportCenterConfigStore.AuthStatePath)) File.Delete(ReportCenterConfigStore.AuthStatePath);
            return Task.FromResult(GetState());
        }

        var trimmedUsername = (username ?? string.Empty).Trim();
        var passwordInput = string.Equals(password, MaskedCredentialPlaceholder, StringComparison.Ordinal)
            ? string.Empty
            : (password ?? string.Empty);
        if (string.IsNullOrWhiteSpace(trimmedUsername))
            throw new InvalidOperationException("请输入内网登录账号。");
        var effectivePassword = string.IsNullOrEmpty(passwordInput) ? current.Password : passwordInput;
        if (string.IsNullOrEmpty(effectivePassword))
            throw new InvalidOperationException("请输入内网登录密码。");

        var usernameChanged = !string.Equals(current.Username.Trim(), trimmedUsername, StringComparison.Ordinal);
        ReportCenterCredentialsStore.Save(trimmedUsername, passwordInput);
        if ((urlChanged || usernameChanged || !string.IsNullOrEmpty(passwordInput)) &&
            File.Exists(ReportCenterConfigStore.AuthStatePath))
        {
            File.Delete(ReportCenterConfigStore.AuthStatePath);
        }
        return Task.FromResult(GetState());
    }

    public object SavePaths(string sourceRoot, string outputRoot)
    {
        if (string.IsNullOrWhiteSpace(sourceRoot) || string.IsNullOrWhiteSpace(outputRoot))
            throw new InvalidOperationException("源文件位置和输出位置不能为空。");
        var trimmedSource = sourceRoot.Trim();
        var trimmedOutput = outputRoot.Trim();
        Directory.CreateDirectory(trimmedSource);
        Directory.CreateDirectory(trimmedOutput);
        var config = ReportCenterConfigStore.Load();
        config.SourceRoot = trimmedSource;
        config.OutputRoot = trimmedOutput;
        ReportCenterConfigStore.Save(config);
        return GetState();
    }

    public async Task<object> SaveBaseUrlAsync(string reportUrl, CancellationToken cancellationToken)
    {
        var trimmed = CleanReportUrl(reportUrl);
        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
            throw new InvalidOperationException("请输入有效的内网系统或帆软地址（以 http:// 或 https:// 开头）。");

        var client = GetHttpClient();
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(8));
        try
        {
            using var response = await client.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, timeoutCts.Token);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException($"无法连接到内网地址 {trimmed}：{FormatNetworkExceptionDetail(ex)}", ex);
        }

        var config = ReportCenterConfigStore.Load();
        var changed = !string.Equals(config.ReportUrl, trimmed, StringComparison.OrdinalIgnoreCase);
        config.ReportUrl = trimmed;
        ReportCenterConfigStore.Save(config);
        if (changed && File.Exists(ReportCenterConfigStore.AuthStatePath)) File.Delete(ReportCenterConfigStore.AuthStatePath);
        return GetState();
    }

    public Task CaptureAuthenticationAsync(CancellationToken cancellationToken)
    {
        ResetNetworkHandler();
        return _collector.CaptureAuthenticationAsync(ReportCenterConfigStore.Load(), cancellationToken);
    }

    private static string FormatNetworkExceptionDetail(Exception exception)
    {
        var parts = new List<string>();
        for (var current = exception; current is not null; current = current.InnerException)
        {
            var segment = current switch
            {
                SocketException socketEx => $"{current.GetType().Name}({socketEx.SocketErrorCode}): {current.Message}",
                AuthenticationException => $"{current.GetType().Name}(SslStream): {current.Message}",
                _ => $"{current.GetType().Name}: {current.Message}"
            };
            parts.Add(segment);
        }
        return string.Join(" -> ", parts);
    }

    public async Task<ReportRunSummary> RunAsync(
        DateOnly startDate,
        DateOnly endDate,
        IProgress<ReportRunProgress>? progress,
        CancellationToken cancellationToken)
    {
        var config = ReportCenterConfigStore.Load();
        if (endDate < startDate) throw new InvalidOperationException("结束日期不能早于开始日期。");
        if (endDate.DayNumber - startDate.DayNumber > 366) throw new InvalidOperationException("单次统计范围不能超过 366 天。");
        var period = new ReportPeriod(startDate, endDate);
        var started = DateTimeOffset.Now;
        var runId = Guid.NewGuid().ToString("N");
        var reports = new List<MachineDailyReport>();
        var warnings = new List<string>();
        var dates = period.Dates;
        progress?.Report(new("collect", 0, dates.Count, "正在批量导出日报"));
        var collection = await _collector.CollectAsync(dates, config, progress, cancellationToken);
        var failures = collection.Failures.Select(failure => $"{failure.ReportDate:yyyy-MM-dd} 导出失败：{failure.Error}").ToList();

        for (var index = 0; index < collection.Succeeded.Count; index++)
        {
            var item = collection.Succeeded[index];
            try
            {
                reports.Add(_excel.Read(item.Path, item.ReportDate, config));
                progress?.Report(new("parse", index + 1, dates.Count, $"{item.ReportDate:yyyy-MM-dd} 已解析"));
            }
            catch (Exception ex)
            {
                failures.Add($"{item.ReportDate:yyyy-MM-dd} 解析失败：{ex.Message}");
            }
        }

        if (failures.Count > 0)
        {
            await AppendRunLogAsync(new { runId, started, finishedAt = DateTimeOffset.Now, period, plannedReports = dates.Count,
                exportedReports = collection.Succeeded.Count, parsedReports = reports.Count, failures }, cancellationToken);
            throw new InvalidOperationException($"本次任务有 {failures.Count} 个失败日期，未生成汇总：{string.Join("；", failures)}");
        }

        var matrix = MachiningHoursProcessor.Build(period, config.Devices, reports);
        progress?.Report(new("summary", dates.Count, dates.Count, "正在生成周期汇总"));
        var summaryPath = _excel.WriteSummary(matrix, config);
        progress?.Report(new("complete", dates.Count, dates.Count, "汇总文件已生成"));
        var summary = new ReportRunSummary(runId, started, DateTimeOffset.Now, period, dates.Count, dates.Count,
            reports.Count, config.Devices.Count, config.Devices.Count * dates.Count, config.Devices.Count * dates.Count,
            summaryPath, warnings);
        await AppendRunLogAsync(summary, cancellationToken);
        return summary;
    }

    private static async Task AppendRunLogAsync(object value, CancellationToken cancellationToken)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(ReportCenterConfigStore.LogPath)!);
        await File.AppendAllTextAsync(ReportCenterConfigStore.LogPath, JsonSerializer.Serialize(value) + Environment.NewLine, cancellationToken);
    }
}
