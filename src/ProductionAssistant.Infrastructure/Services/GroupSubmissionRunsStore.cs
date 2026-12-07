using System.Globalization;
using System.Text.Json;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed class GroupSubmissionRunsStore
{
    public const string FileName = "group-submission-runs.json";
    public const int DefaultLimit = 20;
    public const int MaxLimit = 100;
    public const int MaxStoredRuns = 200;

    private readonly AtomicJsonStore<List<GroupSubmissionRunRecord>> _store;

    public GroupSubmissionRunsStore(string path, Action<string>? diagnostic = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(path);
        _store = new AtomicJsonStore<List<GroupSubmissionRunRecord>>(
            path,
            defaults: () => [],
            isValid: IsValidRunList,
            diagnostic: diagnostic ?? (_ => { }));
    }

    public GroupSubmissionRunRecord Append(GroupSubmissionRunRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);
        if (string.IsNullOrWhiteSpace(record.RunId))
            throw new ArgumentException("执行记录缺少 runId。", nameof(record));

        return _store.Update(existing =>
        {
            var next = new List<GroupSubmissionRunRecord>(Math.Min(existing.Count + 1, MaxStoredRuns))
            {
                record
            };
            foreach (var item in existing)
            {
                if (string.Equals(item.RunId, record.RunId, StringComparison.Ordinal))
                    continue;
                if (next.Count >= MaxStoredRuns)
                    break;
                next.Add(item);
            }

            return (next, record);
        });
    }

    public GroupSubmissionRunRecord? Update(string runId, Func<GroupSubmissionRunRecord, GroupSubmissionRunRecord> updater)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(runId);
        ArgumentNullException.ThrowIfNull(updater);

        return _store.Update<GroupSubmissionRunRecord?>(existing =>
        {
            var index = existing.FindIndex(item => string.Equals(item.RunId, runId.Trim(), StringComparison.Ordinal));
            if (index < 0)
                return (null, null);

            var updated = updater(existing[index]);
            var next = new List<GroupSubmissionRunRecord>(existing);
            next[index] = updated;
            return (next, updated);
        });
    }

    public GroupSubmissionRunRecord? GetById(string? runId)
    {
        if (string.IsNullOrWhiteSpace(runId))
            return null;

        var trimmed = runId.Trim();
        return _store.Read().FirstOrDefault(item => string.Equals(item.RunId, trimmed, StringComparison.Ordinal));
    }

    public GroupSubmissionRunRecord[] List(string? documentId = null, int limit = DefaultLimit)
    {
        var clampedLimit = Math.Clamp(limit, 1, MaxLimit);
        var expectedDocId = string.IsNullOrWhiteSpace(documentId) ? null : documentId.Trim();
        var records = _store.Read();

        return records
            .Where(item => expectedDocId is null || string.Equals(item.DocumentId?.Trim(), expectedDocId, StringComparison.Ordinal))
            .Select((item, index) => (
                Item: item,
                HasTimestamp: TryParseTimestamp(item.StartedAt, out var ticks) || TryParseTimestamp(item.FinishedAt, out ticks),
                TimestampTicks: ticks,
                Index: index))
            .OrderByDescending(entry => entry.HasTimestamp)
            .ThenByDescending(entry => entry.TimestampTicks)
            .ThenBy(entry => entry.Index)
            .Take(clampedLimit)
            .Select(entry => entry.Item)
            .ToArray();
    }

    public static JsonElement[] Read(string path, string? documentId = null, int limit = DefaultLimit)
    {
        var clampedLimit = Math.Clamp(limit, 1, MaxLimit);
        if (!File.Exists(path))
            return [];

        JsonDocument document;
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            document = JsonDocument.Parse(stream);
        }
        catch (JsonException)
        {
            throw new InvalidOperationException("集团填报执行记录文件损坏，无法读取。");
        }

        using (document)
        {
            JsonElement arrayElement;
            if (document.RootElement.ValueKind == JsonValueKind.Array)
            {
                arrayElement = document.RootElement;
            }
            else if (document.RootElement.ValueKind == JsonValueKind.Object &&
                     document.RootElement.TryGetProperty("runs", out var runsProp) &&
                     runsProp.ValueKind == JsonValueKind.Array)
            {
                arrayElement = runsProp;
            }
            else
            {
                throw new InvalidOperationException("集团填报执行记录文件格式无效。");
            }

            var expectedDocId = string.IsNullOrWhiteSpace(documentId) ? null : documentId.Trim();
            var matched = new List<(JsonElement Item, long TimestampTicks, bool HasTimestamp, int Index)>();
            var index = 0;
            foreach (var item in arrayElement.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                {
                    index++;
                    continue;
                }

                if (expectedDocId is not null &&
                    (!item.TryGetProperty("documentId", out var docIdEl) ||
                     docIdEl.ValueKind != JsonValueKind.String ||
                     !string.Equals(docIdEl.GetString()?.Trim(), expectedDocId, StringComparison.Ordinal)))
                {
                    index++;
                    continue;
                }

                var hasTimestamp = TryReadRunTimestamp(item, out var ticks);
                matched.Add((item.Clone(), ticks, hasTimestamp, index));
                index++;
            }

            return matched
                .OrderByDescending(entry => entry.HasTimestamp)
                .ThenByDescending(entry => entry.TimestampTicks)
                .ThenBy(entry => entry.Index)
                .Take(clampedLimit)
                .Select(entry => entry.Item)
                .ToArray();
        }
    }

    private static bool IsValidRunList(List<GroupSubmissionRunRecord> list)
        => list is not null && list.All(item => item is not null && !string.IsNullOrWhiteSpace(item.RunId));

    private static bool TryParseTimestamp(string? raw, out long utcTicks)
    {
        if (!string.IsNullOrWhiteSpace(raw) &&
            DateTimeOffset.TryParse(raw, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed))
        {
            utcTicks = parsed.UtcTicks;
            return true;
        }

        utcTicks = 0;
        return false;
    }

    private static bool TryReadRunTimestamp(JsonElement item, out long utcTicks)
    {
        foreach (var propName in new[] { "startedAt", "finishedAt", "time" })
        {
            if (item.TryGetProperty(propName, out var prop) &&
                prop.ValueKind == JsonValueKind.String &&
                TryParseTimestamp(prop.GetString(), out utcTicks))
            {
                return true;
            }
        }

        utcTicks = 0;
        return false;
    }
}
