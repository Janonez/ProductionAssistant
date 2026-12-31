using System.Runtime.InteropServices;
using System.Text.Json;
using System.Xml.Linq;

namespace ProductionAssistant.Services;

public static class ScheduledTaskExecutable
{
    public const string SidecarExecutableName = "ProductionAssistant.Sidecar.exe";
    private const string LegacyAppExecutableName = "ProductionAssistant.exe";
    private const string MigrationStateFileName = "scheduled-tasks-migration-state.json";

    private sealed record ScheduledTasksMigrationState(
        string TargetExecutable,
        string EnvironmentName,
        string[] TaskNames);

    public static string? Resolve(string? baseDirectory = null, string? processPath = null)
    {
        var directory = string.IsNullOrWhiteSpace(baseDirectory) ? AppContext.BaseDirectory : baseDirectory;
        var sidecar = Path.Combine(directory, SidecarExecutableName);
        if (File.Exists(sidecar)) return sidecar;

        var fallback = processPath ?? Environment.ProcessPath;
        return !string.IsNullOrWhiteSpace(fallback) && File.Exists(fallback) ? fallback : null;
    }

    public static bool ShouldMigrateTaskXml(
        string xml,
        string? targetExecutable,
        out string migratedXml,
        string? expectedEnvironment = null)
    {
        migratedXml = string.Empty;
        if (string.IsNullOrWhiteSpace(xml) || string.IsNullOrWhiteSpace(targetExecutable) || !File.Exists(targetExecutable))
            return false;

        XDocument document;
        try { document = XDocument.Parse(xml); }
        catch { return false; }

        var changed = false;
        var workingDirectory = Path.GetDirectoryName(targetExecutable)!;
        var expectedEnv = string.IsNullOrWhiteSpace(expectedEnvironment) ? null : expectedEnvironment.Trim();
        foreach (var exec in document.Descendants().Where(element => element.Name.LocalName == "Exec"))
        {
            if (expectedEnv is not null)
            {
                var argsText = exec.Elements().FirstOrDefault(element => element.Name.LocalName == "Arguments")?.Value ?? string.Empty;
                var taskEnv = TryExtractEnvironmentArgument(argsText);
                if (taskEnv is not null)
                {
                    if (!string.Equals(taskEnv, expectedEnv, StringComparison.OrdinalIgnoreCase))
                        continue;
                }
                else if (!string.Equals(expectedEnv, RuntimeEnvironment.Production, StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
            }

            var commandElement = exec.Elements().FirstOrDefault(element => element.Name.LocalName == "Command");
            if (commandElement is null) continue;
            var currentCommand = commandElement.Value.Trim().Trim('"');
            if (!string.Equals(Path.GetFileName(currentCommand), LegacyAppExecutableName, StringComparison.OrdinalIgnoreCase))
                continue;
            if (string.Equals(currentCommand, targetExecutable, StringComparison.OrdinalIgnoreCase))
                continue;

            commandElement.Value = targetExecutable;
            var ns = exec.Name.Namespace;
            var workingDirElement = exec.Elements().FirstOrDefault(element => element.Name.LocalName == "WorkingDirectory");
            if (workingDirElement is null)
                exec.Add(new XElement(ns + "WorkingDirectory", workingDirectory));
            else
                workingDirElement.Value = workingDirectory;
            changed = true;
        }

        if (!changed) return false;
        migratedXml = document.ToString();
        return true;
    }

    public static void MigrateExistingTasksIfNeeded(
        Action<string>? log = null,
        ISystemTaskSchedulerBackend? backend = null,
        string? targetExecutableOverride = null,
        IReadOnlyList<string>? candidateTaskNamesOverride = null,
        string? environmentNameOverride = null)
    {
        if (!RuntimeEnvironment.Current.SchedulerEnabled) return;

        var targetExecutable = string.IsNullOrWhiteSpace(targetExecutableOverride)
            ? Resolve()
            : targetExecutableOverride;
        if (string.IsNullOrWhiteSpace(targetExecutable) ||
            !string.Equals(Path.GetFileName(targetExecutable), SidecarExecutableName, StringComparison.OrdinalIgnoreCase))
            return;

        try
        {
            var currentEnvironment = string.IsNullOrWhiteSpace(environmentNameOverride)
                ? RuntimeEnvironment.Current.Name
                : environmentNameOverride.Trim();
            var taskNames = candidateTaskNamesOverride ?? CollectCandidateTaskNames(currentEnvironment);
            if (taskNames.Count == 0) return;

            var sortedTaskNames = taskNames.OrderBy(name => name, StringComparer.Ordinal).ToArray();
            var useFingerprint = backend is null && candidateTaskNamesOverride is null && string.IsNullOrWhiteSpace(targetExecutableOverride);
            var statePath = Path.Combine(RuntimeEnvironment.DataDirectory, MigrationStateFileName);
            if (useFingerprint && IsMigrationFingerprintCurrent(statePath, targetExecutable, currentEnvironment, sortedTaskNames))
                return;

            var resolvedBackend = backend ?? SystemTaskScheduler.Default;
            var allSucceeded = true;
            foreach (var taskName in taskNames)
            {
                try
                {
                    var query = resolvedBackend.GetTaskXml(taskName);
                    if (!query.Exists) continue;
                    if (!ShouldMigrateTaskXml(query.Xml, targetExecutable, out var migratedXml, currentEnvironment)) continue;

                    resolvedBackend.RegisterTaskXml(taskName, migratedXml);
                    log?.Invoke($"scheduled-task-migrated:{taskName}");
                }
                catch (Exception ex)
                {
                    allSucceeded = false;
                    log?.Invoke($"scheduled-task-migration-failed:{taskName}:{ex.GetType().Name}");
                }
            }

            if (allSucceeded && useFingerprint)
            {
                SaveMigrationFingerprint(statePath, targetExecutable, currentEnvironment, sortedTaskNames);
            }
        }
        catch (Exception ex)
        {
            log?.Invoke($"scheduled-task-migration-failed:{ex.GetType().Name}");
        }
    }

    private static string? TryExtractEnvironmentArgument(string arguments)
    {
        if (string.IsNullOrWhiteSpace(arguments))
            return null;

        var tokens = arguments.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        for (var i = 0; i < tokens.Length; i++)
        {
            const string prefix = "--environment=";
            if (tokens[i].StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                var value = tokens[i][prefix.Length..].Trim('"');
                return string.IsNullOrWhiteSpace(value) ? null : value;
            }
            if (string.Equals(tokens[i], "--environment", StringComparison.OrdinalIgnoreCase) && i + 1 < tokens.Length)
            {
                var value = tokens[i + 1].Trim('"');
                return string.IsNullOrWhiteSpace(value) ? null : value;
            }
        }
        return null;
    }

    private static List<string> CollectCandidateTaskNames(string environmentName)
    {
        var names = new List<string>();
        foreach (var job in DailyReportSettingsStore.LoadCatalog().Jobs)
            if (!string.IsNullOrWhiteSpace(job.Id))
                names.Add(DailyReportTaskScheduler.TaskName(job.Id, environmentName));
        foreach (var job in DatabaseFillSettingsStore.LoadCatalog().Jobs)
            if (!string.IsNullOrWhiteSpace(job.Id))
                names.Add(DatabaseFillTaskScheduler.TaskName(job.Id, environmentName));
        foreach (var node in TencentSheetTaskHandler.Load())
        {
            var id = (string?)node?["id"];
            if (!string.IsNullOrWhiteSpace(id) && Guid.TryParseExact(id, "N", out _))
                names.Add(TencentSheetTaskScheduler.TaskName(id, environmentName));
        }
        return names;
    }

    private static bool IsMigrationFingerprintCurrent(
        string statePath,
        string targetExecutable,
        string environmentName,
        string[] sortedTaskNames)
    {
        try
        {
            if (!File.Exists(statePath)) return false;
            var state = JsonSerializer.Deserialize<ScheduledTasksMigrationState>(File.ReadAllText(statePath));
            return state is not null &&
                string.Equals(state.TargetExecutable, targetExecutable, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(state.EnvironmentName, environmentName, StringComparison.OrdinalIgnoreCase) &&
                state.TaskNames.SequenceEqual(sortedTaskNames, StringComparer.Ordinal);
        }
        catch
        {
            return false;
        }
    }

    private static void SaveMigrationFingerprint(
        string statePath,
        string targetExecutable,
        string environmentName,
        string[] sortedTaskNames)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(statePath)!);
            var json = JsonSerializer.Serialize(new ScheduledTasksMigrationState(
                targetExecutable,
                environmentName,
                sortedTaskNames));
            File.WriteAllText(statePath, json);
        }
        catch
        {
            // Best-effort fingerprint persistence.
        }
    }
}
