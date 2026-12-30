using System.Globalization;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

/// <summary>
/// Shared pure cell value normalization and equivalence comparer used by preflight and D3.2 reconciliation.
/// </summary>
public static class GroupSubmissionCellValueComparer
{
    public const double EquivalenceTolerance = 1e-6;

    public static string NormalizeCellText(string? text)
    {
        if (string.IsNullOrEmpty(text))
            return string.Empty;

        return text
            .Replace("\u200B", string.Empty, StringComparison.Ordinal)
            .Replace("\u200C", string.Empty, StringComparison.Ordinal)
            .Replace("\u200D", string.Empty, StringComparison.Ordinal)
            .Replace("\uFEFF", string.Empty, StringComparison.Ordinal)
            .Replace('\u00A0', ' ')
            .Trim();
    }

    public static bool TryParseFiniteNumber(string? text, out double value)
    {
        value = 0d;
        if (string.IsNullOrWhiteSpace(text))
            return false;

        var trimmed = text
            .Replace("\u200B", string.Empty, StringComparison.Ordinal)
            .Replace("\u200C", string.Empty, StringComparison.Ordinal)
            .Replace("\u200D", string.Empty, StringComparison.Ordinal)
            .Replace("\uFEFF", string.Empty, StringComparison.Ordinal)
            .Replace("\u00A0", string.Empty, StringComparison.Ordinal)
            .Trim();
        if (trimmed.Length == 0)
            return false;

        // Accounting zero representation in spreadsheets (e.g., "-", "—", "–").
        if (trimmed is "-" or "—" or "–")
        {
            value = 0d;
            return true;
        }

        const NumberStyles styles = NumberStyles.Float | NumberStyles.AllowThousands;
        if (decimal.TryParse(trimmed, styles, CultureInfo.InvariantCulture, out var decValue))
        {
            value = (double)decValue;
            return double.IsFinite(value);
        }

        return double.TryParse(trimmed, styles, CultureInfo.InvariantCulture, out value) &&
               double.IsFinite(value);
    }

    public static bool MatchesTargetValue(
        double? targetNumber,
        string? targetValueText,
        GroupSubmissionPlanExistingCell? cell)
    {
        if (cell is null || cell.IsEmpty || cell.HasFormula)
            return false;

        var hasNumericTarget = false;
        var numericTarget = 0d;
        if (targetNumber is { } num && double.IsFinite(num))
        {
            hasNumericTarget = true;
            numericTarget = num;
        }
        else if (TryParseFiniteNumber(targetValueText, out var parsedTarget))
        {
            hasNumericTarget = true;
            numericTarget = parsedTarget;
        }

        if (hasNumericTarget)
        {
            if (TryParseFiniteNumber(cell.RawValue, out var existingRaw))
                return Math.Abs(numericTarget - existingRaw) < EquivalenceTolerance;

            if (TryParseFiniteNumber(cell.DisplayText, out var existingDisplay))
                return Math.Abs(numericTarget - existingDisplay) < EquivalenceTolerance;

            return false;
        }

        var normalizedTargetText = NormalizeCellText(targetValueText);
        if (normalizedTargetText.Length == 0)
            return false;

        return string.Equals(normalizedTargetText, NormalizeCellText(cell.RawValue), StringComparison.Ordinal) ||
               string.Equals(normalizedTargetText, NormalizeCellText(cell.DisplayText), StringComparison.Ordinal);
    }

    public static bool MatchesExistingCell(
        GroupSubmissionPlanExistingCell? before,
        GroupSubmissionPlanExistingCell? current)
    {
        if (before is null || current is null)
            return false;

        if (before.HasFormula != current.HasFormula)
            return false;

        if (before.IsEmpty && current.IsEmpty)
            return true;

        if (before.IsEmpty != current.IsEmpty)
            return false;

        if (TryParseCellNumber(before, out var beforeNum) &&
            TryParseCellNumber(current, out var currentNum))
        {
            return Math.Abs(beforeNum - currentNum) < EquivalenceTolerance;
        }

        return string.Equals(NormalizeCellText(before.RawValue), NormalizeCellText(current.RawValue), StringComparison.Ordinal) &&
               string.Equals(NormalizeCellText(before.DisplayText), NormalizeCellText(current.DisplayText), StringComparison.Ordinal);
    }

    private static bool TryParseCellNumber(GroupSubmissionPlanExistingCell cell, out double value)
    {
        if (TryParseFiniteNumber(cell.RawValue, out value))
            return true;

        return TryParseFiniteNumber(cell.DisplayText, out value);
    }
}
