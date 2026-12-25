using System.Globalization;
using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed record ProductionLogRecordDto(
    string RecordId,
    string PrimaryTitle,
    string CreatedTime,
    string Date,
    string Biz,
    string Shift,
    string Proj,
    int N,
    double W,
    string? RawMessage,
    string? SyncStatus,
    string? SyncNote);

public sealed record ProductionListRecordsResult(
    IReadOnlyList<ProductionLogRecordDto> Records,
    string FetchedAt);

public sealed class ProductionCuttingRecordsService
{
    private static readonly IReadOnlySet<string> AllowedSyncStatuses =
        new HashSet<string>(["已同步", "未同步", "同步失败", "状态未知"], StringComparer.Ordinal);

    private readonly Func<DataConnectionProfile, IProductionCuttingTeableGateway> _gatewayFactory;

    public ProductionCuttingRecordsService(
        Func<DataConnectionProfile, IProductionCuttingTeableGateway>? gatewayFactory = null)
    {
        _gatewayFactory = gatewayFactory ?? (profile => new TeableClientCuttingGateway(profile));
    }

    public async Task<ProductionListRecordsResult> ListAsync(
        DataConnectionProfile profile,
        string cuttingTableId,
        int? limit = null,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(cuttingTableId))
            throw new InvalidOperationException("尚未绑定下料目标数据表，请先在配置中完成设置。");

        var effectiveLimit = limit is > 0 ? Math.Min(limit.Value, 5000) : 500;

        try
        {
            using var gateway = _gatewayFactory(profile);
            var fieldsMeta = await gateway.ReadFieldsAsync(cuttingTableId, cancellationToken);
            var byName = ProductionCuttingWriteService.IndexFieldsByName(fieldsMeta);

            var bizField = ProductionCuttingWriteService.RequireField(byName, "业务");
            var dateField = ProductionCuttingWriteService.RequireField(byName, "日期");
            var countField = ProductionCuttingWriteService.RequireField(byName, "数量（张）");
            var weightField = ProductionCuttingWriteService.RequireField(byName, "下料（吨）");
            var projectField = ProductionCuttingWriteService.RequireField(byName, "项目");
            var shiftField = ProductionCuttingWriteService.RequireField(byName, "排班");
            var rawMsgField = ProductionCuttingWriteService.RequireField(byName, "原始消息");
            var syncStatusField = ProductionCuttingWriteService.RequireField(byName, "同步状态");
            var syncNoteField = ProductionCuttingWriteService.RequireField(byName, "同步说明");

            var projection = new[]
            {
                bizField.FieldId,
                dateField.FieldId,
                countField.FieldId,
                weightField.FieldId,
                projectField.FieldId,
                shiftField.FieldId,
                rawMsgField.FieldId,
                syncStatusField.FieldId,
                syncNoteField.FieldId
            }
            .Distinct(StringComparer.Ordinal)
            .ToArray();

            const int pageSize = 200;
            const int maxScanRecords = 5000;
            var rawRows = new List<JsonObject>();
            var seenIds = new HashSet<string>(StringComparer.Ordinal);

            var skip = 0;
            while (skip < maxScanRecords)
            {
                var page = await gateway.ReadFilteredRecordsAsync(
                    cuttingTableId,
                    projection,
                    take: pageSize,
                    skip: skip,
                    cancellationToken: cancellationToken);

                var records = page["records"] as JsonArray;
                if (records is null || records.Count == 0)
                    break;

                foreach (var node in records)
                {
                    if (node is not JsonObject rowObj) continue;
                    var recordId = rowObj["id"]?.GetValue<string>()?.Trim();
                    if (string.IsNullOrWhiteSpace(recordId) || !seenIds.Add(recordId))
                        continue;
                    rawRows.Add(rowObj);
                }

                if (records.Count < pageSize)
                    break;

                skip += records.Count;
            }

            var missingTitleProjIds = new HashSet<string>(StringComparer.Ordinal);
            foreach (var rowObj in rawRows)
            {
                if (rowObj["fields"] is not JsonObject fieldsObj) continue;
                var (projId, projTitle) = ExtractProjectRef(fieldsObj[projectField.FieldId]);
                if (string.IsNullOrWhiteSpace(projTitle) && !string.IsNullOrWhiteSpace(projId))
                    missingTitleProjIds.Add(projId);
            }

            var projectNameLookup = missingTitleProjIds.Count > 0 && !string.IsNullOrWhiteSpace(projectField.ForeignTableId)
                ? await TryLoadProjectNamesAsync(gateway, projectField.ForeignTableId!, missingTitleProjIds, cancellationToken)
                : new Dictionary<string, string>(StringComparer.Ordinal);

            var projected = new List<(ProductionLogRecordDto Dto, DateTimeOffset ActivityAt, DateTimeOffset CreatedAt)>(rawRows.Count);
            foreach (var rowObj in rawRows)
            {
                var recordId = rowObj["id"]?.GetValue<string>()?.Trim() ?? string.Empty;
                var createdTime = rowObj["createdTime"]?.GetValue<string>()?.Trim() ?? string.Empty;
                var lastModifiedTime = rowObj["lastModifiedTime"]?.GetValue<string>()?.Trim() ?? string.Empty;
                var fieldsObj = rowObj["fields"] as JsonObject ?? new JsonObject();

                var rawDate = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[dateField.FieldId]);
                var date = ProductionCuttingWriteService.TryNormalizeTeableDateToBeijing(rawDate, out var parsedDate)
                    ? parsedDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
                    : string.Empty;

                var rawBiz = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[bizField.FieldId]);
                var primaryTitle = !string.IsNullOrWhiteSpace(rawBiz) ? rawBiz.Trim() : date;
                var biz = NormalizeBizLabel(rawBiz);
                var shift = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[shiftField.FieldId]);

                var (projId, projTitle) = ExtractProjectRef(fieldsObj[projectField.FieldId]);
                var proj = !string.IsNullOrWhiteSpace(projTitle)
                    ? projTitle
                    : (!string.IsNullOrWhiteSpace(projId) && projectNameLookup.TryGetValue(projId, out var lookedUpName)
                        ? lookedUpName
                        : projId);

                var nVal = TryReadNumericValue(fieldsObj[countField.FieldId]);
                var wVal = TryReadNumericValue(fieldsObj[weightField.FieldId]);
                var n = nVal.HasValue ? (int)Math.Round(nVal.Value, MidpointRounding.AwayFromZero) : 0;
                var w = wVal.HasValue ? Math.Round(wVal.Value, 3, MidpointRounding.AwayFromZero) : 0d;

                var rawMessage = ExtractOptionalLongText(fieldsObj[rawMsgField.FieldId]);
                var rawSyncStatus = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[syncStatusField.FieldId]);
                var syncStatus = AllowedSyncStatuses.Contains(rawSyncStatus) ? rawSyncStatus : null;
                var syncNote = ExtractOptionalLongText(fieldsObj[syncNoteField.FieldId]);

                if (IsBlankPlaceholderRow(n, w, proj, shift, rawMessage, syncStatus, syncNote))
                    continue;

                var createdAt = DateTimeOffset.TryParse(
                    createdTime,
                    CultureInfo.InvariantCulture,
                    DateTimeStyles.RoundtripKind,
                    out var parsedCreated)
                    ? parsedCreated
                    : DateTimeOffset.MinValue;

                var activityAt = DateTimeOffset.TryParse(
                    lastModifiedTime,
                    CultureInfo.InvariantCulture,
                    DateTimeStyles.RoundtripKind,
                    out var parsedModified)
                    ? parsedModified
                    : createdAt;

                projected.Add((
                    new ProductionLogRecordDto(
                        recordId,
                        primaryTitle,
                        createdTime,
                        date,
                        biz,
                        shift,
                        proj,
                        n,
                        w,
                        rawMessage,
                        syncStatus,
                        syncNote),
                    activityAt,
                    createdAt));
            }

            var ordered = projected
                .OrderByDescending(item => item.ActivityAt)
                .ThenByDescending(item => item.CreatedAt)
                .ThenByDescending(item => item.Dto.Date, StringComparer.Ordinal)
                .ThenByDescending(item => item.Dto.RecordId, StringComparer.Ordinal)
                .Take(effectiveLimit)
                .Select(item => item.Dto)
                .ToArray();

            return new ProductionListRecordsResult(ordered, DateTime.UtcNow.ToString("O"));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (InvalidOperationException)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException(
                $"读取下料记录失败：{TeableDataProvider.SanitizeError(ex.Message, profile.Secret)}");
        }
    }

    private static bool IsBlankPlaceholderRow(
        int n,
        double w,
        string proj,
        string shift,
        string? rawMessage,
        string? syncStatus,
        string? syncNote) =>
        n == 0 &&
        Math.Abs(w) < 0.0005 &&
        string.IsNullOrWhiteSpace(proj) &&
        string.IsNullOrWhiteSpace(shift) &&
        string.IsNullOrWhiteSpace(rawMessage) &&
        string.IsNullOrWhiteSpace(syncStatus) &&
        string.IsNullOrWhiteSpace(syncNote);

    private static string NormalizeBizLabel(string rawBiz)
    {
        var trimmed = rawBiz.Trim();
        if (string.IsNullOrWhiteSpace(trimmed)) return "下料";

        if (trimmed.Length >= 10 &&
            DateOnly.TryParseExact(trimmed[..10], "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
        {
            var rest = trimmed[10..].Trim();
            return string.IsNullOrWhiteSpace(rest) ? "下料" : rest;
        }

        return trimmed;
    }

    private static (string ProjId, string ProjTitle) ExtractProjectRef(JsonNode? node)
    {
        if (node is null) return (string.Empty, string.Empty);

        if (node is JsonValue val && val.TryGetValue<string>(out var str))
        {
            var trimmed = str.Trim();
            return trimmed.StartsWith("rec", StringComparison.Ordinal)
                ? (trimmed, string.Empty)
                : (string.Empty, trimmed);
        }

        if (node is JsonObject obj)
        {
            var id = obj["id"]?.GetValue<string>()?.Trim() ?? string.Empty;
            var title = obj["title"]?.GetValue<string>()?.Trim()
                ?? obj["name"]?.GetValue<string>()?.Trim()
                ?? string.Empty;
            return (id, title);
        }

        if (node is JsonArray arr)
        {
            foreach (var item in arr)
            {
                var (id, title) = ExtractProjectRef(item);
                if (!string.IsNullOrWhiteSpace(title) || !string.IsNullOrWhiteSpace(id))
                    return (id, title);
            }
        }

        return (string.Empty, string.Empty);
    }

    private static async Task<Dictionary<string, string>> TryLoadProjectNamesAsync(
        IProductionCuttingTeableGateway gateway,
        string projectTableId,
        HashSet<string> targetIds,
        CancellationToken cancellationToken)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        try
        {
            var fields = await gateway.ReadFieldsAsync(projectTableId, cancellationToken);
            string? primaryFieldId = null;
            foreach (var node in fields)
            {
                if (node is not JsonObject obj) continue;
                var id = obj["id"]?.GetValue<string>()?.Trim();
                var name = obj["name"]?.GetValue<string>()?.Trim();
                var isPrimary = obj["isPrimary"]?.GetValue<bool>() ?? false;
                if (string.IsNullOrWhiteSpace(id)) continue;
                if (isPrimary || string.Equals(name, "项目", StringComparison.Ordinal))
                {
                    primaryFieldId = id;
                    if (isPrimary) break;
                }
            }

            if (string.IsNullOrWhiteSpace(primaryFieldId))
                return map;

            const int pageSize = 200;
            const int maxRecords = 50000;
            var skip = 0;
            while (skip < maxScanLimit(maxRecords) && map.Count < targetIds.Count)
            {
                var page = await gateway.ReadFilteredRecordsAsync(
                    projectTableId,
                    [primaryFieldId],
                    take: pageSize,
                    skip: skip,
                    cancellationToken: cancellationToken);
                var records = page["records"] as JsonArray;
                if (records is null || records.Count == 0)
                    break;

                foreach (var node in records)
                {
                    if (node is not JsonObject rowObj) continue;
                    var id = rowObj["id"]?.GetValue<string>()?.Trim();
                    if (string.IsNullOrWhiteSpace(id) || !targetIds.Contains(id)) continue;
                    if (rowObj["fields"] is not JsonObject fieldsObj) continue;
                    var title = ProductionCuttingWriteService.ExtractScalarText(fieldsObj[primaryFieldId]);
                    if (!string.IsNullOrWhiteSpace(title))
                        map[id] = title;
                }

                if (records.Count < pageSize)
                    break;
                skip += records.Count;
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            // Best-effort project title enrichment; fall back to recordId if lookup fails.
        }

        return map;

        static int maxScanLimit(int v) => v;
    }

    private static string? ExtractOptionalLongText(JsonNode? node)
    {
        if (node is null) return null;
        if (node is JsonValue val && val.TryGetValue<string>(out var s))
            return string.IsNullOrWhiteSpace(s) ? null : s.TrimEnd();
        var text = ProductionCuttingWriteService.ExtractScalarText(node);
        return string.IsNullOrWhiteSpace(text) ? null : text;
    }

    private static double? TryReadNumericValue(JsonNode? node)
    {
        if (node is null) return null;
        if (node is JsonValue val)
        {
            if (val.TryGetValue<double>(out var d))
                return double.IsFinite(d) ? d : null;
            if (val.TryGetValue<int>(out var i))
                return i;
            if (val.TryGetValue<long>(out var l))
                return l;
            if (val.TryGetValue<decimal>(out var dec))
                return (double)dec;
            if (val.TryGetValue<System.Text.Json.JsonElement>(out var el) &&
                el.ValueKind == System.Text.Json.JsonValueKind.Number &&
                el.TryGetDouble(out var ed))
                return double.IsFinite(ed) ? ed : null;
            if (val.TryGetValue<string>(out var s) &&
                double.TryParse(s.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) &&
                double.IsFinite(parsed))
                return parsed;
        }
        return null;
    }
}
