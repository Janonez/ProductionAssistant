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

        Assert.Throws<InvalidOperationException>(() =>
            registry.Begin("req-clear-2", "settings.tencentSessionClear", exclusive: true));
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

        // 2. Account unauthenticated -> redirect to Settings
        await using (var unauthWorker = CreateScriptWorker("unauth.cjs", """
            if (req.operation === 'sessionStatus') {
                respond({ state: 'closed', browserOpen: false, authentication: 'unauthenticated', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '未登录。', code: 'AccountNotLoggedIn' });
            } else {
                respond({ state: 'closed', browserOpen: false, authentication: 'unauthenticated', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '未登录。', code: 'AccountNotLoggedIn' });
            }
            """))
        {
            var unauth = await new TencentDocumentAuthService(new SettingsTencentSessionService(unauthWorker))
                .AuthenticateDocumentAsync("https://docs.qq.com/sheet/fixture");
            Assert.Equal(TencentDocumentAuthOutcome.AccountLoginRequired, unauth.Outcome);
            Assert.Equal("AccountNotLoggedIn", unauth.Code);
            Assert.True(unauth.RequiresSettingsRedirect);
        }

        // 3. Account authenticated, document read-only -> stay in module
        await using (var readOnlyWorker = CreateScriptWorker("readonly.cjs", """
            if (req.operation === 'sessionStatus') {
                respond({ state: 'ready', browserOpen: true, authentication: 'authenticated', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '已登录' });
            } else {
                respond({ state: 'ready', browserOpen: true, authentication: 'authenticated', documentAccess: 'accessible', editPermission: 'read-only', verifiedAt: null, message: '文档仅只读' });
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
                respond({ state: 'ready', browserOpen: true, authentication: 'authenticated', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '已登录' });
            } else {
                respond({ state: 'ready', browserOpen: true, authentication: 'authenticated', documentAccess: 'accessible', editPermission: 'editable', verifiedAt: null, message: '可读写' });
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
