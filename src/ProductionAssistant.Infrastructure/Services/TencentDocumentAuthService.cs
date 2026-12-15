using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public enum TencentDocumentAuthOutcome
{
    AuthorizedReadWrite,
    DocumentReadOnlyOrDenied,
    AccountLoginRequired,
    InvalidDocumentUrl,
    Unavailable
}

public sealed record TencentDocumentAuthResult(
    TencentDocumentAuthOutcome Outcome,
    string Code,
    string Message,
    bool RequiresSettingsRedirect,
    TencentSessionStatus Status);

/// <summary>
/// 业务模块文档级鉴权服务：基于设置侧托管的全局共享会话校验目标文档 URL 有效性、可访问性与读写权限，
/// 不承载账号登录流程。
/// </summary>
public sealed class TencentDocumentAuthService(SettingsTencentSessionService settingsSessions)
{
    public async Task<TencentDocumentAuthResult> AuthenticateDocumentAsync(
        string? documentUrl,
        CancellationToken cancellationToken = default,
        string? jobId = null,
        int? configRevision = null,
        IReadOnlyList<TencentPermissionTarget>? permissionTargets = null,
        bool refreshPermissions = false)
    {
        string normalizedUrl;
        try
        {
            normalizedUrl = TencentSessionService.ValidateDocumentUrl(documentUrl);
        }
        catch (InvalidOperationException)
        {
            var invalidStatus = new TencentSessionStatus(
                "unavailable", false, "unknown", "unknown", "unknown", null,
                "文档链接无效。", "InvalidDocumentUrl", "请使用腾讯文档或企业微信文档的 HTTPS 分享链接。");
            return new(
                TencentDocumentAuthOutcome.InvalidDocumentUrl,
                "InvalidDocumentUrl",
                invalidStatus.Message,
                RequiresSettingsRedirect: false,
                invalidStatus);
        }

        var shared = await settingsSessions.GetSharedSessionStatusAsync(cancellationToken);
        if (IsAccountUnauthenticatedOrExpired(shared))
            return BuildAccountLoginRequired(shared);

        var verified = await settingsSessions.ExecuteAccountActionAsync(
            "Verify",
            normalizedUrl,
            cancellationToken,
            jobId,
            configRevision,
            permissionTargets: permissionTargets,
            refreshPermissions: refreshPermissions);

        if (IsAccountUnauthenticatedOrExpired(verified))
            return BuildAccountLoginRequired(verified);

        if (string.Equals(verified.DocumentAccess, "allowed", StringComparison.OrdinalIgnoreCase) &&
            string.Equals(verified.EditPermission, "editable", StringComparison.OrdinalIgnoreCase))
        {
            return new(
                TencentDocumentAuthOutcome.AuthorizedReadWrite,
                "AuthorizedReadWrite",
                string.IsNullOrWhiteSpace(verified.Message) ? "文档可读写。" : verified.Message,
                RequiresSettingsRedirect: false,
                verified);
        }

        // Vocabulary emitted by the Tencent worker: documentAccess allowed|denied|unknown, editPermission editable|read-only|unknown.
        if (verified.DocumentAccess is "denied" ||
            (verified.DocumentAccess is "allowed" && verified.EditPermission is "read-only"))
        {
            return new(
                TencentDocumentAuthOutcome.DocumentReadOnlyOrDenied,
                verified.DocumentAccess is "denied" ? "DocumentAccessDenied" : "DocumentReadOnly",
                string.IsNullOrWhiteSpace(verified.Message) ? "当前账号对该文档仅只读或无编辑权限。" : verified.Message,
                RequiresSettingsRedirect: false,
                verified);
        }

        return new(
            TencentDocumentAuthOutcome.Unavailable,
            verified.Code ?? "DocumentAuthUnavailable",
            verified.Message,
            RequiresSettingsRedirect: false,
            verified);
    }

    // The worker reports authentication = required when the account must sign in (unknown / authenticated otherwise).
    private static bool IsAccountUnauthenticatedOrExpired(TencentSessionStatus status) =>
        status.Authentication is "required" ||
        status.State is "login-required" ||
        status.Code is "LoginRequired" or "LoginCredentialsMissing";

    public static (TencentDocumentAuthOutcome Outcome, bool RequiresSettingsRedirect) ClassifySummary(TencentConnectionSummary summary) =>
        summary.State switch
        {
            TencentConnectionState.Connected => (TencentDocumentAuthOutcome.AuthorizedReadWrite, false),
            TencentConnectionState.NeedsLogin => (TencentDocumentAuthOutcome.AccountLoginRequired, true),
            TencentConnectionState.AccessDenied or TencentConnectionState.ReadOnly => (TencentDocumentAuthOutcome.DocumentReadOnlyOrDenied, false),
            _ => (TencentDocumentAuthOutcome.Unavailable, false)
        };

    private static TencentDocumentAuthResult BuildAccountLoginRequired(TencentSessionStatus status)
    {
        // A session that was confirmed before and now requires login has expired.
        var expired = status.AuthenticationPreviouslyConfirmed;
        return new(
            TencentDocumentAuthOutcome.AccountLoginRequired,
            expired ? "SessionExpired" : "AccountNotLoggedIn",
            expired ? "腾讯文档登录已过期，请先在设置中重新登录。" : "腾讯文档尚未登录，请先在设置中扫码登录。",
            RequiresSettingsRedirect: true,
            status);
    }
}
