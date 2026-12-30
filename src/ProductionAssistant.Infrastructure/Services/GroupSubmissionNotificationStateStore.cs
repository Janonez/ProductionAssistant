using System.Globalization;

namespace ProductionAssistant.Services;

public sealed record GroupSubmissionNotificationStateEntry(
    string Key,
    string DocumentId,
    string TargetDate,
    bool HasActiveAlert,
    string? LastFingerprint,
    string? LastAlertKind,
    string UpdatedAtUtc);

/// <summary>
/// Cross-process persisted deduplication and recovery state store for group submission Feishu alerts.
/// </summary>
public sealed class GroupSubmissionNotificationStateStore
{
    public const string FileName = "group-submission-notification-state.json";
    private const int RetentionDays = 30;
    private readonly AtomicJsonStore<List<GroupSubmissionNotificationStateEntry>> _store;

    public GroupSubmissionNotificationStateStore(string? path = null, Action<string>? diagnostic = null)
    {
        var resolvedPath = string.IsNullOrWhiteSpace(path)
            ? Path.Combine(RuntimeEnvironment.DataDirectory, FileName)
            : path;
        _store = new AtomicJsonStore<List<GroupSubmissionNotificationStateEntry>>(
            resolvedPath,
            defaults: () => [],
            isValid: entries => entries is not null && entries.All(e => e is not null && !string.IsNullOrWhiteSpace(e.Key)),
            diagnostic: diagnostic ?? (_ => { }));
    }

    public static string BuildKey(string? documentId, string? targetDate)
    {
        var doc = string.IsNullOrWhiteSpace(documentId) ? "_default" : documentId.Trim();
        var date = string.IsNullOrWhiteSpace(targetDate) ? "_unknown" : targetDate.Trim();
        return $"{doc}|{date}";
    }

    public bool ShouldSendAlert(string? documentId, string? targetDate, string fingerprint, bool forceBypassDedupe = false)
    {
        if (forceBypassDedupe)
            return true;

        var key = BuildKey(documentId, targetDate);
        var entry = _store.Read().FirstOrDefault(e => string.Equals(e.Key, key, StringComparison.Ordinal));
        if (entry is null || !entry.HasActiveAlert)
            return true;

        return !string.Equals(entry.LastFingerprint, fingerprint, StringComparison.Ordinal);
    }

    public bool HasActiveAlert(string? documentId, string? targetDate)
    {
        var key = BuildKey(documentId, targetDate);
        var entry = _store.Read().FirstOrDefault(e => string.Equals(e.Key, key, StringComparison.Ordinal));
        return entry?.HasActiveAlert == true;
    }

    public void RecordAlertSent(
        string? documentId,
        string? targetDate,
        string alertKind,
        string fingerprint,
        DateTimeOffset utcNow)
    {
        var key = BuildKey(documentId, targetDate);
        var doc = documentId?.Trim() ?? string.Empty;
        var date = targetDate?.Trim() ?? string.Empty;
        var nowIso = utcNow.ToString("O", CultureInfo.InvariantCulture);

        _store.Update(existing =>
        {
            var next = PruneExpired(existing, utcNow, excludeKey: key);
            next.Add(new GroupSubmissionNotificationStateEntry(
                Key: key,
                DocumentId: doc,
                TargetDate: date,
                HasActiveAlert: true,
                LastFingerprint: fingerprint,
                LastAlertKind: alertKind,
                UpdatedAtUtc: nowIso));
            return (next, true);
        });
    }

    public bool TryConsumeRecovery(string? documentId, string? targetDate, DateTimeOffset utcNow)
    {
        var key = BuildKey(documentId, targetDate);
        var doc = documentId?.Trim() ?? string.Empty;
        var date = targetDate?.Trim() ?? string.Empty;
        var nowIso = utcNow.ToString("O", CultureInfo.InvariantCulture);

        return _store.Update(existing =>
        {
            var current = existing.FirstOrDefault(e => string.Equals(e.Key, key, StringComparison.Ordinal));
            if (current is null || !current.HasActiveAlert)
                return ((List<GroupSubmissionNotificationStateEntry>?)null, false);

            var next = PruneExpired(existing, utcNow, excludeKey: key);
            next.Add(new GroupSubmissionNotificationStateEntry(
                Key: key,
                DocumentId: doc,
                TargetDate: date,
                HasActiveAlert: false,
                LastFingerprint: null,
                LastAlertKind: "recovered",
                UpdatedAtUtc: nowIso));
            return (next, true);
        });
    }

    private static List<GroupSubmissionNotificationStateEntry> PruneExpired(
        List<GroupSubmissionNotificationStateEntry> existing,
        DateTimeOffset utcNow,
        string excludeKey)
    {
        var cutoff = utcNow.AddDays(-RetentionDays);
        var next = new List<GroupSubmissionNotificationStateEntry>(existing.Count);
        foreach (var entry in existing)
        {
            if (string.Equals(entry.Key, excludeKey, StringComparison.Ordinal))
                continue;

            if (DateTimeOffset.TryParse(entry.UpdatedAtUtc, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed) &&
                parsed < cutoff)
            {
                continue;
            }

            next.Add(entry);
        }
        return next;
    }
}
