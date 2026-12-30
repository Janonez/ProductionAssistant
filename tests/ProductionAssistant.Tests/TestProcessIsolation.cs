using System.Runtime.CompilerServices;

namespace ProductionAssistant.Tests;

internal static class TestProcessIsolation
{
    [ModuleInitializer]
    internal static void Initialize()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR")))
        {
            var root = Path.Combine(Path.GetTempPath(), $"production-assistant-test-root-{Environment.ProcessId}");
            Directory.CreateDirectory(root);
            Environment.SetEnvironmentVariable("PRODUCTIONASSISTANT_DATA_DIR", root);
        }
    }
}
