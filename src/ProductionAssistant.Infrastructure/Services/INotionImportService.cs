using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public interface IDatabaseImportService
{
    Task<DatabaseDiscoveryResult> DiscoverAsync(
        string token,
        string rootPageId,
        CancellationToken cancellationToken = default);

    Task<DatabaseImportSchemaResult> GetSchemaAsync(
        string token,
        string dataSourceId,
        CancellationToken cancellationToken = default);

    Task<DatabaseImportResult> TestConnectionAsync(
        DatabaseSettings settings,
        CancellationToken cancellationToken = default);

    Task<DatabaseImportResult> ImportAsync(
        DatabaseImportRequest request,
        CancellationToken cancellationToken = default);

    Task<DatabaseImportPlanResult> PrepareImportAsync(
        DatabaseImportRequest request,
        CancellationToken cancellationToken = default);

    Task<DatabaseExistingDataResult> HasExistingDataAsync(
        DatabaseImportRequest request,
        CancellationToken cancellationToken = default);

    Task<DatabaseImportResult> ExecuteImportAsync(
        DatabaseImportPlanResult plan,
        bool overwriteExisting,
        IProgress<DatabaseImportProgress>? progress = null,
        CancellationToken cancellationToken = default);

    Task<DatabaseImportResult> ImportWeldHierarchyAsync(
        DatabaseImportRequest request,
        IProgress<DatabaseImportProgress>? progress = null,
        CancellationToken cancellationToken = default);

    Task<ProductionMessageImportResult> ImportProductionMessagesAsync(
        ProductionMessageImportRequest request,
        CancellationToken cancellationToken = default);
}

public sealed record DatabaseDailyWeldValue(DateTime Date, int Quantity);

public sealed record DatabaseImportRequest(IReadOnlyList<DatabaseDailyWeldValue> Values);

public sealed record DatabaseImportResult(bool Succeeded, string Message)
{
    public static DatabaseImportResult Success(string message = "数据已自动导入数据库。") =>
        new(true, message);

    public static DatabaseImportResult Failure(string message) =>
        new(false, message);
}

public sealed record DatabaseDataSourceOption(
    string Id,
    string Name,
    string Path,
    string IconText = "",
    string IconUrl = "",
    string DatabaseId = "");
public sealed record DatabasePropertyOption(
    string Name,
    string Type,
    string RelationDataSourceId = "",
    string Id = "");
public sealed record DatabaseDiscoveryResult(
    bool Succeeded,
    string Message,
    IReadOnlyList<DatabaseDataSourceOption> DataSources);
public sealed record DatabaseImportSchemaResult(
    bool Succeeded,
    string Message,
    IReadOnlyList<DatabasePropertyOption> Properties);

public sealed record DatabaseImportPlanItem(
    DateTime Date,
    int NewQuantity,
    string? PageId,
    double? ExistingQuantity,
    string Status);

public sealed record DatabaseImportPlanResult(
    bool Succeeded,
    string Message,
    string QuantityProperty,
    IReadOnlyList<DatabaseImportPlanItem> Items);

public sealed record DatabaseImportProgress(
    int Current,
    int Total,
    DateTime Date,
    string Status);

public sealed record DatabaseExistingDataResult(
    bool Succeeded,
    bool HasExistingData,
    string Message);
