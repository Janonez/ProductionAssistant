[CmdletBinding()]
param(
    [ValidateSet('Development', 'Production')]
    [string]$Environment = 'Development',

    [string]$DeploymentDir,

    [switch]$InstallStartMenu
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$desktopDir = Join-Path $root 'src\ProductionAssistant.Desktop'
$electronExe = Join-Path $desktopDir 'node_modules\electron\dist\electron.exe'

if (-not (Test-Path -LiteralPath $electronExe -PathType Leaf)) {
    throw "未找到 Electron 运行时：$electronExe。请先运行 npm.cmd --prefix src\ProductionAssistant.Desktop run prepare:electron-runtime。"
}

if ([string]::IsNullOrWhiteSpace($DeploymentDir)) {
    $DeploymentDir = Join-Path $root (Join-Path 'deployments' $Environment.ToLowerInvariant())
}

if (-not (Test-Path -LiteralPath $DeploymentDir -PathType Container)) {
    throw "未找到发布目录：$DeploymentDir。"
}

$resolvedDeploymentDir = (Resolve-Path -LiteralPath $DeploymentDir).Path
$displayName = if ($Environment -eq 'Production') { 'Metis' } else { 'Metis（测试版）' }
$shortcutFileName = "$displayName.lnk"

$deploymentIcon = Join-Path $resolvedDeploymentDir 'Assets\production-assistant-logo.ico'
$fallbackIcon = Join-Path $root 'src\ProductionAssistant.Assets\production-assistant-logo.ico'
$iconPath = if (Test-Path -LiteralPath $deploymentIcon -PathType Leaf) { $deploymentIcon } else { $fallbackIcon }

$arguments = "`"$desktopDir`" --environment $Environment --deployment `"$resolvedDeploymentDir`""
$shell = New-Object -ComObject WScript.Shell

function Write-LauncherShortcut([string]$targetDir) {
    if (-not (Test-Path -LiteralPath $targetDir -PathType Container)) {
        New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    }
    $shortcutPath = Join-Path $targetDir $shortcutFileName
    $tempPath = Join-Path $targetDir ('.launcher-' + [guid]::NewGuid().ToString('N') + '.lnk')
    try {
        $shortcut = $shell.CreateShortcut($tempPath)
        $shortcut.TargetPath = $electronExe
        $shortcut.Arguments = $arguments
        $shortcut.WorkingDirectory = $desktopDir
        if (Test-Path -LiteralPath $iconPath -PathType Leaf) {
            $shortcut.IconLocation = "$iconPath,0"
        }
        $shortcut.Description = $displayName
        $shortcut.Save()
        Move-Item -LiteralPath $tempPath -Destination $shortcutPath -Force
    }
    finally {
        if (Test-Path -LiteralPath $tempPath -PathType Leaf) {
            Remove-Item -LiteralPath $tempPath -Force
        }
    }
    return $shortcutPath
}

$created = @()
$created += Write-LauncherShortcut $resolvedDeploymentDir

if ($InstallStartMenu) {
    $startMenuPrograms = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    $created += Write-LauncherShortcut $startMenuPrograms
}

foreach ($item in $created) {
    Write-Output "Created launcher: $item"
}
