using System.Runtime.InteropServices;
using System.Xml.Linq;

namespace ProductionAssistant.Services;

public static class ScheduledTaskExecutable
{
    public const string SidecarExecutableName = "ProductionAssistant.Sidecar.exe";
    private const string LegacyAppExecutableName = "ProductionAssistant.exe";

    public static string? Resolve(string? baseDirectory = null, string? processPath = null)
    {
        var directory = string.IsNullOrWhiteSpace(baseDirectory) ? AppContext.BaseDirectory : baseDirectory;
        var sidecar = Path.Combine(directory, SidecarExecutableName);
        if (File.Exists(sidecar)) return sidecar;

        var fallback = processPath ?? Environment.ProcessPath;
        return !string.IsNullOrWhiteSpace(fallback) && File.Exists(fallback) ? fallback : null;
    }

    public static bool ShouldMigrateTaskXml(string xml, string? targetExecutable, out string migratedXml)
    {
        migratedXml = string.Empty;
        if (string.IsNullOrWhiteSpace(xml) || string.IsNullOrWhiteSpace(targetExecutable) || !File.Exists(targetExecutable))
            return false;

        XDocument document;
        try { document = XDocument.Parse(xml); }
        catch { return false; }

        var changed = false;
        var workingDirectory = Path.GetDirectoryName(targetExecutable)!;
        foreach (var exec in document.Descendants().Where(element => element.Name.LocalName == "Exec"))
        {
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

    public static void MigrateExistingTasksIfNeeded(Action<string>? log = null)
    {
        if (!RuntimeEnvironment.Current.SchedulerEnabled) return;

        var targetExecutable = Resolve();
        if (string.IsNullOrWhiteSpace(targetExecutable) ||
            !string.Equals(Path.GetFileName(targetExecutable), SidecarExecutableName, StringComparison.OrdinalIgnoreCase))
            return;

        try
        {
            var taskNames = CollectCandidateTaskNames();
            if (taskNames.Count == 0) return;

            var serviceType = Type.GetTypeFromProgID("Schedule.Service");
            if (serviceType is null) return;
            dynamic service = Activator.CreateInstance(serviceType)!;
            object? folderObj = null;
            try
            {
                service.Connect();
                folderObj = service.GetFolder("\\");
                dynamic folder = folderObj;
                foreach (var taskName in taskNames)
                {
                    object? taskObj = null;
                    try
                    {
                        try { taskObj = folder.GetTask(taskName); }
                        catch (COMException ex) when (ex.HResult == unchecked((int)0x80070002)) { continue; }

                        var xml = (string)((dynamic)taskObj).Xml;
                        if (!ShouldMigrateTaskXml(xml, targetExecutable, out var migratedXml)) continue;

                        object registered = folder.RegisterTask(taskName, migratedXml, 6, null, null, 3, null);
                        if (Marshal.IsComObject(registered)) Marshal.FinalReleaseComObject(registered);
                        log?.Invoke($"scheduled-task-migrated:{taskName}");
                    }
                    catch (Exception ex)
                    {
                        log?.Invoke($"scheduled-task-migration-failed:{taskName}:{ex.GetType().Name}");
                    }
                    finally
                    {
                        if (taskObj is not null && Marshal.IsComObject(taskObj))
                            Marshal.FinalReleaseComObject(taskObj);
                    }
                }
            }
            finally
            {
                if (folderObj is not null && Marshal.IsComObject(folderObj))
                    Marshal.FinalReleaseComObject(folderObj);
                if (Marshal.IsComObject(service))
                    Marshal.FinalReleaseComObject(service);
            }
        }
        catch (Exception ex)
        {
            log?.Invoke($"scheduled-task-migration-failed:{ex.GetType().Name}");
        }
    }

    private static List<string> CollectCandidateTaskNames()
    {
        var names = new List<string>();
        foreach (var job in DailyReportSettingsStore.LoadCatalog().Jobs)
            if (!string.IsNullOrWhiteSpace(job.Id))
                names.Add(DailyReportTaskScheduler.TaskName(job.Id));
        foreach (var job in NotionFillSettingsStore.LoadCatalog().Jobs)
            if (!string.IsNullOrWhiteSpace(job.Id))
                names.Add(NotionFillTaskScheduler.TaskName(job.Id));
        foreach (var node in TencentSheetTaskHandler.Load())
        {
            var id = (string?)node?["id"];
            if (!string.IsNullOrWhiteSpace(id) && Guid.TryParseExact(id, "N", out _))
                names.Add(TencentSheetTaskScheduler.TaskName(id));
        }
        return names;
    }
}
