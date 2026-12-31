using System.Text.RegularExpressions;

namespace ProductionAssistant.Data;

/// <summary>Provider-agnostic error sanitization helper that redacts credentials and bearer tokens.</summary>
public static class DataErrorSanitizer
{
    private static readonly Regex BearerTokenRegex = new(@"(?i)Bearer\s+\S+", RegexOptions.Compiled);
    private static readonly Regex TeableTokenRegex = new(@"\bteable_[A-Za-z0-9_\-]+\b", RegexOptions.Compiled);

    public static string Sanitize(string message, string? secret)
    {
        if (string.IsNullOrWhiteSpace(message)) return "数据库请求失败。";
        var sanitized = string.IsNullOrEmpty(secret)
            ? message
            : message.Replace(secret, "***", StringComparison.Ordinal);
        sanitized = BearerTokenRegex.Replace(sanitized, "Bearer ***");
        sanitized = TeableTokenRegex.Replace(sanitized, "***");
        return sanitized;
    }
}
