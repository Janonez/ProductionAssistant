using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

/// <summary>
/// 全局设置侧托管的腾讯文档账号级会话与登录服务：
/// 负责 Playwright 扫码拉起、登录轮询/取消、会话状态查询、有效性校验与清除，
/// 并向业务模块提供跨模块共享的只读会话状态。
/// </summary>
public sealed class SettingsTencentSessionService(TencentSheetService worker)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private readonly object _verifyGate = new();
    private Task<TencentSessionStatus>? _verification;
    private string? _verificationKey;

    public static bool IsAccountSessionAction(string action) =>
        action is "Status" or "Verify" or "Clear" or "LoginBegin" or "LoginStatus" or "LoginCancel";

    public Task<TencentSessionStatus> GetSharedSessionStatusAsync(CancellationToken cancellationToken = default) =>
        ExecuteAccountActionAsync("Status", null, cancellationToken);

    public Task<TencentSessionStatus> ExecuteAccountActionAsync(
        string action,
        string? documentUrl,
        CancellationToken cancellationToken = default,
        string? jobId = null,
        int? configRevision = null,
        string? loginOperationId = null,
        bool confirmClear = false,
        IReadOnlyList<TencentPermissionTarget>? permissionTargets = null,
        bool refreshPermissions = false)
    {
        if (!IsAccountSessionAction(action))
            throw new InvalidOperationException("不支持的设置侧会话操作。");

        if (permissionTargets is not null && (action != "Verify" || permissionTargets.Count > 100 || permissionTargets.Any(target =>
            target is null || (string.IsNullOrWhiteSpace(target.SheetId) && string.IsNullOrWhiteSpace(target.SheetName)) ||
            target.SheetId?.Length > 200 || target.SheetName?.Length > 200 || target.Label?.Length > 200 ||
            !Regex.IsMatch(target.Address ?? "", "^[A-Za-z]{1,3}[1-9][0-9]{0,6}$"))))
            throw new InvalidOperationException("请指定有效的目标工作表和单元格。");

        if (action != "Verify")
            return ExecuteCoreAsync(action, documentUrl, cancellationToken, jobId, configRevision, loginOperationId, confirmClear, null, false);

        var key = JsonSerializer.Serialize(new { documentUrl, jobId, configRevision, permissionTargets, refreshPermissions });
        lock (_verifyGate)
        {
            if (_verification is { IsCompleted: false })
                return _verificationKey == key ? _verification.WaitAsync(cancellationToken) : Task.FromResult(new TencentSessionStatus(
                    "unavailable", false, "unknown", "unknown", "unknown", null, "已有其他文档检测正在进行。", "SessionBusy"));
            _verificationKey = key;
            return _verification = ExecuteCoreAsync(action, documentUrl, cancellationToken, jobId, configRevision, loginOperationId, confirmClear, permissionTargets, refreshPermissions);
        }
    }

    private async Task<TencentSessionStatus> ExecuteCoreAsync(
        string action,
        string? documentUrl,
        CancellationToken cancellationToken,
        string? jobId,
        int? configRevision,
        string? loginOperationId,
        bool confirmClear,
        IReadOnlyList<TencentPermissionTarget>? permissionTargets,
        bool refreshPermissions)
    {
        if (action == "Clear" && !confirmClear)
            return new("unavailable", false, "unknown", "unknown", "unknown", null,
                "请先确认清空当前环境的共享浏览器资料。", "ClearConfirmationRequired");

        string? workerUrl = null;
        if (!string.IsNullOrWhiteSpace(documentUrl) || action != "Status")
        {
            try { documentUrl = TencentSessionService.ValidateDocumentUrl(documentUrl); }
            catch (InvalidOperationException)
            {
                return new("unavailable", false, "unknown", "unknown", "unknown", null,
                    "文档链接无效。", "InvalidDocumentUrl", "请使用腾讯文档或企业微信文档的 HTTPS 分享链接。");
            }
            workerUrl = ResolveWorkerDocumentUrl(documentUrl, jobId);
        }

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(45));
        try
        {
            var config = new JsonObject
            {
                ["documentUrl"] = workerUrl,
                ["timeout"] = 15,
                ["configRevision"] = configRevision,
                ["loginOperationId"] = loginOperationId,
                ["confirmClear"] = confirmClear,
                ["permissionTargets"] = JsonSerializer.SerializeToNode(permissionTargets, JsonOptions),
                ["refreshPermissions"] = refreshPermissions
            };
            if (!string.IsNullOrWhiteSpace(jobId) && action != "LoginCancel")
            {
                var job = TencentSheetTaskHandler.Find(jobId);
                if ((configRevision is not null && ((int?)job["configRevision"] ?? 0) != configRevision) ||
                    TencentConnectionDocument.Normalize((string?)job["config"]?["documentUrl"]) != TencentConnectionDocument.Normalize(documentUrl))
                    return new("unavailable", false, "unknown", "unknown", "unknown", null,
                        "文档配置已变化，请重新读取后检测。", "ConfigChanged");
                config["configRevision"] = (int?)job["configRevision"] ?? 0;
                config["webControls"] = job["config"]?["webControls"]?.DeepClone();
            }

            var result = await worker.CallAsync(new JsonObject
            {
                ["operation"] = "session" + action,
                ["jobId"] = jobId,
                ["config"] = config
            }, deadline.Token);

            var status = result.Deserialize<TencentSessionStatus>(JsonOptions)
                ?? throw new InvalidOperationException("会话状态响应无效。");
            if (status.QrImage is not null && (!status.QrImage.StartsWith("data:image/png;base64,", StringComparison.Ordinal) ||
                status.QrImage.Length > 133360 || status.LoginState != "waiting" || string.IsNullOrWhiteSpace(status.LoginOperationId)))
                throw new InvalidOperationException("扫码图像响应无效。");
            if (workerUrl != documentUrl && !string.IsNullOrWhiteSpace(documentUrl))
                status = status with { TargetDocumentUrl = documentUrl };
            if (action == "Status" && status.Authentication == "unknown" && status.State is "closed" or "unverified")
            {
                var profile = worker.Connections.ReadProfileSummary();
                if (profile.ProfileReason == TencentConnectionInvalidation.LoginExpired)
                {
                    status = status with
                    {
                        State = "login-required",
                        Authentication = "required",
                        AuthenticationPreviouslyConfirmed = true,
                        Message = "腾讯文档登录已过期，请重新扫码登录。"
                    };
                }
                else if (profile.HasConfirmedAccount)
                {
                    status = status with
                    {
                        State = "authenticated",
                        Authentication = "authenticated",
                        VerifiedAt = status.VerifiedAt ?? status.AuthenticationObservedAt ?? profile.ConfirmedAt?.ToLocalTime().ToString("yyyy-MM-dd HH:mm"),
                        Message = "已登录"
                    };
                }
            }
            return status;
        }
        catch (TencentProfileBusyException) { return TencentSessionStatus.ProfileBusy; }
        catch (TencentOperationBusyException)
        {
            return new("unavailable", false, "unknown", "unknown", "unknown", null,
                "已有文档操作正在进行，本次操作未发送。", "OperationBusy");
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            if (!string.IsNullOrWhiteSpace(jobId) && TencentConnectionDocument.Normalize(documentUrl) is { } identity)
                worker.Connections.TryApply(new(DateTimeOffset.UtcNow, new(jobId, configRevision ?? 0, identity),
                    Diagnostic: TencentConnectionDiagnostic.Timeout));
            return new("unavailable", false, "unknown", "unknown", "unknown", null,
                "会话操作超时，结果尚未确认。", "SessionTimeout", "请先回读状态；不要据此判断登录失效或重复创建配置。");
        }
    }

    internal static string ResolveWorkerDocumentUrl(string normalizedUrl, string? jobId)
    {
        if (!string.IsNullOrWhiteSpace(jobId) ||
            !Uri.TryCreate(normalizedUrl, UriKind.Absolute, out var uri) ||
            !string.Equals(uri.Host, "docs.qq.com", StringComparison.OrdinalIgnoreCase) ||
            uri.AbsolutePath != "/")
        {
            return normalizedUrl;
        }

        try
        {
            foreach (var job in TencentSheetTaskHandler.Load().OfType<JsonObject>())
            {
                var candidate = (string?)job["config"]?["documentUrl"];
                if (Uri.TryCreate(candidate, UriKind.Absolute, out var candidateUri) &&
                    candidateUri.Scheme == "https" &&
                    string.Equals(candidateUri.Host, "docs.qq.com", StringComparison.OrdinalIgnoreCase) &&
                    Regex.IsMatch(candidateUri.AbsolutePath, "^/sheets?/[^/\\s]+/?$"))
                {
                    return candidateUri.AbsoluteUri;
                }
            }
        }
        catch
        {
            // Fall back to the portal root URL when no job store is available.
        }

        return normalizedUrl;
    }
}
