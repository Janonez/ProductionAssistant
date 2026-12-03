using System.Text.Json;
using System.Text.Json.Nodes;
using ProductionAssistant.Automation;
using ProductionAssistant.Services;

namespace ProductionAssistant;

public sealed partial class OperationDispatcher
{
    private static async Task<object> TencentSheetAsync(string operation, JsonElement payload, CancellationToken cancellationToken)
    {
        var handler = AppServices.TencentSheetTasks;
        if (operation == "create")
        {
            var config = new JsonObject { ["documentUrl"] = TencentSessionService.ValidateDocumentUrl(ReadString(payload, "documentUrl")) };
            var requestId = ReadString(payload, "requestId");
            if (!string.IsNullOrEmpty(requestId) && !Guid.TryParseExact(requestId, "N", out _))
                throw new InvalidOperationException("创建请求编号无效。");
            var id = string.IsNullOrEmpty(requestId) ? Guid.NewGuid().ToString("N") : requestId;
            var existing = TencentSheetTaskHandler.Load().OfType<JsonObject>().FirstOrDefault(item => (string?)item["id"] == id);
            if (existing is not null)
            {
                if ((string?)existing["config"]?["documentUrl"] != (string?)config["documentUrl"])
                    throw new InvalidOperationException("创建请求已用于其他文档，请先回读配置。");
                return new { id };
            }
            config["fields"] = new JsonArray();
            config["rules"] = new JsonObject();
            TencentSheetService.ValidateExecutionRules(config.AsObject());
            var validated = await handler.Service.CallAsync(new() { ["operation"] = "validate", ["config"] = config.DeepClone().AsObject() }, cancellationToken);
            TencentSheetTaskHandler.Save(new() { ["id"] = id, ["name"] = "腾讯文档填报", ["config"] = JsonNode.Parse(validated.GetProperty("config").GetRawText())! });
            return new { id };
        }
        var job = TencentSheetTaskHandler.Find(ReadString(payload, "id"));
        if (operation == "get") return TencentSheetPresentation(job);
        if (operation == "runs") return new { runs = job["runs"] ?? new JsonArray() };
        if (operation == "sources") return new { sources = AppServices.DatabaseProvider.GetSources() };
        if (operation is "schema" or "views")
        {
            var sourceId = ReadString(payload, "sourceId");
            if (!AppServices.DatabaseProvider.GetSources().Any(source => source.Id == sourceId)) throw new InvalidOperationException("请选择现有 Teable 数据库。");
            if (operation == "views") return new { views = await AppServices.DatabaseProvider.GetDatasetsAsync(sourceId, cancellationToken) };
            var schema = await AppServices.DatabaseProvider.GetSchemaAsync(sourceId, cancellationToken);
            if (!schema.Succeeded) throw new InvalidOperationException(schema.Message);
            return new { fields = schema.Fields };
        }
        if (operation is "addField" or "updateField" or "deleteField")
        {
            var config = job["config"]!.AsObject();
            var fields = config["fields"]!.AsArray();
            var fieldId = ReadString(payload, "fieldId");
            var field = fields.OfType<JsonObject>().FirstOrDefault(field => (string?)field["id"] == fieldId);
            if (operation == "addField")
            {
                field = new JsonObject { ["id"] = "field_" + Guid.NewGuid().ToString("N") };
                fields.Add(field);
            }
            if (field is null) throw new InvalidOperationException("找不到业务字段。");
            if (operation == "deleteField")
            {
                fields.Remove(field);
                (config["rules"] as JsonObject)?.Remove(fieldId);
            }
            else
            {
                field["name"] = ReadString(payload, "name").Trim();
                field["unit"] = ReadString(payload, "unit").Trim();
                if (payload.TryGetProperty("notion", out var notion))
                {
                    if (notion.ValueKind != JsonValueKind.Null)
                    {
                        TencentSheetNotionService.ReadBinding(JsonNode.Parse(notion.GetRawText()));
                    }
                    field["notion"] = notion.ValueKind == JsonValueKind.Null ? null : JsonNode.Parse(notion.GetRawText());
                }
            }
            var validated = await handler.Service.CallAsync(new() { ["operation"] = "validate", ["config"] = config.DeepClone().AsObject() }, cancellationToken);
            job["config"] = JsonNode.Parse(validated.GetProperty("config").GetRawText())!;
            job["validated"] = false;
            TencentSheetTaskHandler.Save(job);
            return TencentSheetPresentation(job);
        }
        if (operation == "save")
        {
            var previousDocument = TencentConnectionDocument.FromJob(job);
            var expectedRevision = payload.TryGetProperty("configRevision", out var revision) ? revision.GetInt32() : 0;
            if (expectedRevision != ((int?)job["configRevision"] ?? 0))
                throw new InvalidOperationException("任务配置已变化，请重新打开后再修改。");
            if (payload.TryGetProperty("jobRevision", out var jobRevision) && jobRevision.GetInt32() != TencentSheetTaskHandler.JobRevision(job))
                throw new InvalidOperationException("任务配置已变化，请重新打开后再修改。");
            var config = job["config"]!.DeepClone().AsObject();
            // Recording and field flows own controls, positions and data bindings.
            foreach (var key in new[] { "documentUrl", "sheetReferenceName", "businessDateRule", "executionSchedule" })
                if (payload.GetProperty("config").TryGetProperty(key, out var value)) config[key] = JsonNode.Parse(value.GetRawText());
            config["documentUrl"] = TencentSessionService.ValidateDocumentUrl((string?)config["documentUrl"]);
            TencentSheetService.ValidateExecutionRules(config);
            var validated = await handler.Service.CallAsync(new() { ["operation"] = "validate", ["config"] = config }, cancellationToken);
            job["config"] = JsonNode.Parse(validated.GetProperty("config").GetRawText())!;
            job["validated"] = false;
            TencentSheetTaskHandler.Save(job);
            if (TencentConnectionDocument.FromJob(job) is { } document && document != previousDocument)
                handler.Service.Connections.TryApply(new(DateTimeOffset.UtcNow, document, TencentConnectionInvalidation.DocumentChanged));
            return TencentSheetPresentation(job);
        }
        var startedAt = DateTimeOffset.Now;
        var manualText = ReadString(payload, "businessDate");
        if (!string.IsNullOrEmpty(manualText) && !DateOnly.TryParseExact(manualText, "yyyy-MM-dd", out _))
            throw new InvalidOperationException("请选择有效的业务日期。");
        var date = TencentSheetService.ResolveBusinessDate(startedAt, job["config"]!.AsObject(),
            string.IsNullOrEmpty(manualText) ? null : DateOnly.ParseExact(manualText, "yyyy-MM-dd"));
        if (operation == "fetch") return await AppServices.TencentNotion.FetchAsync((string)job["id"]!, job["config"]!.AsObject(), date, cancellationToken);
        if (operation == "backgroundTest")
        {
            job["manualDate"] = date.ToString("yyyy-MM-dd");
            var result = await handler.ExecuteAsync(new((string)job["id"]!, TencentSheetTaskHandler.Type, (string)job["name"]!, "background-test", startedAt), JsonSerializer.SerializeToElement(job), cancellationToken);
            if (!result.Succeeded) throw new InvalidOperationException(result.Message);
            return new { message = result.Message };
        }
        var executionValues = operation is "write" or "inspect"
            ? AppServices.TencentNotion.RequireValues((string)job["id"]!, job["config"]!.AsObject(), date, ReadString(payload, "dataToken"))
            : null;
        if (operation == "write")
        {
            // Execution-only data is never saved as future scheduled input.
            job["values"] = executionValues;
            job["dataToken"] = ReadString(payload, "dataToken");
            job["confirmationToken"] = ReadString(payload, "token");
            job["manualDate"] = date.ToString("yyyy-MM-dd");
            var result = await handler.ExecuteAsync(new((string)job["id"]!, TencentSheetTaskHandler.Type, (string)job["name"]!, "manual", startedAt), JsonSerializer.SerializeToElement(job), cancellationToken);
            if (!result.Succeeded) throw new InvalidOperationException(result.Message);
            return new { message = result.Message };
        }
        var request = new JsonObject { ["operation"] = operation, ["jobId"] = (string)job["id"]!, ["configRevision"] = (int?)job["configRevision"] ?? 0, ["config"] = job["config"]!.DeepClone().AsObject(), ["date"] = date.ToString("yyyy-MM-dd") };
        if (executionValues is not null) request["values"] = executionValues.DeepClone();
        if (operation == "teach")
        {
            request["jobId"] = (string)job["id"]!;
            foreach (var key in new[] { "stage", "metric", "firstDate", "secondDate", "sessionToken", "previewToken", "slot" })
                request[key] = ReadString(payload, key);
        }
        var response = await handler.Service.CallAsync(request, cancellationToken);
        if (response.TryGetProperty("config", out var updated)) { job["config"] = JsonNode.Parse(updated.GetRawText())!; job["validated"] = false; TencentSheetTaskHandler.Save(job); }
        if (operation == "inspect") { job["validated"] = response.GetProperty("prewriteVerified").GetBoolean(); TencentSheetTaskHandler.Save(job); }
        return response;
    }

    private static JsonObject TencentSheetPresentation(JsonObject job)
    {
        var result = job.DeepClone().AsObject();
        result["jobRevision"] = TencentSheetTaskHandler.JobRevision(job);
        result["config"] = job["config"]!.DeepClone().AsObject();
        result["businessDate"] = TencentSheetService.ResolveBusinessDate(DateTimeOffset.Now, job["config"]!.AsObject()).ToString("yyyy-MM-dd");
        return result;
    }

    private static object GetTencentConnectionSummary(JsonElement payload)
    {
        var document = TencentConnectionDocument.FromJob(TencentSheetTaskHandler.Find(ReadString(payload, "id")))
            ?? throw new InvalidOperationException("文档链接无效。");
        var summary = AppServices.TencentSheetTasks.Service.Connections.Read(document);
        return new { summary.Document.ConfigRevision, summary.State, summary.ConfirmedAt, summary.Reason, summary.DocumentName,
            summary.LoginExpiresAt, summary.LastDiagnostic, summary.LastDiagnosticAt };
    }

    private static object ImportTencentConnectionSummaries(JsonElement payload)
    {
        if (!payload.TryGetProperty("entries", out var entries) || entries.ValueKind != JsonValueKind.Array)
            throw new InvalidOperationException("旧连接摘要格式无效。");
        var legacy = entries.Deserialize<TencentLegacyConnection[]>(JsonOptions)
            ?? throw new InvalidOperationException("旧连接摘要格式无效。");
        var documents = TencentSheetTaskHandler.Load().OfType<JsonObject>()
            .Select(TencentConnectionDocument.FromJob).OfType<TencentConnectionDocument>();
        AppServices.TencentSheetTasks.Service.Connections.ImportLegacy(legacy, documents);
        return new { acknowledged = true };
    }

    private object GroupSubmissionConfiguration(JsonElement payload, bool save)
    {
        var id = ReadString(payload, "documentId");
        var job = string.IsNullOrEmpty(id) ? null : TencentSheetTaskHandler.Load().OfType<JsonObject>()
            .FirstOrDefault(item => (string?)item["id"] == id);
        var document = job is null ? null : new GroupSubmissionDocument(id, (int?)job["configRevision"] ?? 0);
        var sources = TeableQuerySettingsStore.Load().Sources.SelectMany(source => source.Fields.Select(field =>
            new GroupSubmissionSource($"{source.Id}/{field.Id}", $"{source.Name} · {field.Name}", source.Id, field.Id))).ToArray();
        var store = new GroupSubmissionConfigurationStore(Path.Combine(RuntimeEnvironment.DataDirectory, GroupSubmissionConfigurationStore.FileName), _host.Mark);
        return save ? store.Save(payload, document, sources) : store.Read(document, sources);
    }

    private static async Task<JsonElement> TencentPositionAsync(string operation, JsonElement payload, CancellationToken cancellationToken)
    {
        var service = AppServices.TencentSheetTasks.Service;
        if (operation == "positionRecordCancel")
        {
            string? sessionId = null;
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("sessionId", out var sid) && sid.ValueKind != JsonValueKind.Null)
            {
                if (sid.ValueKind != JsonValueKind.String || (sid.GetString()?.Length ?? 0) > 100)
                    throw new InvalidOperationException("录制会话标识无效。");
                sessionId = sid.GetString();
            }
            var cancelReq = new JsonObject { ["operation"] = "positionRecordCancel" };
            if (!string.IsNullOrEmpty(sessionId)) cancelReq["sessionId"] = sessionId;
            return await service.CallAsync(cancelReq, cancellationToken);
        }

        if (operation == "positionPreview" && payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("clear", out var clearEl) && clearEl.ValueKind == JsonValueKind.True)
        {
            return await service.CallAsync(new JsonObject { ["operation"] = "positionPreview", ["clear"] = true }, cancellationToken);
        }

        if (payload.ValueKind != JsonValueKind.Object)
            throw new InvalidOperationException("请求参数无效。");

        var id = ReadString(payload, "id").Trim();
        if (string.IsNullOrEmpty(id))
            throw new InvalidOperationException("请指定腾讯文档配置标识。");
        var job = TencentSheetTaskHandler.Find(id);
        var actualRevision = (int?)job["configRevision"] ?? 0;
        if (payload.TryGetProperty("configRevision", out var revEl) && revEl.ValueKind != JsonValueKind.Null)
        {
            if (revEl.ValueKind != JsonValueKind.Number || !revEl.TryGetInt32(out var expectedRevision) || expectedRevision != actualRevision)
                throw new InvalidOperationException("文档配置已变化，请刷新后再试。");
        }

        var request = new JsonObject
        {
            ["operation"] = operation,
            ["jobId"] = (string)job["id"]!,
            ["configRevision"] = actualRevision,
            ["config"] = job["config"]!.DeepClone().AsObject()
        };

        if (operation == "positionRecordStart")
        {
            if (!payload.TryGetProperty("steps", out var stepsEl) || stepsEl.ValueKind != JsonValueKind.Array ||
                stepsEl.GetArrayLength() is < 1 or > 50)
                throw new InvalidOperationException("请提供 1 至 50 个要录制的业务。");
            var seenIds = new HashSet<string>(StringComparer.Ordinal);
            var steps = new JsonArray();
            foreach (var item in stepsEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                    throw new InvalidOperationException("录制业务列表项无效。");
                var businessId = ReadString(item, "businessId").Trim();
                var name = ReadString(item, "name").Trim();
                if (string.IsNullOrEmpty(businessId) || businessId.Length > 100 || !seenIds.Add(businessId) ||
                    string.IsNullOrEmpty(name) || name.Length > 100)
                    throw new InvalidOperationException("录制业务列表包含无效或重复的业务标识。");
                steps.Add(new JsonObject { ["businessId"] = businessId, ["name"] = name });
            }
            request["steps"] = steps;
            if (payload.TryGetProperty("referenceDate", out var refDateEl) && refDateEl.ValueKind != JsonValueKind.Null)
            {
                var refDate = refDateEl.ValueKind == JsonValueKind.String ? refDateEl.GetString() : null;
                if (string.IsNullOrEmpty(refDate) || !DateOnly.TryParseExact(refDate, "yyyy-MM-dd", out _))
                    throw new InvalidOperationException("请提供有效的业务日期（yyyy-MM-dd）。");
                request["referenceDate"] = refDate;
            }
            return await service.CallAsync(request, cancellationToken);
        }

        if (operation == "positionRecordStatus")
        {
            var sessionId = ReadString(payload, "sessionId").Trim();
            if (string.IsNullOrEmpty(sessionId) || sessionId.Length > 100)
                throw new InvalidOperationException("录制会话标识无效。");
            request["sessionId"] = sessionId;
            if (payload.TryGetProperty("sinceEventSeq", out var seqEl) && seqEl.ValueKind != JsonValueKind.Null)
            {
                if (seqEl.ValueKind != JsonValueKind.Number || !seqEl.TryGetInt32(out var seq) || seq < 0)
                    throw new InvalidOperationException("事件序号参数无效。");
                request["sinceEventSeq"] = seq;
            }
            return await service.CallAsync(request, cancellationToken);
        }

        if (operation == "positionRecordAction")
        {
            var sessionId = ReadString(payload, "sessionId").Trim();
            var action = ReadString(payload, "action").Trim();
            if (string.IsNullOrEmpty(sessionId) || sessionId.Length > 100)
                throw new InvalidOperationException("录制会话标识无效。");
            if (action is not ("prev" or "skip" or "retry"))
                throw new InvalidOperationException("不支持的录制控制动作。");
            request["sessionId"] = sessionId;
            request["action"] = action;
            if (payload.TryGetProperty("sinceEventSeq", out var seqEl) && seqEl.ValueKind != JsonValueKind.Null)
            {
                if (seqEl.ValueKind != JsonValueKind.Number || !seqEl.TryGetInt32(out var seq) || seq < 0)
                    throw new InvalidOperationException("事件序号参数无效。");
                request["sinceEventSeq"] = seq;
            }
            return await service.CallAsync(request, cancellationToken);
        }

        if (operation == "positionPreview")
        {
            if (!payload.TryGetProperty("items", out var itemsEl) || itemsEl.ValueKind != JsonValueKind.Array ||
                itemsEl.GetArrayLength() is < 1 or > 50)
                throw new InvalidOperationException("请提供 1 至 50 个要预览的业务位置。");
            var items = new JsonArray();
            foreach (var item in itemsEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                    throw new InvalidOperationException("预览业务列表项无效。");
                var businessId = ReadString(item, "businessId").Trim();
                if (string.IsNullOrEmpty(businessId) || businessId.Length > 100 ||
                    !item.TryGetProperty("position", out var posEl) || posEl.ValueKind != JsonValueKind.Object)
                    throw new InvalidOperationException("预览业务条目缺少有效的业务标识或位置对象。");
                var entry = new JsonObject
                {
                    ["businessId"] = businessId,
                    ["position"] = JsonNode.Parse(posEl.GetRawText())!
                };
                var name = ReadString(item, "name").Trim();
                if (!string.IsNullOrEmpty(name)) entry["name"] = name[..Math.Min(name.Length, 100)];
                items.Add(entry);
            }
            request["items"] = items;
            if (payload.TryGetProperty("date", out var dateEl) && dateEl.ValueKind != JsonValueKind.Null)
            {
                var date = dateEl.ValueKind == JsonValueKind.String ? dateEl.GetString() : null;
                if (string.IsNullOrEmpty(date) || !DateOnly.TryParseExact(date, "yyyy-MM-dd", out _))
                    throw new InvalidOperationException("请提供有效的预览日期（yyyy-MM-dd）。");
                request["date"] = date;
            }
            if (payload.TryGetProperty("highlight", out var highlightEl) && highlightEl.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                request["highlight"] = highlightEl.GetBoolean();
            }
            return await service.CallAsync(request, cancellationToken);
        }

        throw new InvalidOperationException("不支持的位置录制操作。");
    }
}
