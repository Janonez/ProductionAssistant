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

        if (string.Equals(verified.DocumentAccess, "accessible", StringComparison.OrdinalIgnoreCase) &&
            string.Equals(verified.EditPermission, "editable", StringComparison.OrdinalIgnoreCase))
        {
            return new(
                TencentDocumentAuthOutcome.AuthorizedReadWrite,
                "AuthorizedReadWrite",
                string.IsNullOrWhiteSpace(verified.Message) ? "文档可读写。" : verified.Message,
                RequiresSettingsRedirect: false,
                verified);
        }

        if (verified.DocumentAccess is "denied" or "not-found" ||
            verified.EditPermission is "read-only" or "readonly" or "denied")
        {
            return new(
                TencentDocumentAuthOutcome.DocumentReadOnlyOrDenied,
                verified.EditPermission is "read-only" or "readonly" ? "DocumentReadOnly" : "DocumentAccessDenied",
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

    private static bool IsAccountUnauthenticatedOrExpired(TencentSessionStatus status) =>
        status.Authentication is "unauthenticated" or "expired" ||
        status.Code is "AccountNotLoggedIn" or "SessionExpired" or "Unauthenticated";

    private static TencentDocumentAuthResult BuildAccountLoginRequired(TencentSessionStatus status)
    {
        var expired = string.Equals(status.Authentication, "expired", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(status.Code, "SessionExpired", StringComparison.OrdinalIgnoreCase);
        return new(
            TencentDocumentAuthOutcome.AccountLoginRequired,
            expired ? "SessionExpired" : "AccountNotLoggedIn",
            expired ? "腾讯文档登录已过期，请先在设置中重新登录。" : "腾讯文档尚未登录，请先在设置中扫码登录。",
            RequiresSettingsRedirect: true,
            status);
    }
}
