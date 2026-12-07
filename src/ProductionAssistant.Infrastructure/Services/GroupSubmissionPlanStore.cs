using System.Security.Cryptography;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed record GroupSubmissionStoredPlan(
    string PlanToken,
    DateTimeOffset IssuedAtUtc,
    DateTimeOffset ExpiresAtUtc,
    long ConfigurationRevision,
    string DocumentId,
    int DocumentRevision,
    string TargetDate,
    string Trigger,
    GroupSubmissionPrepareRunResult Plan);

/// <summary>Thread-safe, strictly in-memory store for issued group-submission preflight plan tokens.</summary>
public sealed class GroupSubmissionPlanStore
{
    public static readonly TimeSpan DefaultTtl = TimeSpan.FromMinutes(10);
    public const int DefaultMaxCapacity = 16;

    private sealed class Entry(GroupSubmissionStoredPlan stored, long sequence)
    {
        public GroupSubmissionStoredPlan Stored { get; } = stored;
        public long Sequence { get; } = sequence;
        public bool IsExecuting { get; set; }
    }

    private readonly object _gate = new();
    private readonly Dictionary<string, Entry> _entries = new(StringComparer.Ordinal);
    private readonly Func<DateTimeOffset> _utcNow;
    private readonly TimeSpan _ttl;
    private readonly int _maxCapacity;
    private long _sequence;

    public GroupSubmissionPlanStore(
        Func<DateTimeOffset>? utcNow = null,
        TimeSpan? ttl = null,
        int maxCapacity = DefaultMaxCapacity)
    {
        _utcNow = utcNow ?? (() => DateTimeOffset.UtcNow);
        _ttl = ttl is { } resolvedTtl && resolvedTtl > TimeSpan.Zero ? resolvedTtl : DefaultTtl;
        _maxCapacity = maxCapacity > 0 ? maxCapacity : DefaultMaxCapacity;
    }

    public int Count
    {
        get
        {
            lock (_gate)
            {
                PruneExpiredLocked(_utcNow());
                return _entries.Count;
            }
        }
    }

    public (string PlanToken, DateTimeOffset ExpiresAtUtc) Issue(
        GroupSubmissionPrepareRunResult plan,
        string documentId,
        int documentRevision)
    {
        ArgumentNullException.ThrowIfNull(plan);
        ArgumentException.ThrowIfNullOrWhiteSpace(documentId);

        var now = _utcNow();
        var expiresAt = now.Add(_ttl);
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
        var stored = new GroupSubmissionStoredPlan(
            PlanToken: token,
            IssuedAtUtc: now,
            ExpiresAtUtc: expiresAt,
            ConfigurationRevision: plan.ConfigurationRevision,
            DocumentId: documentId,
            DocumentRevision: documentRevision,
            TargetDate: plan.TargetDate,
            Trigger: plan.Trigger,
            Plan: plan);

        lock (_gate)
        {
            PruneExpiredLocked(now);
            while (_entries.Count >= _maxCapacity)
            {
                var candidate = _entries.Values
                    .Where(item => !item.IsExecuting)
                    .OrderBy(item => item.Sequence)
                    .FirstOrDefault()
                    ?? _entries.Values.OrderBy(item => item.Sequence).First();
                _entries.Remove(candidate.Stored.PlanToken);
            }

            _entries[token] = new Entry(stored, ++_sequence);
        }

        return (token, expiresAt);
    }

    public bool TryGetValid(
        string? planToken,
        long currentConfigRevision,
        out GroupSubmissionStoredPlan? stored)
    {
        stored = null;
        if (string.IsNullOrWhiteSpace(planToken))
            return false;

        var now = _utcNow();
        lock (_gate)
        {
            PruneExpiredLocked(now);
            if (!_entries.TryGetValue(planToken.Trim(), out var entry))
                return false;

            if (now >= entry.Stored.ExpiresAtUtc || entry.Stored.ConfigurationRevision != currentConfigRevision)
                return false;

            stored = entry.Stored;
            return true;
        }
    }

    public bool TryAcquireExecutionLock(string? planToken)
    {
        if (string.IsNullOrWhiteSpace(planToken))
            return false;

        var now = _utcNow();
        lock (_gate)
        {
            PruneExpiredLocked(now);
            if (!_entries.TryGetValue(planToken.Trim(), out var entry))
                return false;

            if (now >= entry.Stored.ExpiresAtUtc || entry.IsExecuting)
                return false;

            entry.IsExecuting = true;
            return true;
        }
    }

    public void ReleaseExecutionLock(string? planToken)
    {
        if (string.IsNullOrWhiteSpace(planToken))
            return;

        lock (_gate)
        {
            if (_entries.TryGetValue(planToken.Trim(), out var entry))
                entry.IsExecuting = false;
        }
    }

    public void Clear()
    {
        lock (_gate)
        {
            _entries.Clear();
        }
    }

    private void PruneExpiredLocked(DateTimeOffset now)
    {
        if (_entries.Count == 0)
            return;

        List<string>? expiredKeys = null;
        foreach (var pair in _entries)
        {
            if (now >= pair.Value.Stored.ExpiresAtUtc && !pair.Value.IsExecuting)
            {
                expiredKeys ??= [];
                expiredKeys.Add(pair.Key);
            }
        }

        if (expiredKeys is null)
            return;

        foreach (var key in expiredKeys)
            _entries.Remove(key);
    }
}
