using ProductionAssistant.Data;
using ProductionAssistant.Services;

namespace ProductionAssistant;

internal static class AppServices
{
    internal const string DefaultDataProviderType = "teable";

    internal static DataProviderRegistry DataProviders { get; } = new([new TeableDataProvider()]);

    internal static DataConnectionStore CreateDataConnectionStore() => new();

    internal static DataTableVisibilityStore CreateDataTableVisibilityStore() => new();

    internal static BusinessDataDefinitionStore CreateBusinessDataDefinitionStore() => new();

    internal static BusinessDataDefinitionService CreateBusinessDataDefinitionService(
        DataProviderRegistry? providers = null,
        DataConnectionStore? connections = null,
        BusinessDataDefinitionStore? store = null) =>
        new(
            store ?? CreateBusinessDataDefinitionStore(),
            providers ?? DataProviders,
            connections ?? CreateDataConnectionStore());

    internal static DataQueryService CreateDataQueryService(
        DataProviderRegistry? providers = null,
        DataConnectionStore? connections = null,
        BusinessDataDefinitionStore? store = null,
        BusinessDataDefinitionService? definitionService = null)
    {
        var resolvedProviders = providers ?? DataProviders;
        var resolvedConnections = connections ?? CreateDataConnectionStore();
        var resolvedStore = store ?? CreateBusinessDataDefinitionStore();
        var resolvedDefinitionService = definitionService ?? CreateBusinessDataDefinitionService(resolvedProviders, resolvedConnections, resolvedStore);
        return new(resolvedStore, resolvedProviders, resolvedConnections, resolvedDefinitionService);
    }
    internal static IDatabaseImportService DatabaseImport { get; } = BusinessImportFactory.Create();
    internal static IDatabaseQueryProvider DatabaseProvider { get; } = DatabaseProviderFactory.Create();
    internal static TencentSheetDatabaseService TencentDatabase { get; } = new(DatabaseProvider);
    internal static DatabaseQueryService DatabaseQueries { get; } = new(DatabaseProvider);
    internal static DailyReportService DailyReports { get; } = new(database: DatabaseProvider);
    internal static DailyReportTaskHandler DailyReportTasks { get; } = new();
    internal static DatabaseFillTaskHandler DatabaseFillTasks { get; } = new();
    internal static TencentSheetTaskHandler TencentSheetTasks { get; } = new(TencentDatabase);
    internal static GroupSubmissionPlanStore GroupSubmissionPlans { get; } = new();
    internal static GroupSubmissionPreflightService CreateGroupSubmissionPreflightService(
        DataProviderRegistry? providers = null,
        DataConnectionStore? connections = null,
        Func<string, DataConnectionProfile?>? profileResolver = null,
        Func<System.Text.Json.Nodes.JsonObject, CancellationToken, Task<System.Text.Json.JsonElement>>? workerCall = null,
        GroupSubmissionPlanStore? planStore = null,
        Func<DateTimeOffset>? nowProvider = null,
        Func<string?, string?>? sourceModuleKeyResolver = null)
    {
        var resolvedConnections = connections ?? CreateDataConnectionStore();
        return new GroupSubmissionPreflightService(
            providers ?? DataProviders,
            profileResolver ?? (id => resolvedConnections.TryGetRuntimeProfile(id, out var profile) ? profile : null),
            workerCall ?? ((req, ct) => TencentSheetTasks.Service.CallAsync(req, ct)),
            planStore ?? GroupSubmissionPlans,
            nowProvider,
            sourceModuleKeyResolver: sourceModuleKeyResolver ?? GroupSubmissionBusinessDataReferenceInspector.CreateDefault().ResolveSourceModuleKey);
    }
    internal static GroupSubmissionRunsStore CreateGroupSubmissionRunsStore(
        string? path = null,
        Action<string>? diagnostic = null) =>
        new(
            path ?? Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionRunsStore.FileName),
            diagnostic);
    internal static GroupSubmissionExecutionService CreateGroupSubmissionExecutionService(
        Func<System.Text.Json.Nodes.JsonObject, CancellationToken, Task<System.Text.Json.JsonElement>>? workerCall = null,
        GroupSubmissionPlanStore? planStore = null,
        GroupSubmissionRunsStore? runsStore = null,
        Func<long>? currentConfigRevisionResolver = null,
        Func<string, int?>? currentDocumentRevisionResolver = null,
        Func<DateTimeOffset>? utcNowProvider = null,
        Action<string>? diagnostic = null)
    {
        var resolvedRunsStore = runsStore ?? CreateGroupSubmissionRunsStore(diagnostic: diagnostic);
        var resolvedConfigResolver = currentConfigRevisionResolver ?? (() =>
        {
            var configStore = new GroupSubmissionConfigurationStore(
                Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName),
                diagnostic ?? (_ => { }));
            return configStore.Read(document: null, sources: []).Revision;
        });
        var resolvedDocResolver = currentDocumentRevisionResolver ?? (documentId =>
        {
            var job = TencentSheetTaskHandler.Load()
                .OfType<System.Text.Json.Nodes.JsonObject>()
                .FirstOrDefault(item => string.Equals((string?)item["id"], documentId, StringComparison.Ordinal));
            return job is null ? null : (int?)job["configRevision"] ?? 0;
        });

        return new GroupSubmissionExecutionService(
            workerCall ?? ((req, ct) => TencentSheetTasks.Service.CallAsync(req, ct)),
            planStore ?? GroupSubmissionPlans,
            resolvedRunsStore,
            resolvedConfigResolver,
            resolvedDocResolver,
            utcNowProvider);
    }
    internal static async Task<int> RunGroupSubmissionScheduledTaskAsync(
        string documentId,
        string? targetDate = null,
        CancellationToken cancellationToken = default)
    {
        var jobs = TencentSheetTaskHandler.Load().OfType<System.Text.Json.Nodes.JsonObject>().ToArray();
        var job = jobs.FirstOrDefault(item => string.Equals((string?)item["id"], documentId, StringComparison.Ordinal));
        if (job is null)
            return (int)Models.DailyReportExitCode.JobNotFound;

        var dispatcher = new OperationDispatcher(new HeadlessDiagnosticHost());
        var engine = dispatcher.CreateGroupSubmissionRetryEngine();
        try
        {
            var run = await engine.RunScheduledAttemptAsync(targetDate: targetDate, cancellationToken: cancellationToken);
            return run.Status is "completed" or "succeeded" or "partial" or "skipped" ? 0 : 1;
        }
        finally
        {
            await dispatcher.DrainPendingNotificationsAsync(TimeSpan.FromSeconds(10), CancellationToken.None);
        }
    }

    private sealed class HeadlessDiagnosticHost : IBridgeHost
    {
        public void Post(string json) { }
        public nint GetWindowHandle() => 0;
        public void Mark(string stage) => Console.Error.WriteLine($"[{DateTimeOffset.Now:O}] {stage}");
        public string? AppVersion => null;
    }

    internal static SettingsTencentSessionService SettingsTencentSessions { get; } = new(TencentSheetTasks.Service);
    internal static TencentDocumentAuthService TencentDocumentAuth { get; } = new(SettingsTencentSessions);
    internal static TencentSessionService TencentSessions { get; } = new(TencentSheetTasks.Service, SettingsTencentSessions);
    internal static AutomationTaskHandlerRegistry AutomationTaskHandlers { get; } = new([DailyReportTasks, DatabaseFillTasks, TencentSheetTasks]);
    internal static AutomationTaskRunner AutomationTasks { get; } = new(AutomationTaskHandlers);
    internal static PlanPdfService PlanPdf { get; } = new();
    internal static ProductionMeetingExportService ProductionMeeting { get; } = new();
    internal static ReportCenterService ReportCenter { get; } = new();
}
