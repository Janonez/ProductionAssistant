using System.Diagnostics;
using System.Globalization;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed record FineReportWriteCellSpec(
    string Cell,
    string Label,
    string Value,
    string? Format,
    string OnEmpty);

public sealed record FineReportWriteTarget(
    IReadOnlyList<string> ReportPath,
    string EntryId,
    string DateWidget,
    string QueryButton,
    string SubmitButton);

public sealed record FineReportWriteRequest(
    string ReportDate,
    bool SkipIfUnchanged,
    FineReportWriteTarget Target,
    IReadOnlyList<FineReportWriteCellSpec> Fields);

public sealed record FineReportCellMismatch(
    string Cell,
    string Label,
    string Expected,
    string Actual);

public sealed record FineReportWriteRunnerResult(
    bool Ok,
    string Outcome,
    string? ErrorCode,
    string Message,
    bool Unchanged,
    IReadOnlyList<string> UpdatedCells,
    IReadOnlyList<string> SkippedCells,
    IReadOnlyList<FineReportCellMismatch> Mismatches);

public interface IFineReportWriteRunner
{
    Task<FineReportWriteRunnerResult> WriteAsync(
        FineReportWriteRequest request,
        CancellationToken cancellationToken = default);
}

public sealed class NodeFineReportWriteRunner : IFineReportWriteRunner
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly Func<string>? _runnerPathResolver;
    private readonly Func<string>? _nodeModulesResolver;
    private readonly TimeSpan? _watchdogTimeout;

    public NodeFineReportWriteRunner()
        : this(null, null, null)
    {
    }

    internal NodeFineReportWriteRunner(
        Func<string>? runnerPathResolver = null,
        Func<string>? nodeModulesResolver = null,
        TimeSpan? watchdogTimeout = null)
    {
        _runnerPathResolver = runnerPathResolver;
        _nodeModulesResolver = nodeModulesResolver;
        _watchdogTimeout = watchdogTimeout;
    }

    public async Task<FineReportWriteRunnerResult> WriteAsync(
        FineReportWriteRequest request,
        CancellationToken cancellationToken = default)
    {
        var config = ReportCenterConfigStore.Load();
        var credentials = ReportCenterCredentialsStore.Load();
        if (string.IsNullOrWhiteSpace(config.ReportUrl))
        {
            return new FineReportWriteRunnerResult(
                false,
                "failed",
                "SessionExpired",
                "尚未配置内网系统地址，请前往设置完成配置。",
                false,
                [],
                [],
                []);
        }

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
        info.ArgumentList.Add((_runnerPathResolver ?? FineReportCollector.ResolveRunner)());

        var payload = JsonSerializer.Serialize(new
        {
            mode = "write",
            reportUrl = config.ReportUrl,
            headless = true,
            queryTimeoutSeconds = Math.Max(15, config.QueryTimeoutSeconds),
            authStatePath = ReportCenterConfigStore.AuthStatePath,
            username = credentials.Username,
            password = credentials.Password,
            reportDate = request.ReportDate,
            skipIfUnchanged = request.SkipIfUnchanged,
            target = new
            {
                reportPath = request.Target.ReportPath,
                entryId = request.Target.EntryId,
                dateWidget = request.Target.DateWidget,
                queryButton = request.Target.QueryButton,
                submitButton = request.Target.SubmitButton
            },
            fields = request.Fields.Select(f => new
            {
                cell = f.Cell,
                label = f.Label,
                value = f.Value,
                format = f.Format,
                onEmpty = f.OnEmpty
            })
        }, JsonOptions);

        FineReportCollector.ConfigureProcessEnvironment(info, config.ReportUrl);
        info.Environment["NODE_PATH"] = (_nodeModulesResolver ?? FineReportCollector.ResolveNodeModules)();

        var effectiveWatchdog = _watchdogTimeout ?? TimeSpan.FromSeconds(Math.Max(60, config.QueryTimeoutSeconds * 4));
        using var watchdogCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        watchdogCts.CancelAfter(effectiveWatchdog);
        var processToken = watchdogCts.Token;

        using var process = Process.Start(info)
            ?? throw new InvalidOperationException("无法启动 Node.js，请确认已安装 Node.js。");
        using var cancellation = processToken.Register(() =>
        {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
        });

        try
        {
            await process.StandardInput.WriteAsync(payload.AsMemory(), processToken);
            process.StandardInput.Close();

            var errorTask = process.StandardError.ReadToEndAsync(processToken);
            string? resultJson = null;
            var otherStdout = new List<string>();

            while (await process.StandardOutput.ReadLineAsync(processToken) is { } line)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try
                {
                    using var doc = JsonDocument.Parse(line);
                    var root = doc.RootElement;
                    var type = root.TryGetProperty("type", out var typeEl) ? typeEl.GetString() : null;
                    if (type == "result" && root.TryGetProperty("data", out var dataEl))
                    {
                        resultJson = dataEl.GetRawText();
                    }
                    else
                    {
                        if (otherStdout.Count >= 10) otherStdout.RemoveAt(0);
                        otherStdout.Add(line);
                    }
                }
                catch (JsonException)
                {
                    if (otherStdout.Count >= 10) otherStdout.RemoveAt(0);
                    otherStdout.Add(line);
                }
            }

            await process.WaitForExitAsync(processToken);
            var error = await errorTask;
            var sanitizedError = FineReportCollector.SanitizeDiagnosticText(error, credentials.Password);

            if (!string.IsNullOrWhiteSpace(resultJson))
            {
                var parsed = JsonSerializer.Deserialize<FineReportWriteRunnerResult>(resultJson, JsonOptions);
                if (parsed is not null)
                    return parsed;
            }

            var fallbackMessage = string.IsNullOrWhiteSpace(sanitizedError)
                ? $"内网同步执行失败（退出码 {process.ExitCode}）。"
                : sanitizedError;
            return new FineReportWriteRunnerResult(
                false,
                "failed",
                "RunnerError",
                fallbackMessage,
                false,
                [],
                [],
                []);
        }
        catch (OperationCanceledException) when (watchdogCts.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            return new FineReportWriteRunnerResult(
                false,
                "failed",
                "RunnerTimeout",
                $"内网同步执行超时（>{effectiveWatchdog.TotalSeconds:0}秒），已强制终止后台进程。",
                false,
                [],
                [],
                []);
        }
        finally
        {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
        }
    }
}

public sealed record IntranetSyncRequest(
    IReadOnlyList<string> RecordIds,
    bool ConfirmUncertain = false,
    bool IsAutoRelay = false);

public sealed record IntranetSyncRowResult(
    string RecordId,
    bool Ok,
    string SyncStatus,
    string SyncNote,
    string? ErrorCode,
    bool ConfirmationRequired,
    bool ShortCircuited);

public sealed record IntranetSyncBatchResult(
    int Total,
    int SyncedCount,
    int FailedCount,
    int UncertainCount,
    bool ShortCircuited,
    string? ShortCircuitCode,
    IReadOnlyList<IntranetSyncRowResult> Items);

public sealed class IntranetSyncService
{
    private static readonly IReadOnlyList<TimeSpan> DefaultPatchRetryDelays =
    [
        TimeSpan.FromMilliseconds(500),
        TimeSpan.FromMilliseconds(1500),
        TimeSpan.FromMilliseconds(3000)
    ];

    private readonly Func<DataConnectionProfile, IProductionCuttingTeableGateway> _gatewayFactory;
    private readonly IFineReportWriteRunner _runner;
    private readonly FineReportSessionGate _sessionGate;
    private readonly string? _syncConfigPath;
    private readonly Func<Uri, CancellationToken, Task<bool>> _preflightProbe;
    private readonly Func<string?> _reportUrlResolver;
    private readonly IReadOnlyList<TimeSpan> _patchRetryDelays;

    public IntranetSyncService(
        Func<DataConnectionProfile, IProductionCuttingTeableGateway>? gatewayFactory = null,
        IFineReportWriteRunner? runner = null,
        FineReportSessionGate? sessionGate = null,
        string? syncConfigPath = null,
        Func<Uri, CancellationToken, Task<bool>>? preflightProbe = null,
        Func<string?>? reportUrlResolver = null,
        IReadOnlyList<TimeSpan>? patchRetryDelays = null)
    {
        _gatewayFactory = gatewayFactory ?? (profile => new TeableClientCuttingGateway(profile));
        _runner = runner ?? new NodeFineReportWriteRunner();
        _sessionGate = sessionGate ?? FineReportSessionGate.Shared;
        _syncConfigPath = syncConfigPath;
        _preflightProbe = preflightProbe ?? DefaultTcpPreflightAsync;
        _reportUrlResolver = reportUrlResolver ?? (() => ReportCenterConfigStore.Load().ReportUrl);
        _patchRetryDelays = patchRetryDelays ?? DefaultPatchRetryDelays;
    }

    public async Task<IntranetSyncBatchResult> SyncAsync(
        DataConnectionProfile profile,
        string cuttingTableId,
        IntranetSyncRequest request,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(cuttingTableId))
            throw new InvalidOperationException("尚未绑定下料目标数据表，请先在配置中完成设置。");

        var recordIds = request.RecordIds
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Select(id => id.Trim())
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        if (recordIds.Length == 0)
            throw new InvalidOperationException("请提供至少一条待同步的记录编号。");

        using var gateway = _gatewayFactory(profile);
        var cuttingFieldsMeta = await gateway.ReadFieldsAsync(cuttingTableId, cancellationToken);
        var cuttingByName = ProductionCuttingWriteService.IndexFieldsByName(cuttingFieldsMeta);

        var dateField = ProductionCuttingWriteService.RequireField(cuttingByName, "日期");
        var shiftField = ProductionCuttingWriteService.RequireField(cuttingByName, "排班");
        var countField = ProductionCuttingWriteService.RequireField(cuttingByName, "数量（张）");
        var weightField = ProductionCuttingWriteService.RequireField(cuttingByName, "下料（吨）");
        var projectLinkField = ProductionCuttingWriteService.RequireField(cuttingByName, "项目");
        var syncStatusField = ProductionCuttingWriteService.RequireField(cuttingByName, "同步状态");
        var syncNoteField = ProductionCuttingWriteService.RequireField(cuttingByName, "同步说明");

        IntranetSyncBusinessConfig cuttingRule;
        try
        {
            var syncConfig = IntranetSyncConfigStore.Load(_syncConfigPath);
            if (!syncConfig.Businesses.TryGetValue("cutting", out var cfg) || cfg is null)
                throw new InvalidOperationException("内网同步规则缺少 cutting（下料）配置。");
            if (!cfg.Enabled)
                throw new InvalidOperationException("内网同步规则当前已禁用。");
            cuttingRule = cfg;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            return await FailAllRecordsAsync(
                gateway,
                cuttingTableId,
                syncStatusField.FieldId,
                syncNoteField.FieldId,
                recordIds,
                "InvalidConfig",
                ex.Message,
                cancellationToken);
        }

        var projectTableId = projectLinkField.ForeignTableId;
        if (string.IsNullOrWhiteSpace(projectTableId))
        {
            return await FailAllRecordsAsync(
                gateway,
                cuttingTableId,
                syncStatusField.FieldId,
                syncNoteField.FieldId,
                recordIds,
                "MissingForeignTable",
                "下料表「项目」列未关联到项目主表，无法获取工作令与用户。",
                cancellationToken);
        }

        var projectFieldsMeta = await gateway.ReadFieldsAsync(projectTableId, cancellationToken);
        var projectOptions = new List<NotionPropertyOption>(projectFieldsMeta.Count);
        foreach (var node in projectFieldsMeta)
        {
            if (node is not JsonObject obj) continue;
            var id = obj["id"]?.GetValue<string>()?.Trim();
            var name = obj["name"]?.GetValue<string>()?.Trim();
            var type = obj["type"]?.GetValue<string>()?.Trim() ?? string.Empty;
            if (!string.IsNullOrWhiteSpace(id) && !string.IsNullOrWhiteSpace(name))
                projectOptions.Add(new NotionPropertyOption(name, type, string.Empty, id));
        }
        var resolvedProjectRoles = ProductionMessageMapping.ResolveProjectMasterFields(projectOptions);
        resolvedProjectRoles.TryGetValue(ProductionMessageMapping.ProjectMasterRoles.WorkOrder, out var workOrderField);
        resolvedProjectRoles.TryGetValue(ProductionMessageMapping.ProjectMasterRoles.Customer, out var customerField);

        var items = new List<IntranetSyncRowResult>(recordIds.Length);
        string? shortCircuitCode = null;
        string? shortCircuitNote = null;
        var preflightChecked = false;

        foreach (var recordId in recordIds)
        {
            cancellationToken.ThrowIfCancellationRequested();

            if (!string.IsNullOrWhiteSpace(shortCircuitCode) && !string.IsNullOrWhiteSpace(shortCircuitNote))
            {
                await PatchSyncStateAsync(
                    gateway,
                    cuttingTableId,
                    recordId,
                    syncStatusField.FieldId,
                    syncNoteField.FieldId,
                    "同步失败",
                    shortCircuitNote,
                    cancellationToken);

                items.Add(new IntranetSyncRowResult(
                    recordId,
                    false,
                    "同步失败",
                    shortCircuitNote,
                    shortCircuitCode,
                    false,
                    true));
                continue;
            }

            JsonObject recordObj;
            try
            {
                recordObj = await gateway.ReadRecordAsync(cuttingTableId, recordId, cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                var errNote = $"读取记录失败：{TeableDataProvider.SanitizeError(ex.Message, profile.Secret)}";
                items.Add(new IntranetSyncRowResult(recordId, false, "同步失败", errNote, "ReadRecordFailed", false, false));
                continue;
            }

            var fieldsObj = recordObj["fields"] as JsonObject ?? new JsonObject();
            var currentStatus = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[syncStatusField.FieldId]);

            if (string.Equals(currentStatus, "状态未知", StringComparison.Ordinal) &&
                !request.IsAutoRelay &&
                !request.ConfirmUncertain)
            {
                items.Add(new IntranetSyncRowResult(
                    recordId,
                    false,
                    "状态未知",
                    "该记录上次同步结果未知，请先到内网核对后再确认重试。",
                    "UncertainConfirmationRequired",
                    true,
                    false));
                continue;
            }

            var rawDateText = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[dateField.FieldId]);
            if (!TryParseRecordDate(rawDateText, out var businessDate))
            {
                const string note = "记录缺少有效业务日期，无法同步至内网。";
                await PatchSyncStateAsync(
                    gateway,
                    cuttingTableId,
                    recordId,
                    syncStatusField.FieldId,
                    syncNoteField.FieldId,
                    "同步失败",
                    note,
                    cancellationToken);
                items.Add(new IntranetSyncRowResult(recordId, false, "同步失败", note, "InvalidDate", false, false));
                continue;
            }

            var shiftValue = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[shiftField.FieldId]);
            var countValue = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[countField.FieldId]);
            var weightValue = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[weightField.FieldId]);

            // Foreign-key hydration: read atomic 工作令 & 用户 columns from 项目 table.
            // NEVER split the formula primary field string.
            var workOrder = string.Empty;
            var customer = string.Empty;
            var projectRecordId = ExtractLinkedRecordId(fieldsObj[projectLinkField.FieldId]);
            if (!string.IsNullOrWhiteSpace(projectRecordId))
            {
                var projObj = await gateway.ReadRecordAsync(projectTableId, projectRecordId, cancellationToken);
                var projFields = projObj["fields"] as JsonObject;
                if (projFields is not null)
                {
                    if (workOrderField is not null)
                        workOrder = ProductionCuttingWriteService.ExtractScalarText(projFields[workOrderField.Id]);
                    if (customerField is not null)
                        customer = ProductionCuttingWriteService.ExtractScalarText(projFields[customerField.Id]);
                }
            }

            var cellSpecs = new List<FineReportWriteCellSpec>(cuttingRule.Fields.Count);
            string? emptyFailReason = null;
            foreach (var field in cuttingRule.Fields)
            {
                var rawVal = ResolveFieldSource(field.Source, shiftValue, countValue, weightValue, workOrder, customer);
                var formattedVal = FormatCellValue(rawVal, field.Format);
                if (string.IsNullOrWhiteSpace(formattedVal) &&
                    string.Equals(field.OnEmpty, "fail", StringComparison.Ordinal))
                {
                    emptyFailReason = $"缺少必填同步字段「{field.Label}」，已取消同步。";
                    break;
                }

                cellSpecs.Add(new FineReportWriteCellSpec(
                    field.Cell,
                    field.Label,
                    formattedVal,
                    field.Format,
                    field.OnEmpty));
            }

            if (!string.IsNullOrWhiteSpace(emptyFailReason))
            {
                await PatchSyncStateAsync(
                    gateway,
                    cuttingTableId,
                    recordId,
                    syncStatusField.FieldId,
                    syncNoteField.FieldId,
                    "同步失败",
                    emptyFailReason,
                    cancellationToken);
                items.Add(new IntranetSyncRowResult(recordId, false, "同步失败", emptyFailReason, "MissingRequiredField", false, false));
                continue;
            }

            var targetDate = businessDate.AddDays(cuttingRule.DateRule.OffsetDays).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            var writeRequest = new FineReportWriteRequest(
                targetDate,
                cuttingRule.WritePolicy.SkipIfUnchanged,
                new FineReportWriteTarget(
                    cuttingRule.Target.ReportPath.ToArray(),
                    cuttingRule.Target.EntryId,
                    cuttingRule.Target.DateWidget,
                    cuttingRule.Target.QueryButton,
                    cuttingRule.Target.SubmitButton),
                cellSpecs);

            if (!preflightChecked)
            {
                preflightChecked = true;
                var rawReportUrl = (_reportUrlResolver() ?? string.Empty).Trim();
                if (Uri.TryCreate(rawReportUrl, UriKind.Absolute, out var reportUri) &&
                    !string.IsNullOrWhiteSpace(reportUri.Host))
                {
                    var reachable = await _preflightProbe(reportUri, cancellationToken);
                    if (!reachable)
                    {
                        shortCircuitCode = "NetworkUnreachable";
                        shortCircuitNote = "当前未连接内网，数据已安全入库，切回内网后可在记录页重试";
                        await PatchSyncStateAsync(
                            gateway,
                            cuttingTableId,
                            recordId,
                            syncStatusField.FieldId,
                            syncNoteField.FieldId,
                            "同步失败",
                            shortCircuitNote,
                            cancellationToken);

                        items.Add(new IntranetSyncRowResult(
                            recordId,
                            false,
                            "同步失败",
                            shortCircuitNote,
                            shortCircuitCode,
                            false,
                            false));
                        continue;
                    }
                }
            }

            FineReportWriteRunnerResult runnerResult;
            try
            {
                using var _ = await _sessionGate.AcquireAsync(cancellationToken);
                runnerResult = await _runner.WriteAsync(writeRequest, cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                runnerResult = new FineReportWriteRunnerResult(
                    false,
                    "failed",
                    "RunnerException",
                    ex.Message,
                    false,
                    [],
                    [],
                    []);
            }

            var (finalStatus, finalNote, ok) = MapRunnerOutcome(runnerResult);
            if (runnerResult.ErrorCode is "SessionExpired" or "NetworkUnreachable")
            {
                shortCircuitCode = runnerResult.ErrorCode;
                shortCircuitNote = runnerResult.ErrorCode == "SessionExpired"
                    ? (!string.IsNullOrWhiteSpace(runnerResult.Message)
                        ? runnerResult.Message
                        : "内网会话已过期，请前往设置重新登录")
                    : "当前未连接内网，数据已安全入库，切回内网后可在记录页重试";
                finalStatus = "同步失败";
                finalNote = shortCircuitNote;
                ok = false;
            }

            await PatchSyncStateAsync(
                gateway,
                cuttingTableId,
                recordId,
                syncStatusField.FieldId,
                syncNoteField.FieldId,
                finalStatus,
                finalNote,
                cancellationToken);

            items.Add(new IntranetSyncRowResult(
                recordId,
                ok,
                finalStatus,
                finalNote,
                runnerResult.ErrorCode,
                false,
                false));
        }

        return new IntranetSyncBatchResult(
            items.Count,
            items.Count(i => i.SyncStatus == "已同步"),
            items.Count(i => i.SyncStatus == "同步失败"),
            items.Count(i => i.SyncStatus == "状态未知"),
            !string.IsNullOrWhiteSpace(shortCircuitCode),
            shortCircuitCode,
            items);
    }

    private static (string Status, string Note, bool Ok) MapRunnerOutcome(FineReportWriteRunnerResult result)
    {
        if (result.Ok && string.Equals(result.Outcome, "synced", StringComparison.Ordinal))
        {
            var note = result.Unchanged
                ? "内网数据已一致，跳过未改"
                : result.UpdatedCells.Count > 0
                    ? $"已写入帆软并回读确认（更新 {string.Join("、", result.UpdatedCells)}）"
                    : "已写入帆软并回读确认";
            return ("已同步", note, true);
        }

        if (string.Equals(result.Outcome, "uncertain", StringComparison.Ordinal))
        {
            var mismatchDetail = result.Mismatches.Count > 0
                ? $"（差异：{string.Join("；", result.Mismatches.Select(m => $"{m.Cell} 期望 {m.Expected} 实际 {m.Actual}"))}）"
                : string.Empty;
            var msg = string.IsNullOrWhiteSpace(result.Message)
                ? $"内网提交结果未知，请到内网核对{mismatchDetail}"
                : $"{result.Message}{mismatchDetail}";
            return ("状态未知", msg, false);
        }

        var failedMsg = string.IsNullOrWhiteSpace(result.Message)
            ? "内网同步失败，请在记录页重试。"
            : result.Message;
        return ("同步失败", failedMsg, false);
    }

    private async Task<IntranetSyncBatchResult> FailAllRecordsAsync(
        IProductionCuttingTeableGateway gateway,
        string cuttingTableId,
        string syncStatusFieldId,
        string syncNoteFieldId,
        IReadOnlyList<string> recordIds,
        string errorCode,
        string note,
        CancellationToken cancellationToken)
    {
        var items = new List<IntranetSyncRowResult>(recordIds.Count);
        foreach (var recordId in recordIds)
        {
            await PatchSyncStateAsync(
                gateway,
                cuttingTableId,
                recordId,
                syncStatusFieldId,
                syncNoteFieldId,
                "同步失败",
                note,
                cancellationToken);
            items.Add(new IntranetSyncRowResult(recordId, false, "同步失败", note, errorCode, false, false));
        }

        return new IntranetSyncBatchResult(items.Count, 0, items.Count, 0, false, null, items);
    }

    private async Task PatchSyncStateAsync(
        IProductionCuttingTeableGateway gateway,
        string cuttingTableId,
        string recordId,
        string syncStatusFieldId,
        string syncNoteFieldId,
        string status,
        string note,
        CancellationToken cancellationToken)
    {
        var fields = new JsonObject
        {
            [syncStatusFieldId] = status,
            [syncNoteFieldId] = note
        };

        for (var attempt = 0; ; attempt++)
        {
            try
            {
                await gateway.UpdateRecordAsync(cuttingTableId, recordId, fields, cancellationToken);
                return;
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch when (attempt < _patchRetryDelays.Count)
            {
                await Task.Delay(_patchRetryDelays[attempt], cancellationToken);
            }
        }
    }

    private static async Task<bool> DefaultTcpPreflightAsync(Uri uri, CancellationToken cancellationToken)
    {
        var port = uri.IsDefaultPort
            ? (string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) ? 443 : 80)
            : uri.Port;
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        cts.CancelAfter(TimeSpan.FromMilliseconds(1500));
        try
        {
            using var tcp = new TcpClient();
            await tcp.ConnectAsync(uri.Host, port, cts.Token);
            return true;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            return false;
        }
    }

    private static string ResolveFieldSource(
        string source,
        string shift,
        string count,
        string weight,
        string workOrder,
        string customer) => source switch
    {
        "record.shift" => shift,
        "record.n" => count,
        "record.w" => weight,
        "project.workOrder" => workOrder,
        "project.customer" => customer,
        _ => string.Empty
    };

    private static string FormatCellValue(string raw, string? format)
    {
        var trimmed = (raw ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(trimmed)) return string.Empty;

        if (string.Equals(format, "integer", StringComparison.Ordinal))
        {
            if (double.TryParse(trimmed, NumberStyles.Float, CultureInfo.InvariantCulture, out var num) &&
                double.IsFinite(num))
            {
                return Math.Round(num, 0, MidpointRounding.AwayFromZero).ToString("0", CultureInfo.InvariantCulture);
            }
            return trimmed;
        }

        if (string.Equals(format, "number:2", StringComparison.Ordinal))
        {
            if (double.TryParse(trimmed, NumberStyles.Float, CultureInfo.InvariantCulture, out var num) &&
                double.IsFinite(num))
            {
                return num.ToString("0.00", CultureInfo.InvariantCulture);
            }
            return trimmed;
        }

        return trimmed;
    }

    private static string? ExtractLinkedRecordId(JsonNode? node)
    {
        if (node is JsonObject obj)
        {
            var id = obj["id"]?.GetValue<string>()?.Trim();
            return !string.IsNullOrWhiteSpace(id) && id.StartsWith("rec", StringComparison.Ordinal) ? id : null;
        }

        if (node is JsonArray arr)
        {
            foreach (var item in arr)
            {
                var id = ExtractLinkedRecordId(item);
                if (!string.IsNullOrWhiteSpace(id)) return id;
            }
        }

        return null;
    }

    private static bool TryParseRecordDate(string raw, out DateOnly date)
    {
        date = default;
        var trimmed = (raw ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(trimmed)) return false;

        if (DateOnly.TryParseExact(trimmed, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date))
            return true;

        if (DateTimeOffset.TryParse(trimmed, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var dto))
        {
            date = DateOnly.FromDateTime(dto.ToOffset(TimeSpan.FromHours(8)).Date);
            return true;
        }

        if (trimmed.Length >= 10 &&
            DateOnly.TryParseExact(trimmed[..10], "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date))
        {
            return true;
        }

        return false;
    }
}
