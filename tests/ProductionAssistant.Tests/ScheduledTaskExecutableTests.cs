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
    public void MigrateExistingTasksIfNeeded_is_a_noop_when_scheduler_is_disabled()
    {
        Assert.False(RuntimeEnvironment.Current.SchedulerEnabled);
        var logs = new List<string>();
        ScheduledTaskExecutable.MigrateExistingTasksIfNeeded(logs.Add);
        Assert.Empty(logs);
    }
}
