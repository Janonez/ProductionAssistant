using System.Globalization;
using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public interface IProductionCuttingTeableGateway : IDisposable
{
    Task<JsonArray> ReadFieldsAsync(string tableId, CancellationToken cancellationToken = default);
    Task<JsonObject> ReadFilteredRecordsAsync(
        string tableId,
        IReadOnlyList<string> fieldIds,
        int take,
        int skip,
        CancellationToken cancellationToken = default);
    Task<JsonObject> CreateRecordAsync(string tableId, JsonObject fields, CancellationToken cancellationToken = default);
    Task<JsonObject> ReadRecordAsync(string tableId, string recordId, CancellationToken cancellationToken = default);
    Task<JsonObject> UpdateRecordAsync(string tableId, string recordId, JsonObject fields, CancellationToken cancellationToken = default);
}

internal sealed class TeableClientCuttingGateway(DataConnectionProfile profile) : IProductionCuttingTeableGateway
{
    private readonly TeableClient _client = new(profile.Endpoint, profile.Secret);

    public Task<JsonArray> ReadFieldsAsync(string tableId, CancellationToken cancellationToken = default) =>
        _client.ReadFieldsAsync(tableId, cancellationToken);

    public Task<JsonObject> ReadFilteredRecordsAsync(
        string tableId,
        IReadOnlyList<string> fieldIds,
        int take,
        int skip,
        CancellationToken cancellationToken = default) =>
        _client.ReadFilteredRecordsAsync(tableId, fieldIds, take, skip, cancellationToken: cancellationToken);

    public Task<JsonObject> CreateRecordAsync(string tableId, JsonObject fields, CancellationToken cancellationToken = default) =>
        _client.CreateRecordAsync(tableId, fields, cancellationToken);

    public Task<JsonObject> ReadRecordAsync(string tableId, string recordId, CancellationToken cancellationToken = default) =>
        _client.ReadRecordAsync(tableId, recordId, cancellationToken);

    public Task<JsonObject> UpdateRecordAsync(string tableId, string recordId, JsonObject fields, CancellationToken cancellationToken = default) =>
        _client.UpdateRecordAsync(tableId, recordId, fields, cancellationToken);

    public void Dispose() => _client.Dispose();
}

public sealed record ProductionCuttingWriteRowInput(
    string RowId,
    string Date,
    string Biz,
    string Shift,
    string ProjId,
    string Proj,
    int N,
    double W,
    string? RawMessage,
    bool Manual,
    IReadOnlyDictionary<string, string>? ConflictResolutions = null);

public sealed record ProductionCuttingWriteRequest(
    bool AutoSync,
    IReadOnlyList<ProductionCuttingWriteRowInput> Rows);

public sealed record ProductionCuttingFieldConflict(
    string Field,
    string Label,
    string ExistingValue,
    string ExistingDisplay,
    string IncomingValue,
    string IncomingDisplay);

public sealed record ProductionCuttingWriteRowResult(
    string RowId,
    bool Ok,
    string? RecordId,
    string Date,
    string? Error,
    string? Action = null,
    string? Status = null,
    string? ErrorCode = null,
    string? ExistingRecordId = null,
    IReadOnlyList<ProductionCuttingFieldConflict>? Conflicts = null,
    IReadOnlyList<string>? AutoFillFields = null,
    IReadOnlyList<string>? FilledFields = null,
    IReadOnlyList<string>? OverwrittenFields = null);

public sealed record ProductionCuttingWriteResult(
    string Mode,
    int SucceededCount,
    int FailedCount,
    int ConflictCount,
    IReadOnlyList<ProductionCuttingWriteRowResult> Items);

public sealed class ProductionCuttingWriteService
{
    private static readonly IReadOnlySet<string> AllowedShifts =
        new HashSet<string>(["双班", "单班", "无"], StringComparer.Ordinal);

    private readonly Func<DataConnectionProfile, IProductionCuttingTeableGateway> _gatewayFactory;

    public ProductionCuttingWriteService(
        Func<DataConnectionProfile, IProductionCuttingTeableGateway>? gatewayFactory = null)
    {
        _gatewayFactory = gatewayFactory ?? (profile => new TeableClientCuttingGateway(profile));
    }

    public async Task<ProductionCuttingWriteResult> WriteAsync(
        DataConnectionProfile profile,
        string cuttingTableId,
        ProductionCuttingWriteRequest request,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(cuttingTableId))
            throw new InvalidOperationException("尚未绑定下料目标数据表，请先在配置中完成设置。");
        if (request.Rows.Count == 0)
            throw new InvalidOperationException("没有可写入的下料记录。");

        // Same-batch duplicate date pre-check
        var seenBatchDates = new HashSet<DateOnly>();
        foreach (var row in request.Rows)
        {
            var dateText = (row.Date ?? string.Empty).Trim();
            if (DateOnly.TryParseExact(dateText, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) &&
                !seenBatchDates.Add(d))
            {
                throw new InvalidOperationException($"同批次包含重复日期 {d:yyyy-MM-dd}，请合并后再提交。");
            }
        }

        using var gateway = _gatewayFactory(profile);
        var fieldsMeta = await gateway.ReadFieldsAsync(cuttingTableId, cancellationToken);
        var byName = IndexFieldsByName(fieldsMeta);

        var bizField = RequireField(byName, "业务");
        var dateField = RequireField(byName, "日期");
        var countField = RequireField(byName, "数量（张）");
        var weightField = RequireField(byName, "下料（吨）");
        var projectField = RequireField(byName, "项目");
        var shiftField = RequireField(byName, "排班");
        var rawMsgField = RequireField(byName, "原始消息");
        var syncStatusField = RequireField(byName, "同步状态");
        var syncNoteField = RequireField(byName, "同步说明");
        byName.TryGetValue("所属月份", out var monthField);

        var shiftChoices = ReadSelectChoices(shiftField);
        var syncStatusChoices = ReadSelectChoices(syncStatusField);
        var initialStatus = request.AutoSync ? "状态未知" : "未同步";
        var initialNote = request.AutoSync
            ? "等待同步至内网日报"
            : "仅写入数据库（提交时未开启自动同步内网）";

        if (syncStatusChoices.Count > 0 && !syncStatusChoices.Contains(initialStatus))
            throw new InvalidOperationException($"下料表「同步状态」列缺少单选选项「{initialStatus}」，请先补齐表结构。");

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
            syncNoteField.FieldId,
            monthField?.FieldId
        }
        .Where(id => !string.IsNullOrWhiteSpace(id))
        .Select(id => id!)
        .Distinct(StringComparer.Ordinal)
        .ToArray();

        var existingByDate = await LoadExistingRecordsByDateAsync(
            gateway,
            cuttingTableId,
            dateField.FieldId,
            projection,
            cancellationToken);

        var monthLookup = await TryLoadMonthlyPlanLookupAsync(gateway, monthField, cancellationToken);

        var results = new List<ProductionCuttingWriteRowResult>(request.Rows.Count);
        var succeededCount = 0;
        var failedCount = 0;
        var conflictCount = 0;

        foreach (var row in request.Rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!TryValidateRow(row, shiftChoices, out var parsedDate, out var validationError))
            {
                failedCount++;
                results.Add(new ProductionCuttingWriteRowResult(
                    row.RowId,
                    false,
                    null,
                    row.Date,
                    validationError,
                    Status: "error"));
                continue;
            }

            var (bizLabel, canonicalPrimaryTitle) = BuildCanonicalPrimaryTitleParts(parsedDate, row.Biz);
            var roundedWeight = Math.Round(row.W, 3, MidpointRounding.AwayFromZero);
            var monthKey = $"{parsedDate.Year:D4}-{parsedDate.Month:D2}";
            monthLookup.TryGetValue(monthKey, out var monthRecordId);

            existingByDate.TryGetValue(parsedDate, out var existingList);
            var existingCount = existingList?.Count ?? 0;

            if (existingCount >= 2)
            {
                failedCount++;
                results.Add(new ProductionCuttingWriteRowResult(
                    row.RowId,
                    false,
                    null,
                    row.Date,
                    $"{row.Date.Trim()} 数据库中存在多条记录，请先在数据库处理",
                    Status: "error",
                    ErrorCode: "DuplicateDateRecords"));
                continue;
            }

            if (existingCount == 0)
            {
                var fieldsPayload = new JsonObject
                {
                    [bizField.FieldId] = canonicalPrimaryTitle,
                    [dateField.FieldId] = FormatTeableDate(parsedDate),
                    [countField.FieldId] = row.N,
                    [weightField.FieldId] = roundedWeight,
                    [projectField.FieldId] = BuildLinkPayload(row.ProjId.Trim(), projectField.Relationship, defaultManyOne: true),
                    [shiftField.FieldId] = row.Shift.Trim(),
                    [syncStatusField.FieldId] = initialStatus,
                    [syncNoteField.FieldId] = initialNote
                };

                if (!row.Manual && !string.IsNullOrWhiteSpace(row.RawMessage))
                    fieldsPayload[rawMsgField.FieldId] = row.RawMessage;

                if (monthField is not null && !string.IsNullOrWhiteSpace(monthRecordId))
                    fieldsPayload[monthField.FieldId] = BuildLinkPayload(monthRecordId, monthField.Relationship, defaultManyOne: false);

                try
                {
                    var created = await gateway.CreateRecordAsync(cuttingTableId, fieldsPayload, cancellationToken);
                    var createdId = ExtractCreatedRecordId(created);
                    if (string.IsNullOrWhiteSpace(createdId))
                    {
                        failedCount++;
                        results.Add(new ProductionCuttingWriteRowResult(
                            row.RowId,
                            false,
                            null,
                            row.Date,
                            "写入数据库后未返回记录编号，请到记录页核对。",
                            Status: "error"));
                        continue;
                    }

                    succeededCount++;
                    results.Add(new ProductionCuttingWriteRowResult(
                        row.RowId,
                        true,
                        createdId,
                        row.Date,
                        null,
                        Action: "created",
                        Status: "ok"));
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    failedCount++;
                    results.Add(new ProductionCuttingWriteRowResult(
                        row.RowId,
                        false,
                        null,
                        row.Date,
                        TeableDataProvider.SanitizeError(ex.Message, profile.Secret),
                        Status: "error"));
                }
                continue;
            }

            // Exactly 1 existing record: Upsert (fill blanks + resolve conflicts before PATCH)
            var existingRec = existingList![0];
            var existingRecordId = existingRec["id"]?.GetValue<string>()?.Trim() ?? string.Empty;
            var existingFields = existingRec["fields"] as JsonObject ?? new JsonObject();

            var existingProjId = ExtractLinkedRecordId(existingFields[projectField.FieldId]);
            var existingProjTitle = ExtractLinkedRecordTitle(existingFields[projectField.FieldId]);
            var existingShift = ExtractScalarText(existingFields[shiftField.FieldId]);
            var existingN = TryReadNumericValue(existingFields[countField.FieldId]);
            var existingW = TryReadNumericValue(existingFields[weightField.FieldId]);
            var existingBiz = ExtractScalarText(existingFields[bizField.FieldId]);
            var existingRaw = ExtractScalarText(existingFields[rawMsgField.FieldId]);
            var existingSyncStatus = ExtractScalarText(existingFields[syncStatusField.FieldId]);
            var existingMonthId = monthField is not null ? ExtractLinkedRecordId(existingFields[monthField.FieldId]) : null;

            var incomingProjId = row.ProjId.Trim();
            var incomingProjDisplay = string.IsNullOrWhiteSpace(row.Proj) ? incomingProjId : row.Proj.Trim();
            var incomingShift = row.Shift.Trim();

            var conflicts = new List<ProductionCuttingFieldConflict>();
            var autoFillFields = new List<string>();

            // 1. Project
            if (string.IsNullOrWhiteSpace(existingProjId))
            {
                autoFillFields.Add("项目");
            }
            else if (!string.Equals(existingProjId, incomingProjId, StringComparison.Ordinal))
            {
                conflicts.Add(new ProductionCuttingFieldConflict(
                    "proj",
                    "项目",
                    existingProjId,
                    string.IsNullOrWhiteSpace(existingProjTitle) ? existingProjId : existingProjTitle,
                    incomingProjId,
                    incomingProjDisplay));
            }

            // 2. Shift
            if (string.IsNullOrWhiteSpace(existingShift))
            {
                autoFillFields.Add("排班");
            }
            else if (!string.Equals(existingShift, incomingShift, StringComparison.Ordinal))
            {
                conflicts.Add(new ProductionCuttingFieldConflict(
                    "shift",
                    "排班",
                    existingShift,
                    existingShift,
                    incomingShift,
                    incomingShift));
            }

            // 3. Piece Count (n)
            if (!existingN.HasValue)
            {
                autoFillFields.Add("张数");
            }
            else if (Math.Abs(existingN.Value - row.N) >= 0.0001)
            {
                var existNStr = Math.Round(existingN.Value, 0, MidpointRounding.AwayFromZero).ToString("0", CultureInfo.InvariantCulture);
                var incNStr = row.N.ToString(CultureInfo.InvariantCulture);
                conflicts.Add(new ProductionCuttingFieldConflict(
                    "n",
                    "张数",
                    existNStr,
                    $"{existNStr} 张",
                    incNStr,
                    $"{incNStr} 张"));
            }

            // 4. Weight (w)
            if (!existingW.HasValue)
            {
                autoFillFields.Add("重量");
            }
            else if (Math.Abs(existingW.Value - roundedWeight) >= 0.0005)
            {
                var existWStr = existingW.Value.ToString("0.###", CultureInfo.InvariantCulture);
                var incWStr = roundedWeight.ToString("0.###", CultureInfo.InvariantCulture);
                conflicts.Add(new ProductionCuttingFieldConflict(
                    "w",
                    "重量",
                    existWStr,
                    $"{existWStr} 吨",
                    incWStr,
                    $"{incWStr} 吨"));
            }

            // Non-core blank / degraded primary title auto-fill preview
            if (IsIncompletePrimaryTitle(existingBiz, parsedDate, bizLabel)) autoFillFields.Add("业务");
            if (string.IsNullOrWhiteSpace(existingRaw) && !row.Manual && !string.IsNullOrWhiteSpace(row.RawMessage))
                autoFillFields.Add("原始消息");
            if (monthField is not null && string.IsNullOrWhiteSpace(existingMonthId) && !string.IsNullOrWhiteSpace(monthRecordId))
                autoFillFields.Add("所属月份");
            if (string.IsNullOrWhiteSpace(existingSyncStatus))
                autoFillFields.Add("同步状态");

            var resolutions = row.ConflictResolutions;
            var hasUnresolvedConflict = conflicts.Any(c =>
                resolutions is null ||
                !resolutions.TryGetValue(c.Field, out var choice) ||
                choice is not ("keep_existing" or "use_incoming"));

            if (hasUnresolvedConflict)
            {
                conflictCount++;
                results.Add(new ProductionCuttingWriteRowResult(
                    row.RowId,
                    false,
                    null,
                    row.Date,
                    "数据库已有同日记录，存在字段差异需要确认。",
                    Status: "conflict",
                    ExistingRecordId: existingRecordId,
                    Conflicts: conflicts,
                    AutoFillFields: autoFillFields));
                continue;
            }

            // Build PATCH payload
            var patchFields = new JsonObject();
            var filledFields = new List<string>();
            var overwrittenFields = new List<string>();
            var businessFieldsChanged = false;

            // Core 4 fields
            if (string.IsNullOrWhiteSpace(existingProjId))
            {
                patchFields[projectField.FieldId] = BuildLinkPayload(incomingProjId, projectField.Relationship, defaultManyOne: true);
                filledFields.Add("项目");
                businessFieldsChanged = true;
            }
            else if (conflicts.Any(c => c.Field == "proj") &&
                     resolutions!["proj"] == "use_incoming")
            {
                patchFields[projectField.FieldId] = BuildLinkPayload(incomingProjId, projectField.Relationship, defaultManyOne: true);
                overwrittenFields.Add("项目");
                businessFieldsChanged = true;
            }

            if (string.IsNullOrWhiteSpace(existingShift))
            {
                patchFields[shiftField.FieldId] = incomingShift;
                filledFields.Add("排班");
                businessFieldsChanged = true;
            }
            else if (conflicts.Any(c => c.Field == "shift") &&
                     resolutions!["shift"] == "use_incoming")
            {
                patchFields[shiftField.FieldId] = incomingShift;
                overwrittenFields.Add("排班");
                businessFieldsChanged = true;
            }

            if (!existingN.HasValue)
            {
                patchFields[countField.FieldId] = row.N;
                filledFields.Add("张数");
                businessFieldsChanged = true;
            }
            else if (conflicts.Any(c => c.Field == "n") &&
                     resolutions!["n"] == "use_incoming")
            {
                patchFields[countField.FieldId] = row.N;
                overwrittenFields.Add("张数");
                businessFieldsChanged = true;
            }

            if (!existingW.HasValue)
            {
                patchFields[weightField.FieldId] = roundedWeight;
                filledFields.Add("重量");
                businessFieldsChanged = true;
            }
            else if (conflicts.Any(c => c.Field == "w") &&
                     resolutions!["w"] == "use_incoming")
            {
                patchFields[weightField.FieldId] = roundedWeight;
                overwrittenFields.Add("重量");
                businessFieldsChanged = true;
            }

            // Non-core blank / degraded primary title columns
            if (IsIncompletePrimaryTitle(existingBiz, parsedDate, bizLabel))
            {
                patchFields[bizField.FieldId] = canonicalPrimaryTitle;
                filledFields.Add("业务");
            }

            if (string.IsNullOrWhiteSpace(existingRaw) && !row.Manual && !string.IsNullOrWhiteSpace(row.RawMessage))
            {
                patchFields[rawMsgField.FieldId] = row.RawMessage;
                filledFields.Add("原始消息");
            }

            if (monthField is not null &&
                string.IsNullOrWhiteSpace(existingMonthId) &&
                !string.IsNullOrWhiteSpace(monthRecordId))
            {
                patchFields[monthField.FieldId] = BuildLinkPayload(monthRecordId, monthField.Relationship, defaultManyOne: false);
                filledFields.Add("所属月份");
            }

            // Sync status & note handling
            if (businessFieldsChanged)
            {
                patchFields[syncStatusField.FieldId] = initialStatus;
                patchFields[syncNoteField.FieldId] = initialNote;
                if (string.IsNullOrWhiteSpace(existingSyncStatus))
                    filledFields.Add("同步状态");
            }
            else if (!string.Equals(existingSyncStatus, "已同步", StringComparison.Ordinal))
            {
                if (string.IsNullOrWhiteSpace(existingSyncStatus))
                {
                    patchFields[syncStatusField.FieldId] = initialStatus;
                    patchFields[syncNoteField.FieldId] = initialNote;
                    filledFields.Add("同步状态");
                }
            }

            try
            {
                if (patchFields.Count > 0)
                {
                    await gateway.UpdateRecordAsync(cuttingTableId, existingRecordId, patchFields, cancellationToken);
                }

                succeededCount++;
                results.Add(new ProductionCuttingWriteRowResult(
                    row.RowId,
                    true,
                    existingRecordId,
                    row.Date,
                    null,
                    Action: "updated",
                    Status: "ok",
                    ExistingRecordId: existingRecordId,
                    FilledFields: filledFields,
                    OverwrittenFields: overwrittenFields));
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                failedCount++;
                results.Add(new ProductionCuttingWriteRowResult(
                    row.RowId,
                    false,
                    null,
                    row.Date,
                    TeableDataProvider.SanitizeError(ex.Message, profile.Secret),
                    Status: "error",
                    ExistingRecordId: existingRecordId));
            }
        }

        return new ProductionCuttingWriteResult("cutting_v2", succeededCount, failedCount, conflictCount, results);
    }

    private static async Task<Dictionary<DateOnly, List<JsonObject>>> LoadExistingRecordsByDateAsync(
        IProductionCuttingTeableGateway gateway,
        string tableId,
        string dateFieldId,
        IReadOnlyList<string> projection,
        CancellationToken cancellationToken)
    {
        const int pageSize = 1000;
        const int maxRecords = 50000;
        var map = new Dictionary<DateOnly, List<JsonObject>>();
        var skip = 0;

        while (skip < maxRecords)
        {
            var page = await gateway.ReadFilteredRecordsAsync(
                tableId,
                projection,
                pageSize,
                skip,
                cancellationToken);
            if (page["records"] is not JsonArray records || records.Count == 0)
                break;

            foreach (var node in records)
            {
                if (node is not JsonObject rec) continue;
                var fieldsObj = rec["fields"] as JsonObject;
                if (fieldsObj is null) continue;

                var rawDate = ExtractScalarText(fieldsObj[dateFieldId]);
                if (!TryNormalizeTeableDateToBeijing(rawDate, out var normalizedDate))
                    continue;

                if (!map.TryGetValue(normalizedDate, out var list))
                {
                    list = [];
                    map[normalizedDate] = list;
                }
                list.Add(rec);
            }

            if (records.Count < pageSize)
                break;
            skip += records.Count;
        }

        return map;
    }

    internal static bool TryNormalizeTeableDateToBeijing(string? raw, out DateOnly date)
    {
        date = default;
        var trimmed = (raw ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(trimmed)) return false;

        if (DateOnly.TryParseExact(trimmed, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date))
            return true;

        if (DateTimeOffset.TryParse(
                trimmed,
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                out var dto))
        {
            date = DateOnly.FromDateTime(dto.ToOffset(TimeSpan.FromHours(8)).Date);
            return true;
        }

        return false;
    }

    private static string? ExtractLinkedRecordId(JsonNode? node)
    {
        if (node is JsonObject obj)
        {
            var id = obj["id"]?.GetValue<string>()?.Trim();
            return !string.IsNullOrWhiteSpace(id) && id.StartsWith("rec", StringComparison.Ordinal) ? id : null;
        }
        if (node is JsonArray arr)
        {
            foreach (var item in arr)
            {
                var id = ExtractLinkedRecordId(item);
                if (!string.IsNullOrWhiteSpace(id)) return id;
            }
        }
        return null;
    }

    private static string ExtractLinkedRecordTitle(JsonNode? node)
    {
        if (node is JsonObject obj)
        {
            return obj["title"]?.GetValue<string>()?.Trim()
                ?? obj["name"]?.GetValue<string>()?.Trim()
                ?? string.Empty;
        }
        if (node is JsonArray arr)
        {
            foreach (var item in arr)
            {
                var t = ExtractLinkedRecordTitle(item);
                if (!string.IsNullOrWhiteSpace(t)) return t;
            }
        }
        return string.Empty;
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

    internal static JsonNode BuildLinkPayload(string recordId, string? relationship, bool defaultManyOne)
    {
        var isManyOne = relationship switch
        {
            "manyOne" or "oneOne" => true,
            "manyMany" or "oneMany" => false,
            _ => defaultManyOne
        };
        var item = new JsonObject { ["id"] = recordId };
        return isManyOne ? item : new JsonArray(item);
    }

    internal static string FormatTeableDate(DateOnly date) =>
        new DateTimeOffset(date.ToDateTime(TimeOnly.MinValue), TimeSpan.FromHours(8)).ToString("o");

    private static bool TryValidateRow(
        ProductionCuttingWriteRowInput row,
        HashSet<string> shiftChoices,
        out DateOnly parsedDate,
        out string error)
    {
        parsedDate = default;
        var dateText = (row.Date ?? string.Empty).Trim();
        if (!DateOnly.TryParseExact(dateText, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out parsedDate))
        {
            error = $"日期「{row.Date}」格式无效，应为 YYYY-MM-DD。";
            return false;
        }

        var shift = (row.Shift ?? string.Empty).Trim();
        if (!AllowedShifts.Contains(shift))
        {
            error = $"排班「{row.Shift}」无效，仅支持双班、单班或无。";
            return false;
        }

        if (shiftChoices.Count > 0 && !shiftChoices.Contains(shift))
        {
            error = $"下料表「排班」列缺少单选选项「{shift}」。";
            return false;
        }

        if (row.N <= 0)
        {
            error = "张数必须为大于 0 的整数。";
            return false;
        }

        if (double.IsNaN(row.W) || double.IsInfinity(row.W) || row.W <= 0)
        {
            error = "重量必须为大于 0 的数值。";
            return false;
        }

        var projId = (row.ProjId ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(projId) ||
            !projId.StartsWith("rec", StringComparison.Ordinal) ||
            !projId.All(char.IsAsciiLetterOrDigit))
        {
            error = "未匹配到有效的项目记录，请先在项目列选择具体项目。";
            return false;
        }

        error = string.Empty;
        return true;
    }

    private static async Task<Dictionary<string, string>> TryLoadMonthlyPlanLookupAsync(
        IProductionCuttingTeableGateway gateway,
        FieldMeta? monthField,
        CancellationToken cancellationToken)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        if (monthField is null || string.IsNullOrWhiteSpace(monthField.ForeignTableId))
            return map;

        try
        {
            var monthFields = await gateway.ReadFieldsAsync(monthField.ForeignTableId, cancellationToken);
            string? dateFieldId = null;
            string? primaryFieldId = null;
            foreach (var node in monthFields)
            {
                if (node is not JsonObject obj) continue;
                var id = obj["id"]?.GetValue<string>();
                var name = obj["name"]?.GetValue<string>() ?? string.Empty;
                var type = obj["type"]?.GetValue<string>() ?? string.Empty;
                var isPrimary = obj["isPrimary"]?.GetValue<bool>() ?? false;
                if (string.IsNullOrWhiteSpace(id)) continue;

                if (isPrimary) primaryFieldId = id;
                if (type == "date" && (dateFieldId is null || name.Contains("日期", StringComparison.Ordinal) || name.Contains("月", StringComparison.Ordinal)))
                    dateFieldId = id;
            }

            var projection = new[] { dateFieldId, primaryFieldId }
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => id!)
                .Distinct(StringComparer.Ordinal)
                .ToArray();
            if (projection.Length == 0) return map;

            var page = await gateway.ReadFilteredRecordsAsync(monthField.ForeignTableId, projection, 1000, 0, cancellationToken);
            if (page["records"] is not JsonArray records) return map;

            var ambiguousMonths = new HashSet<string>(StringComparer.Ordinal);
            foreach (var node in records)
            {
                if (node is not JsonObject record) continue;
                var recordId = record["id"]?.GetValue<string>()?.Trim();
                if (string.IsNullOrWhiteSpace(recordId) || !recordId.StartsWith("rec", StringComparison.Ordinal))
                    continue;
                if (record["fields"] is not JsonObject fieldsObj) continue;

                var monthKey = TryExtractMonthKey(
                    dateFieldId is not null ? fieldsObj[dateFieldId] : null,
                    primaryFieldId is not null ? fieldsObj[primaryFieldId] : null);
                if (string.IsNullOrWhiteSpace(monthKey) || ambiguousMonths.Contains(monthKey))
                    continue;

                if (map.ContainsKey(monthKey))
                {
                    map.Remove(monthKey);
                    ambiguousMonths.Add(monthKey);
                }
                else
                {
                    map[monthKey] = recordId;
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            // Best-effort silent association: never block cutting write if monthly plan lookup fails.
        }

        return map;
    }

    private static string? TryExtractMonthKey(JsonNode? dateNode, JsonNode? titleNode)
    {
        var dateRaw = ExtractScalarText(dateNode);
        if (!string.IsNullOrWhiteSpace(dateRaw))
        {
            if (DateTimeOffset.TryParse(dateRaw, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var dto))
                return dto.ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM", CultureInfo.InvariantCulture);
            if (dateRaw.Length >= 7 &&
                int.TryParse(dateRaw[..4], out var y) &&
                dateRaw[4] == '-' &&
                int.TryParse(dateRaw.Substring(5, 2), out var m) &&
                m is >= 1 and <= 12)
            {
                return $"{y:D4}-{m:D2}";
            }
        }

        var titleRaw = ExtractScalarText(titleNode);
        if (string.IsNullOrWhiteSpace(titleRaw)) return null;

        if (titleRaw.Length >= 7 &&
            int.TryParse(titleRaw[..4], out var ty) &&
            (titleRaw[4] == '-' || titleRaw[4] == '/') &&
            int.TryParse(titleRaw.Substring(5, 2), out var tm) &&
            tm is >= 1 and <= 12)
        {
            return $"{ty:D4}-{tm:D2}";
        }

        var yearIdx = titleRaw.IndexOf('年');
        var monthIdx = titleRaw.IndexOf('月');
        if (yearIdx == 4 && monthIdx > yearIdx &&
            int.TryParse(titleRaw[..4], out var cy) &&
            int.TryParse(titleRaw[(yearIdx + 1)..monthIdx], out var cm) &&
            cm is >= 1 and <= 12)
        {
            return $"{cy:D4}-{cm:D2}";
        }

        return null;
    }

    private static string? ExtractCreatedRecordId(JsonObject response)
    {
        if (response["records"] is JsonArray records &&
            records.Count > 0 &&
            records[0] is JsonObject first)
        {
            var id = first["id"]?.GetValue<string>()?.Trim();
            if (!string.IsNullOrWhiteSpace(id)) return id;
        }
        return response["id"]?.GetValue<string>()?.Trim();
    }

    internal static string ExtractScalarText(JsonNode? node)
    {
        if (node is null) return string.Empty;
        if (node is JsonValue val)
        {
            if (val.TryGetValue<string>(out var s)) return s.Trim();
            if (val.TryGetValue<double>(out var d)) return d.ToString(CultureInfo.InvariantCulture);
            if (val.TryGetValue<bool>(out var b)) return b ? "true" : "false";
            return val.ToString().Trim();
        }
        if (node is JsonArray arr)
        {
            foreach (var item in arr)
            {
                var text = ExtractScalarText(item);
                if (!string.IsNullOrWhiteSpace(text)) return text;
            }
            return string.Empty;
        }
        if (node is JsonObject obj)
        {
            foreach (var key in new[] { "title", "name", "label", "value" })
            {
                if (obj.TryGetPropertyValue(key, out var prop))
                {
                    var text = ExtractScalarText(prop);
                    if (!string.IsNullOrWhiteSpace(text)) return text;
                }
            }
        }
        return string.Empty;
    }

    internal sealed record FieldMeta(
        string FieldId,
        string Name,
        string Type,
        string? Relationship,
        string? ForeignTableId,
        JsonObject Raw);

    internal static Dictionary<string, FieldMeta> IndexFieldsByName(JsonArray fieldsMeta)
    {
        var map = new Dictionary<string, FieldMeta>(StringComparer.Ordinal);
        foreach (var node in fieldsMeta)
        {
            if (node is not JsonObject obj) continue;
            var id = obj["id"]?.GetValue<string>()?.Trim();
            var name = obj["name"]?.GetValue<string>()?.Trim();
            var type = obj["type"]?.GetValue<string>()?.Trim() ?? string.Empty;
            if (string.IsNullOrWhiteSpace(id) || string.IsNullOrWhiteSpace(name) || map.ContainsKey(name))
                continue;
            var relationship = obj["options"]?["relationship"]?.GetValue<string>()?.Trim();
            var foreignTableId = obj["options"]?["foreignTableId"]?.GetValue<string>()?.Trim();
            map[name] = new FieldMeta(id, name, type, relationship, foreignTableId, obj);
        }
        return map;
    }

    internal static FieldMeta RequireField(IReadOnlyDictionary<string, FieldMeta> byName, string name)
    {
        if (!byName.TryGetValue(name, out var field))
            throw new InvalidOperationException($"下料表缺少必需列「{name}」，请先在配置中核对列结构。");
        return field;
    }

    internal static string BuildCanonicalPrimaryTitle(DateOnly parsedDate, string? rawBiz) =>
        BuildCanonicalPrimaryTitleParts(parsedDate, rawBiz).PrimaryTitle;

    private static (string BizLabel, string PrimaryTitle) BuildCanonicalPrimaryTitleParts(DateOnly parsedDate, string? rawBiz)
    {
        var dateText = parsedDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var trimmed = (rawBiz ?? string.Empty).Trim();
        if (trimmed.Length >= 10 &&
            DateOnly.TryParseExact(trimmed[..10], "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
        {
            trimmed = trimmed[10..].Trim();
        }
        var bizLabel = string.IsNullOrWhiteSpace(trimmed) ? "下料" : trimmed;
        return (bizLabel, $"{dateText} {bizLabel}");
    }

    internal static bool IsIncompletePrimaryTitle(string? existingBiz, DateOnly parsedDate, string bizLabel)
    {
        var trimmed = (existingBiz ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(trimmed)) return true;
        var dateText = parsedDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        return string.Equals(trimmed, dateText, StringComparison.Ordinal) ||
            string.Equals(trimmed, bizLabel, StringComparison.Ordinal);
    }

    private static HashSet<string> ReadSelectChoices(FieldMeta field)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        if (field.Raw["options"]?["choices"] is JsonArray choices)
        {
            foreach (var item in choices)
            {
                var name = item?["name"]?.GetValue<string>()?.Trim();
                if (!string.IsNullOrWhiteSpace(name))
                    set.Add(name);
            }
        }
        return set;
    }
}
