# Offline regression test. Run from the repository root with pwsh -File .github/scripts/tests/manage-apps.ps1.
$ErrorActionPreference = 'Stop'
$summary = [IO.Path]::GetTempFileName()
$previousSummary = $env:GITHUB_STEP_SUMMARY
$env:GITHUB_STEP_SUMMARY = $summary
$LASTEXITCODE = 0
$state = @{}

function Start-Sleep {
    param([int] $Seconds)
}

function az {
    $call = $args -join ' '
    if ($call -like 'deployment group show *') {
        if ($call.Contains('deployedWeightsAccount')) {
            if ($state.placeholder) {
                return '{"app":"test-app","account":""}'
            }
            return '{"app":"test-app","account":"teststorage"}'
        }
        if ($call.Contains('parameters.modelName')) {
            if (!$call.Contains("-n $($case.prefix)-weights-dev ")) {
                throw "Unexpected deployment $call"
            }
            return @{ account = $state.account; environment = 'dev'; model = $case.id } | ConvertTo-Json
        }
        return 'test-app'
    }
    if ($call -like 'deployment group list *') {
        return "$($case.prefix)-dev"
    }
    if ($call -like 'containerapp show *') {
        return '/subscriptions/mock/resourceGroups/test-group/providers/Microsoft.App/containerApps/test-app'
    }
    if ($call -like 'rest --method get *') {
        return @{ properties = @{
            runningStatus = $state.running
            provisioningState = 'Succeeded'
            template = @{ containers = @(@{ name = $case.container }) }
        } } | ConvertTo-Json -Depth 6
    }
    if ($call -like 'storage share-rm list -g test-group --storage-account teststorage *') {
        if ($state.missing) {
            return '[]'
        }
        return '[{"name":"weights","shareQuota":100}]'
    }
    if ($call -eq 'storage share-rm delete -g test-group --storage-account teststorage --name weights --yes --only-show-errors -o none') {
        if ($state.failDelete) {
            throw 'Mock deletion failed'
        }
        $state.events += 'delete'
        $state.missing = $true
        return
    }
    if ($call -like 'rest --method post */test-app/stop?api-version=*') {
        $state.events += 'stop'
        $state.running = 'Stopped'
        return
    }
    if ($call -like 'rest --method post */test-app/start?api-version=*') {
        $state.events += 'start'
        $state.running = 'Running'
        return
    }
    throw "Unexpected Azure call $call"
}

function Test-ManagementAction {
    param([string] $Action, [string] $Expected)
    $state.events = @()
    $parameters = @{ EnvironmentName = 'dev'; ResourceGroup = 'test-group'; Action = $Action }
    if ($case.model) {
        $parameters.Model = $case.model
    }
    if ($case.component) {
        $parameters.Component = $case.component
    }
    & "$PSScriptRoot/../manage-$($case.script).ps1" @parameters
    if (($state.events -join ',') -ne $Expected) {
        throw "Expected '$Expected' for $($case.script) $Action, got '$($state.events)'."
    }
}

try {
    $cases = @(
        @{ script = 'text-to-video'; model = 'Wan21'; id = 'wan21'; prefix = 'video-wan21'; container = 'video' }
        @{ script = 'text-to-video'; model = 'SelfForcing'; id = 'self-forcing'; prefix = 'video-self-forcing'; container = 'video' }
        @{ script = 'text-to-video'; model = 'LTX2'; id = 'ltx2'; prefix = 'video-ltx2'; container = 'video' }
        @{ script = 'text-to-video'; model = 'LongCat'; id = 'longcat'; prefix = 'video-longcat'; container = 'video' }
        @{ script = 'text-to-video'; model = 'MuseTalk'; id = 'musetalk'; prefix = 'video-musetalk'; container = 'video' }
        @{ script = 'llm'; model = 'Gemma'; id = 'gemma'; prefix = 'llm-gemma'; container = 'inference' }
        @{ script = 'llm'; model = 'Qwen4'; id = 'qwen4'; prefix = 'llm-qwen4'; container = 'inference' }
        @{ script = 'ai-avatar'; model = 'Audio2Face3D'; id = 'audio2face3d'; prefix = 'ai-avatar-audio2face3d'; container = 'inference' }
        @{ script = 'text-to-speech'; model = 'Kokoro'; container = 'speech' }
        @{ script = 'text-to-speech'; model = 'KittenTTS'; container = 'speech' }
        @{ script = 'container-app'; component = 'Background'; container = 'background' }
        @{ script = 'container-app'; component = 'MarkItDown'; container = 'markitdown' }
        @{ script = 'container-app'; component = 'Ollaya'; container = 'ollaya' }
        @{ script = 'container-app'; component = 'PageIndex'; container = 'pageindex' }
        @{ script = 'winnow-native'; container = 'winnownative' }
        @{ script = 'laya-native'; container = 'layanative' }
    )
    foreach ($case in $cases) {
        $state.placeholder = $false
        $state.account = 'teststorage'
        $state.running = 'Running'
        $state.missing = $false
        $state.failDelete = $false
        Test-ManagementAction stop 'stop'
        Test-ManagementAction start 'start'
        if (!$case.prefix) {
            Test-ManagementAction deactivate 'stop'
            continue
        }
        Test-ManagementAction restart 'stop,start'
        Test-ManagementAction status ''
        Test-ManagementAction deactivate 'delete,stop'
        Test-ManagementAction deactivate ''
        $state.missing = $false
        Test-ManagementAction deactivate 'delete'
        $state.running = 'Running'
        Test-ManagementAction deactivate 'stop'
        $state.missing = $false
        $state.running = 'Running'
        if ($case.container -eq 'video') {
            $state.placeholder = $true
            Test-ManagementAction deactivate 'stop'
            $state.placeholder = $false
            $state.running = 'Running'
        }
        $state.account = 'otherstorage'
        try {
            Test-ManagementAction deactivate ''
            throw 'Account mismatch did not block deletion.'
        } catch {
            if ($_.Exception.Message -notlike 'Cannot verify the dedicated weights account*' -or $state.events.Count) {
                throw
            }
        }
        $state.account = 'teststorage'
        $state.failDelete = $true
        try {
            Test-ManagementAction deactivate ''
            throw 'Failed deletion did not block stop.'
        } catch {
            if ($_.Exception.Message -ne 'Mock deletion failed' -or $state.events.Count) {
                throw
            }
        }
    }
    Write-Host "Passed management checks for $($cases.Count) apps."
} finally {
    $env:GITHUB_STEP_SUMMARY = $previousSummary
    Remove-Item -LiteralPath $summary
}
