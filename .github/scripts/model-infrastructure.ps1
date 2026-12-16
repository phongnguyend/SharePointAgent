# The API and Manage workflows read the canonical deployment. During a region
# move, stage a separate bootstrap until Release installs the synced model.
function Get-ModelInfrastructurePlan {
    param(
        [Parameter(Mandatory)][string] $Group,
        [Parameter(Mandatory)][string] $Deployment,
        [Parameter(Mandatory)][string] $Location,
        [string] $WeightsAccount = ''
    )

    $plan = @{
        Deployment = $Deployment
        Image = 'mcr.microsoft.com/k8se/quickstart:latest'
        Account = $WeightsAccount
        Version = ''
        Skip = $false
    }
    $deployments = @(az deployment group list -g $Group --query '[].name' -o tsv)
    if ($Deployment -notin $deployments) {
        return $plan
    }
    $previous = az deployment group show -g $Group -n $Deployment `
        --query 'properties.{region:parameters.location.value,outputs:outputs,state:provisioningState,image:parameters.image.value,account:parameters.weightsAccount.value,version:parameters.weightsVersion.value,workload:parameters.workloadName.value,environment:parameters.environmentName.value}' -o json | ConvertFrom-Json
    $outputs = $previous.outputs
    # Failed ARM deployments lose their outputs. Only retry a mounted model when
    # its image and version are already live and the regional copy is complete.
    if (!$outputs -and $previous.state -eq 'Failed' -and $previous.region -eq $Location -and
        $previous.image -match '@sha256:[a-f0-9]{64}$' -and $previous.account -and $previous.version -and
        $previous.workload -and $previous.environment -in 'dev','test' -and $Deployment.EndsWith("-$($previous.environment)")) {
        $prefix = "$($previous.workload)-$($previous.environment)-"
        $apps = az containerapp list -g $Group `
            --query '[].{name:name,region:location,image:properties.template.containers[0].image,version:properties.template.containers[0].volumeMounts[0].subPath}' -o json | ConvertFrom-Json
        $matching = @($apps | Where-Object {
            $_.name.StartsWith($prefix) -and $_.region.Replace(' ', '') -eq $Location -and
            $_.image -ceq $previous.image -and $_.version -ceq $previous.version
        })
        if ($matching.Count -ne 1) {
            throw "Cannot verify the failed $Deployment image and version against a single app in $Location. Run Sync and Release."
        }
        $storageDeployment = $Deployment -replace '-(dev|test)$', '-weights-$1'
        $storage = az deployment group show -g $Group -n $storageDeployment --query properties.outputs -o json | ConvertFrom-Json
        if ($storage.storageLocation.value -ne $Location -or $storage.storageAccountName.value -ne $previous.account -or
            ($WeightsAccount -and $WeightsAccount -ne $previous.account)) {
            throw "Cannot verify the regional weights account for $Deployment. Run Sync and Release."
        }
        $ready = az storage directory exists --account-name $previous.account --share-name weights `
            --name "$($previous.version)/_ready" --auth-mode key --only-show-errors --query exists -o tsv
        if ($ready -ne 'true') {
            throw "Weights for $Deployment are incomplete in $Location. Run Sync and Release."
        }
        Write-Host "Retrying $Deployment with the verified image of $($matching[0].name) and weights in $Location."
        $plan.Image = $previous.image
        $plan.Account = $previous.account
        $plan.Version = $previous.version
        return $plan
    }
    if (!$previous.region -or [string]::IsNullOrWhiteSpace($outputs.deployedImage.value)) {
        throw "Missing region or image in $Deployment. Refusing to replace an existing app with a placeholder."
    }
    if ($previous.region -ne $Location) {
        # Regional app names differ only in their final six-character suffix.
        # On a return migration, never reset a previously released target app.
        $name = [string]$outputs.containerAppName.value
        if ($name -notmatch '^(.+-)[a-z0-9]{6}$') {
            throw "Cannot identify the regional app for $Deployment."
        }
        $prefix = $Matches[1]
        $apps = az containerapp list -g $Group --query '[].{name:name,region:location}' -o json | ConvertFrom-Json
        $target = $apps | Where-Object { $_.region.Replace(' ', '') -eq $Location -and $_.name.StartsWith($prefix) }
        $plan.Skip = [bool]$target
        $plan.Deployment = "$Deployment-stage-$Location"
        Write-Host "Region change from $($previous.region) to $Location. Keeping $Deployment unchanged until Release."
        return $plan
    }
    if ($WeightsAccount -and $outputs.deployedWeightsAccount.value -ne $WeightsAccount) {
        throw "Storage account changed within $Location. Sync weights and run Release first."
    }
    $plan.Image = $outputs.deployedImage.value
    $plan.Account = [string]$outputs.deployedWeightsAccount.value
    $plan.Version = [string]$outputs.deployedWeightsVersion.value
    return $plan
}
