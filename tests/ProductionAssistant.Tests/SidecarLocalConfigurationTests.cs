using System.Diagnostics;
using System.Net;
using System.Runtime.CompilerServices;
using System.Text.Json;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using ProductionAssistant.Sidecar;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class SidecarLocalConfigurationTests : IDisposable
{
    // Independent test expectations; never derive these from the production allowlist.
    internal static readonly string[] ExpectedAllowedOperations =
    [
        "settings.open", "settings.saveConnection", "settings.refreshDataSources",
        "settings.saveNotification", "settings.testNotification", "settings.saveNotificationRules",
        "settings.getFeishuRuntimeCredentials",
        "data.listConnections", "data.testConnection", "data.getCatalog",
        "data.saveVisibleTables", "data.queryTable", "data.quickLookup", "data.openConnection",
        "production.parse", "production.check", "production.write",
        "production.getBindings", "production.saveBindings", "production.checkSchema", "production.listRecords", "production.cancel",
        "production.lexicon.get", "production.lexicon.save",
        "intranet.openSyncConfig", "intranet.syncRow",
        "weld.getState", "weld.generate", "weld.saveBinding", "weld.check", "weld.write",
        "database.getState", "database.getSchema", "database.inspect",
        "automation.list", "automation.setEnabled", "automation.delete",
        "tencentSheet.create", "tencentSheet.get", "tencentSheet.save",
        "groupSubmission.getConfiguration", "groupSubmission.saveConfiguration", "groupSubmission.getRuns",
        "groupSubmission.prepareRun", "groupSubmission.executeRun", "groupSubmission.authorizeConflict",
        "tencentSheet.getConnectionSummary", "tencentSheet.importConnectionSummaries",
        "settings.tencentSessionStatus", "tencentSheet.sessionOpen", "settings.tencentSessionVerify", "tencentSheet.sessionClose",
        "settings.tencentSessionClear", "settings.tencentSessionLoginBegin", "settings.tencentSessionLoginStatus", "tencentSheet.sessionLoginRefresh", "settings.tencentSessionLoginCancel",
        "tencentSheet.sessionLoginConsent", "tencentSheet.sessionLoginAgreement",
        "tencentSheet.positionRecordStart", "tencentSheet.positionRecordStatus", "tencentSheet.positionRecordAction", "tencentSheet.positionRecordCancel", "tencentSheet.positionPreview",
        "tencentSheet.runs", "tencentSheet.sources", "tencentSheet.schema", "tencentSheet.views",
        "notionFill.create", "notionFill.get", "notionFill.save", "notionFill.testSource", "notionFill.test", "notionFill.runNow", "notionFill.runs",
        "daily.list", "daily.create", "daily.get", "daily.saveBasics", "daily.saveTemplate",
        "daily.getProperties", "daily.addField", "daily.preview", "daily.test", "daily.sendToday", "daily.runs",
        "report.getState", "report.saveConfig", "report.authenticate", "report.run",
        "meeting.pickFile", "meeting.export", "meeting.openOutput",
        "plan.pickFolder", "plan.audit", "plan.repair", "plan.export", "plan.openOutput"
    ];
    internal static readonly string[] ExpectedUnmigratedOperations = [];
    internal static readonly string[] RetiredLoginOperations =
    [
        "tencentSheet.login", "tencentSheet.loginAgreement", "tencentSheet.open", "tencentSheet.close",
        "tencentSheet.backgroundTest", "tencentSheet.recognize", "tencentSheet.teach", "tencentSheet.inspect", "tencentSheet.write",
        "tencentSheet.fetch", "tencentSheet.addField", "tencentSheet.updateField", "tencentSheet.deleteField",
        "tencentSite.open", "tencentSite.pick", "tencentSite.testSheet", "tencentSite.captureCell", "tencentSite.test", "tencentSite.save",
        "daily.setEnabled", "daily.delete"
    ];

    private const string FakeWebhook = "local-only-webhook-marker";

    [Fact]
    public async Task Task_categories_roundtrip_through_real_handler_storage_and_sidecar_restart()
    {
        var inbound = new DatabaseFillJob { Name = "分类测试任务" };
        DatabaseFillSettingsStore.SaveJob(inbound);
        string dailyId, tencentId;
        await using (var sidecar = await SidecarSession.StartAsync(_folder))
        {
            var daily = await sidecar.SendAsync("daily.create", new { name = "分类测试任务", sendTime = "17:30" });
            AssertSuccess(daily);
            dailyId = daily.GetProperty("data").GetProperty("id").GetString()!;
            var tencent = await sidecar.SendAsync("tencentSheet.create", new { documentUrl = "https://docs.qq.com/sheet/category-fixture" });
            AssertSuccess(tencent);
            tencentId = tencent.GetProperty("data").GetProperty("id").GetString()!;
        }
        await using var restarted = await SidecarSession.StartAsync(_folder);
        var listed = await restarted.SendAsync("automation.list");
        AssertSuccess(listed);
        var tasks = listed.GetProperty("data").GetProperty("tasks").EnumerateArray().ToArray();
        Assert.Equal("daily_report", tasks.Single(task => task.GetProperty("id").GetString() == dailyId).GetProperty("taskType").GetString());
        Assert.Equal("notion_fill", tasks.Single(task => task.GetProperty("id").GetString() == inbound.Id).GetProperty("taskType").GetString());
        Assert.Equal("tencent_sheet_fill", tasks.Single(task => task.GetProperty("id").GetString() == tencentId).GetProperty("taskType").GetString());
        Assert.Equal(3, tasks.Length);
        Assert.False(Directory.Exists(Path.Combine(_folder, "tencent-sheet-profile")));
    }
    private const string FakeSecret = "local-only-secret-marker";
    private const string TestWebhook = "https://example.invalid/sd8b-notification-test";
    private readonly string? _original = Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR");
    private readonly string _folder = Path.Combine(Path.GetTempPath(), "SidecarLocalConfigurationTests", Guid.NewGuid().ToString("N"));
    private string SettingsPath => Path.Combine(RuntimeEnvironment.DataDirectory, "notification-settings.json");

    [Fact]
    public async Task T1_session_protocol_round_trips_without_a_task_or_business_document()
    {
        await using var sidecar = await SidecarSession.StartAsync(_folder);
        foreach (var operation in new[] { "settings.tencentSessionStatus", "tencentSheet.sessionClose" })
        {
            var response = await sidecar.SendAsync(operation);
            AssertSuccess(response);
            var state = response.GetProperty("data");
            Assert.Equal("closed", state.GetProperty("state").GetString());
            Assert.False(state.GetProperty("browserOpen").GetBoolean());
            Assert.Equal("unknown", state.GetProperty("authentication").GetString());
        }
        foreach (var operation in new[] { "tencentSheet.sessionOpen", "settings.tencentSessionVerify" })
        {
            var response = await sidecar.SendAsync(operation, new { documentUrl = "https://example.invalid/t1-fixture" });
            AssertSuccess(response);
            Assert.Equal("InvalidDocumentUrl", response.GetProperty("data").GetProperty("code").GetString());
        }
        var blocked = await sidecar.SendAsync("tencentSheet.write");
        Assert.False(blocked.GetProperty("ok").GetBoolean());
        var targetCheck = await sidecar.SendAsync("settings.tencentSessionVerify",
            new { documentUrl = "https://docs.qq.com/sheet/fixture", permissionTargets = new[] { new { sheetName = "fixture", address = "A1" } }, refreshPermissions = true });
        Assert.False(targetCheck.GetProperty("ok").GetBoolean());
        Assert.Contains("执行时检查", targetCheck.GetProperty("error").GetString());
        Assert.False(Directory.Exists(Path.Combine(_folder, "tencent-sheet-profile")));
    }

    [Fact]
    public async Task Position_recording_protocol_validates_arguments_and_cancels_without_starting_browser()
    {
        await using var sidecar = await SidecarSession.StartAsync(_folder);
        var created = await sidecar.SendAsync("tencentSheet.create", new { documentUrl = "https://docs.qq.com/sheet/recorder-fixture" });
        AssertSuccess(created);
        var id = created.GetProperty("data").GetProperty("id").GetString()!;

        // Cancel and clear preview succeed immediately when no worker/browser is active.
        var cancel = await sidecar.SendAsync("tencentSheet.positionRecordCancel");
        AssertSuccess(cancel);
        Assert.True(cancel.GetProperty("data").GetProperty("cancelled").GetBoolean());

        var clear = await sidecar.SendAsync("tencentSheet.positionPreview", new { clear = true });
        AssertSuccess(clear);
        Assert.True(clear.GetProperty("data").GetProperty("cleared").GetBoolean());

        // Invalid steps, mismatched configRevision, missing sessionId, invalid action, and invalid date are rejected before starting worker.
        var emptySteps = await sidecar.SendAsync("tencentSheet.positionRecordStart", new { id, steps = Array.Empty<object>() });
        Assert.False(emptySteps.GetProperty("ok").GetBoolean());

        var dupSteps = await sidecar.SendAsync("tencentSheet.positionRecordStart", new
        {
            id,
            steps = new[] { new { businessId = "a", name = "A" }, new { businessId = "a", name = "B" } }
        });
        Assert.False(dupSteps.GetProperty("ok").GetBoolean());

        var staleRevision = await sidecar.SendAsync("tencentSheet.positionRecordStart", new
        {
            id,
            configRevision = 99,
            steps = new[] { new { businessId = "a", name = "A" } }
        });
        Assert.False(staleRevision.GetProperty("ok").GetBoolean());
        Assert.Contains("文档配置已变化", staleRevision.GetProperty("error").GetString());

        var badStatus = await sidecar.SendAsync("tencentSheet.positionRecordStatus", new { id, sessionId = "" });
        Assert.False(badStatus.GetProperty("ok").GetBoolean());

        var badAction = await sidecar.SendAsync("tencentSheet.positionRecordAction", new { id, sessionId = "s1", action = "write" });
        Assert.False(badAction.GetProperty("ok").GetBoolean());

        var badPreviewDate = await sidecar.SendAsync("tencentSheet.positionPreview", new
        {
            id,
            date = "2026-02-30",
            items = new[] { new { businessId = "a", position = new { status = "unconfigured" } } }
        });
        Assert.False(badPreviewDate.GetProperty("ok").GetBoolean());

        Assert.False(Directory.Exists(Path.Combine(_folder, "tencent-sheet-profile")));
    }

    // RuntimeEnvironment.Current is cached; select the test environment before any test loads it.
    [ModuleInitializer]
    internal static void InitializeEnvironment() => Environment.SetEnvironmentVariable("DOTNET_ENVIRONMENT", "Development");

    public SidecarLocalConfigurationTests()
    {
        Assert.True(RuntimeEnvironment.Current.IsDevelopment);
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _folder);
        Directory.CreateDirectory(RuntimeEnvironment.DataDirectory);
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _original);
        if (Directory.Exists(_folder)) Directory.Delete(_folder, true);
    }

    [Fact]
    public void Allowlist_matches_the_operations_migrated_to_sidecar()
    {
        Assert.True(StdioHost.AllowedOperations.SetEquals(ExpectedAllowedOperations));
        Assert.Equal(ExpectedAllowedOperations.Length, StdioHost.AllowedOperations.Count);
        Assert.All(ExpectedAllowedOperations, operation => Assert.Contains(operation, PrototypeBridgeProtocol.AllowedOperations));
        Assert.Empty(ExpectedAllowedOperations.Intersect(ExpectedUnmigratedOperations));
        Assert.True(PrototypeBridgeProtocol.AllowedOperations.SetEquals(ExpectedAllowedOperations.Concat(ExpectedUnmigratedOperations)));
        Assert.All(RetiredLoginOperations, operation => Assert.DoesNotContain(operation, PrototypeBridgeProtocol.AllowedOperations));
    }

    [Fact]
    public void Legacy_database_settings_and_fill_catalog_json_deserialize_without_loss()
    {
        const string legacySettingsJson = """
            {
              "ConfigVersion": 2,
              "RootPageId": "root-1",
              "ActiveTargetId": "tbl1",
              "ProjectMasterTableId": "tblProj",
              "ProjectMasterTableName": "项目主表",
              "ProjectFieldMappings": { "proj": "fldProj" },
              "Targets": [
                {
                  "ModuleKey": "daily-weld",
                  "ModuleName": "每日焊接",
                  "Id": "tbl1",
                  "Name": "焊接库",
                  "Path": "生产数据 / 焊接库",
                  "TitleProperty": "业务",
                  "DateProperty": "日期",
                  "QuantityProperty": "产量"
                }
              ],
              "CachedDataSources": [
                { "Id": "tbl1", "Name": "焊接库", "Path": "生产数据 / 焊接库" }
              ]
            }
            """;

        var settings = System.Text.Json.JsonSerializer.Deserialize<DatabaseSettings>(legacySettingsJson);
        Assert.NotNull(settings);
        Assert.Equal("tbl1", settings!.ActiveTargetId);
        Assert.Equal("tblProj", settings.ProjectMasterTableId);
        Assert.Single(settings.Targets);
        Assert.Equal("daily-weld", settings.Targets[0].ModuleKey);
        Assert.Single(settings.CachedDataSources);

        const string legacyCatalogJson = """
            {
              "ConfigVersion": 1,
              "Jobs": [
                {
                  "Id": "job-1",
                  "Name": "原材料入库自动填报",
                  "IsEnabled": true,
                  "RunTime": "00:30",
                  "BaseUrl": "https://internal.example.test",
                  "SourcePageUrl": "https://internal.example.test/inbound.php",
                  "Username": "alice",
                  "TargetDataSourceId": "tblInbound",
                  "TargetDataSourceName": "原材料入库数据库",
                  "ConfigurationValidated": true
                }
              ]
            }
            """;

        var catalog = System.Text.Json.JsonSerializer.Deserialize<DatabaseFillJobCatalog>(legacyCatalogJson);
        Assert.NotNull(catalog);
        Assert.Single(catalog!.Jobs);
        Assert.Equal("job-1", catalog.Jobs[0].Id);
        Assert.Equal("tblInbound", catalog.Jobs[0].TargetDataSourceId);
        Assert.True(catalog.Jobs[0].ConfigurationValidated);
    }

    [Fact]
    public async Task Data_connections_and_visible_tables_roundtrip_across_sidecar_restart()
    {
        TeableSettingsStore.Save(new TeableSettings { ServerUrl = "https://teable.test", Token = "sidecar-secret-token" });

        await using (var first = await SidecarSession.StartAsync(_folder))
        {
            var connections = await first.SendAsync("data.listConnections");
            AssertSuccess(connections);
            var conn = Assert.Single(connections.GetProperty("data").GetProperty("connections").EnumerateArray());
            Assert.Equal("teable-default", conn.GetProperty("connectionId").GetString());
            Assert.True(conn.GetProperty("configured").GetBoolean());
            Assert.DoesNotContain("sidecar-secret-token", connections.GetRawText());

            var savedSelected = await first.SendAsync("data.saveVisibleTables", new
            {
                connectionId = "teable-default",
                mode = "selected",
                tables = new[]
                {
                    new { tableId = "tblMat", tableName = "原材料入库记录", namespaceId = "bseMain", namespaceName = "生产管理" },
                    new { tableId = "tblWeld", tableName = "焊接产量记录", namespaceId = "bseMain", namespaceName = "生产管理" }
                }
            });
            AssertSuccess(savedSelected);
            Assert.Equal("selected", savedSelected.GetProperty("data").GetProperty("mode").GetString());
            Assert.Equal(2, savedSelected.GetProperty("data").GetProperty("visibleTableIds").GetArrayLength());
        }

        await using (var restarted = await SidecarSession.StartAsync(_folder))
        {
            var store = new DataTableVisibilityStore();
            var restored = store.GetForConnection("teable-default");
            Assert.Equal("selected", restored.Mode);
            Assert.Equal(["tblMat", "tblWeld"], restored.VisibleTables.Select(t => t.TableId).ToArray());

            var savedAll = await restarted.SendAsync("data.saveVisibleTables", new
            {
                connectionId = "teable-default",
                mode = "all",
                tables = Array.Empty<object>()
            });
            AssertSuccess(savedAll);
            Assert.Equal("all", savedAll.GetProperty("data").GetProperty("mode").GetString());
        }

        Assert.Equal("all", new DataTableVisibilityStore().GetForConnection("teable-default").Mode);
    }

    [Fact]
    public async Task Document_configuration_survives_sidecar_restart_and_invalid_save_without_opening_browser()
    {
        string id;
        var firstUrl = "https://docs.qq.com/sheet/local-fixture";
        var nextUrl = "https://docs.qq.com/sheet/saved-fixture";
        await using (var sidecar = await SidecarSession.StartAsync(_folder))
        {
            var requestId = Guid.NewGuid().ToString("N");
            var created = await sidecar.SendAsync("tencentSheet.create", new { documentUrl = firstUrl, requestId });
            AssertSuccess(created);
            id = created.GetProperty("data").GetProperty("id").GetString()!;
            Assert.Equal(requestId, id);
            var repeated = await sidecar.SendAsync("tencentSheet.create", new { documentUrl = firstUrl, requestId });
            AssertSuccess(repeated);
            Assert.Equal(id, repeated.GetProperty("data").GetProperty("id").GetString());
            var differentTarget = await sidecar.SendAsync("tencentSheet.create", new { documentUrl = nextUrl, requestId });
            Assert.False(differentTarget.GetProperty("ok").GetBoolean());
            var all = await sidecar.SendAsync("automation.list");
            Assert.Single(all.GetProperty("data").GetProperty("tasks").EnumerateArray(), item => item.GetProperty("taskType").GetString() == TencentSheetTaskHandler.Type);
            var saved = await sidecar.SendAsync("tencentSheet.save", new { id, configRevision = 0, config = new { documentUrl = nextUrl } });
            AssertSuccess(saved);
            Assert.Equal(nextUrl, saved.GetProperty("data").GetProperty("config").GetProperty("documentUrl").GetString());
            var invalid = await sidecar.SendAsync("tencentSheet.save", new { id, configRevision = 1, config = new { documentUrl = "https://example.invalid/rejected" } });
            Assert.False(invalid.GetProperty("ok").GetBoolean());
            Assert.Contains("HTTPS", invalid.GetProperty("error").GetString());
            Assert.False(Directory.Exists(Path.Combine(_folder, "tencent-sheet-profile")));
        }
        await using var restarted = await SidecarSession.StartAsync(_folder);
        var restored = await restarted.SendAsync("tencentSheet.get", new { id });
        AssertSuccess(restored);
        Assert.Equal(nextUrl, restored.GetProperty("data").GetProperty("config").GetProperty("documentUrl").GetString());
        var status = await restarted.SendAsync("settings.tencentSessionStatus", new { documentUrl = nextUrl });
        AssertSuccess(status);
        Assert.False(status.GetProperty("data").GetProperty("browserOpen").GetBoolean());
        Assert.False(Directory.Exists(Path.Combine(_folder, "tencent-sheet-profile")));
        var write = await restarted.SendAsync("tencentSheet.write", new { id });
        Assert.False(write.GetProperty("ok").GetBoolean());
    }

    [Fact]
    public async Task Group_submission_configuration_round_trips_across_processes_without_changing_document_revision()
    {
        TeableQuerySettingsStore.Save(new(true, [new("fixture-table", "设备", "测试", "tblFixture",
            [new("fixture-field", "运行时长", "number", "fldFixture", "number")])]));
        var id = Guid.NewGuid().ToString("N");
        var request = new { documentId = id };
        await using (var first = await SidecarSession.StartAsync(_folder))
        {
            AssertSuccess(await first.SendAsync("tencentSheet.create", new { requestId = id, documentUrl = "https://docs.qq.com/sheet/group-config-fixture" }));
            var unconnected = await first.SendAsync("tencentSheet.getConnectionSummary", new { id });
            AssertSuccess(unconnected);
            Assert.Equal("NotConnected", unconnected.GetProperty("data").GetProperty("state").GetString());
            var migrated = await first.SendAsync("tencentSheet.importConnectionSummaries",
                new { entries = new[] { new { taskId = id, configRevision = 0, checkedAt = "2026-11-16T08:00:00Z", documentName = "隔离迁移夹具" } } });
            AssertSuccess(migrated);
            Assert.True(migrated.GetProperty("data").GetProperty("acknowledged").GetBoolean());
            await using var second = await SidecarSession.StartAsync(_folder);
            var fromSecondProcess = await second.SendAsync("tencentSheet.getConnectionSummary", new { id });
            AssertSuccess(fromSecondProcess);
            Assert.Equal("Connected", fromSecondProcess.GetProperty("data").GetProperty("state").GetString());
            var initialRuns = await first.SendAsync("groupSubmission.getRuns", new { documentId = id, limit = 1 });
            AssertSuccess(initialRuns);
            Assert.Empty(initialRuns.GetProperty("data").GetProperty("runs").EnumerateArray());
            var initial = await first.SendAsync("groupSubmission.getConfiguration", request);
            AssertSuccess(initial);
            var data = initial.GetProperty("data");
            var option = Assert.Single(data.GetProperty("dataOptions").EnumerateArray());
            Assert.Equal("09:00", data.GetProperty("rules").GetProperty("time").GetString());
            Assert.Equal(0, (await second.SendAsync("groupSubmission.getConfiguration", request)).GetProperty("data").GetProperty("revision").GetInt32());

            var business = new
            {
                id = "business-fixture", name = "运行时长", dataSource = option,
                position = new
                {
                    status = "configured",
                    mode = "identity",
                    identity = new
                    {
                        version = 1,
                        sheet = new { template = "日报（{yy}年{M}月）", sample = "日报（26年11月）" },
                        axis = "columns",
                        date = new { format = "{yyyy}年{M}月{d}日", span = 1, offset = 0 },
                        crossLabels = Array.Empty<string>(),
                        pathLabels = new[] { "设备", "运行时长" },
                        evidence = new { date = "2026-11-16", address = "F9", sheet = "日报（26年11月）" }
                    }
                }
            };
            var businessSave = await first.SendAsync("groupSubmission.saveConfiguration", new { documentId = id, documentRevision = 0, revision = 0, business });
            AssertSuccess(businessSave);
            Assert.True(businessSave.GetProperty("data").GetProperty("configuration").GetProperty("hasBusiness").GetBoolean());
            var rules = new { automatic = true, businessDateMode = "today", time = "07:15", weekdays = new[] { 1, 3 }, missingData = "wait", retryMinutes = 12, retryUntil = "20:30", conflictPolicy = "skip" };
            var rejected = await second.SendAsync("groupSubmission.saveConfiguration", new { documentId = id, revision = 0, rules });
            Assert.True(rejected.GetProperty("data").GetProperty("conflict").GetBoolean());
            var saved = await first.SendAsync("groupSubmission.saveConfiguration", new { documentId = id, revision = 1, rules });
            AssertSuccess(saved);
            Assert.NotEqual(JsonValueKind.Null, saved.GetProperty("data").GetProperty("configuration").GetProperty("nextRunAt").ValueKind);

            var oldJob = await first.SendAsync("tencentSheet.save", new { id, configRevision = 0, jobRevision = 0,
                config = new { executionSchedule = new { weekdays = new[] { 1 }, times = new[] { "10:00" } } } });
            AssertSuccess(oldJob);
            Assert.Equal(0, oldJob.GetProperty("data").GetProperty("configRevision").GetInt32());
            Assert.Equal(1, oldJob.GetProperty("data").GetProperty("jobRevision").GetInt32());
            var staleOldJob = await first.SendAsync("tencentSheet.save", new { id, configRevision = 0, jobRevision = 0,
                config = new { executionSchedule = new { weekdays = new[] { 2 }, times = new[] { "11:00" } } } });
            Assert.False(staleOldJob.GetProperty("ok").GetBoolean());
        }
        var taskStorePath = Path.Combine(_folder, "test-scheduled-tasks.json");
        await using var restarted = await SidecarSession.StartAsync(_folder);
        var restored = (await restarted.SendAsync("groupSubmission.getConfiguration", request)).GetProperty("data");
        Assert.Equal(2, restored.GetProperty("revision").GetInt32());
        Assert.Equal("07:15", restored.GetProperty("rules").GetProperty("time").GetString());
        Assert.Equal("today", restored.GetProperty("rules").GetProperty("businessDateMode").GetString());
        Assert.Equal("skip", restored.GetProperty("rules").GetProperty("conflictPolicy").GetString());
        Assert.Equal(12, restored.GetProperty("rules").GetProperty("retryMinutes").GetInt32());
        Assert.True(File.Exists(taskStorePath));
        var isolatedStore = new LocalFileTaskSchedulerBackend(taskStorePath);
        var scheduledTask = isolatedStore.GetTaskXml(TencentSheetTaskScheduler.TaskName(id, RuntimeEnvironment.Development));
        Assert.True(scheduledTask.Exists);
        Assert.Contains("<StartWhenAvailable>true</StartWhenAvailable>", scheduledTask.Xml, StringComparison.Ordinal);
        Assert.Equal("运行时长", Assert.Single(restored.GetProperty("businesses").EnumerateArray()).GetProperty("name").GetString());
        var original = (await restarted.SendAsync("tencentSheet.get", new { id })).GetProperty("data");
        Assert.Equal(0, original.GetProperty("configRevision").GetInt32());
        var summary = await restarted.SendAsync("tencentSheet.getConnectionSummary", new { id });
        AssertSuccess(summary);
        var connection = summary.GetProperty("data");
        Assert.Equal("Connected", connection.GetProperty("state").GetString());
        Assert.Equal(DateTimeOffset.Parse("2026-11-16T08:00:00Z"), connection.GetProperty("confirmedAt").GetDateTimeOffset());
        Assert.Equal("隔离迁移夹具", connection.GetProperty("documentName").GetString());
        Assert.False(connection.TryGetProperty("permissionCheck", out _));
        var changed = await restarted.SendAsync("tencentSheet.save", new { id, configRevision = 0,
            config = new { documentUrl = "https://docs.qq.com/sheet/group-config-replaced" } });
        AssertSuccess(changed);
        var replaced = await restarted.SendAsync("tencentSheet.getConnectionSummary", new { id });
        AssertSuccess(replaced);
        Assert.Equal("DocumentChanged", replaced.GetProperty("data").GetProperty("reason").GetString());
        Assert.Equal("NotConnected", replaced.GetProperty("data").GetProperty("state").GetString());
        Assert.False(Directory.Exists(Path.Combine(RuntimeEnvironment.DataDirectory, "tencent-sheet-profile")));
    }

    [Fact]
    public async Task Channel_save_roundtrips_without_plaintext_on_disk_or_credentials_in_responses()
    {
        var saved = await SendAsync("settings.saveNotification", Channel("local channel", "cli_local", FakeSecret, "oc_local"));
        var opened = await SendAsync("settings.open");
        AssertSuccess(saved);
        AssertSuccess(opened);
        var state = Notification(opened);
        Assert.Equal("local channel", state.GetProperty("channelName").GetString());
        Assert.True(state.GetProperty("enabled").GetBoolean());
        Assert.Equal("cli_local", state.GetProperty("appId").GetString());
        Assert.True(state.GetProperty("hasAppSecret").GetBoolean());
        Assert.Equal("oc_local", state.GetProperty("receiveId").GetString());
        Assert.Equal(Notification(saved).GetRawText(), state.GetRawText());
        var settings = NotificationSettingsStore.Load();
        Assert.Equal("cli_local", settings.FeishuAppId);
        Assert.Equal(FakeSecret, NotificationSettingsStore.ReadFeishuAppSecret(settings));
        var disk = File.ReadAllText(SettingsPath);
        Assert.DoesNotContain(FakeSecret, disk);
        foreach (var response in new[] { saved, opened })
        {
            Assert.DoesNotContain(FakeSecret, response.GetRawText());
            Assert.DoesNotContain(settings.EncryptedFeishuAppSecret, response.GetRawText());
        }
    }

    [Fact]
    public async Task Rule_save_preserves_the_channel_credentials_and_rule_metadata()
    {
        AssertSuccess(await SendAsync("settings.saveNotification", Channel("keep channel", "cli_keep", FakeSecret, "oc_keep")));
        var before = NotificationSettingsStore.Load();
        var response = await SendAsync("settings.saveNotificationRules", Rules(NotificationEvents.ReportSendFailed, false));
        AssertSuccess(response);
        var after = NotificationSettingsStore.Load();
        Assert.False(after.Rules.Single(rule => rule.EventType == NotificationEvents.ReportSendFailed).Enabled);
        Assert.Equal(before.FeishuChannelName, after.FeishuChannelName);
        Assert.Equal(before.FeishuAppId, after.FeishuAppId);
        Assert.Equal(before.EncryptedFeishuAppSecret, after.EncryptedFeishuAppSecret);
        Assert.Equal(before.Rules.Select(rule => (rule.EventType, rule.Name, rule.Template, rule.Level)),
            after.Rules.Select(rule => (rule.EventType, rule.Name, rule.Template, rule.Level)));
        var opened = await SendAsync("settings.open");
        AssertSuccess(opened);
        Assert.Equal(Notification(response).GetRawText(), Notification(opened).GetRawText());
    }

    [Fact]
    public async Task Channel_save_with_blank_credentials_preserves_saved_credentials_rules_and_connection_status()
    {
        NotificationSettingsStore.Update(settings =>
        {
            settings.FeishuAppId = "cli_keep";
            settings.FeishuReceiveId = "oc_keep";
            settings.FeishuConnected = true;
            settings.FeishuStatus = "previous status";
            settings.Rules.Single(rule => rule.EventType == NotificationEvents.ReportSendFailed).Enabled = false;
        }, feishuAppSecret: FakeSecret);
        var before = NotificationSettingsStore.Load();
        AssertSuccess(await SendAsync("settings.saveNotification", Channel("renamed", "cli_keep", "  ", "oc_keep")));
        var after = NotificationSettingsStore.Load();
        Assert.Equal("renamed", after.FeishuChannelName);
        Assert.Equal(before.EncryptedFeishuAppSecret, after.EncryptedFeishuAppSecret);
        Assert.True(after.FeishuConnected);
        Assert.Equal("previous status", after.FeishuStatus);
        Assert.False(after.Rules.Single(rule => rule.EventType == NotificationEvents.ReportSendFailed).Enabled);
    }

    [Theory]
    [InlineData("none")]
    [InlineData("appId")]
    [InlineData("secret")]
    [InlineData("both")]
    public async Task Notification_test_preserves_interleaved_configuration_and_rejects_stale_credentials(string credentialChange)
    {
        FeishuNotificationClient.ClearTokenCache();
        NotificationSettingsStore.Update(settings =>
        {
            settings.FeishuChannelName = "original channel";
            settings.FeishuAppId = "cli_orig";
            settings.FeishuReceiveId = "oc_orig";
        }, feishuAppSecret: FakeSecret);
        var handler = new PausedNotificationHandler(true);
        using var client = new HttpClient(handler);
        var dispatcher = new OperationDispatcher(new StdioHost(TextReader.Null, TextWriter.Null, TextWriter.Null));
        var pending = dispatcher.TestSettingsNotificationAsync(
            JsonSerializer.SerializeToElement(Channel("original channel", "cli_orig", "", "oc_orig")),
            CancellationToken.None,
            new NotificationService(new FeishuNotificationClient(client)));
        try
        {
            await handler.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
            var old = NotificationSettingsStore.Load();
            Assert.False(pending.IsCompleted);
            var appIdChanged = credentialChange is "appId" or "both";
            var secretChanged = credentialChange is "secret" or "both";
            NotificationSettingsStore.Update(current =>
            {
                current.FeishuChannelName = "updated channel";
                current.FeishuEnabled = false;
                if (appIdChanged) current.FeishuAppId = "cli_new";
                current.Rules.Single(rule => rule.EventType == NotificationEvents.ReportSendFailed).Enabled = false;
                if (credentialChange != "none")
                {
                    current.FeishuConnected = null;
                    current.FeishuCheckedAt = null;
                    current.FeishuStatus = "new credentials pending";
                }
            }, feishuAppSecret: secretChanged ? FakeSecret + "-replacement" : "");
            var edited = NotificationSettingsStore.Load();
            Assert.Equal("original channel", old.FeishuChannelName);
            Assert.True(old.Rules.Single(rule => rule.EventType == NotificationEvents.ReportSendFailed).Enabled);
            Assert.Contains("original channel", handler.Body);
            handler.Release.TrySetResult(true);
            var response = JsonSerializer.SerializeToElement(await pending);
            var saved = NotificationSettingsStore.Load();
            Assert.Equal(edited.FeishuChannelName, saved.FeishuChannelName);
            Assert.False(saved.FeishuEnabled);
            Assert.Equal(edited.EncryptedFeishuAppSecret, saved.EncryptedFeishuAppSecret);
            Assert.Equal(JsonSerializer.Serialize(edited.Rules), JsonSerializer.Serialize(saved.Rules));
            Assert.Equal("updated channel", response.GetProperty("state").GetProperty("notification").GetProperty("channelName").GetString());
            Assert.Equal(2, handler.RequestCount);
            if (credentialChange == "none")
            {
                Assert.True(saved.FeishuConnected);
                Assert.NotNull(saved.FeishuCheckedAt);
                Assert.Equal("飞书通知发送成功。", saved.FeishuStatus);
            }
            else
            {
                Assert.Null(saved.FeishuConnected);
                Assert.Null(saved.FeishuCheckedAt);
                Assert.Equal("new credentials pending", saved.FeishuStatus);
                Assert.Equal("通知凭据已变化，请使用当前配置重新测试。", response.GetProperty("message").GetString());
            }
        }
        finally
        {
            handler.Release.TrySetResult(true);
            await pending;
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Notification_test_updates_only_result_fields_when_credentials_are_unchanged(bool succeeded)
    {
        FeishuNotificationClient.ClearTokenCache();
        NotificationSettingsStore.Update(settings =>
        {
            settings.ConfigVersion = 7;
            settings.FeishuChannelName = "normal channel";
            settings.FeishuAppId = "cli_norm";
            settings.FeishuReceiveId = "oc_norm";
            settings.Rules.Single(rule => rule.EventType == NotificationEvents.ReportSendFailed).Enabled = false;
        }, feishuAppSecret: FakeSecret);
        var before = NotificationSettingsStore.Load();
        var handler = new PausedNotificationHandler(succeeded);
        using var client = new HttpClient(handler);
        var dispatcher = new OperationDispatcher(new StdioHost(TextReader.Null, TextWriter.Null, TextWriter.Null));
        var startedAt = DateTimeOffset.UtcNow;
        var pending = dispatcher.TestSettingsNotificationAsync(
            JsonSerializer.SerializeToElement(Channel("normal channel", "cli_norm", "", "oc_norm")),
            CancellationToken.None,
            new NotificationService(new FeishuNotificationClient(client)));
        try
        {
            await handler.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
            handler.Release.TrySetResult(true);
            var response = JsonSerializer.SerializeToElement(await pending);
            var saved = NotificationSettingsStore.Load();
            Assert.Equal(succeeded, saved.FeishuConnected);
            Assert.InRange(saved.FeishuCheckedAt!.Value, startedAt, DateTimeOffset.UtcNow);
            Assert.Equal(response.GetProperty("message").GetString(), saved.FeishuStatus);
            before.FeishuConnected = succeeded;
            before.FeishuCheckedAt = saved.FeishuCheckedAt;
            before.FeishuStatus = saved.FeishuStatus;
            Assert.Equal(JsonSerializer.Serialize(before), JsonSerializer.Serialize(saved));
            Assert.Equal(succeeded, response.GetProperty("state").GetProperty("notification").GetProperty("connected").GetBoolean());
            Assert.Equal(2, handler.RequestCount);
        }
        finally
        {
            handler.Release.TrySetResult(true);
            await pending;
        }
    }

    [Fact]
    public async Task Notification_test_keeps_the_disabled_channel_guard_without_sending()
    {
        NotificationSettingsStore.Update(settings =>
        {
            settings.FeishuEnabled = false;
            settings.FeishuAppId = "cli_disabled";
            settings.FeishuReceiveId = "oc_disabled";
        }, feishuAppSecret: FakeSecret);
        var before = NotificationSettingsStore.Load();
        var handler = new PausedNotificationHandler(true);
        using var client = new HttpClient(handler);
        var dispatcher = new OperationDispatcher(new StdioHost(TextReader.Null, TextWriter.Null, TextWriter.Null));
        var response = JsonSerializer.SerializeToElement(await dispatcher.TestSettingsNotificationAsync(
            JsonSerializer.SerializeToElement(new { enabled = false, channelName = "disabled channel", appId = "cli_disabled", appSecret = "", receiveId = "oc_disabled" }),
            CancellationToken.None,
            new NotificationService(new FeishuNotificationClient(client))));
        var saved = NotificationSettingsStore.Load();
        Assert.Equal(0, handler.RequestCount);
        Assert.False(saved.FeishuEnabled);
        Assert.False(saved.FeishuConnected);
        Assert.Equal(before.EncryptedFeishuAppSecret, saved.EncryptedFeishuAppSecret);
        Assert.Equal("系统通知渠道未启用。", response.GetProperty("message").GetString());
    }

    [Fact]
    public async Task Rule_updates_ignore_unknown_events_and_reject_duplicates_before_writing()
    {
        NotificationSettingsStore.Save(new());
        var before = File.ReadAllBytes(SettingsPath);
        AssertSuccess(await SendAsync("settings.saveNotificationRules", Rules("unknown-event", true)));
        Assert.Equal(before, File.ReadAllBytes(SettingsPath));
        var duplicate = await SendAsync("settings.saveNotificationRules", new
        {
            rules = new[]
            {
                new { eventType = NotificationEvents.ReportSendFailed, enabled = false },
                new { eventType = NotificationEvents.ReportSendFailed, enabled = true }
            }
        });
        Assert.False(duplicate.GetProperty("ok").GetBoolean());
        Assert.Equal(before, File.ReadAllBytes(SettingsPath));
        AssertSuccess(await SendAsync("settings.saveNotificationRules", Rules(NotificationEvents.ReportSendFailed, false)));
    }

    [Fact]
    public async Task Missing_configuration_is_read_without_writing_and_can_then_be_saved()
    {
        Assert.False(File.Exists(SettingsPath));
        AssertSuccess(await SendAsync("settings.open"));
        Assert.False(File.Exists(SettingsPath));
        AssertSuccess(await SendAsync("settings.saveNotificationRules", Rules(NotificationEvents.ReportSendFailed, false)));
        Assert.True(File.Exists(SettingsPath));
    }

    [Theory]
    [InlineData("{broken-json")]
    [InlineData("null")]
    [InlineData("{\"Rules\":null}")]
    [InlineData("{\"Rules\":[null]}")]
    public async Task Corrupt_existing_configuration_is_not_replaced_by_any_save_or_legacy_import(string json)
    {
        File.WriteAllText(SettingsPath, json);
        var before = File.ReadAllBytes(SettingsPath);
        foreach (var operation in new[] { "settings.saveNotification", "settings.saveNotificationRules" })
        {
            var response = await SendAsync(operation, operation == "settings.saveNotification"
                ? Channel("must not replace") : Rules(NotificationEvents.ReportSendFailed, false));
            Assert.False(response.GetProperty("ok").GetBoolean());
            Assert.Contains("通知配置文件损坏", response.GetProperty("error").GetString());
            Assert.Equal(before, File.ReadAllBytes(SettingsPath));
        }
        Assert.Throws<InvalidOperationException>(() => NotificationSettingsStore.Load());
        Assert.Throws<InvalidOperationException>(() => NotificationSettingsStore.Save(new()));
        Assert.Throws<InvalidOperationException>(() => NotificationSettingsStore.ImportLegacy("legacy", "legacy"));
        Assert.Equal(before, File.ReadAllBytes(SettingsPath));
        Assert.False(File.Exists(SettingsPath + ".tmp"));
        File.WriteAllText(SettingsPath, "{}");
        AssertSuccess(await SendAsync("settings.saveNotification", Channel("recovered")));
    }

    [Theory]
    [InlineData("settings.saveNotification")]
    [InlineData("settings.saveNotificationRules")]
    public async Task Failed_atomic_replacement_returns_failure_and_preserves_the_original(string operation)
    {
        NotificationSettingsStore.Update(settings => settings.DingTalkChannelName = "original", FakeWebhook, FakeSecret);
        var before = File.ReadAllBytes(SettingsPath);
        using (var held = new FileStream(SettingsPath, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            var response = await SendAsync(operation, operation == "settings.saveNotification"
                ? Channel("blocked") : Rules(NotificationEvents.ReportSendFailed, false));
            Assert.False(response.GetProperty("ok").GetBoolean());
            Assert.Equal(before, File.ReadAllBytes(SettingsPath));
        }
        AssertSuccess(await SendAsync("settings.saveNotification", Channel("retry")));
        Assert.Equal("retry", NotificationSettingsStore.Load().FeishuChannelName);
    }

    [Fact]
    public async Task An_unreadable_existing_file_is_not_treated_as_missing()
    {
        NotificationSettingsStore.Save(new());
        var before = File.ReadAllBytes(SettingsPath);
        using (var held = new FileStream(SettingsPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            Assert.Throws<IOException>(() => NotificationSettingsStore.Load());
            Assert.False((await SendAsync("settings.saveNotification", Channel("blocked"))).GetProperty("ok").GetBoolean());
        }
        Assert.Equal(before, File.ReadAllBytes(SettingsPath));
    }

    [Fact]
    public async Task Concurrent_host_requests_preserve_each_distinct_rule_change_and_the_channel()
    {
        NotificationSettingsStore.Update(_ => { }, feishuAppSecret: FakeSecret);
        var defaults = NotificationRule.CreateDefaults();
        var requests = defaults.Select(rule => Request("settings.saveNotificationRules", Rules(rule.EventType, !rule.Enabled)))
            .Append(Request("settings.saveNotification", Channel("concurrent channel"))).ToArray();
        var responses = await RunHostAsync(requests);
        var failures = responses.Where(response => !response.GetProperty("ok").GetBoolean()).ToArray();
        if (failures.Length > 0)
        {
            var operations = requests.Select(request =>
            {
                using var document = JsonDocument.Parse(request);
                return (Id: document.RootElement.GetProperty("id").GetString()!,
                    Operation: document.RootElement.GetProperty("operation").GetString()!);
            }).ToDictionary(request => request.Id, request => request.Operation);
            var details = new System.Text.StringBuilder();
            const string diagnosticMarker = "诊断编号：";
            foreach (var failure in failures)
            {
                var id = failure.GetProperty("id").GetString() ?? string.Empty;
                var error = failure.GetProperty("error").GetString() ?? string.Empty;
                var markerIndex = error.IndexOf(diagnosticMarker, StringComparison.Ordinal);
                var diagnosticId = markerIndex < 0 ? "未提供" : error[(markerIndex + diagnosticMarker.Length)..].Split('；')[0];
                var operation = operations.TryGetValue(id, out var requestedOperation) ? requestedOperation : "未匹配请求";
                details.AppendLine($"requestId={id}; operation={operation}; diagnosticId={diagnosticId}");
                details.AppendLine(failure.GetRawText());
            }
            var logPath = Path.Combine(RuntimeEnvironment.LogDirectory, "bridge-errors.log");
            details.AppendLine($"Diagnostic log: {logPath}");
            try
            {
                var log = File.ReadAllText(logPath);
                details.AppendLine(string.IsNullOrWhiteSpace(log) ? "日志为空。" : log);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                var state = ex is FileNotFoundException or DirectoryNotFoundException ? "日志不存在" : "日志无法读取";
                details.AppendLine($"{state}：{ex.GetType().FullName} HRESULT=0x{ex.HResult:X8}{Environment.NewLine}{ex}");
            }
            Assert.Fail(details.ToString());
        }
        Assert.Equal(requests.Length, responses.Length);
        Assert.All(responses, AssertSuccess);
        var saved = NotificationSettingsStore.Load();
        Assert.Equal("concurrent channel", saved.FeishuChannelName);
        Assert.Equal(FakeSecret, NotificationSettingsStore.ReadFeishuAppSecret(saved));
        foreach (var rule in defaults)
            Assert.Equal(!rule.Enabled, saved.Rules.Single(item => item.EventType == rule.EventType).Enabled);
    }

    [Fact]
    public async Task Two_sidecar_processes_wait_for_the_shared_store_lease_then_preserve_both_updates()
    {
        NotificationSettingsStore.Update(_ => { }, feishuAppSecret: FakeSecret);
        await using var first = await SidecarSession.StartAsync(_folder);
        await using var second = await SidecarSession.StartAsync(_folder);
        using var entered = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var holder = HoldUpdateAsync(entered, release, settings => settings.FeishuStatus = "held update");
        try
        {
            Assert.True(entered.Wait(TimeSpan.FromSeconds(10)));
            var channel = first.SendAsync("settings.saveNotification", Channel("process channel", appId: "", receiveId: ""));
            var rules = second.SendAsync("settings.saveNotificationRules", Rules(NotificationEvents.ReportSendFailed, false));
            await Task.Delay(200);
            Assert.False(channel.IsCompleted);
            Assert.False(rules.IsCompleted);
            release.Set();
            await holder;
            AssertSuccess(await channel);
            AssertSuccess(await rules);
            var opened = await first.SendAsync("settings.open");
            AssertSuccess(opened);
            Assert.Equal("process channel", Notification(opened).GetProperty("channelName").GetString());
            var saved = NotificationSettingsStore.Load();
            Assert.False(saved.Rules.Single(rule => rule.EventType == NotificationEvents.ReportSendFailed).Enabled);
            Assert.Equal("held update", saved.FeishuStatus);
            Assert.Equal(FakeSecret, NotificationSettingsStore.ReadFeishuAppSecret(saved));
        }
        finally
        {
            release.Set();
            await holder;
        }
    }

    [Fact]
    public async Task Legacy_import_is_compatible_with_new_saves_and_never_replaces_existing_credentials()
    {
        var webhook = WindowsTokenProtector.Protect(FakeWebhook);
        var secret = WindowsTokenProtector.Protect(FakeSecret);
        NotificationSettingsStore.ImportLegacy(webhook, secret);
        AssertSuccess(await SendAsync("settings.saveNotificationRules", Rules(NotificationEvents.ReportSendFailed, false)));
        AssertSuccess(await SendAsync("settings.saveNotification", Channel("migrated channel")));
        var before = File.ReadAllBytes(SettingsPath);
        NotificationSettingsStore.ImportLegacy("must-not-replace", "must-not-replace");
        Assert.Equal(before, File.ReadAllBytes(SettingsPath));
        var saved = NotificationSettingsStore.Load();
        Assert.Equal(webhook, saved.EncryptedWebhook);
        Assert.Equal(secret, saved.EncryptedSecret);
        Assert.False(saved.Rules.Single(rule => rule.EventType == NotificationEvents.ReportSendFailed).Enabled);
        Assert.Equal("migrated channel", saved.FeishuChannelName);
    }

    [Fact]
    public async Task Concurrent_legacy_import_waits_for_a_normal_update_and_keeps_the_new_credentials()
    {
        using var entered = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var holder = HoldUpdateAsync(entered, release, settings =>
        {
            settings.EncryptedWebhook = WindowsTokenProtector.Protect(FakeWebhook);
            settings.EncryptedSecret = WindowsTokenProtector.Protect(FakeSecret);
        });
        try
        {
            Assert.True(entered.Wait(TimeSpan.FromSeconds(10)));
            using var attempted = new ManualResetEventSlim();
            var migration = Task.Run(() =>
            {
                attempted.Set();
                NotificationSettingsStore.ImportLegacy("legacy-ciphertext", "legacy-ciphertext");
            });
            Assert.True(attempted.Wait(TimeSpan.FromSeconds(10)));
            await Task.Delay(200);
            Assert.False(migration.IsCompleted);
            release.Set();
            await Task.WhenAll(holder, migration);
            var saved = NotificationSettingsStore.Load();
            Assert.Equal(FakeWebhook, NotificationSettingsStore.ReadWebhook(saved));
            Assert.Equal(FakeSecret, NotificationSettingsStore.ReadSecret(saved));
        }
        finally
        {
            release.Set();
            await holder;
        }
    }

    [Fact]
    public async Task Nested_reads_and_failed_updates_release_every_mutex_acquisition()
    {
        NotificationSettingsStore.Update(settings =>
        {
            _ = NotificationSettingsStore.Load();
            settings.FeishuChannelName = "nested";
        });
        var before = File.ReadAllBytes(SettingsPath);
        Assert.Throws<InvalidOperationException>(() => NotificationSettingsStore.Update(_ => throw new InvalidOperationException("test failure")));
        Assert.Equal(before, File.ReadAllBytes(SettingsPath));
        AssertSuccess(await SendAsync("settings.saveNotification", Channel("after failure")));
    }

    [Fact]
    public async Task A_contended_mutex_times_out_without_writing_and_can_be_retried_after_release()
    {
        NotificationSettingsStore.Save(new());
        var before = File.ReadAllBytes(SettingsPath);
        var mutexName = NotificationSettingsStore.MutexName();
        using var entered = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var holder = Task.Run(() =>
        {
            using var mutex = new Mutex(false, mutexName);
            Assert.True(mutex.WaitOne(TimeSpan.FromSeconds(10)));
            try
            {
                entered.Set();
                Assert.True(release.Wait(TimeSpan.FromSeconds(20)));
            }
            finally { mutex.ReleaseMutex(); }
        });
        try
        {
            Assert.True(entered.Wait(TimeSpan.FromSeconds(10)));
            var response = await SendAsync("settings.saveNotification", Channel("must time out"));
            Assert.False(response.GetProperty("ok").GetBoolean());
            Assert.Contains("通知配置正在更新", response.GetProperty("error").GetString());
            Assert.Equal(before, File.ReadAllBytes(SettingsPath));
        }
        finally
        {
            release.Set();
            await holder;
        }
        AssertSuccess(await SendAsync("settings.saveNotification", Channel("after timeout")));
    }

    [Fact]
    public async Task Abandoned_mutex_ownership_is_recovered_and_released()
    {
        using var mutex = new Mutex(false, NotificationSettingsStore.MutexName());
        var thread = new Thread(() => mutex.WaitOne());
        thread.Start();
        Assert.True(thread.Join(TimeSpan.FromSeconds(10)));
        AssertSuccess(await SendAsync("settings.saveNotification", Channel("after abandonment")));
        AssertSuccess(await SendAsync("settings.saveNotificationRules", Rules(NotificationEvents.ReportSendFailed, false)));
    }

    [Fact]
    public void Mutex_names_are_directory_scoped_and_normalize_case_and_trailing_separators()
    {
        var originalName = NotificationSettingsStore.MutexName();
        try
        {
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _folder.ToUpperInvariant() + Path.DirectorySeparatorChar);
            Assert.Equal(originalName, NotificationSettingsStore.MutexName());
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", Path.Combine(_folder, "other"));
            Assert.NotEqual(originalName, NotificationSettingsStore.MutexName());
        }
        finally { Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", _folder); }
    }

    [Fact]
    public async Task Production_parse_and_check_dispatch_without_a_live_database()
    {
        BusinessDatabaseSettingsStore.Save(new DatabaseSettings
        {
            Targets =
            [
                new DatabaseTargetSettings
                {
                    ModuleKey = ProductionMessageKinds.CuttingModuleKey,
                    PropertyMappings = new() { [ProductionMessageFields.Weight] = "下料（吨）" }
                }
            ]
        });
        var bindings = BusinessDatabaseSettingsStore.FilePath;
        var before = await File.ReadAllTextAsync(bindings);
        const string date = "2026-08-13";

        var parsed = await SendAsync("production.parse", new { text = date + "\n下料重量：2吨", defaultDate = date });
        AssertSuccess(parsed);
        var drafts = parsed.GetProperty("data");
        var draft = Assert.Single(drafts.EnumerateArray());
        Assert.True(draft.GetProperty("canWrite").GetBoolean());
        Assert.Equal(date, draft.GetProperty("businessDate").GetString());
        Assert.Equal("MaterialCutting", draft.GetProperty("kind").GetString());

        var check = await SendAsync("production.check", new { drafts, defaultDate = date });
        AssertSuccess(check);
        var result = check.GetProperty("data");
        Assert.False(result.GetProperty("succeeded").GetBoolean());
        Assert.Contains("请先在", result.GetProperty("message").GetString());
        Assert.Empty(result.GetProperty("items").EnumerateArray());
        Assert.Equal(before, await File.ReadAllTextAsync(bindings));
    }

    [Fact]
    public async Task Unmigrated_and_retired_operations_are_rejected_before_dispatch()
    {
        var blocked = PrototypeBridgeProtocol.AllowedOperations.Except(ExpectedAllowedOperations).ToArray();
        Assert.Equal(ExpectedUnmigratedOperations.Length, blocked.Length);
        Assert.True(blocked.ToHashSet(StringComparer.Ordinal).SetEquals(ExpectedUnmigratedOperations));
        var requests = blocked.Concat(RetiredLoginOperations).Append("unknown.operation").ToArray();
        var responses = await RunHostAsync(requests.Select(operation => Request(operation)).ToArray());
        Assert.Equal(requests.Length, responses.Length);
        Assert.All(responses, response =>
        {
            Assert.False(response.GetProperty("ok").GetBoolean());
            Assert.Equal("该操作尚未迁移到新宿主。", response.GetProperty("error").GetString());
        });
        Assert.False(File.Exists(SettingsPath));
    }

    private static object Channel(string name, string appId = "cli_test", string appSecret = "", string receiveId = "oc_test") =>
        new { enabled = true, channelName = name, appId, appSecret, receiveId, receiveIdType = "chat_id" };

    private static object Rules(string eventType, bool enabled) => new { rules = new[] { new { eventType, enabled } } };

    private static string Request(string operation, object? payload = null) =>
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("N"), operation, payload });

    private static async Task<JsonElement> SendAsync(string operation, object? payload = null) =>
        Assert.Single(await RunHostAsync(Request(operation, payload)));

    private static async Task<JsonElement[]> RunHostAsync(params string[] requests)
    {
        using var input = new StringReader(string.Join(Environment.NewLine, requests));
        using var output = new StringWriter();
        using var diagnostics = new StringWriter();
        Assert.Equal(0, await new StdioHost(input, output, diagnostics).RunAsync());
        return output.ToString().Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(line =>
        {
            using var document = JsonDocument.Parse(line);
            return document.RootElement.Clone();
        }).Where(message => message.TryGetProperty("id", out _)).ToArray();
    }

    private static void AssertSuccess(JsonElement response) => Assert.True(response.GetProperty("ok").GetBoolean(), response.GetRawText());

    private static JsonElement Notification(JsonElement response)
    {
        var data = response.GetProperty("data");
        return (data.TryGetProperty("state", out var state) ? state : data).GetProperty("notification");
    }

    private static Task HoldUpdateAsync(ManualResetEventSlim entered, ManualResetEventSlim release, Action<NotificationSettings> update) =>
        Task.Run(() => NotificationSettingsStore.Update(settings =>
        {
            entered.Set();
            if (!release.Wait(TimeSpan.FromSeconds(20))) throw new TimeoutException("Test did not release the store lease.");
            update(settings);
        }));

    private sealed class PausedNotificationHandler(bool succeeded) : HttpMessageHandler
    {
        internal TaskCompletionSource<bool> Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource<bool> Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal Uri? RequestUri { get; private set; }
        internal string Body { get; private set; } = "";
        internal int RequestCount { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            RequestCount++;
            RequestUri = request.RequestUri;
            Body = await request.Content!.ReadAsStringAsync(cancellationToken);
            if (request.RequestUri!.AbsolutePath.Contains("tenant_access_token", StringComparison.Ordinal))
            {
                return new(HttpStatusCode.OK)
                {
                    Content = new StringContent("{\"code\":0,\"tenant_access_token\":\"t-test\",\"expire\":7200}")
                };
            }
            Started.TrySetResult(true);
            await Release.Task.WaitAsync(cancellationToken);
            return new(HttpStatusCode.OK)
            {
                Content = new StringContent(succeeded ? "{\"code\":0,\"data\":{\"message_id\":\"om_test\"}}" : "{\"code\":123,\"msg\":\"local rejection\"}")
            };
        }
    }

    private sealed class SidecarSession : IAsyncDisposable
    {
        private readonly Process _process;
        private readonly Task<string> _diagnostics;

        private SidecarSession(Process process)
        {
            _process = process;
            _diagnostics = process.StandardError.ReadToEndAsync();
        }

        internal static async Task<SidecarSession> StartAsync(string directory)
        {
            var assembly = typeof(SidecarLocalConfigurationTests).Assembly.Location;
            var info = new ProcessStartInfo("dotnet")
            {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            foreach (var argument in new[]
            {
                "exec", "--runtimeconfig", Path.ChangeExtension(assembly, ".runtimeconfig.json"),
                "--depsfile", Path.ChangeExtension(assembly, ".deps.json"),
                typeof(StdioHost).Assembly.Location, "--environment", "Development",
                "--task-scheduler-store", Path.Combine(directory, "test-scheduled-tasks.json")
            }) info.ArgumentList.Add(argument);
            info.Environment["PRODUCTIONASSISTANT_DATA_DIR"] = directory;
            info.Environment["DOTNET_ENVIRONMENT"] = "Development";
            var session = new SidecarSession(Process.Start(info) ?? throw new InvalidOperationException("Could not start the test sidecar."));
            try
            {
                foreach (var expected in new[] { "Initializing", "Ready" })
                {
                    var line = await session._process.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(20));
                    using var lifecycle = JsonDocument.Parse(line!);
                    Assert.Equal("sidecar.lifecycle", lifecycle.RootElement.GetProperty("type").GetString());
                    Assert.Equal(1, lifecycle.RootElement.GetProperty("protocolVersion").GetInt32());
                    Assert.Equal(expected, lifecycle.RootElement.GetProperty("state").GetString());
                }
                AssertSuccess(await session.SendAsync("settings.open"));
                return session;
            }
            catch
            {
                await session.DisposeAsync();
                throw;
            }
        }

        internal async Task<JsonElement> SendAsync(string operation, object? payload = null)
        {
            await _process.StandardInput.WriteLineAsync(Request(operation, payload));
            await _process.StandardInput.FlushAsync();
            var line = await _process.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(20));
            Assert.NotNull(line);
            using var document = JsonDocument.Parse(line);
            return document.RootElement.Clone();
        }

        public async ValueTask DisposeAsync()
        {
            try
            {
                _process.StandardInput.Close();
                await _process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(20));
                await _diagnostics;
                Assert.Equal(0, _process.ExitCode);
            }
            finally { _process.Dispose(); }
        }
    }
}
