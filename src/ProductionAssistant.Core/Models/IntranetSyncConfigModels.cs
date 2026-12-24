namespace ProductionAssistant.Models;

public sealed class IntranetSyncConfig
{
    public int Version { get; set; } = 1;
    public Dictionary<string, IntranetSyncBusinessConfig> Businesses { get; set; } = new(StringComparer.Ordinal);
}

public sealed class IntranetSyncBusinessConfig
{
    public bool Enabled { get; set; } = true;
    public string DisplayName { get; set; } = string.Empty;
    public IntranetSyncTargetConfig Target { get; set; } = new();
    public IntranetSyncDateRule DateRule { get; set; } = new();
    public IntranetSyncWritePolicy WritePolicy { get; set; } = new();
    public List<IntranetSyncFieldMapping> Fields { get; set; } = [];
}

public sealed class IntranetSyncTargetConfig
{
    public List<string> ReportPath { get; set; } = [];
    public string EntryId { get; set; } = string.Empty;
    public string DateWidget { get; set; } = "REPORTDATE";
    public string QueryButton { get; set; } = "#fr-btn-FORMSUBMIT0";
    public string SubmitButton { get; set; } = "#fr-btn-Submit";
}

public sealed class IntranetSyncDateRule
{
    public int OffsetDays { get; set; }
}

public sealed class IntranetSyncWritePolicy
{
    public bool SkipIfUnchanged { get; set; } = true;
}

public sealed class IntranetSyncFieldMapping
{
    public string Cell { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public string Source { get; set; } = string.Empty;
    public string? Format { get; set; }
    public string OnEmpty { get; set; } = "keep";
}
