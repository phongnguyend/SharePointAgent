param(
    [Parameter(Mandatory)][ValidateSet('dev', 'test')][string] $EnvironmentName,
    [Parameter(Mandatory)][ValidateSet('Kokoro', 'KittenTTS')][string] $Model,
    [Parameter(Mandatory, ParameterSetName='Infrastructure')][switch] $InfrastructureOnly,
    [Parameter(Mandatory, ParameterSetName='Sync')][switch] $SyncOnly,
    [Parameter(Mandatory, ParameterSetName='Build')][switch] $BuildOnly,
    [Parameter(Mandatory, ParameterSetName='Deploy')][switch] $DeployOnly
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$id = $Model.ToLowerInvariant()
$key = $env:TTS_API_KEY
if (!$SyncOnly -and ($key -cnotmatch '^[!-~]{32,}$')) {
    throw 'Set the model API key secret to at least 32 printable ASCII characters with no whitespace.'
}
$parameters = "infra/TextToSpeech/$Model/parameters.$EnvironmentName.json"
$settings = (Get-Content $parameters -Raw | ConvertFrom-Json).parameters
$sharedSettings = (Get-Content "infra/parameters.$EnvironmentName.json" -Raw | ConvertFrom-Json).parameters
if ($settings.environmentName.value -ne $EnvironmentName -or $settings.workloadName.value -ne $sharedSettings.workloadName.value) {
    throw 'Model parameters must match the shared workload and selected environment.'
}
$group = $env:AZURE_RESOURCE_GROUP
if ([string]::IsNullOrWhiteSpace($group)) {
    $group = "rg-$($settings.workloadName.value)-$EnvironmentName"
}
$shared = az deployment group show -g $group -n "infra-$EnvironmentName" --query properties.outputs -o json | ConvertFrom-Json
if (-not $shared.containerRegistryName.value -or -not $shared.logAnalyticsWorkspaceName.value) {
    throw 'Deploy shared infrastructure first.'
}
$registry = $shared.containerRegistryName.value
$deployment = "tts-$id-$EnvironmentName"
$repository = "text-to-speech/$id"
$storageDeployment = "tts-$id-weights-$EnvironmentName"
if ($SyncOnly -or $InfrastructureOnly) {
    $storage = az deployment group create -g $group -n $storageDeployment --mode Incremental `
        --template-file infra/TextToSpeech/shared/weights.bicep --parameters $parameters "modelName=$id" `
        --query properties.outputs -o json | ConvertFrom-Json
} else {
    $stored = az deployment group show -g $group -n $storageDeployment `
        --query 'properties.{region:parameters.location.value,outputs:outputs}' -o json | ConvertFrom-Json
    if ($stored.region -ne $settings.location.value) {
        throw "Run Sync for $Model in $($settings.location.value) before releasing."
    }
    $storage = $stored.outputs
}
$weightsAccount = $storage.storageAccountName.value
if (!$weightsAccount) {
    throw "Run Sync - Text to Speech - $Model before release."
}
if ($SyncOnly) {
    $env:TTS_STORAGE_ACCOUNT = $weightsAccount
    python backend/TextToSpeech/shared/weights.py "backend/TextToSpeech/$Model/weights.json"
    return
}
if (!$InfrastructureOnly) {
    $manifest = Get-Content "backend/TextToSpeech/$Model/weights.json" -Raw | ConvertFrom-Json
    foreach ($file in $manifest.files.PSObject.Properties) {
        $exists = az storage blob exists --account-name $weightsAccount --container-name weights --name $file.Value `
            --auth-mode key --only-show-errors --query exists -o tsv
        if ($exists -ne 'true') {
            throw "Run Sync - Text to Speech - $Model to upload $($file.Name)."
        }
    }
}
if ($InfrastructureOnly) {
    . "$PSScriptRoot/model-infrastructure.ps1"
    $plan = Get-ModelInfrastructurePlan -Group $group -Deployment $deployment -Location $settings.location.value -WeightsAccount $weightsAccount
    if ($plan.Skip) {
        "An app already exists in $($settings.location.value). Left it unchanged. Run Sync, then Release for $Model." >> $env:GITHUB_STEP_SUMMARY
        return
    }
    $deployment = $plan.Deployment
    $image = $plan.Image
    $weightsAccount = $plan.Account
} elseif ($BuildOnly) {
    $context = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../backend/TextToSpeech')).Path
    $inputs = @((Join-Path $context $Model), (Join-Path $context 'shared'))
    $files = @(Get-ChildItem -LiteralPath $inputs -File -Recurse -Force | Where-Object {
        $_.Extension -ne '.md' -and $_.FullName -notmatch '[/\\](__pycache__|\.venv|tests)[/\\]'
    })
    $files += Get-Item -LiteralPath (Join-Path $context '.dockerignore') -Force
    $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
    try {
        foreach ($file in ($files | Sort-Object FullName -CaseSensitive)) {
            $relative = $file.FullName.Substring($context.Length + 1).Replace('\', '/')
            $checksum = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
            $hash.AppendData([Text.Encoding]::UTF8.GetBytes("$checksum  $relative`n"))
        }
        $tag = 'content-' + [BitConverter]::ToString($hash.GetHashAndReset(), 0, 8).Replace('-', '').ToLowerInvariant()
    } finally {
        $hash.Dispose()
    }
    "tag=$tag" >> $env:GITHUB_OUTPUT
    if ($env:TTS_REBUILD -ne 'true') {
        # A new model has no repository until its first successful push.
        $PSNativeCommandUseErrorActionPreference = $false
        $existing = az acr repository show-tags --name $registry --repository $repository --query "[?@=='$tag']" -o tsv 2>$null
        $found = $LASTEXITCODE -eq 0 -and $existing -eq $tag
        $PSNativeCommandUseErrorActionPreference = $true
        if ($found) {
            Write-Host "Reusing ${repository}:$tag."
            return
        }
    }
    $buildArguments = @()
    $pools = az acr agentpool list --registry $registry -o json | ConvertFrom-Json
    $pool = $pools | Where-Object { $_.name -eq 'nativebuild' }
    if ($pool -and $pool.count -gt 0) {
        if ($pool.provisioningState -ne 'Succeeded') {
            throw 'Wait for the nativebuild pool to finish provisioning before releasing.'
        }
        $buildArguments = @('--agent-pool', 'nativebuild')
        Write-Host 'Building on nativebuild.'
    } else {
        Write-Host 'No running nativebuild pool; using the default ACR builder.'
    }
    # Resolve --file from the build context so both model and shared COPY paths work.
    Push-Location -LiteralPath $context
    try {
        az acr build --registry $registry --platform linux/amd64 --timeout 10800 `
            --image "${repository}:$tag" @buildArguments --file "$Model/Dockerfile" .
    } finally {
        Pop-Location
    }
    # Return to Actions for fresh OIDC credentials before querying ACR.
    return
} else {
    $tag = $env:RELEASE_IMAGE_TAG
    if ($tag -cnotmatch '^content-[a-f0-9]{16}$') {
        throw 'Missing or invalid image tag from the build step.'
    }
    $digest = az acr repository show --name $registry --image "${repository}:$tag" --query digest -o tsv
    if ($digest -notmatch '^sha256:[a-f0-9]{64}$') {
        throw 'ACR did not return an immutable image digest.'
    }
    $server = az acr show --name $registry --query loginServer -o tsv
    $image = "$server/$repository@$digest"
}
$parameterPath = Join-Path $env:RUNNER_TEMP "tts-$id.parameters.json"
try {
    New-Item -ItemType File -Path $parameterPath -Force | Out-Null
    chmod 600 $parameterPath
    $deploymentParameters = @{
        containerRegistryName = @{ value = $registry }
        logAnalyticsWorkspaceName = @{ value = $shared.logAnalyticsWorkspaceName.value }
        image = @{ value = $image }
        apiKey = @{ value = $key }
    }
    $deploymentParameters.weightsAccount = @{ value = $weightsAccount }
    @{ parameters = $deploymentParameters } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $parameterPath
    az deployment group validate -g $group --template-file "infra/TextToSpeech/$Model/main.bicep" --parameters $parameters $parameterPath --output none
    $outputs = az deployment group create -g $group -n $deployment --mode Incremental `
        --template-file "infra/TextToSpeech/$Model/main.bicep" --parameters $parameters $parameterPath --query properties.outputs -o json | ConvertFrom-Json
    $env:TTS_MODEL_ID = $id
    $env:TTS_ENDPOINT = $outputs.endpoint.value
    if ($image -ne 'mcr.microsoft.com/k8se/quickstart:latest') {
        # Single-revision ingress can still serve the previous image during a cold start.
        $appName = $outputs.containerAppName.value
        $deadline = [DateTime]::UtcNow.AddMinutes(30)
        $nextReplicaCheck = [DateTime]::UtcNow
        while ($true) {
            $app = az containerapp show -g $group -n $appName `
                --query 'properties.{latest:latestRevisionName,ready:latestReadyRevisionName,state:provisioningState}' -o json | ConvertFrom-Json
            if ($app.state -in @('Failed', 'Canceled')) {
                throw "Container App $appName entered state $($app.state)."
            }
            if ($app.latest) {
                $revision = az containerapp revision show -g $group -n $appName --revision $app.latest `
                    --query 'properties.{image:template.containers[0].image,state:runningState,health:healthState,provisioning:provisioningState}' -o json | ConvertFrom-Json
                Write-Host "Revision $($app.latest) running=$($revision.state) health=$($revision.health) readyRevision=$($app.ready)"
                if ($revision.image -eq $image) {
                    if ($revision.provisioning -eq 'Failed' -or $revision.state -eq 'Failed') {
                        throw "Speech revision $($app.latest) failed. Check its startup and console logs."
                    }
                    if ($app.latest -eq $app.ready -and $revision.health -eq 'Healthy') {
                        break
                    }
                    if ([DateTime]::UtcNow -ge $nextReplicaCheck) {
                        $nextReplicaCheck = [DateTime]::UtcNow.AddMinutes(2)
                        try {
                            $containers = az containerapp replica list -g $group -n $appName --revision $app.latest `
                                --query '[].properties.containers[].{state:runningState,details:runningStateDetails,restarts:restartCount}' -o json | ConvertFrom-Json
                            foreach ($container in $containers) {
                                Write-Host "Container state=$($container.state) restarts=$($container.restarts) details=$($container.details)"
                            }
                        } catch {
                            Write-Warning "Replica diagnostics unavailable for $($app.latest). Continuing readiness checks."
                        }
                    }
                }
            }
            if ([DateTime]::UtcNow -ge $deadline) {
                throw "Timed out waiting for $appName to serve $image. Check system and console logs for $($app.latest)."
            }
            Start-Sleep -Seconds 15
        }
        python .github/scripts/smoke-text-to-speech.py
    } else {
        "Bootstrap only in $($settings.location.value). Run Sync, then Release for $Model before releasing the API." >> $env:GITHUB_STEP_SUMMARY
    }
    "## $Model deployed" >> $env:GITHUB_STEP_SUMMARY
    "- Endpoint: $($outputs.endpoint.value)" >> $env:GITHUB_STEP_SUMMARY
    "- Image: $image" >> $env:GITHUB_STEP_SUMMARY
    "- Weights: $weightsAccount/weights" >> $env:GITHUB_STEP_SUMMARY
    if ($image -ne 'mcr.microsoft.com/k8se/quickstart:latest') {
        '- Run Release - API to connect this model to the playground.' >> $env:GITHUB_STEP_SUMMARY
    }
} finally {
    if (Test-Path -LiteralPath $parameterPath) {
        Remove-Item -LiteralPath $parameterPath -Force
    }
}
