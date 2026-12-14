# Only model-specific Azure Files accounts are eligible. Never enumerate or delete
# arbitrary app mounts, blob containers, snapshots, or storage accounts.
function Get-ModelWeightsShare {
    param(
        [Parameter(Mandatory)][string] $ResourceGroup,
        [Parameter(Mandatory)][string] $Account
    )
    $json = az storage share-rm list -g $ResourceGroup --storage-account $Account `
        --query "[?name=='weights']" --only-show-errors -o json
    if ($LASTEXITCODE -ne 0 -or !$json) {
        throw "Cannot read Azure Files shares in $Account."
    }
    $shares = $json | ConvertFrom-Json
    $shares = @($shares | Where-Object { $null -ne $_ })
    if ($shares.Count -gt 1 -or ($shares.Count -eq 1 -and $shares[0].name -cne 'weights')) {
        throw "Unexpected Azure Files response for $Account."
    }
    if ($shares.Count -eq 1) {
        return $shares[0]
    }
}

function Remove-ModelWeightsShare {
    param(
        [Parameter(Mandatory)][string] $ResourceGroup,
        [Parameter(Mandatory)][ValidateSet('dev', 'test')][string] $EnvironmentName,
        [Parameter(Mandatory)][ValidateSet('video', 'llm', 'ai-avatar')][string] $Family,
        [Parameter(Mandatory)][string] $ModelId,
        [Parameter(Mandatory)][string] $AppName
    )
    $prefix = "$Family-$ModelId"
    $deployment = "$prefix-weights-$EnvironmentName"
    $target = az deployment group show -g $ResourceGroup -n "$prefix-$EnvironmentName" `
        --query 'properties.outputs.{app:containerAppName.value,account:deployedWeightsAccount.value}' -o json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $target.app -ne $AppName) {
        throw "Could not verify the deployment for $AppName."
    }

    # A video placeholder may exist before the first sync, or after sync but before release.
    if (!$target.account) {
        $names = @(az deployment group list -g $ResourceGroup --query '[].name' -o tsv)
        if ($LASTEXITCODE -ne 0 -or $names -notcontains "$prefix-$EnvironmentName") {
            throw "Cannot verify deployment history for $AppName."
        }
        if ($names -notcontains $deployment) {
            Write-Host "No weights deployment for $AppName. Nothing to delete."
            return
        }
    }
    $storage = az deployment group show -g $ResourceGroup -n $deployment `
        --query 'properties.{account:outputs.storageAccountName.value,model:parameters.modelName.value,environment:parameters.environmentName.value}' `
        -o json | ConvertFrom-Json
    $account = $storage.account
    if ($LASTEXITCODE -ne 0 -or !$account -or $storage.model -cne $ModelId -or $storage.environment -cne $EnvironmentName -or
        $account -cnotmatch '^[a-z0-9]{3,24}$' -or ($target.account -and $target.account -ne $account)) {
        throw "Cannot verify the dedicated weights account for $AppName. Check $deployment."
    }
    $share = Get-ModelWeightsShare -ResourceGroup $ResourceGroup -Account $account
    if ($share) {
        Write-Host "Deleting the weights share in $account for $AppName."
        az storage share-rm delete -g $ResourceGroup --storage-account $account --name weights --yes --only-show-errors -o none
        if ($LASTEXITCODE -ne 0) {
            throw "Could not delete $account/weights."
        }
        $message = "Deleted $account/weights."
    } else {
        $message = "The share $account/weights is already absent."
    }
    Write-Host $message
    if ($env:GITHUB_STEP_SUMMARY) {
        "- $message Run Sync for $ModelId before starting the app again." >> $env:GITHUB_STEP_SUMMARY
    }
}
