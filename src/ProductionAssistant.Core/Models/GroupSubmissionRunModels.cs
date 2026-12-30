using System.Text.Json.Serialization;

namespace ProductionAssistant.Models;

public sealed record GroupSubmissionExecuteRunRequest(
    string PlanToken,
    Dictionary<string, string>? ConflictDecisions = null);

public sealed record GroupSubmissionAuthorizeConflictRequest(
    string? PlanToken = null,
    string? RunId = null,
    string? BusinessId = null,
    string? Decision = null,
    Dictionary<string, string>? Decisions = null);

public sealed record GroupSubmissionRunSummary(
    int Total,
    int Attempted,
    int Completed,
    int AlreadySame,
    int ConflictPending,
    int ConflictSkipped,
    int MissingData,
    int Blocked,
    int Failed,
    int Uncertain);

public sealed record GroupSubmissionRunDiagnostics(
    bool ClosedPreviewWindow);

public sealed record GroupSubmissionFailureAttribution(
    string[] PendingVerificationItems,
    string[] NotWrittenItems,
    string[] PreWriteFailedItems,
    string SummaryText);

public sealed record GroupSubmissionRunItem(
    string BusinessId,
    string BusinessName,
    string Status,
    string? ConflictDecision,
    string? AuthorizedAt,
    string? ValueText,
    double? NumericValue,
    GroupSubmissionPlanTarget? Target,
    GroupSubmissionPlanExistingCell? ExistingBefore,
    GroupSubmissionPlanExistingCell? VerifiedAfter,
    string? OriginalFingerprint,
    string? WriteStage,
    string? ErrorCode,
    string? ErrorMessage,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RawErrorCode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RawErrorMessage = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? RecoveredByReadback = null);

public sealed record GroupSubmissionRunAttempt(
    int AttemptIndex,
    string StartedAt,
    string FinishedAt,
    string TriggerReason,
    string[] WrittenItems,
    string[] PendingItems,
    GroupSubmissionBlockingError? BlockingError = null);

public sealed record GroupSubmissionRunRecord(
    string RunId,
    string PlanToken,
    long ConfigurationRevision,
    string DocumentId,
    int DocumentRevision,
    string? DocumentUrl,
    string? DocumentName,
    string TargetDate,
    string BusinessDateMode,
    string ConflictPolicy,
    string Trigger,
    string Status,
    string StartedAt,
    string FinishedAt,
    GroupSubmissionBlockingError? BlockingError,
    GroupSubmissionRunSummary Summary,
    GroupSubmissionRunDiagnostics Diagnostics,
    GroupSubmissionRunItem[] Items,
    string? UpdatedAt = null,
    string? NextRetryAt = null,
    GroupSubmissionRunAttempt[]? Attempts = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GroupSubmissionFailureAttribution? FailureAttribution = null);

public sealed record GroupSubmissionAuthorizeConflictResult(
    string Mode,
    string? PlanToken,
    string? RunId,
    Dictionary<string, string> ConflictDecisions,
    GroupSubmissionRunRecord? Run);
