param(
    [Parameter(Mandatory)][ValidateSet('dev', 'test')][string] $EnvironmentName,
    [Parameter(Mandatory)][ValidateSet('Wan21', 'SelfForcing', 'LTX2', 'LongCat', 'MuseTalk')][string] $Model,
    [Parameter(Mandatory, ParameterSetName='Infrastructure')][switch] $InfrastructureOnly,
    [Parameter(Mandatory, ParameterSetName='Sync')][switch] $SyncOnly,
    [Parameter(Mandatory, ParameterSetName='Build')][switch] $BuildOnly,
    [Parameter(Mandatory, ParameterSetName='Deploy')][switch] $DeployOnly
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
$key = $env:VIDEO_API_KEY
if (!$SyncOnly -and ($key.Length -lt 32 -or $key -match '\s')) {
    throw 'Set the model API key secret to at least 32 characters with no whitespace.'
}
$parameters = "infra/TextToVideo/$Model/parameters.$EnvironmentName.json"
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
$deployment = "video-$id-$EnvironmentName"
$repository = "text-to-video/$id"
$weightsAccount = ''
$weightsVersion = ''
if (!$InfrastructureOnly) {
    $config = Get-Content -Raw "backend/TextToVideo/$Model/weights.json" | ConvertFrom-Json
    $weightsVersion = "$($config.revision)-$($config.format)"
    if ($Model -eq 'MuseTalk') {
        $weightsVersion = "$($config.vae.revision)-$($config.whisper.revision)-$weightsVersion"
    }
    if ($Model -in @('SelfForcing', 'LongCat')) {
        if ($config.base.revision -cnotmatch '^[a-f0-9]{40}$') {
            throw 'Invalid base revision.'
        }
        $weightsVersion = "$($config.base.revision)-$weightsVersion"
    }
    if ($weightsVersion -cnotmatch '^[a-f0-9]{40}-[a-z0-9-]+$') {
        throw 'Invalid weights version.'
    }
    $storageDeployment = "video-$id-weights-$EnvironmentName"
    if ($SyncOnly) {
        $storage = az deployment group create -g $group -n $storageDeployment --mode Incremental `
            --template-file infra/TextToVideo/shared/weights.bicep --parameters $parameters "modelName=$id" `
            --query properties.outputs -o json | ConvertFrom-Json
        python -u backend/TextToVideo/sync_weights.py $Model --account $storage.storageAccountName.value --group $group
        return
    }
    try {
        $storage = az deployment group show -g $group -n $storageDeployment --query properties.outputs -o json | ConvertFrom-Json
    } catch {
        throw "Cannot read $storageDeployment. Check deployment access and run Sync - Text to Video - $Model before releasing."
    }
    $weightsAccount = $storage.storageAccountName.value
    if (!$weightsAccount -or $storage.storageLocation.value -ne $settings.location.value) {
        throw "Run Sync - Text to Video - $Model for this environment and region before releasing."
    }
    $ready = az storage directory exists --account-name $weightsAccount --share-name weights `
        --name "$weightsVersion/_ready" --auth-mode key --query exists -o tsv --only-show-errors
    if ($ready -ne 'true') {
        throw "Run Sync - Text to Video - $Model before releasing $weightsVersion."
    }
    if ($Model -eq 'Wan21') {
        $vace = $config.continuation.revision
        if ($vace -cnotmatch '^[a-f0-9]{40}$') {
            throw 'Invalid Wan VACE revision.'
        }
        $complete = az storage directory exists --account-name $weightsAccount --share-name weights `
            --name "$weightsVersion/vace-$vace/_ready" --auth-mode key --query exists -o tsv --only-show-errors
        if ($complete -ne 'true') {
            throw 'Run Sync - Text to Video - Wan21 to add the continuation transformer.'
        }
    }
    if ($Model -eq 'SelfForcing') {
        $rife = Get-Content -Raw 'backend/TextToVideo/SelfForcing/rife/checkpoint.json' | ConvertFrom-Json
        try {
            $bytes = az storage file metadata show --account-name $weightsAccount --share-name weights `
                --path "$weightsVersion/rife-$($rife.sha256).safetensors" --auth-mode key --query uploaded -o tsv --only-show-errors
        } catch {
            throw "Cannot verify RIFE. Check storage access and run Sync - Text to Video - SelfForcing. $_"
        }
        if ($bytes -ne "$($rife.size)") {
            throw 'RIFE upload is incomplete. Rerun Sync - Text to Video - SelfForcing.'
        }
    }
}
if ($InfrastructureOnly) {
    $deployments = @(az deployment group list -g $group --query '[].name' -o tsv)
    $image = 'mcr.microsoft.com/k8se/quickstart:latest'
    if ($deployment -in $deployments) {
        $previous = az deployment group show -g $group -n $deployment --query properties.outputs -o json | ConvertFrom-Json
        $image = $previous.deployedImage.value
        $weightsAccount = [string]$previous.deployedWeightsAccount.value
        $weightsVersion = [string]$previous.deployedWeightsVersion.value
        if ([string]::IsNullOrWhiteSpace($image)) {
            throw 'Existing deployment has no image output. Refusing to replace it with a placeholder.'
        }
    }
} elseif ($BuildOnly) {
    $context = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../backend/TextToVideo')).Path
    $inputs = @((Join-Path $context $Model), (Join-Path $context 'shared'))
    $files = @(Get-ChildItem -LiteralPath $inputs -File -Recurse -Force | Where-Object {
        $_.Extension -ne '.md' -and $_.FullName -notmatch '[/\\](__pycache__|\.venv|tests)[/\\]'
    })
    $files += Get-Item -LiteralPath (Join-Path $context '.dockerignore') -Force
    $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
    try {
        foreach ($file in ($files | Sort-Object FullName -CaseSensitive)) {
            $relative = $file.FullName.Substring($context.Length + 1).Replace('\', '/')
            if ($relative -eq 'Wan21/package_weights.py' -or ($Model -ne 'Wan21' -and $relative -eq "$Model/weights.json")) {
                continue
            }
            $checksum = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
            $hash.AppendData([Text.Encoding]::UTF8.GetBytes("$checksum  $relative`n"))
        }
        $tag = 'content-' + [BitConverter]::ToString($hash.GetHashAndReset(), 0, 8).Replace('-', '').ToLowerInvariant()
    } finally {
        $hash.Dispose()
    }
    "tag=$tag" >> $env:GITHUB_OUTPUT
    if ($env:VIDEO_REBUILD -ne 'true') {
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
$parameterPath = Join-Path $env:RUNNER_TEMP "video-$id.parameters.json"
try {
    New-Item -ItemType File -Path $parameterPath -Force | Out-Null
    chmod 600 $parameterPath
    $deploymentParameters = @{
        containerRegistryName = @{ value = $registry }
        logAnalyticsWorkspaceName = @{ value = $shared.logAnalyticsWorkspaceName.value }
        image = @{ value = $image }
        apiKey = @{ value = $key }
    }
    if ($weightsVersion) {
        $deploymentParameters.weightsAccount = @{ value = $weightsAccount }
        $deploymentParameters.weightsVersion = @{ value = $weightsVersion }
    }
    @{ parameters = $deploymentParameters } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $parameterPath
    az deployment group validate -g $group --template-file "infra/TextToVideo/$Model/main.bicep" --parameters $parameters $parameterPath --output none
    $outputs = az deployment group create -g $group -n $deployment --mode Incremental `
        --template-file "infra/TextToVideo/$Model/main.bicep" --parameters $parameters $parameterPath --query properties.outputs -o json | ConvertFrom-Json
    $env:VIDEO_MODEL_ID = $id
    $env:VIDEO_ENDPOINT = $outputs.endpoint.value
    $env:VIDEO_STREAMING = if ($Model -eq 'SelfForcing') {
        'true'
    } else {
        'false'
    }
    if ($image -ne 'mcr.microsoft.com/k8se/quickstart:latest') {
        # Single-revision ingress can still serve the previous image during a GPU cold start.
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
                    --query 'properties.{image:template.containers[0].image,weights:template.containers[0].volumeMounts[0].subPath,state:runningState,health:healthState,provisioning:provisioningState}' -o json | ConvertFrom-Json
                Write-Host "Revision $($app.latest) running=$($revision.state) health=$($revision.health) readyRevision=$($app.ready)"
                if ($revision.image -eq $image -and [string]$revision.weights -eq $weightsVersion) {
                    if ($revision.provisioning -eq 'Failed' -or $revision.state -eq 'Failed') {
                        throw "Video revision $($app.latest) failed. Check its startup and console logs."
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
        python .github/scripts/smoke-text-to-video.py
    } else {
        'Bootstrap image only. Run this model release workflow to install inference.' >> $env:GITHUB_STEP_SUMMARY
    }
    "## $Model deployed" >> $env:GITHUB_STEP_SUMMARY
    "- Endpoint: $($outputs.endpoint.value)" >> $env:GITHUB_STEP_SUMMARY
    "- Image: $image" >> $env:GITHUB_STEP_SUMMARY
    if ($weightsVersion) {
        "- Weights: $weightsAccount/weights/$weightsVersion" >> $env:GITHUB_STEP_SUMMARY
    }
    '- Run Release - API to connect this model to the playground.' >> $env:GITHUB_STEP_SUMMARY
} finally {
    if (Test-Path -LiteralPath $parameterPath) {
        Remove-Item -LiteralPath $parameterPath -Force
    }
}
