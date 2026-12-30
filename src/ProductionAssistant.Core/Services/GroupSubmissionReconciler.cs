using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public enum GroupSubmissionReconciliationOutcome
{
    ConfirmedWritten,
    ConfirmedNotWritten,
    ExternalValueChanged,
    StillUncertain,
}

public sealed record GroupSubmissionReconciliationResult(
    string BusinessId,
    GroupSubmissionReconciliationOutcome Outcome,
    string MappedItemStatus,
    string? MappedErrorCode,
    string BusinessSummaryText,
    GroupSubmissionPlanExistingCell? ObservedCell);

/// <summary>
/// Pure 4-state read-only reconciler for uncertain write items.
/// Never triggers or authorizes automatic write replay.
/// </summary>
public static class GroupSubmissionReconciler
{
    public static GroupSubmissionReconciliationResult ReconcileItem(
        GroupSubmissionRunItem uncertainItem,
        GroupSubmissionPlanItem? currentPlanItem)
    {
        ArgumentNullException.ThrowIfNull(uncertainItem);

        var existingErrorCode = string.IsNullOrWhiteSpace(uncertainItem.ErrorCode)
            ? "WriteStateUncertain"
            : uncertainItem.ErrorCode;

        var cell = currentPlanItem?.Existing;
        if (cell is null)
        {
            return new GroupSubmissionReconciliationResult(
                BusinessId: uncertainItem.BusinessId,
                Outcome: GroupSubmissionReconciliationOutcome.StillUncertain,
                MappedItemStatus: "uncertain",
                MappedErrorCode: existingErrorCode,
                BusinessSummaryText: "暂无法读取目标单元格当前内容，写入结果仍不确定，请人工核实表格后决定是否补填。",
                ObservedCell: null);
        }

        if (!cell.HasFormula &&
            GroupSubmissionCellValueComparer.MatchesTargetValue(
                uncertainItem.NumericValue,
                uncertainItem.ValueText,
                cell))
        {
            return new GroupSubmissionReconciliationResult(
                BusinessId: uncertainItem.BusinessId,
                Outcome: GroupSubmissionReconciliationOutcome.ConfirmedWritten,
                MappedItemStatus: "already_same",
                MappedErrorCode: null,
                BusinessSummaryText: "已核对表格中存在一致数据，无需重复填报。",
                ObservedCell: cell);
        }

        if (cell.HasFormula)
        {
            return new GroupSubmissionReconciliationResult(
                BusinessId: uncertainItem.BusinessId,
                Outcome: GroupSubmissionReconciliationOutcome.ExternalValueChanged,
                MappedItemStatus: "uncertain",
                MappedErrorCode: existingErrorCode,
                BusinessSummaryText: "已核对表格当前包含公式，系统已禁止自动覆盖，请人工核实。",
                ObservedCell: cell);
        }

        if (uncertainItem.ExistingBefore is null)
        {
            return new GroupSubmissionReconciliationResult(
                BusinessId: uncertainItem.BusinessId,
                Outcome: GroupSubmissionReconciliationOutcome.StillUncertain,
                MappedItemStatus: "uncertain",
                MappedErrorCode: existingErrorCode,
                BusinessSummaryText: "缺少写入前的单元格对照记录，无法确认当前状态，请人工核实。",
                ObservedCell: cell);
        }

        if (GroupSubmissionCellValueComparer.MatchesExistingCell(uncertainItem.ExistingBefore, cell))
        {
            return new GroupSubmissionReconciliationResult(
                BusinessId: uncertainItem.BusinessId,
                Outcome: GroupSubmissionReconciliationOutcome.ConfirmedNotWritten,
                MappedItemStatus: "uncertain",
                MappedErrorCode: existingErrorCode,
                BusinessSummaryText: "已核对表格当前仍未写入，系统已禁止自动重放，请人工核实后在桌面端补填。",
                ObservedCell: cell);
        }

        return new GroupSubmissionReconciliationResult(
            BusinessId: uncertainItem.BusinessId,
            Outcome: GroupSubmissionReconciliationOutcome.ExternalValueChanged,
            MappedItemStatus: "uncertain",
            MappedErrorCode: existingErrorCode,
            BusinessSummaryText: "已核对表格当前存在其他内容，系统已禁止自动覆盖，请人工核实。",
            ObservedCell: cell);
    }

    public static GroupSubmissionRunItem ApplyReconciliation(
        GroupSubmissionRunItem uncertainItem,
        GroupSubmissionReconciliationResult result)
    {
        ArgumentNullException.ThrowIfNull(uncertainItem);
        ArgumentNullException.ThrowIfNull(result);

        if (result.Outcome == GroupSubmissionReconciliationOutcome.ConfirmedWritten)
        {
            return uncertainItem with
            {
                Status = "already_same",
                VerifiedAfter = result.ObservedCell,
                ErrorCode = null,
                ErrorMessage = result.BusinessSummaryText,
            };
        }

        return uncertainItem with
        {
            Status = "uncertain",
            VerifiedAfter = result.ObservedCell ?? uncertainItem.VerifiedAfter,
            ErrorCode = result.MappedErrorCode,
            ErrorMessage = result.BusinessSummaryText,
        };
    }
}
