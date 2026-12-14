param(
    [Parameter(Mandatory)][ValidateSet('dev', 'test')][string] $EnvironmentName,
    [Parameter(Mandatory)][ValidateSet('Wan21', 'SelfForcing', 'LTX2', 'LongCat', 'MuseTalk')][string] $Model,
    [Parameter(Mandatory)][ValidateSet('start', 'stop', 'deactivate', 'restart', 'status')][string] $Action,
    [string] $ResourceGroup
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$id = if ($Model -eq 'Wan21') {
    'wan21'
} elseif ($Model -eq 'MuseTalk') {
    'musetalk'
} elseif ($Model -eq 'LongCat') {
    'longcat'
} elseif ($Model -eq 'LTX2') {
    'ltx2'
} else {
    'self-forcing'
}
$settings = (Get-Content "infra/TextToVideo/$Model/parameters.$EnvironmentName.json" -Raw | ConvertFrom-Json).parameters
if ([string]::IsNullOrWhiteSpace($ResourceGroup)) {
    $ResourceGroup = "rg-$($settings.workloadName.value)-$EnvironmentName"
}
$appName = az deployment group show -g $ResourceGroup -n "video-$id-$EnvironmentName" --query properties.outputs.containerAppName.value -o tsv
if ([string]::IsNullOrWhiteSpace($appName)) {
    throw 'Run the model infrastructure or release workflow first.'
}
$appId = az containerapp show -g $ResourceGroup -n $appName --query id -o tsv
if ([string]::IsNullOrWhiteSpace($appId)) {
    throw 'Could not resolve the model Container App.'
}
$url = "https://management.azure.com$appId"
$deleteWeights = $Action -eq 'deactivate'
$actions = if ($deleteWeights) {
    @('stop')
} elseif ($Action -eq 'restart') {
    @('stop', 'start')
} else {
    @($Action)
}
foreach ($operation in $actions) {
    $deadline = [DateTimeOffset]::UtcNow.AddMinutes(15)
    $requested = $false
    $desired = if ($operation -eq 'stop') {
        'Stopped'
    } else {
        'Running'
    }
    while ($true) {
        $app = az rest --method get --url "$url`?api-version=2025-01-01" -o json | ConvertFrom-Json
        if (@($app.properties.template.containers | Where-Object { $_.name -eq 'video' }).Count -ne 1) {
            throw 'Deployment output does not point to a video container.'
        }
        $status = $app.properties.runningStatus
        if ($deleteWeights -and $status -in @('Running', 'Stopped')) {
            if ($status -eq 'Running' -and ($app.properties.provisioningState -in @('Failed', 'Canceled') -or [DateTimeOffset]::UtcNow -ge $deadline)) {
                throw "Cannot safely stop $appName. Leaving weights intact."
            }
            . "$PSScriptRoot/model-weights-share.ps1"
            Remove-ModelWeightsShare -ResourceGroup $ResourceGroup -EnvironmentName $EnvironmentName `
                -Family 'video' -ModelId $id -AppName $appName
            $deleteWeights = $false
        }
        if ($operation -eq 'status' -or $status -eq $desired) {
            break
        }
        if ($app.properties.provisioningState -in @('Failed', 'Canceled') -or [DateTimeOffset]::UtcNow -ge $deadline) {
            throw "Could not reach $desired for $appName. Current state: $status."
        }
        if ($status -notin @('Running', 'Stopped', 'Progressing')) {
            throw "Unexpected running status: $status"
        }
        if (-not $requested -and $status -ne 'Progressing') {
            az rest --method post --url "$url/$operation`?api-version=2025-01-01" --output none
            $requested = $true
        }
        Start-Sleep -Seconds 10
    }
}
"## ${Model}: $status" >> $env:GITHUB_STEP_SUMMARY
"- Container App: $appName" >> $env:GITHUB_STEP_SUMMARY
'- Stop/restart discards all jobs. Running status is not model readiness; check /health after startup.' >> $env:GITHUB_STEP_SUMMARY
