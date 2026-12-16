# Offline tests for the regional bootstrap used by model infrastructure workflows.
$ErrorActionPreference = 'Stop'
$LASTEXITCODE = 0
. "$PSScriptRoot/../model-infrastructure.ps1"

$deployed = $false
$region = 'swedencentral'
$target = '[]'
function az {
    $call = $args -join ' '
    if ($call -like 'deployment group list *') {
        if ($deployed) {
            return @('llm-gemma-dev', 'video-musetalk-dev', 'llm-qwen4-dev')
        }
        return
    }
    if ($call -like 'deployment group show *-n video-musetalk-weights-dev *' -or $call -like 'deployment group show *-n llm-qwen4-weights-dev *') {
        return '{"storageAccountName":{"value":"uk"},"storageLocation":{"value":"uksouth"}}'
    }
    if ($call -like 'deployment group show *-n video-musetalk-dev *' -or $call -like 'deployment group show *-n llm-qwen4-dev *') {
        return ($failed | ConvertTo-Json)
    }
    if ($call -like 'storage directory exists --account-name uk --share-name weights --name v1/_ready *') {
        return $marker
    }
    if ($call -like 'deployment group show *') {
        return (@{
            region = $region
            outputs = @{
                deployedImage = @{ value = 'registry/gemma@sha256:abc' }
                deployedWeightsAccount = @{ value = 'sweden' }
                deployedWeightsVersion = @{ value = 'v1' }
                containerAppName = @{ value = 'project-dev-gem-wam3c7' }
            }
        } | ConvertTo-Json -Depth 5)
    }
    if ($call -like 'containerapp list *') {
        return $target
    }
    throw "Unexpected CLI command $call"
}

$bootstrap = 'mcr.microsoft.com/k8se/quickstart:latest'
$first = Get-ModelInfrastructurePlan group llm-gemma-dev uksouth uk
if ($first.Skip -or $first.Image -ne $bootstrap -or $first.Deployment -ne 'llm-gemma-dev') {
    throw 'New environments should bootstrap normally.'
}
$deployed = $true
$same = Get-ModelInfrastructurePlan group llm-gemma-dev swedencentral sweden
if ($same.Image -ne 'registry/gemma@sha256:abc' -or $same.Version -ne 'v1' -or $same.Account -ne 'sweden') {
    throw 'An infrastructure rerun must preserve the previous inference image and weights.'
}
try {
    Get-ModelInfrastructurePlan group llm-gemma-dev swedencentral other
    throw 'Unexpected storage change accepted.'
} catch {
    if ($_.Exception.Message -notlike 'Storage account changed within*') {
        throw
    }
}
$target = '[{"name":"project-dev-gem-wam3c7","region":"Sweden Central"}]'
$migration = Get-ModelInfrastructurePlan group llm-gemma-dev uksouth uk
if ($migration.Skip -or $migration.Image -ne $bootstrap -or $migration.Account -ne 'uk' -or
    $migration.Version -or $migration.Deployment -ne 'llm-gemma-dev-stage-uksouth') {
    throw 'Region change must isolate the new app from the previous image, weights and endpoint.'
}
$video = Get-ModelInfrastructurePlan group llm-gemma-dev uksouth
if ($video.Account -or $video.Version) {
    throw 'Optional weights must stay empty before Sync in a new region.'
}
$target = '[{"name":"project-dev-gem-xyz123","region":"UK South"}]'
$existing = Get-ModelInfrastructurePlan group llm-gemma-dev uksouth uk
if (!$existing.Skip) {
    throw 'A repeat or return migration must not replace a target app with a bootstrap.'
}
$failed = @{
    region = 'uksouth'
    state = 'Failed'
    outputs = $null
    image = 'registry/text-to-video/musetalk@sha256:' + ('a' * 64)
    account = 'uk'
    version = 'v1'
    workload = 'project'
    environment = 'dev'
}
$target = @(
    @{ name = 'project-dev-mt-abc123'; region = 'UK South'; image = $failed.image; version = 'v1' }
    @{ name = 'project-dev-mt-def456'; region = 'Sweden Central'; image = $failed.image; version = 'v1' }
) | ConvertTo-Json
$marker = 'true'
$retry = Get-ModelInfrastructurePlan group video-musetalk-dev uksouth
if ($retry.Skip -or $retry.Image -ne $failed.image -or $retry.Account -ne 'uk' -or
    $retry.Version -ne 'v1' -or $retry.Deployment -ne 'video-musetalk-dev') {
    throw 'Retry must preserve the target image and use the verified regional weights.'
}
function Assert-RecoveryBlocked([string] $Expected) {
    try {
        Get-ModelInfrastructurePlan group video-musetalk-dev uksouth
        throw 'Unsafe retry accepted.'
    } catch {
        if ($_.Exception.Message -notlike $Expected) {
            throw
        }
    }
}
$marker = 'false'
Assert-RecoveryBlocked 'Weights * incomplete*'
$marker = 'true'
$failed.account = 'sweden'
Assert-RecoveryBlocked 'Cannot verify the regional weights*'
$failed.account = 'uk'
$failed.version = 'v2'
Assert-RecoveryBlocked 'Cannot verify the failed*'
$failed.version = 'v1'
$failed.image = $bootstrap
Assert-RecoveryBlocked 'Missing region or image*'

$failed.version = ''
$target = '[]'
$retry = Get-ModelInfrastructurePlan group llm-qwen4-dev uksouth uk
if (!$retry.RetryBootstrap -or $retry.Skip -or $retry.Image -ne $bootstrap -or $retry.Account -ne 'uk' -or $retry.Deployment -ne 'llm-qwen4-dev') {
    throw 'An environment failure before app creation must allow the original bootstrap to retry.'
}
$target = @(
    @{ name = 'project-dev-qwe-abc123'; region = 'UK South'; images = @($bootstrap) }
    @{ name = 'project-dev-gem-abc123'; region = 'UK South'; images = @('registry/gemma') }
    @{ name = 'project-dev-qwe-xyz789'; region = 'Sweden Central'; images = @('registry/qwen4') }
) | ConvertTo-Json
$partial = Get-ModelInfrastructurePlan group llm-qwen4-dev uksouth uk
if ($partial.Skip -or $partial.Image -ne $bootstrap) {
    throw 'An existing bootstrap in the target region should be retryable.'
}
foreach ($inventory in @($target.Replace($bootstrap, 'registry/qwen4'), '')) {
    $target = $inventory
    try {
        Get-ModelInfrastructurePlan group llm-qwen4-dev uksouth uk
        throw 'Unsafe Qwen4 bootstrap accepted.'
    } catch {
        if ($_.Exception.Message -notlike 'Refusing to replace*' -and $_.Exception.Message -notlike 'Cannot verify the app inventory*') {
            throw
        }
    }
}
$failed.image = 'registry/llm/qwen4@sha256:' + ('b' * 64)
$failed.version = 'v1'
$target = '[{"name":"project-dev-gem-abc123","region":"UK South"},{"name":"project-dev-qwe-xyz789","region":"Sweden Central"}]'
$recreated = Get-ModelInfrastructurePlan group llm-qwen4-dev uksouth uk
if (!$recreated.RetryBootstrap -or $recreated.Image -ne $bootstrap -or $recreated.Version -or $recreated.Account -ne 'uk') {
    throw 'A deleted regional app must allow a fresh bootstrap after a failed release.'
}
$live = @{ name = 'project-dev-qwe-abc123'; region = 'UK South'; images = @($failed.image); image = $failed.image; version = 'v1' }
$target = ConvertTo-Json -InputObject @($live)
$retry = Get-ModelInfrastructurePlan group llm-qwen4-dev uksouth uk
if ($retry.RetryBootstrap -or $retry.Image -ne $failed.image -or $retry.Version -ne 'v1') {
    throw 'An existing Qwen4 release must keep its image and weights.'
}
foreach ($inventory in @($target.Replace('v1', 'v2'), $target.Replace('registry/', 'another/'), 'null', '')) {
    $target = $inventory
    try {
        Get-ModelInfrastructurePlan group llm-qwen4-dev uksouth uk
        throw 'Unsafe failed release recovery accepted.'
    } catch {
        if ($_.Exception.Message -notlike 'Cannot verify*') {
            throw
        }
    }
}
Write-Host 'Model infrastructure checks passed.'
