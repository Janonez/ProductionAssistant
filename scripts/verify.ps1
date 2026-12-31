[CmdletBinding()]
param(
    [switch]$SkipRestore,
    [switch]$SyncRelease
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$prototype = Join-Path $root 'src\ProductionAssistant.Web'
$tencent = Join-Path $root 'src\ProductionAssistant.Assets\TencentSheet'
$desktop = Join-Path $root 'src\ProductionAssistant.Desktop'
$debugPublish = Join-Path $root 'deployments\development'
$releasePublish = Join-Path $root 'deployments\production'
$env:npm_config_cache = Join-Path $root '.npm-cache'
$previousNodePath = $env:NODE_PATH

function Assert-NativeSuccess([string]$operation) {
    if ($LASTEXITCODE -ne 0) { throw "$operation failed with exit code $LASTEXITCODE." }
}

Push-Location $root
try {
    pwsh -NoProfile -File scripts/test-teable-schema.ps1
    Assert-NativeSuccess 'Teable schema plan checks'
    pwsh -NoProfile -File scripts/test-teable-data.ps1
    Assert-NativeSuccess 'Teable data conversion checks'
    pwsh -NoProfile -File scripts/test-teable-views.ps1
    Assert-NativeSuccess 'Teable view conversion checks'
    if (-not $SkipRestore) {
        Push-Location $prototype
        try { npm.cmd ci; Assert-NativeSuccess 'Prototype npm ci' } finally { Pop-Location }
        Push-Location $tencent
        try { npm.cmd ci --ignore-scripts; Assert-NativeSuccess 'TencentSheet npm ci' } finally { Pop-Location }
        Push-Location $desktop
        try { npm.cmd ci --ignore-scripts; Assert-NativeSuccess 'Desktop npm ci' } finally { Pop-Location }
        npm.cmd --prefix $desktop run prepare:electron-runtime
        Assert-NativeSuccess 'Electron Runtime preparation'
        dotnet restore src\ProductionAssistant.Sidecar\ProductionAssistant.Sidecar.csproj -p:Platform=x64 -r win-x64
        Assert-NativeSuccess 'Sidecar restore'
        dotnet restore tests\ProductionAssistant.Tests\ProductionAssistant.Tests.csproj -p:Platform=x64 -r win-x64
        Assert-NativeSuccess 'Tests restore'
    }

    # Also check reused dependencies when -SkipRestore is explicitly requested.
    if ($SkipRestore) {
        npm.cmd --prefix $desktop run prepare:electron-runtime
        Assert-NativeSuccess 'Electron Runtime preparation'
    }

    # Tests outside the asset package use the same locked Playwright installation.
    $env:NODE_PATH = Join-Path $tencent 'node_modules'
    node tests/tencent-sheet/check-frame-detached.cjs
    Assert-NativeSuccess 'TencentSheet detached frame checks'
    node tests/tencent-sheet/check-save-confirmation.cjs
    Assert-NativeSuccess 'TencentSheet save confirmation checks'
    node tests/tencent-sheet/check-session.cjs
    Assert-NativeSuccess 'TencentSheet session contract checks'
    node tests/tencent-sheet/check-grid-snapshot.cjs
    Assert-NativeSuccess 'TencentSheet read-only grid snapshot checks'
    node tests/tencent-sheet/check-position-engine.cjs
    Assert-NativeSuccess 'TencentSheet position engine checks'
    node tests/tencent-sheet/check-position-recorder.cjs
    Assert-NativeSuccess 'TencentSheet position recorder checks'
    node tests/tencent-sheet/check-preflight-inspector.cjs
    Assert-NativeSuccess 'TencentSheet preflight inspector checks'
    node tests/tencent-sheet/check-write-engine.cjs
    Assert-NativeSuccess 'TencentSheet write engine checks'
    node tests/report-center/check-finereport-runner.cjs
    Assert-NativeSuccess 'FineReport runner pure helper checks'

    Push-Location $prototype
    try {
        npm.cmd run lint:font-weights
        Assert-NativeSuccess 'Prototype font-weight lint'
        npm.cmd test
        Assert-NativeSuccess 'Prototype tests'
        npm.cmd run build
        Assert-NativeSuccess 'Prototype build'
    } finally { Pop-Location }

    node tests/tencent-sheet/check-ui.cjs
    Assert-NativeSuccess 'TencentSheet UI browser checks'

    Push-Location $desktop
    try {
        npm.cmd test
        Assert-NativeSuccess 'Desktop tests'
    } finally { Pop-Location }


    dotnet build src\ProductionAssistant.Sidecar\ProductionAssistant.Sidecar.csproj -c Release -p:Platform=x64 --no-restore
    Assert-NativeSuccess 'Sidecar Release build'
    dotnet build tests\ProductionAssistant.Tests\ProductionAssistant.Tests.csproj -c Release -p:Platform=x64 --no-restore
    Assert-NativeSuccess 'Tests Release build'
    dotnet test tests\ProductionAssistant.Tests\ProductionAssistant.Tests.csproj `
        -c Release -p:Platform=x64 --no-build
    Assert-NativeSuccess 'xUnit tests'

    if (Test-Path -LiteralPath $debugPublish) {
        Remove-Item -LiteralPath $debugPublish -Recurse -Force
    }
    dotnet publish src\ProductionAssistant.Sidecar\ProductionAssistant.Sidecar.csproj `
        -c Release -p:Platform=x64 -r win-x64 --self-contained true -p:RuntimeEnvironment=Development --no-restore -o $debugPublish
    Assert-NativeSuccess 'Development Sidecar publish'
    node (Join-Path $desktop 'scripts\prepare-renderer.js') (Join-Path $prototype 'dist') (Join-Path $debugPublish 'Assets\Prototype')
    Assert-NativeSuccess 'Development immutable Renderer publish'
    pwsh -NoProfile -File scripts/create-launcher.ps1 -Environment Development -DeploymentDir $debugPublish
    Assert-NativeSuccess 'Development launcher creation'
    node scripts\check-electron-published-resources.cjs Development $debugPublish
    Assert-NativeSuccess 'Development published resources check'

    if ($SyncRelease) {
        if (Test-Path -LiteralPath $releasePublish) {
            Remove-Item -LiteralPath $releasePublish -Recurse -Force
        }
        dotnet publish src\ProductionAssistant.Sidecar\ProductionAssistant.Sidecar.csproj `
            -c Release -p:Platform=x64 -r win-x64 --self-contained true -p:RuntimeEnvironment=Production --no-restore -o $releasePublish
        Assert-NativeSuccess 'Release Sidecar publish'
        node (Join-Path $desktop 'scripts\prepare-renderer.js') (Join-Path $prototype 'dist') (Join-Path $releasePublish 'Assets\Prototype')
        Assert-NativeSuccess 'Release immutable Renderer publish'
        pwsh -NoProfile -File scripts/create-launcher.ps1 -Environment Production -DeploymentDir $releasePublish
        Assert-NativeSuccess 'Release launcher creation'
        node scripts\check-electron-published-resources.cjs Production $releasePublish
        Assert-NativeSuccess 'Release published resources check'
    }
}
finally {
    $env:NODE_PATH = $previousNodePath
    Pop-Location
}
