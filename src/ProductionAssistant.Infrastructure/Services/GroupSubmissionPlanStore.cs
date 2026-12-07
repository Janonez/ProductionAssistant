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
    GroupSubmissionPrepareRunResult Plan,
    IReadOnlyDictionary<string, string>? ConflictDecisions = null);

/// <summary>Thread-safe, strictly in-memory store for issued group-submission preflight plan tokens.</summary>
public sealed class GroupSubmissionPlanStore
{
    public static readonly TimeSpan DefaultTtl = TimeSpan.FromMinutes(10);
    public const int DefaultMaxCapacity = 16;

    private sealed class Entry(GroupSubmissionStoredPlan stored, long sequence)
    {
        public GroupSubmissionStoredPlan Stored { get; set; } = stored;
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
            Plan: plan,
            ConflictDecisions: new Dictionary<string, string>(StringComparer.Ordinal));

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

    public bool TryAcquireExecutionLock(
        string? planToken,
        long currentConfigRevision,
        Func<string, int?>? resolveDocumentRevision,
        out GroupSubmissionStoredPlan? stored,
        out string? errorCode,
        out string? errorMessage)
    {
        stored = null;
        errorCode = null;
        errorMessage = null;
        if (string.IsNullOrWhiteSpace(planToken))
        {
            errorCode = "PlanNotFound";
            errorMessage = "缺少有效的预检方案令牌（planToken），请先执行预检。";
            return false;
        }

        var key = planToken.Trim();
        var now = _utcNow();
        lock (_gate)
        {
            if (!_entries.TryGetValue(key, out var entry))
            {
                PruneExpiredLocked(now);
                errorCode = "PlanNotFound";
                errorMessage = "预检方案不存在、已消费或已失效，请重新执行预检。";
                return false;
            }

            if (now >= entry.Stored.ExpiresAtUtc)
            {
                if (!entry.IsExecuting)
                    _entries.Remove(key);
                PruneExpiredLocked(now);
                errorCode = "PlanExpired";
                errorMessage = "预检方案已过期（超过 10 分钟），请重新执行预检。";
                return false;
            }

            if (entry.Stored.ConfigurationRevision != currentConfigRevision)
            {
                errorCode = "PlanStale";
                errorMessage = "填报配置已发生变更，当前预检方案已失效，请重新预检。";
                return false;
            }

            var liveDocRevision = resolveDocumentRevision?.Invoke(entry.Stored.DocumentId);
            if (liveDocRevision is null || liveDocRevision.Value != entry.Stored.DocumentRevision)
            {
                errorCode = "PlanStale";
                errorMessage = "绑定文档版本已变更，当前预检方案已失效，请重新预检。";
                return false;
            }

            if (entry.IsExecuting)
            {
                errorCode = "PlanExecuting";
                errorMessage = "该预检方案正在执行中，请勿重复提交。";
                return false;
            }

            PruneExpiredLocked(now);
            entry.IsExecuting = true;
            stored = entry.Stored;
            return true;
        }
    }

    public bool UpdateConflictDecisions(
        string? planToken,
        long currentConfigRevision,
        Func<string, int?>? resolveDocumentRevision,
        IReadOnlyDictionary<string, string> decisions,
        out GroupSubmissionStoredPlan? updated,
        out string? errorCode,
        out string? errorMessage)
    {
        updated = null;
        errorCode = null;
        errorMessage = null;

        if (string.IsNullOrWhiteSpace(planToken))
        {
            errorCode = "PlanNotFound";
            errorMessage = "缺少有效的预检方案令牌（planToken）。";
            return false;
        }
        if (decisions is null || decisions.Count == 0)
        {
            errorCode = "InvalidDecision";
            errorMessage = "请至少提供一个冲突授权决定。";
            return false;
        }

        var key = planToken.Trim();
        var now = _utcNow();
        lock (_gate)
        {
            if (!_entries.TryGetValue(key, out var entry))
            {
                PruneExpiredLocked(now);
                errorCode = "PlanNotFound";
                errorMessage = "预检方案不存在、已消费或已失效，请重新预检。";
                return false;
            }
            if (now >= entry.Stored.ExpiresAtUtc)
            {
                if (!entry.IsExecuting)
                    _entries.Remove(key);
                PruneExpiredLocked(now);
                errorCode = "PlanExpired";
                errorMessage = "预检方案已过期，请重新预检。";
                return false;
            }
            if (entry.Stored.ConfigurationRevision != currentConfigRevision ||
                resolveDocumentRevision?.Invoke(entry.Stored.DocumentId) != entry.Stored.DocumentRevision)
            {
                errorCode = "PlanStale";
                errorMessage = "配置或绑定文档已变更，预检方案已失效，请重新预检。";
                return false;
            }
            if (entry.IsExecuting)
            {
                errorCode = "PlanExecuting";
                errorMessage = "该预检方案正在执行中，无法修改授权决定。";
                return false;
            }

            var itemsById = entry.Stored.Plan.Items.ToDictionary(i => i.BusinessId, StringComparer.Ordinal);
            var merged = new Dictionary<string, string>(
                entry.Stored.ConflictDecisions ?? new Dictionary<string, string>(StringComparer.Ordinal),
                StringComparer.Ordinal);

            foreach (var (rawId, rawDecision) in decisions)
            {
                var id = rawId?.Trim() ?? string.Empty;
                var decision = rawDecision?.Trim().ToLowerInvariant() ?? string.Empty;
                if (decision is not ("overwrite" or "skip"))
                {
                    errorCode = "InvalidDecision";
                    errorMessage = $"业务「{id}」的授权决定无效（仅允许 overwrite 或 skip）。";
                    return false;
                }
                if (!itemsById.TryGetValue(id, out var item))
                {
                    errorCode = "ItemNotFound";
                    errorMessage = $"预检方案中找不到业务「{id}」。";
                    return false;
                }
                if (!IsAuthorizableConflictItem(item, out var rejectMessage))
                {
                    errorCode = "NotAuthorizable";
                    errorMessage = rejectMessage;
                    return false;
                }
                merged[id] = decision;
            }

            entry.Stored = entry.Stored with { ConflictDecisions = merged };
            updated = entry.Stored;
            return true;
        }
    }

    public static bool IsAuthorizableConflictItem(GroupSubmissionPlanItem item, out string rejectMessage)
    {
        if (!string.Equals(item.Status, "conflict", StringComparison.Ordinal) ||
            !string.Equals(item.Action, "ask_overwrite", StringComparison.Ordinal))
        {
            rejectMessage = $"业务「{item.BusinessName}」当前状态为 {item.Status}（{item.Action}），仅允许对可交互确认的冲突项授权。";
            return false;
        }
        if (item.Existing?.HasFormula == true)
        {
            rejectMessage = $"业务「{item.BusinessName}」目标格包含公式，严禁授权覆盖。";
            return false;
        }
        if (!string.Equals(item.Permission?.Status, "writable", StringComparison.Ordinal))
        {
            rejectMessage = $"业务「{item.BusinessName}」目标格无实时可写权限，严禁授权覆盖。";
            return false;
        }
        if (item.Target is null || string.IsNullOrWhiteSpace(item.OriginalFingerprint) || string.IsNullOrWhiteSpace(item.SourceValue?.Text))
        {
            rejectMessage = $"业务「{item.BusinessName}」缺少目标坐标、指纹或待填数值，无法授权覆盖。";
            return false;
        }
        rejectMessage = string.Empty;
        return true;
    }

    public bool Consume(string? planToken)
    {
        if (string.IsNullOrWhiteSpace(planToken))
            return false;

        lock (_gate)
        {
            return _entries.Remove(planToken.Trim());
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
