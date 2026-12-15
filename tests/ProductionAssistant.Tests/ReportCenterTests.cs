using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using ClosedXML.Excel;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

public sealed class ReportCenterTests
{
    private static readonly ReportDeviceDefinition[] Devices =
    [
        new("PAMA西", "026-BH001A"),
        new("PAMA东", "026-BH001B")
    ];

    [Fact]
    public void Cross_month_period_and_matrix_preserve_zero()
    {
        var period = ReportPeriodResolver.CrossMonth(2026, 8);
        Assert.Equal(new DateOnly(2026, 7, 21), period.StartDate);
        Assert.Equal(new DateOnly(2026, 8, 20), period.EndDate);
        Assert.Equal(31, period.Dates.Count);

        var reports = period.Dates.Select((date, index) => new MachineDailyReport(date,
            [new("PAMA西", index), new("PAMA东", index == 0 ? 0 : 1.5)])).ToArray();
        var matrix = MachiningHoursProcessor.Build(period, Devices, reports);
        Assert.Equal(0, matrix.Values["PAMA东"][period.StartDate]);
        Assert.Equal(31, matrix.Values["PAMA西"].Count);
    }

    [Fact]
    public void Matrix_rejects_missing_or_unknown_devices()
    {
        var date = new DateOnly(2026, 8, 20);
        var error = Assert.Throws<InvalidOperationException>(() => MachiningHoursProcessor.Build(
            new ReportPeriod(date, date), Devices,
            [new(date, [new("PAMA西", 1), new("未知设备", 2)])]));
        Assert.Contains("缺失", error.Message);
        Assert.Contains("未知", error.Message);
    }

    [Fact]
    public void Excel_reader_finds_dynamic_headers_and_validates_file_date()
    {
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.Tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        var path = Path.Combine(folder, "加工_2026-08-10.xlsx");
        try
        {
            using (var workbook = new XLWorkbook())
            {
                var sheet = workbook.AddWorksheet("sheet1");
                sheet.Cell(2, 2).Value = "重复标题值";
                sheet.Cell(2, 3).Value = "重复标题值";
                sheet.Cell(4, 2).Value = "设备名称";
                sheet.Cell(4, 7).Value = "实开台时";
                sheet.Cell(5, 2).Value = "PAMA西";
                sheet.Cell(5, 7).Value = 0;
                sheet.Cell(6, 2).Value = "PAMA东";
                sheet.Cell(6, 7).Value = "14.5";
                workbook.SaveAs(path);
            }
            var config = new ReportCenterConfig { ReportPath = ["加工"], Devices = [.. Devices] };
            var report = new MachineReportExcelService().Read(path, new DateOnly(2026, 8, 10), config);
            Assert.Equal(0, report.Devices[0].ActualMachineHours);
            Assert.Equal(14.5, report.Devices[1].ActualMachineHours);
            Assert.Throws<InvalidOperationException>(() => new MachineReportExcelService().Read(path, new DateOnly(2026, 8, 11), config));
        }
        finally { Directory.Delete(folder, true); }
    }

    [Fact]
    public void Summary_uses_manual_range_and_end_date_month_for_output()
    {
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.Tests", Guid.NewGuid().ToString("N"));
        try
        {
            var period = new ReportPeriod(new DateOnly(2026, 7, 25), new DateOnly(2026, 8, 18));
            var values = period.Dates.ToDictionary(date => date, _ => 1d);
            var matrix = new MachineHoursMatrix(period, [Devices[0]],
                new Dictionary<string, IReadOnlyDictionary<DateOnly, double>> { [Devices[0].Name] = values });
            var path = new MachineReportExcelService().WriteSummary(matrix,
                new ReportCenterConfig { OutputRoot = folder, ReportPath = ["加工"], Devices = [Devices[0]] });
            Assert.Contains(Path.Combine("2026年", "08月"), path);
            Assert.EndsWith("机加工汇总_2026-07-25_2026-08-18.xlsx", path);
        }
        finally { if (Directory.Exists(folder)) Directory.Delete(folder, true); }
    }

    [Fact]
    public void FineReport_runner_keeps_verified_export_menu_sequence()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "ProductionAssistant.sln")))
            directory = directory.Parent;
        Assert.NotNull(directory);
        var script = File.ReadAllText(Path.Combine(directory!.FullName, "src", "ProductionAssistant.Assets", "ReportCenter", "finereport-runner.cjs"));
        var export = script.IndexOf("getByText('导出', { exact: true })", StringComparison.Ordinal);
        var excel = script.IndexOf("locator('div').filter({ hasText: 'Excel' }).nth(1)", StringComparison.Ordinal);
        var hover = script.IndexOf("await excelMenu.hover()", StringComparison.Ordinal);
        var pageExport = script.IndexOf("locator('div').filter({ hasText: '分页导出' }).nth(1)", StringComparison.Ordinal);
        var downloadWait = script.IndexOf("page.waitForEvent('download'", StringComparison.Ordinal);
        var click = script.IndexOf("await pageExportButton.click()", StringComparison.Ordinal);
        Assert.True(export >= 0 && export < excel && excel < hover && hover < pageExport && pageExport < downloadWait && downloadWait < click,
            "正式 runner 没有保持已验证的导出、Excel hover、分页导出、提前监听下载顺序。");
        Assert.Contains("for (let index = 0; index < config.reportDates.length; index++)", script, StringComparison.Ordinal);
        Assert.Contains(".locator('.bi-basic-button.cursor-pointer.bi-node').click", script, StringComparison.Ordinal);
        Assert.Contains("await download.saveAs(target)", script, StringComparison.Ordinal);
        Assert.DoesNotContain(".downloads", script, StringComparison.Ordinal);
        Assert.Contains("chromium.launch(buildLaunchOptions(config.reportUrl))", script, StringComparison.Ordinal);
        Assert.Contains("--proxy-bypass-list=", script, StringComparison.Ordinal);
        Assert.Contains("emit({ type: 'result', data: { authenticated: true } })", script, StringComparison.Ordinal);
        Assert.DoesNotContain("if (!File.Exists(target))", File.ReadAllText(Path.Combine(directory.FullName,
            "src", "ProductionAssistant.Infrastructure", "Services", "ReportCenterService.cs")), StringComparison.Ordinal);
        var collector = File.ReadAllText(Path.Combine(directory.FullName, "src", "ProductionAssistant.Infrastructure", "Services", "FineReportCollector.cs"));
        Assert.Contains("StandardInputEncoding = new UTF8Encoding(false)", collector, StringComparison.Ordinal);
        Assert.Contains("StandardOutputEncoding = Encoding.UTF8", collector, StringComparison.Ordinal);
        Assert.Contains("StandardErrorEncoding = Encoding.UTF8", collector, StringComparison.Ordinal);
        Assert.Contains(".replace(/^\\uFEFF/, '')", script, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SaveConnectionCredentials_preserves_encrypted_password_and_paths_when_password_omitted()
    {
        var originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.Tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            var sourceDir = Path.Combine(folder, "source");
            var outputDir = Path.Combine(folder, "output");
            var service = new ReportCenterService();
            service.SaveConfig(sourceDir, outputDir, "https://fr.initial.local/webroot", "alice", "SecretPass!123");

            await service.SaveConnectionCredentialsAsync("https://fr.updated.local/webroot///", "bob", null, false, CancellationToken.None);
            var creds = ReportCenterCredentialsStore.Load();
            var config = ReportCenterConfigStore.Load();
            Assert.Equal("https://fr.updated.local/webroot", config.ReportUrl);
            Assert.Equal(sourceDir, config.SourceRoot);
            Assert.Equal(outputDir, config.OutputRoot);
            Assert.Equal("bob", creds.Username);
            Assert.Equal("SecretPass!123", creds.Password);

            // Masked placeholder must never overwrite encrypted password
            await service.SaveConnectionCredentialsAsync("https://fr.updated.local/webroot", "bob", "••••••••••••", false, CancellationToken.None);
            Assert.Equal("SecretPass!123", ReportCenterCredentialsStore.Load().Password);

            var rawCredsFile = File.ReadAllText(Path.Combine(RuntimeEnvironment.DataDirectory, "report-center-credentials.json"));
            Assert.DoesNotContain("SecretPass!123", rawCredsFile, StringComparison.Ordinal);
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", originalDataDir);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public async Task SaveConnectionCredentials_updates_password_with_dpapi_and_supports_clear()
    {
        var originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.Tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            var sourceDir = Path.Combine(folder, "source");
            var outputDir = Path.Combine(folder, "output");
            var service = new ReportCenterService();
            service.SaveConfig(sourceDir, outputDir, "https://fr.initial.local", "alice", "OldPass!123");

            await service.SaveConnectionCredentialsAsync("https://fr.initial.local/", "alice", "NewPass!456", false, CancellationToken.None);
            var creds = ReportCenterCredentialsStore.Load();
            var config = ReportCenterConfigStore.Load();
            Assert.Equal("NewPass!456", creds.Password);
            Assert.Equal(sourceDir, config.SourceRoot);
            Assert.Equal(outputDir, config.OutputRoot);

            var rawCredsFile = File.ReadAllText(Path.Combine(RuntimeEnvironment.DataDirectory, "report-center-credentials.json"));
            Assert.DoesNotContain("NewPass!456", rawCredsFile, StringComparison.Ordinal);

            await service.SaveConnectionCredentialsAsync("https://fr.initial.local", "alice", null, true, CancellationToken.None);
            Assert.False(ReportCenterCredentialsStore.IsConfigured());
            Assert.False(ReportCenterCredentialsStore.HasPassword());
            Assert.Equal("https://fr.initial.local", ReportCenterConfigStore.Load().ReportUrl);
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", originalDataDir);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public async Task SavePaths_preserves_report_url_username_and_encrypted_password()
    {
        var originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.Tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            var service = new ReportCenterService();
            await service.SaveConnectionCredentialsAsync("https://fr.keep.local/decision", "alice", "KeepPass!789", false, CancellationToken.None);

            var nextSource = Path.Combine(folder, "next-source");
            var nextOutput = Path.Combine(folder, "next-output");
            service.SavePaths(nextSource, nextOutput);

            var config = ReportCenterConfigStore.Load();
            var creds = ReportCenterCredentialsStore.Load();
            Assert.Equal(nextSource, config.SourceRoot);
            Assert.Equal(nextOutput, config.OutputRoot);
            Assert.Equal("https://fr.keep.local/decision", config.ReportUrl);
            Assert.Equal("alice", creds.Username);
            Assert.Equal("KeepPass!789", creds.Password);
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", originalDataDir);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public async Task GetState_never_exposes_plaintext_password_and_returns_boolean_flags()
    {
        var originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.Tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            var service = new ReportCenterService();
            await service.SaveConnectionCredentialsAsync("https://fr.state.local", "alice", "SuperSecret!999", false, CancellationToken.None);

            var json = System.Text.Json.JsonSerializer.Serialize(service.GetState());
            Assert.DoesNotContain("SuperSecret!999", json, StringComparison.Ordinal);
            Assert.DoesNotContain("\"password\"", json, StringComparison.OrdinalIgnoreCase);

            using var doc = System.Text.Json.JsonDocument.Parse(json);
            Assert.True(doc.RootElement.GetProperty("credentialsConfigured").GetBoolean());
            Assert.True(doc.RootElement.GetProperty("hasPassword").GetBoolean());
            Assert.True(doc.RootElement.GetProperty("passwordConfigured").GetBoolean());
            Assert.Equal("alice", doc.RootElement.GetProperty("username").GetString());
            Assert.Equal("https://fr.state.local", doc.RootElement.GetProperty("reportUrl").GetString());
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", originalDataDir);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public async Task FineReportCollector_strips_stale_proxies_sets_no_proxy_and_logs_sanitized_diagnostics()
    {
        var info = new ProcessStartInfo("node");
        info.Environment["HTTP_PROXY"] = "http://stale-proxy:8080";
        info.Environment["HTTPS_PROXY"] = "http://stale-proxy:8080";
        info.Environment["ALL_PROXY"] = "socks5://stale-proxy:1080";
        info.Environment["http_proxy"] = "http://stale-proxy:8080";
        info.Environment["https_proxy"] = "http://stale-proxy:8080";
        info.Environment["all_proxy"] = "socks5://stale-proxy:1080";

        FineReportCollector.ConfigureProcessEnvironment(info, "https://fr.tz.com.cn:8443/webroot/decision");
        Assert.False(info.Environment.ContainsKey("HTTP_PROXY"));
        Assert.False(info.Environment.ContainsKey("HTTPS_PROXY"));
        Assert.False(info.Environment.ContainsKey("ALL_PROXY"));
        Assert.False(info.Environment.ContainsKey("http_proxy"));
        Assert.False(info.Environment.ContainsKey("https_proxy"));
        Assert.False(info.Environment.ContainsKey("all_proxy"));
        Assert.Contains("fr.tz.com.cn", info.Environment["NO_PROXY"], StringComparison.OrdinalIgnoreCase);
        Assert.Contains("fr.tz.com.cn", info.Environment["no_proxy"], StringComparison.OrdinalIgnoreCase);

        var originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.Tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            ReportCenterCredentialsStore.Save("alice", "SecretPass!999");

            var failScript = Path.Combine(folder, "fail-runner.cjs");
            File.WriteAllText(failScript, "console.error('login failed with SecretPass!999'); process.exit(2);");
            var failCollector = new FineReportCollector(() => failScript, () => folder);
            var failEx = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                failCollector.CaptureAuthenticationAsync(new ReportCenterConfig { ReportUrl = "https://fr.tz.com.cn" }, CancellationToken.None));
            Assert.Contains("ExitCode=2", failEx.Message, StringComparison.Ordinal);
            Assert.Contains("ElapsedMs=", failEx.Message, StringComparison.Ordinal);
            Assert.Contains("[REDACTED]", failEx.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("SecretPass!999", failEx.Message, StringComparison.Ordinal);

            var noResultScript = Path.Combine(folder, "no-result-runner.cjs");
            File.WriteAllText(noResultScript, "console.log('unexpected line');");
            var noResultCollector = new FineReportCollector(() => noResultScript, () => folder);
            var noResultEx = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                noResultCollector.CaptureAuthenticationAsync(new ReportCenterConfig { ReportUrl = "https://fr.tz.com.cn" }, CancellationToken.None));
            Assert.Contains("FineReport 自动化没有返回执行结果", noResultEx.Message, StringComparison.Ordinal);
            Assert.Contains("ExitCode=0", noResultEx.Message, StringComparison.Ordinal);
            Assert.Contains("stdout=unexpected line", noResultEx.Message, StringComparison.Ordinal);
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", originalDataDir);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    [Fact]
    public async Task ReportCenterService_resets_handler_on_network_reset_and_preserves_socket_error_details()
    {
        var originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
        var folder = Path.Combine(Path.GetTempPath(), "ProductionAssistant.Tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", folder);
        try
        {
            var createdHandlers = 0;
            var service = new ReportCenterService(() =>
            {
                createdHandlers++;
                var attempt = createdHandlers;
                return new StubHttpMessageHandler((_, _) =>
                {
                    if (attempt == 1)
                    {
                        throw new HttpRequestException(
                            "connect failed",
                            new SocketException((int)SocketError.HostUnreachable));
                    }
                    return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK));
                });
            });

            var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                service.SaveBaseUrlAsync("https://fr.tz.com.cn/webroot", CancellationToken.None));
            Assert.Contains("SocketException", error.Message, StringComparison.Ordinal);
            Assert.Contains("HostUnreachable", error.Message, StringComparison.Ordinal);
            Assert.Equal(1, createdHandlers);

            service.ResetNetworkHandler();
            await service.SaveBaseUrlAsync("https://fr.tz.com.cn/webroot", CancellationToken.None);
            Assert.Equal(2, createdHandlers);
            Assert.Equal("https://fr.tz.com.cn/webroot", ReportCenterConfigStore.Load().ReportUrl);
        }
        finally
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", originalDataDir);
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    private sealed class StubHttpMessageHandler(
        Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> handler) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            handler(request, cancellationToken);
    }
}
