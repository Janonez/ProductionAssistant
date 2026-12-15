[CmdletBinding()]
param(
    [string]$DataFile = "",
    [string[]]$TargetDate = @(),
    [string[]]$RunId = @(),
    [switch]$Apply,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$normalizedDates = @($TargetDate | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim() })
$normalizedRunIds = @($RunId | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim() })

if ($normalizedDates.Count -eq 0 -and $normalizedRunIds.Count -eq 0) {
    Write-Error "必须至少指定 -TargetDate 或 -RunId 其中之一，严禁无条件清空全部运行记录。"
    exit 1
}

if ([string]::IsNullOrWhiteSpace($DataFile)) {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        Write-Error "无法确定 LOCALAPPDATA 路径，请显式传入 -DataFile。"
        exit 1
    }
    $DataFile = Join-Path $env:LOCALAPPDATA "ProductionAssistant\Development\group-submission-runs.json"
}

$resolvedPath = [System.IO.Path]::GetFullPath($DataFile)
$productionDefaultPath = if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    [System.IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA "ProductionAssistant\group-submission-runs.json"))
} else {
    ""
}

# 安全护栏 1：正式目录硬拦截（必须位于 \Development\ 下，且绝不允许命中正式库路径）
if (($resolvedPath -notmatch "(?i)[\\/]Development[\\/]") -or
    (-not [string]::IsNullOrWhiteSpace($productionDefaultPath) -and
     [string]::Equals($resolvedPath, $productionDefaultPath, [System.StringComparison]::OrdinalIgnoreCase))) {
    Write-Error "安全拦截：拒绝操作非开发目录或正式运行记录文件：$resolvedPath"
    exit 1
}

if (-not (Test-Path -LiteralPath $resolvedPath -PathType Leaf)) {
    Write-Host "未找到运行记录文件：$resolvedPath（无需清理）"
    exit 0
}

# 安全护栏 2：进程占用检测（-Apply 时防止运行中的开发态 Sidecar 内存回写覆盖）
if ($Apply -and -not $Force) {
    $runningSidecar = Get-Process -Name "ProductionAssistant.Sidecar" -ErrorAction SilentlyContinue
    if ($runningSidecar) {
        Write-Error "检测到 ProductionAssistant.Sidecar 正在运行，请先关闭开发态应用后再执行 -Apply（或显式传入 -Force）。"
        exit 1
    }
}

$rawJson = Get-Content -LiteralPath $resolvedPath -Raw -Encoding UTF8
if ([string]::IsNullOrWhiteSpace($rawJson)) {
    Write-Host "运行记录文件为空：$resolvedPath"
    exit 0
}

$parsed = $rawJson | ConvertFrom-Json -ErrorAction Stop
$isWrappedRuns = $false
$records = @()

if ($parsed -is [System.Array]) {
    $records = @($parsed)
} elseif ($null -ne $parsed -and $parsed.PSObject.Properties["runs"] -and $parsed.runs -is [System.Array]) {
    $isWrappedRuns = $true
    $records = @($parsed.runs)
} elseif ($null -ne $parsed) {
    $records = @($parsed)
}

$dateSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
foreach ($d in $normalizedDates) { [void]$dateSet.Add($d) }
$runIdSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
foreach ($r in $normalizedRunIds) { [void]$runIdSet.Add($r) }

$toDelete = New-Object System.Collections.Generic.List[object]
$remaining = New-Object System.Collections.Generic.List[object]

foreach ($item in $records) {
    $itemDate = [string]($item.targetDate)
    $itemRunId = [string]($item.runId)
    $matchDate = ($dateSet.Count -gt 0) -and (-not [string]::IsNullOrWhiteSpace($itemDate)) -and $dateSet.Contains($itemDate)
    $matchRunId = ($runIdSet.Count -gt 0) -and (-not [string]::IsNullOrWhiteSpace($itemRunId)) -and $runIdSet.Contains($itemRunId)
    if ($matchDate -or $matchRunId) {
        $toDelete.Add($item)
    } else {
        $remaining.Add($item)
    }
}

if ($toDelete.Count -eq 0) {
    Write-Host "没有匹配到待删除的运行记录（文件：$resolvedPath，总记录数：$($records.Count)）。"
    exit 0
}

Write-Host "匹配到 $($toDelete.Count) 条待删除运行记录（总记录数：$($records.Count)）："
$toDelete | Select-Object `
    @{ Name = "RunId"; Expression = { $_.runId } }, `
    @{ Name = "TargetDate"; Expression = { $_.targetDate } }, `
    @{ Name = "Trigger"; Expression = { $_.trigger } }, `
    @{ Name = "Status"; Expression = { $_.status } }, `
    @{ Name = "FinishedAt"; Expression = { $_.finishedAt } } | Format-Table -AutoSize | Out-String | Write-Host

if (-not $Apply) {
    Write-Host "[DryRun] 未修改原文件。确认无误后请附加 -Apply 参数执行删除。"
    exit 0
}

# 安全护栏 3：写前自动备份 + 临时文件校验 + 原子替换
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupPath = "$resolvedPath.bak.$timestamp"
Copy-Item -LiteralPath $resolvedPath -Destination $backupPath -Force

$remainingArray = @($remaining.ToArray())
if ($isWrappedRuns) {
    $parsed.runs = $remainingArray
    $outputJson = $parsed | ConvertTo-Json -Depth 32
} else {
    $outputJson = ConvertTo-Json -InputObject $remainingArray -Depth 32
}

$parentDir = Split-Path -Path $resolvedPath -Parent
$tempPath = Join-Path $parentDir ("group-submission-runs.tmp." + [System.Guid]::NewGuid().ToString("N") + ".json")

try {
    [System.IO.File]::WriteAllText($tempPath, $outputJson, [System.Text.UTF8Encoding]::new($false))
    $verified = [System.IO.File]::ReadAllText($tempPath, [System.Text.UTF8Encoding]::new($false)) | ConvertFrom-Json -ErrorAction Stop
    if (-not $isWrappedRuns -and $null -eq $verified -and $remainingArray.Count -gt 0) {
        throw "临时 JSON 校验失败：序列化结果为空。"
    }
    Move-Item -LiteralPath $tempPath -Destination $resolvedPath -Force
} finally {
    if (Test-Path -LiteralPath $tempPath -PathType Leaf) {
        Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "已删除 $($toDelete.Count) 条测试运行记录，保留 $($remainingArray.Count) 条。"
Write-Host "备份文件：$backupPath"
