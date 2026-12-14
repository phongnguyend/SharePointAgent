function Build-InferenceImage {
    param([string] $context, [string] $registry, [string] $repository)
    $inputs = @($context)
    $files = @(Get-ChildItem -LiteralPath $inputs -File -Recurse -Force | Where-Object {
        $_.Extension -ne '.md' -and $_.FullName -notmatch '[/\\](__pycache__|\.venv|tests)[/\\]'
    })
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
    if ($env:MODEL_REBUILD -ne 'true') {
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
    Push-Location -LiteralPath $context
    try {
        az acr build --registry $registry --platform linux/amd64 --timeout 10800 `
            --image "${repository}:$tag" @buildArguments --file Dockerfile .
    } finally {
        Pop-Location
    }
    # Return to Actions for fresh OIDC credentials before querying ACR.
    return
}

function Wait-InferenceRevision {
    param([string] $group, [string] $appName, [string] $image, [string] $version)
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
                --query 'properties.{image:template.containers[0].image,version:template.containers[0].volumeMounts[0].subPath,state:runningState,health:healthState,provisioning:provisioningState}' -o json | ConvertFrom-Json
            Write-Host "Revision $($app.latest) running=$($revision.state) health=$($revision.health) readyRevision=$($app.ready)"
            if ($revision.image -eq $image -and $revision.version -eq $version) {
                if ($revision.provisioning -eq 'Failed' -or $revision.state -eq 'Failed') {
                    throw "Model revision $($app.latest) failed. Check its startup and console logs."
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
}
