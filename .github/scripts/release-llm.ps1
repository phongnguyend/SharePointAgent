param(
    [Parameter(Mandatory)][ValidateSet('dev', 'test')][string] $EnvironmentName,
    [Parameter(Mandatory)][ValidateSet('Gemma', 'Qwen4')][string] $Model,
    [Parameter(Mandatory, ParameterSetName='Infrastructure')][switch] $InfrastructureOnly,
    [Parameter(Mandatory, ParameterSetName='Sync')][switch] $SyncOnly,
    [Parameter(Mandatory, ParameterSetName='Build')][switch] $BuildOnly,
    [Parameter(Mandatory, ParameterSetName='Deploy')][switch] $DeployOnly
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$id = $Model.ToLowerInvariant()
. "$PSScriptRoot/inference-build.ps1"
$family = 'LLM'
$key = if ($id -eq 'qwen4') {
    $env:LLM_QWEN4_API_KEY
} else {
    $env:LLM_GEMMA_API_KEY
}
if (!$SyncOnly -and ($key -cnotmatch '^[!-~]{32,}$')) {
    throw 'Set the model API key secret to at least 32 printable ASCII characters with no whitespace.'
}
$parameters = "infra/$family/$Model/parameters.$EnvironmentName.json"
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
$deployment = "llm-$id-$EnvironmentName"
$repository = "llm/$id"
$storageDeployment = "llm-$id-weights-$EnvironmentName"
if ($SyncOnly -or $InfrastructureOnly) {
    $storage = az deployment group create -g $group -n $storageDeployment --mode Incremental `
        --template-file infra/Models/weights.bicep --parameters $parameters "modelName=$id" `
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
    throw "Run Sync for $Model before release."
}
$manifestPath = "backend/$family/$Model/weights.json"
$version = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($SyncOnly) {
    python .github/scripts/sync-model.py $manifestPath $weightsAccount $group
    return
}
if (!$InfrastructureOnly) {
    $ready = az storage directory exists --account-name $weightsAccount --share-name weights --name "$version/_ready" `
        --auth-mode key --only-show-errors --query exists -o tsv
    if ($ready -ne 'true') {
        throw "Sync $Model weights before releasing."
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
    $version = $plan.Version
} elseif ($BuildOnly) {
    $context = (Resolve-Path -LiteralPath "backend/$family/$Model").Path
    Build-InferenceImage -context $context -registry $registry -repository $repository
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
$parameterPath = Join-Path $env:RUNNER_TEMP "llm-$id.parameters.json"
try {
    New-Item -ItemType File -Path $parameterPath -Force | Out-Null
    chmod 600 $parameterPath
    $deploymentParameters = @{
        containerRegistryName = @{ value = $registry }
        logAnalyticsWorkspaceName = @{ value = $shared.logAnalyticsWorkspaceName.value }
        image = @{ value = $image }
        apiKey = @{ value = $key }
    }
    $deploymentParameters.weightsVersion = @{ value = $version }
    $deploymentParameters.weightsAccount = @{ value = $weightsAccount }
    @{ parameters = $deploymentParameters } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $parameterPath
    if ($InfrastructureOnly -and $plan.RetryBootstrap) {
        # Azure rejects app preflight while its environment is in Failed state.
        Write-Host "Reprovisioning the $Model environment before validating the app."
        az deployment group create -g $group -n "$deployment-recovery" --mode Incremental `
            --template-file infra/Models/model.bicep --parameters $parameters $parameterPath "modelName=$id" environmentOnly=true --output none
    }
    az deployment group validate -g $group --template-file "infra/$family/$Model/main.bicep" --parameters $parameters $parameterPath --output none
    $outputs = az deployment group create -g $group -n $deployment --mode Incremental `
        --template-file "infra/$family/$Model/main.bicep" --parameters $parameters $parameterPath --query properties.outputs -o json | ConvertFrom-Json
    $env:MODEL_ID = $id
    $env:MODEL_ENDPOINT = $outputs.endpoint.value
    if ($image -ne 'mcr.microsoft.com/k8se/quickstart:latest') {
        # Single-revision ingress can still serve the previous image during a cold start.
        $appName = $outputs.containerAppName.value
        Wait-InferenceRevision -group $group -appName $appName -image $image -version $version
        $env:MODEL_API_KEY = $key
        python .github/scripts/smoke-model.py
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
