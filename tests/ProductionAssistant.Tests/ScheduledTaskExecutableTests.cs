using System.Xml.Linq;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class ScheduledTaskExecutableTests
{
    [Fact]
    public void Resolve_prefers_sidecar_in_base_directory_and_falls_back_to_process_path()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pa-sched-resolve-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            var fallback = Path.Combine(tempDir, "LegacyApp.exe");
            File.WriteAllText(fallback, "stub");

            Assert.Equal(fallback, ScheduledTaskExecutable.Resolve(tempDir, fallback));

            var sidecar = Path.Combine(tempDir, ScheduledTaskExecutable.SidecarExecutableName);
            File.WriteAllText(sidecar, "stub");

            Assert.Equal(sidecar, ScheduledTaskExecutable.Resolve(tempDir, fallback));
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public void ShouldMigrateTaskXml_rewrites_legacy_app_command_and_working_directory_while_preserving_schedule()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pa-sched-migrate-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            var sidecar = Path.Combine(tempDir, ScheduledTaskExecutable.SidecarExecutableName);
            File.WriteAllText(sidecar, "stub");

            const string legacyXml = """
                <?xml version="1.0" encoding="UTF-16"?>
                <Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
                  <Triggers>
                    <CalendarTrigger>
                      <StartBoundary>2026-01-01T17:30:00+08:00</StartBoundary>
                      <Enabled>true</Enabled>
                      <ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>
                    </CalendarTrigger>
                  </Triggers>
                  <Actions Context="Author">
                    <Exec>
                      <Command>D:\Apps\ProductionAssistant.exe</Command>
                      <Arguments>--environment Production --send-daily-report --job-id job123</Arguments>
                    </Exec>
                  </Actions>
                </Task>
                """;

            var shouldMigrate = ScheduledTaskExecutable.ShouldMigrateTaskXml(legacyXml, sidecar, out var migratedXml);
            Assert.True(shouldMigrate);

            var doc = XDocument.Parse(migratedXml);
            var command = doc.Descendants().Single(e => e.Name.LocalName == "Command").Value;
            var workingDir = doc.Descendants().Single(e => e.Name.LocalName == "WorkingDirectory").Value;
            var arguments = doc.Descendants().Single(e => e.Name.LocalName == "Arguments").Value;
            var startBoundary = doc.Descendants().Single(e => e.Name.LocalName == "StartBoundary").Value;

            Assert.Equal(sidecar, command);
            Assert.Equal(tempDir, workingDir);
            Assert.Equal("--environment Production --send-daily-report --job-id job123", arguments);
            Assert.Equal("2026-01-01T17:30:00+08:00", startBoundary);

            // Already migrated XML must not trigger another rewrite.
            Assert.False(ScheduledTaskExecutable.ShouldMigrateTaskXml(migratedXml, sidecar, out _));
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public void ShouldMigrateTaskXml_blocks_cross_environment_migration()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pa-sched-env-guard-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            var sidecar = Path.Combine(tempDir, ScheduledTaskExecutable.SidecarExecutableName);
            File.WriteAllText(sidecar, "stub");

            static string BuildLegacyXml(string args) => $"""
                <?xml version="1.0" encoding="UTF-16"?>
                <Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
                  <Actions Context="Author">
                    <Exec>
                      <Command>D:\Apps\ProductionAssistant.exe</Command>
                      <Arguments>{args}</Arguments>
                    </Exec>
                  </Actions>
                </Task>
                """;

            var prodXml = BuildLegacyXml("--environment Production --send-daily-report --job-id job123");
            var devXml = BuildLegacyXml("--environment Development --send-daily-report --job-id job123");
            var noEnvXml = BuildLegacyXml("--send-daily-report --job-id job123");

            // Development must NEVER migrate Production or untagged tasks.
            Assert.False(ScheduledTaskExecutable.ShouldMigrateTaskXml(prodXml, sidecar, out _, RuntimeEnvironment.Development));
            Assert.False(ScheduledTaskExecutable.ShouldMigrateTaskXml(noEnvXml, sidecar, out _, RuntimeEnvironment.Development));

            // Development migrates Development tasks.
            Assert.True(ScheduledTaskExecutable.ShouldMigrateTaskXml(devXml, sidecar, out var migratedDev, RuntimeEnvironment.Development));
            Assert.Contains(sidecar, migratedDev);

            // Production must NEVER migrate Development tasks.
            Assert.False(ScheduledTaskExecutable.ShouldMigrateTaskXml(devXml, sidecar, out _, RuntimeEnvironment.Production));
            Assert.True(ScheduledTaskExecutable.ShouldMigrateTaskXml(prodXml, sidecar, out _, RuntimeEnvironment.Production));
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public void Task_names_isolate_development_from_production_across_all_three_categories()
    {
        const string jobId = "0123456789abcdef0123456789abcdef";

        var devDaily = DailyReportTaskScheduler.TaskName(jobId, RuntimeEnvironment.Development);
        var prodDaily = DailyReportTaskScheduler.TaskName(jobId, RuntimeEnvironment.Production);
        Assert.Equal($"ProductionAssistant-Development-DailyReport-{jobId}", devDaily);
        Assert.Equal($"ProductionAssistant-DailyReport-{jobId}", prodDaily);
        Assert.NotEqual(devDaily, prodDaily);

        var devNotion = DatabaseFillTaskScheduler.TaskName(jobId, RuntimeEnvironment.Development);
        var prodNotion = DatabaseFillTaskScheduler.TaskName(jobId, RuntimeEnvironment.Production);
        Assert.Equal($"ProductionAssistant-Development-NotionFill-{jobId}", devNotion);
        Assert.Equal($"ProductionAssistant-NotionFill-{jobId}", prodNotion);
        Assert.NotEqual(devNotion, prodNotion);

        var devGroup = TencentSheetTaskScheduler.TaskName(jobId, RuntimeEnvironment.Development);
        var prodGroup = TencentSheetTaskScheduler.TaskName(jobId, RuntimeEnvironment.Production);
        Assert.Equal($"ProductionAssistant-Development-TencentSheet-{jobId}", devGroup);
        Assert.Equal($"ProductionAssistant-Production-TencentSheet-{jobId}", prodGroup);
        Assert.NotEqual(devGroup, prodGroup);

        var allNames = new[] { devDaily, prodDaily, devNotion, prodNotion, devGroup, prodGroup };
        Assert.Equal(allNames.Length, allNames.Distinct(StringComparer.OrdinalIgnoreCase).Count());
    }

    [Fact]
    public async Task SyncGroupSubmissionScheduleAsync_creates_and_deletes_task_in_in_memory_backend()
    {
        var backend = new InMemoryTaskSchedulerBackend();
        const string docId = "0123456789abcdef0123456789abcdef";
        var expectedTaskName = TencentSheetTaskScheduler.TaskName(docId, RuntimeEnvironment.Development);
        var enabledRules = new GroupSubmissionRules(
            true, "08:40", [1, 2, 3, 4, 5], "wait", 30, "14:00", "yesterday", "ask", 30);

        await TencentSheetTaskScheduler.SyncGroupSubmissionScheduleAsync(docId, enabledRules, backend);

        Assert.True(backend.Tasks.TryGetValue(expectedTaskName, out var created));
        Assert.Contains($"--environment {RuntimeEnvironment.Current.Name} --run-automation-task --task-type {TencentSheetTaskScheduler.GroupSubmissionTaskType} --task-id {docId}", created.Arguments, StringComparison.Ordinal);
        Assert.True(created.StartWhenAvailable);

        var disabledRules = enabledRules with { Automatic = false };
        await TencentSheetTaskScheduler.SyncGroupSubmissionScheduleAsync(docId, disabledRules, backend);

        Assert.False(backend.Tasks.ContainsKey(expectedTaskName));
    }

    [Fact]
    public async Task DailyReport_and_NotionFill_schedulers_install_and_remove_through_in_memory_backend()
    {
        var backend = new InMemoryTaskSchedulerBackend();
        const string dailyId = "dailyjob000000000000000000000001";
        const string notionId = "notionjob00000000000000000000002";

        var dailyInstall = await DailyReportTaskScheduler.InstallAsync(dailyId, new TimeSpan(17, 30, 0), backend);
        Assert.True(dailyInstall.Succeeded);
        var dailyTaskName = DailyReportTaskScheduler.TaskName(dailyId);
        Assert.True(backend.Tasks.TryGetValue(dailyTaskName, out var dailyStored));
        Assert.Contains($"--environment {RuntimeEnvironment.Current.Name} --send-daily-report --job-id {dailyId}", dailyStored.Arguments, StringComparison.Ordinal);
        Assert.True(dailyStored.WakeToRun);
        Assert.True(dailyStored.StartWhenAvailable);

        var notionInstall = await DatabaseFillTaskScheduler.InstallAsync(notionId, "07:15", backend);
        Assert.True(notionInstall.Succeeded);
        var notionTaskName = DatabaseFillTaskScheduler.TaskName(notionId);
        Assert.True(backend.Tasks.TryGetValue(notionTaskName, out var notionStored));
        Assert.Contains($"--environment {RuntimeEnvironment.Current.Name} --run-automation-task --task-type {DatabaseFillTaskHandler.Type} --task-id {notionId}", notionStored.Arguments, StringComparison.Ordinal);
        Assert.True(notionStored.WakeToRun);
        Assert.True(notionStored.StartWhenAvailable);

        var dailyRemove = await DailyReportTaskScheduler.RemoveAsync(dailyId, backend);
        var notionRemove = await DatabaseFillTaskScheduler.RemoveAsync(notionId, backend);
        Assert.True(dailyRemove.Succeeded);
        Assert.True(notionRemove.Succeeded);
        Assert.Empty(backend.Tasks);
    }

    [Fact]
    public void MigrateExistingTasksIfNeeded_only_migrates_current_environment_in_in_memory_backend()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pa-sched-inmem-migrate-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            var sidecar = Path.Combine(tempDir, ScheduledTaskExecutable.SidecarExecutableName);
            File.WriteAllText(sidecar, "stub");

            static string BuildLegacyXml(string env, string jobId) => $"""
                <?xml version="1.0" encoding="UTF-16"?>
                <Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
                  <Actions Context="Author">
                    <Exec>
                      <Command>D:\Apps\ProductionAssistant.exe</Command>
                      <Arguments>--environment {env} --send-daily-report --job-id {jobId}</Arguments>
                    </Exec>
                  </Actions>
                </Task>
                """;

            var backend = new InMemoryTaskSchedulerBackend();
            var devTaskName = DailyReportTaskScheduler.TaskName("job-dev", RuntimeEnvironment.Development);
            var prodTaskName = DailyReportTaskScheduler.TaskName("job-prod", RuntimeEnvironment.Production);
            var prodOriginalXml = BuildLegacyXml(RuntimeEnvironment.Production, "job-prod");

            backend.Seed(devTaskName, BuildLegacyXml(RuntimeEnvironment.Development, "job-dev"));
            backend.Seed(prodTaskName, prodOriginalXml);

            var logs = new List<string>();
            ScheduledTaskExecutable.MigrateExistingTasksIfNeeded(
                log: logs.Add,
                backend: backend,
                targetExecutableOverride: sidecar,
                candidateTaskNamesOverride: [devTaskName, prodTaskName],
                environmentNameOverride: RuntimeEnvironment.Development);

            Assert.Contains($"scheduled-task-migrated:{devTaskName}", logs);
            Assert.DoesNotContain($"scheduled-task-migrated:{prodTaskName}", logs);
            Assert.Contains(sidecar, backend.Tasks[devTaskName].Xml, StringComparison.Ordinal);
            Assert.Equal(prodOriginalXml, backend.Tasks[prodTaskName].Xml);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public async Task ReconcileGroupSubmissionScheduleAsync_creates_keeps_updates_and_deletes_idempotently()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pa-sched-reconcile-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            var sidecarV1 = Path.Combine(tempDir, "v1", ScheduledTaskExecutable.SidecarExecutableName);
            var sidecarV2 = Path.Combine(tempDir, "v2", ScheduledTaskExecutable.SidecarExecutableName);
            Directory.CreateDirectory(Path.GetDirectoryName(sidecarV1)!);
            Directory.CreateDirectory(Path.GetDirectoryName(sidecarV2)!);
            File.WriteAllText(sidecarV1, "stub-v1");
            File.WriteAllText(sidecarV2, "stub-v2");

            var backend = new InMemoryTaskSchedulerBackend();
            const string docId = "0123456789abcdef0123456789abcdef";
            var taskName = TencentSheetTaskScheduler.TaskName(docId);
            var rules = new GroupSubmissionRules(
                true, "08:20", [0, 1, 2, 3, 4, 5, 6], "wait", 10, "08:30", "yesterday", "ask", 30);

            var logs = new List<string>();

            // 1. Missing -> created
            var createdOutcome = await TencentSheetTaskScheduler.ReconcileGroupSubmissionScheduleAsync(
                docId, rules, backend, logs.Add, sidecarV1);
            Assert.Equal("created", createdOutcome);
            Assert.True(backend.Tasks.TryGetValue(taskName, out var created));
            Assert.Equal(sidecarV1, created.Command);
            Assert.Contains($"--task-type {TencentSheetTaskScheduler.GroupSubmissionTaskType} --task-id {docId}", created.Arguments, StringComparison.Ordinal);
            Assert.Equal(1, backend.Calls.Count(c => c.Operation == "CreateOrUpdateFromXml"));

            // 2. Up-to-date -> unchanged (no write)
            var unchangedOutcome = await TencentSheetTaskScheduler.ReconcileGroupSubmissionScheduleAsync(
                docId, rules, backend, logs.Add, sidecarV1);
            Assert.Equal("unchanged", unchangedOutcome);
            Assert.Equal(1, backend.Calls.Count(c => c.Operation == "CreateOrUpdateFromXml"));

            // 3. Time drift -> updated
            var updatedTimeRules = rules with { Time = "08:25" };
            var timeUpdatedOutcome = await TencentSheetTaskScheduler.ReconcileGroupSubmissionScheduleAsync(
                docId, updatedTimeRules, backend, logs.Add, sidecarV1);
            Assert.Equal("updated", timeUpdatedOutcome);
            Assert.Contains("2026-01-01T08:25:00+08:00", backend.Tasks[taskName].Xml, StringComparison.Ordinal);

            // 4. Weekdays drift -> updated
            var updatedDaysRules = updatedTimeRules with { Weekdays = [1, 2, 3, 4, 5] };
            var daysUpdatedOutcome = await TencentSheetTaskScheduler.ReconcileGroupSubmissionScheduleAsync(
                docId, updatedDaysRules, backend, logs.Add, sidecarV1);
            Assert.Equal("updated", daysUpdatedOutcome);
            Assert.DoesNotContain("<Sunday", backend.Tasks[taskName].Xml, StringComparison.Ordinal);

            // 5. Executable path drift -> updated
            var exeUpdatedOutcome = await TencentSheetTaskScheduler.ReconcileGroupSubmissionScheduleAsync(
                docId, updatedDaysRules, backend, logs.Add, sidecarV2);
            Assert.Equal("updated", exeUpdatedOutcome);
            Assert.Equal(sidecarV2, backend.Tasks[taskName].Command);

            // 6. Disabled -> deleted, then unchanged
            var disabledRules = updatedDaysRules with { Automatic = false };
            var deletedOutcome = await TencentSheetTaskScheduler.ReconcileGroupSubmissionScheduleAsync(
                docId, disabledRules, backend, logs.Add, sidecarV2);
            Assert.Equal("deleted", deletedOutcome);
            Assert.False(backend.Tasks.ContainsKey(taskName));

            var alreadyDeletedOutcome = await TencentSheetTaskScheduler.ReconcileGroupSubmissionScheduleAsync(
                docId, disabledRules, backend, logs.Add, sidecarV2);
            Assert.Equal("unchanged", alreadyDeletedOutcome);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }
}
