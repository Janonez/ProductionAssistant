using System.Globalization;
using ProductionAssistant.Data;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed class WeldMonthReminderNotifier
{
    private const string WeldModuleKey = "daily-weld-simulation";
    private readonly object _dedupeLock = new();
    private readonly HashSet<string> _sentKeys = new(StringComparer.Ordinal);
    private readonly TimeProvider _timeProvider;
    private readonly TimeZoneInfo _timeZone;

    public WeldMonthReminderNotifier(TimeProvider? timeProvider = null, TimeZoneInfo? timeZone = null)
    {
        _timeProvider = timeProvider ?? TimeProvider.System;
        _timeZone = timeZone ?? TimeZoneInfo.Local;
    }

    public static (string TargetMonth, string StartDate, string EndDate, IReadOnlyList<string> ExpectedDates)? ResolveNextMonthWindow(DateOnly today)
    {
        if (today.Day < 28)
            return null;

        var nextMonth = today.AddMonths(1);
        var year = nextMonth.Year;
        var month = nextMonth.Month;
        var daysInMonth = DateTime.DaysInMonth(year, month);
        var targetMonth = $"{year:D4}-{month:D2}";
        var expected = new string[daysInMonth];
        for (var day = 1; day <= daysInMonth; day++)
            expected[day - 1] = $"{targetMonth}-{day:D2}";

        return (targetMonth, expected[0], expected[^1], expected);
    }

    public static (int ExpectedDays, int CompletedDays, int MissingDays) EvaluateCompletion(
        IReadOnlyList<IReadOnlyDictionary<string, object?>> records,
        IReadOnlyList<string> expectedDates,
        string? dateFieldKey = null,
        string? quantityFieldKey = null)
    {
        var expectedSet = new HashSet<string>(expectedDates, StringComparer.Ordinal);
        var completed = new HashSet<string>(StringComparer.Ordinal);

        foreach (var record in records)
        {
            var dateText = ResolveRecordDate(record, dateFieldKey);
            if (dateText is null || !expectedSet.Contains(dateText))
                continue;

            var quantity = ResolveRecordQuantity(record, quantityFieldKey);
            if (IsValidNumeric(quantity))
                completed.Add(dateText);
        }

        var missing = expectedDates.Count - completed.Count;
        return (expectedDates.Count, completed.Count, missing);
    }

    public async Task<bool> CheckAndNotifyAsync(
        Func<string, string, string, string, CancellationToken, Task<DataQueryResult>> queryTableAsync,
        NotificationService notificationService,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(queryTableAsync);
        ArgumentNullException.ThrowIfNull(notificationService);

        var nowLocal = TimeZoneInfo.ConvertTime(_timeProvider.GetUtcNow(), _timeZone);
        var today = DateOnly.FromDateTime(nowLocal.DateTime);
        var window = ResolveNextMonthWindow(today);
        if (window is null)
            return false;

        var settings = BusinessDatabaseSettingsStore.Load();
        if (!settings.ConnectionConfigured)
            return false;

        var binding = settings.Targets.FirstOrDefault(target => target.ModuleKey == WeldModuleKey);
        var tableId = binding?.Id?.Trim();
        if (string.IsNullOrWhiteSpace(tableId))
            return false;

        var dedupeKey = $"{window.Value.TargetMonth}\0{today:yyyy-MM-dd}";
        lock (_dedupeLock)
        {
            if (_sentKeys.Contains(dedupeKey))
                return false;
        }

        var schemaQuery = await queryTableAsync(tableId, string.Empty, string.Empty, string.Empty, cancellationToken);
        var columns = schemaQuery.Columns;
        if (!schemaQuery.Succeeded || columns is null || columns.Count == 0)
            return false;

        var dateField = columns.FirstOrDefault(col => col.IsDate && col.DisplayName.Contains("日期", StringComparison.Ordinal))
                        ?? columns.FirstOrDefault(col => col.IsDate);
        var quantityField = columns.FirstOrDefault(col =>
                                col.IsNumeric &&
                                !string.Equals(col.RawType, "autoNumber", StringComparison.Ordinal) &&
                                (col.DisplayName.Contains("焊接", StringComparison.Ordinal) ||
                                 col.DisplayName.Contains("每日数据", StringComparison.Ordinal) ||
                                 col.DisplayName.Contains("产量", StringComparison.Ordinal)))
                            ?? columns.FirstOrDefault(col =>
                                col.IsNumeric && !string.Equals(col.RawType, "autoNumber", StringComparison.Ordinal));

        if (dateField is null || quantityField is null)
            return false;

        var dataQuery = await queryTableAsync(tableId, dateField.FieldId, window.Value.StartDate, window.Value.EndDate, cancellationToken);
        if (!dataQuery.Succeeded)
            return false;

        var (expectedDays, completedDays, missingDays) = EvaluateCompletion(
            dataQuery.Records ?? [],
            window.Value.ExpectedDates,
            dateField.FieldId,
            quantityField.FieldId);

        if (missingDays <= 0)
            return false;

        lock (_dedupeLock)
        {
            if (!_sentKeys.Add(dedupeKey))
                return false;
        }

        var body = string.Join("\n",
            $"**目标月份**：{window.Value.TargetMonth}",
            $"**已完成**：{completedDays} / {expectedDays} 天（尚缺 {missingDays} 天）",
            "请回到桌面端「每日焊接」完成下月数据分解。");

        await notificationService.NotifyCardAsync(
            NotificationEvents.WeldMonthNotDecomposed,
            "焊接数据未分解",
            body,
            levelOverride: "warning",
            retryAction: null,
            cancellationToken);
        return true;
    }

    private static string? ResolveRecordDate(IReadOnlyDictionary<string, object?> record, string? dateFieldKey)
    {
        if (!string.IsNullOrWhiteSpace(dateFieldKey) && record.TryGetValue(dateFieldKey, out var direct))
            return NormalizeDatePrefix(direct);

        foreach (var key in new[] { "date", "日期" })
        {
            if (record.TryGetValue(key, out var val))
            {
                var normalized = NormalizeDatePrefix(val);
                if (normalized is not null) return normalized;
            }
        }

        foreach (var value in record.Values)
        {
            var normalized = NormalizeDatePrefix(value);
            if (normalized is not null) return normalized;
        }

        return null;
    }

    private static object? ResolveRecordQuantity(IReadOnlyDictionary<string, object?> record, string? quantityFieldKey)
    {
        if (!string.IsNullOrWhiteSpace(quantityFieldKey) && record.TryGetValue(quantityFieldKey, out var direct))
            return direct;

        foreach (var key in new[] { "qty", "value", "quantity", "焊接（吨）", "每日数据", "产量" })
        {
            if (record.TryGetValue(key, out var val))
                return val;
        }

        return null;
    }

    private static string? NormalizeDatePrefix(object? value)
    {
        if (value is null) return null;
        var text = Convert.ToString(value, CultureInfo.InvariantCulture)?.Trim();
        if (string.IsNullOrWhiteSpace(text) || text.Length < 10) return null;
        var prefix = text[..10];
        return DateOnly.TryParseExact(prefix, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _)
            ? prefix
            : null;
    }

    private static bool IsValidNumeric(object? value)
    {
        if (value is null) return false;
        if (value is double d) return double.IsFinite(d);
        if (value is float f) return float.IsFinite(f);
        if (value is decimal or int or long or short or byte) return true;
        var text = Convert.ToString(value, CultureInfo.InvariantCulture)?.Trim();
        return !string.IsNullOrWhiteSpace(text) &&
               double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) &&
               double.IsFinite(parsed);
    }
}
