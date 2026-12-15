using System.Runtime.Versioning;
using System.Text.Json;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class SettingsTencentSessionAndAuthTests : IDisposable
{
    private readonly string _folder = Path.Combine(Path.GetTempPath(), "SettingsTencentSessionTests", Guid.NewGuid().ToString("N"));
    private readonly string? _originalDataDir = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");

    private static string Fixture
    {
        get
        {
            for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
                if (File.Exists(Path.Combine(dir.FullName, "ProductionAssistant.sln")))
                    return Path.Combine(dir.FullName, "tests", "tencent-sheet", "fixtures", "session-worker.cjs");
            throw new InvalidOperationException("Test repository not found.");
        }
    }

    private TencentSheetService Worker() => new(_folder, Fixture, "");

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _originalDataDir);
        if (Directory.Exists(_folder)) Directory.Delete(_folder, true);
    }

    [Fact]
    public async Task Settings_session_service_handles_account_actions_and_rejects_document_only_actions()
    {
        await using var worker = Worker();
        var settingsSessions = new SettingsTencentSessionService(worker);

        var status = await settingsSessions.GetSharedSessionStatusAsync();
        Assert.Equal(TencentSessionStatus.Closed, status);

        var clearPrompt = await settingsSessions.ExecuteAccountActionAsync("Clear", "https://docs.qq.com/sheet/fixture");
        Assert.Equal("ClearConfirmationRequired", clearPrompt.Code);

        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await settingsSessions.ExecuteAccountActionAsync("Open", "https://docs.qq.com/sheet/fixture"));
    }

    [Fact]
    public void OperationRegistry_enforces_per_operation_exclusivity_without_cross_operation_deadlock()
    {
        var registry = new OperationRegistry();

        using var loginBeginLease = registry.Begin("req-begin-1", "settings.tencentSessionLoginBegin", exclusive: true);

        // Same operation is rejected while active.
        var duplicate = Assert.Throws<InvalidOperationException>(() =>
            registry.Begin("req-begin-2", "settings.tencentSessionLoginBegin", exclusive: true));
        Assert.Contains("正在进行中", duplicate.Message);

        // Polling status or cancelling login MUST NOT be blocked by LoginBegin.
        using var loginStatusLease = registry.Begin("req-status-1", "settings.tencentSessionLoginStatus", exclusive: false);
        using var loginCancelLease = registry.Begin("req-cancel-1", "settings.tencentSessionLoginCancel", exclusive: true);
        using var verifyLease = registry.Begin("req-verify-1", "settings.tencentSessionVerify", exclusive: false);
        using var clearLease = registry.Begin("req-clear-1", "settings.tencentSessionClear", exclusive: true);
        using var saveRulesLease = registry.Begin("req-rules-1", "settings.saveNotificationRules", exclusive: true);
        using var saveConnLease = registry.Begin("req-conn-1", "settings.saveConnection", exclusive: true);

        Assert.Throws<InvalidOperationException>(() =>
            registry.Begin("req-clear-2", "settings.tencentSessionClear", exclusive: true));
        Assert.Throws<InvalidOperationException>(() =>
            registry.Begin("req-rules-2", "settings.saveNotificationRules", exclusive: true));
        Assert.Throws<InvalidOperationException>(() =>
            registry.Begin("req-conn-2", "settings.saveConnection", exclusive: true));
    }

    [Fact]
    public async Task Document_auth_service_distinguishes_valid_rw_readonly_and_unauthenticated()
    {
        // 1. Invalid URL
        await using var worker = Worker();
        var settingsSessions = new SettingsTencentSessionService(worker);
        var auth = new TencentDocumentAuthService(settingsSessions);
        var invalid = await auth.AuthenticateDocumentAsync("http://docs.qq.com/sheet/insecure");
        Assert.Equal(TencentDocumentAuthOutcome.InvalidDocumentUrl, invalid.Outcome);
        Assert.False(invalid.RequiresSettingsRedirect);

        // 2. Account requires login (never confirmed) -> redirect to Settings
        await using (var unauthWorker = CreateScriptWorker("unauth.cjs", """
            respond({ state: 'login-required', browserOpen: false, authentication: 'required', authenticationSource: 'server', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '需要登录。' });
            """))
        {
            var unauth = await new TencentDocumentAuthService(new SettingsTencentSessionService(unauthWorker))
                .AuthenticateDocumentAsync("https://docs.qq.com/sheet/fixture");
            Assert.Equal(TencentDocumentAuthOutcome.AccountLoginRequired, unauth.Outcome);
            Assert.Equal("AccountNotLoggedIn", unauth.Code);
            Assert.True(unauth.RequiresSettingsRedirect);
        }

        // 2b. Previously confirmed login now requires sign-in -> expired, still redirect to Settings
        await using (var expiredWorker = CreateScriptWorker("expired.cjs", """
            respond({ state: 'login-required', browserOpen: false, authentication: 'required', authenticationSource: 'server', authenticationPreviouslyConfirmed: true, documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '登录已过期。' });
            """))
        {
            var expired = await new TencentDocumentAuthService(new SettingsTencentSessionService(expiredWorker))
                .AuthenticateDocumentAsync("https://docs.qq.com/sheet/fixture");
            Assert.Equal(TencentDocumentAuthOutcome.AccountLoginRequired, expired.Outcome);
            Assert.Equal("SessionExpired", expired.Code);
            Assert.True(expired.RequiresSettingsRedirect);
        }

        // 2c. Logged in but document access denied -> stay in module
        await using (var deniedWorker = CreateScriptWorker("denied.cjs", """
            respond({ state: 'access-denied', browserOpen: true, authentication: 'authenticated', documentAccess: 'denied', editPermission: 'unknown', verifiedAt: null, message: '无权访问该文档。' });
            """))
        {
            var denied = await new TencentDocumentAuthService(new SettingsTencentSessionService(deniedWorker))
                .AuthenticateDocumentAsync("https://docs.qq.com/sheet/fixture");
            Assert.Equal(TencentDocumentAuthOutcome.DocumentReadOnlyOrDenied, denied.Outcome);
            Assert.Equal("DocumentAccessDenied", denied.Code);
            Assert.False(denied.RequiresSettingsRedirect);
        }

        // 3. Account authenticated, document read-only -> stay in module
        await using (var readOnlyWorker = CreateScriptWorker("readonly.cjs", """
            if (req.operation === 'sessionStatus') {
                respond({ state: 'unverified', browserOpen: true, authentication: 'authenticated', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '已登录' });
            } else {
                respond({ state: 'authenticated', browserOpen: true, authentication: 'authenticated', documentAccess: 'allowed', editPermission: 'read-only', verifiedAt: null, message: '文档仅只读' });
            }
            """))
        {
            var readOnly = await new TencentDocumentAuthService(new SettingsTencentSessionService(readOnlyWorker))
                .AuthenticateDocumentAsync("https://docs.qq.com/sheet/fixture");
            Assert.Equal(TencentDocumentAuthOutcome.DocumentReadOnlyOrDenied, readOnly.Outcome);
            Assert.Equal("DocumentReadOnly", readOnly.Code);
            Assert.False(readOnly.RequiresSettingsRedirect);
        }

        // 4. Account authenticated, document editable -> authorized
        await using (var rwWorker = CreateScriptWorker("rw.cjs", """
            if (req.operation === 'sessionStatus') {
                respond({ state: 'unverified', browserOpen: true, authentication: 'authenticated', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '已登录' });
            } else {
                respond({ state: 'authenticated', browserOpen: true, authentication: 'authenticated', documentAccess: 'allowed', editPermission: 'editable', verifiedAt: null, message: '可读写' });
            }
            """))
        {
            var rw = await new TencentDocumentAuthService(new SettingsTencentSessionService(rwWorker))
                .AuthenticateDocumentAsync("https://docs.qq.com/sheet/fixture");
            Assert.Equal(TencentDocumentAuthOutcome.AuthorizedReadWrite, rw.Outcome);
            Assert.Equal("AuthorizedReadWrite", rw.Code);
            Assert.False(rw.RequiresSettingsRedirect);
        }
    }

    [Fact]
    [SupportedOSPlatform("windows")]
    public void Credential_mask_does_not_overwrite_encrypted_notification_credentials()
    {
        Directory.CreateDirectory(_folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _folder);

        NotificationSettingsStore.Update(settings =>
        {
            settings.DingTalkEnabled = true;
            settings.DingTalkChannelName = "测试群";
        }, webhook: "https://oapi.dingtalk.com/robot/send?access_token=real-secret", secret: "SEC-real-secret");

        Assert.True(OperationDispatcher.IsCredentialMaskOrEmpty("••••••••••••"));
        Assert.True(OperationDispatcher.IsCredentialMaskOrEmpty("   "));
        Assert.False(OperationDispatcher.IsCredentialMaskOrEmpty("SEC-updated"));

        var loaded = NotificationSettingsStore.Load();
        Assert.Equal("https://oapi.dingtalk.com/robot/send?access_token=real-secret", NotificationSettingsStore.ReadWebhook(loaded));
        Assert.Equal("SEC-real-secret", NotificationSettingsStore.ReadSecret(loaded));
    }

    [Fact]
    public async Task Document_auth_service_handles_missing_credentials_and_classifies_summary_states()
    {
        await using (var missingCredsWorker = CreateScriptWorker("missing-creds.cjs", """
            respond({ state: 'login-required', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '未发现登录资料', code: 'LoginCredentialsMissing' });
            """))
        {
            var result = await new TencentDocumentAuthService(new SettingsTencentSessionService(missingCredsWorker))
                .AuthenticateDocumentAsync("https://docs.qq.com/sheet/fixture");
            Assert.Equal(TencentDocumentAuthOutcome.AccountLoginRequired, result.Outcome);
            Assert.True(result.RequiresSettingsRedirect);
        }

        var doc = new TencentConnectionDocument("job-1", 1, "https://docs.qq.com/sheet/fixture");
        Assert.Equal((TencentDocumentAuthOutcome.AuthorizedReadWrite, false),
            TencentDocumentAuthService.ClassifySummary(new(doc, null, null, TencentConnectionState.Connected)));
        Assert.Equal((TencentDocumentAuthOutcome.AccountLoginRequired, true),
            TencentDocumentAuthService.ClassifySummary(new(doc, null, null, TencentConnectionState.NeedsLogin)));
        Assert.Equal((TencentDocumentAuthOutcome.DocumentReadOnlyOrDenied, false),
            TencentDocumentAuthService.ClassifySummary(new(doc, null, null, TencentConnectionState.ReadOnly)));
        Assert.Equal((TencentDocumentAuthOutcome.DocumentReadOnlyOrDenied, false),
            TencentDocumentAuthService.ClassifySummary(new(doc, null, null, TencentConnectionState.AccessDenied)));
        Assert.Equal((TencentDocumentAuthOutcome.Unavailable, false),
            TencentDocumentAuthService.ClassifySummary(new(doc, null, null, TencentConnectionState.NotConnected)));
    }

    [Fact]
    public async Task Passive_settings_status_reflects_persisted_profile_confirmation_and_expiration()
    {
        Directory.CreateDirectory(_folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _folder);
        await using var worker = Worker();
        var doc = new TencentConnectionDocument("job-1", 1, "https://docs.qq.com/sheet/fixture");
        var confirmedAt = new DateTimeOffset(2026, 12, 10, 8, 30, 0, TimeSpan.Zero);

        worker.Connections.Apply(new(confirmedAt, doc, AuthenticationConfirmed: true, AccountId: new string('a', 64), EditableConfirmedAt: confirmedAt));
        var settingsSessions = new SettingsTencentSessionService(worker);
        var authenticated = await settingsSessions.GetSharedSessionStatusAsync();
        Assert.Equal("authenticated", authenticated.State);
        Assert.Equal("authenticated", authenticated.Authentication);
        Assert.NotNull(authenticated.VerifiedAt);

        worker.Connections.Apply(new(confirmedAt.AddMinutes(5), doc, Invalidation: TencentConnectionInvalidation.LoginExpired));
        var expired = await settingsSessions.GetSharedSessionStatusAsync();
        Assert.Equal("login-required", expired.State);
        Assert.Equal("required", expired.Authentication);
        Assert.True(expired.AuthenticationPreviouslyConfirmed);
    }

    [Fact]
    [SupportedOSPlatform("windows")]
    public void Teable_settings_store_clear_removes_persisted_credentials()
    {
        Directory.CreateDirectory(_folder);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _folder);
        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://app.teable.cn", Token = "teable-secret-token" });
        Assert.True(File.Exists(TeableSettingsStore.FilePath));

        TeableSettingsStore.Clear();
        Assert.False(File.Exists(TeableSettingsStore.FilePath));
        Assert.Equal(string.Empty, TeableSettingsStore.Load().Token);
    }

    private TencentSheetService CreateScriptWorker(string fileName, string body)
    {
        Directory.CreateDirectory(_folder);
        var scriptPath = Path.Combine(_folder, fileName);
        File.WriteAllText(scriptPath, $$"""
            const readline = require('readline');
            const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
            function respond(obj) { process.stdout.write(JSON.stringify({ ok: true, data: obj }) + '\n'); }
            rl.on('line', line => {
                if (!line.trim()) return;
                const req = JSON.parse(line);
                {{body}}
            });
            """);
        return new TencentSheetService(_folder, scriptPath, "");
    }
}
