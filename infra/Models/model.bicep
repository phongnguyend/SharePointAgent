targetScope = 'resourceGroup'

@minLength(2)
@maxLength(15)
param workloadName string
@allowed(['dev', 'test'])
param environmentName string
@allowed(['gemma', 'qwen4', 'audio2face3d'])
param modelName string
param location string
param containerRegistryName string
param logAnalyticsWorkspaceName string
@description('Immutable ACR image digest, built by the model release workflow.')
param image string
param weightsAccount string = ''
param weightsVersion string = ''
@description('Recover a failed environment before Azure validates the Container App.')
param environmentOnly bool = false
@secure()
@minLength(32)
param apiKey string

var prefix = '${workloadName}-${environmentName}'
var suffix = take(uniqueString(resourceGroup().id, modelName, location), 6)
var llm = modelName == 'gemma' || modelName == 'qwen4'
var shortModel = modelName == 'qwen4' ? 'qwe' : (llm ? 'gem' : 'a2f')
var name = '${prefix}-${shortModel}-${suffix}'
var acrPullRole = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var inference = image != 'mcr.microsoft.com/k8se/quickstart:latest'
var mounted = !environmentOnly && inference && !empty(weightsAccount) && !empty(weightsVersion)
var port = inference ? 8000 : 80
var healthPath = inference ? '/health' : '/'

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: containerRegistryName
}
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: logAnalyticsWorkspaceName
}
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${name}-pull'
  location: location
}
resource pull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(registry.id, identity.id, acrPullRole)
  scope: registry
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPullRole)
  }
}
resource environment 'Microsoft.App/managedEnvironments@2025-01-01' = {
  name: '${name}-cae'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
    workloadProfiles: concat([
      { name: 'Consumption', workloadProfileType: 'Consumption' }
    ], llm ? [
      { name: 'model-gpu', workloadProfileType: 'Consumption-GPU-NC24-A100' }
    ] : [])
  }
}
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = if (mounted) {
  name: weightsAccount
}
resource weights 'Microsoft.App/managedEnvironments/storages@2025-01-01' = if (mounted) {
  parent: environment
  // Azure Files bindings cannot change accounts in place. Existing revisions keep their old binding.
  name: 'weights-${uniqueString(weightsAccount)}'
  properties: {
    azureFile: {
      accountName: weightsAccount
      accountKey: storage!.listKeys().keys[0].value
      shareName: 'weights'
      accessMode: 'ReadOnly'
    }
  }
}
resource app 'Microsoft.App/containerApps@2025-01-01' = if (!environmentOnly) {
  name: name
  location: location
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: inference && llm ? 'model-gpu' : 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: { external: true, allowInsecure: false, targetPort: port, transport: 'http' }
      registries: [{ server: registry.properties.loginServer, identity: identity.id }]
      secrets: [{ name: 'model-api-key', value: apiKey }]
    }
    template: {
      volumes: mounted ? [{
        name: 'weights'
        storageType: 'AzureFile'
        storageName: weights!.name
      }] : []
      containers: [{
        name: 'inference'
        image: image
        volumeMounts: mounted ? [{
          volumeName: 'weights'
          mountPath: '/models'
          subPath: weightsVersion
        }] : []
        env: inference ? [{ name: llm ? 'LLAMA_API_KEY' : 'MODEL_API_KEY', secretRef: 'model-api-key' }] : []
        resources: {
          cpu: inference && llm ? json('8.0') : json('2.0')
          memory: inference && llm ? '64Gi' : '4Gi'
        }
        probes: [
          { type: 'Startup', httpGet: { path: healthPath, port: port }, periodSeconds: 30, failureThreshold: 60, timeoutSeconds: 5 }
          { type: 'Readiness', httpGet: { path: healthPath, port: port }, periodSeconds: 10, timeoutSeconds: 5 }
          { type: 'Liveness', tcpSocket: { port: port }, periodSeconds: 30 }
        ]
      }]
      scale: { minReplicas: inference ? 1 : 0, maxReplicas: 1 }
    }
  }
  dependsOn: [pull]
}
output containerAppName string = app.name
output endpoint string = environmentOnly ? '' : 'https://${app!.properties.configuration.ingress.fqdn}'
output deployedImage string = image
