using System.Text.Json.Serialization;

namespace ProductionAssistant.Models;

public sealed record GroupSubmissionPrepareRunRequest(
    string? TargetDate = null,
    string[]? BusinessIds = null,
    string Trigger = "manual",
    string? DocumentId = null);

public sealed record GroupSubmissionBlockingError(
    string Code,
    string Message);

public sealed record GroupSubmissionPlanDocument(
    string? DocumentId,
    int? DocumentRevision,
    string? DocumentUrl,
    string? DocumentName);

public sealed record GroupSubmissionPlanSummary(
    int Total,
    int ReadyToWrite,
    int AlreadySame,
    int ConflictAsk,
    int ConflictSkip,
    int MissingData,
    int Blocked);

public sealed record GroupSubmissionPlanSourceValue(
    string Status,
    double? RawNumber,
    string? Text,
    int RowCount,
    string? Unit = null,
    string? Message = null);

public sealed record GroupSubmissionPlanTarget(
    string? SheetId,
    string? SheetName,
    int? Row,
    int? Col,
    string? Address);

public sealed record GroupSubmissionPlanExistingCell(
    string RawValue,
    string DisplayText,
    bool IsEmpty,
    bool HasFormula);

public sealed record GroupSubmissionPlanPermission(
    string Status,
    string? Code = null,
    string? Reason = null,
    string? Message = null);

public sealed record GroupSubmissionPlanReason(
    string Code,
    string Message);

public sealed record GroupSubmissionPlanItem(
    string BusinessId,
    string BusinessName,
    string Status,
    GroupSubmissionPlanSourceValue? SourceValue,
    GroupSubmissionPlanTarget? Target,
    GroupSubmissionPlanExistingCell? Existing,
    GroupSubmissionPlanPermission? Permission,
    string? OriginalFingerprint,
    string Action,
    GroupSubmissionPlanReason? Reason,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SourceModuleKey = null);

public sealed record GroupSubmissionPrepareRunResult(
    string Status,
    string? PlanToken,
    string? ExpiresAt,
    long ConfigurationRevision,
    string TargetDate,
    string BusinessDateMode,
    string ConflictPolicy,
    string Trigger,
    GroupSubmissionPlanDocument? Document,
    GroupSubmissionBlockingError? BlockingError,
    GroupSubmissionPlanSummary Summary,
    GroupSubmissionPlanItem[] Items);
