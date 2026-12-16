targetScope = 'resourceGroup'

@minLength(2)
@maxLength(15)
param workloadName string
@allowed(['dev', 'test'])
param environmentName string
@allowed(['wan21', 'self-forcing', 'ltx2', 'longcat', 'musetalk'])
param modelName string
@description('Must support serverless A100 GPUs and have approved GPU quota.')
param location string
param containerRegistryName string
param logAnalyticsWorkspaceName string
@description('Immutable ACR image digest, built by the model release workflow.')
param image string
param weightsAccount string = ''
param weightsVersion string = ''
@secure()
@minLength(32)
param apiKey string

var prefix = '${workloadName}-${environmentName}'
var suffix = take(uniqueString(resourceGroup().id, modelName, location), 6)
var shortModel = modelName == 'musetalk' ? 'mt' : modelName == 'longcat' ? 'lc' : modelName == 'wan21' ? 'wan' : (modelName == 'ltx2' ? 'ltx' : 'sf')
var name = '${prefix}-${shortModel}-${suffix}'
var acrPullRole = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var inference = image != 'mcr.microsoft.com/k8se/quickstart:latest'
var mounted = inference && !empty(weightsAccount) && !empty(weightsVersion)
var weightsPath = modelName == 'wan21' ? '/models/wan' : '/models/${modelName}'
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
    workloadProfiles: [
      { name: 'Consumption', workloadProfileType: 'Consumption' }
      { name: 'video-gpu', workloadProfileType: 'Consumption-GPU-NC24-A100' }
    ]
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
resource app 'Microsoft.App/containerApps@2025-01-01' = {
  name: name
  location: location
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: inference ? 'video-gpu' : 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: { external: true, allowInsecure: false, targetPort: port, transport: 'http' }
      registries: [{ server: registry.properties.loginServer, identity: identity.id }]
      secrets: [{ name: 'video-api-key', value: apiKey }]
    }
    template: {
      volumes: mounted ? [{
        name: 'weights'
        storageType: 'AzureFile'
        storageName: weights!.name
      }] : []
      containers: [{
        name: 'video'
        image: image
        volumeMounts: mounted ? [{
          volumeName: 'weights'
          mountPath: weightsPath
          subPath: weightsVersion
        }] : []
        env: [{ name: 'VIDEO_API_KEY', secretRef: 'video-api-key' }]
        resources: { cpu: inference ? json('8.0') : json('1.0'), memory: inference ? (contains(['longcat', 'ltx2'], modelName) ? '128Gi' : '64Gi') : '2Gi' }
        probes: [
          { type: 'Startup', httpGet: { path: healthPath, port: port }, periodSeconds: 30, failureThreshold: 60, timeoutSeconds: 5 }
          { type: 'Readiness', httpGet: { path: healthPath, port: port }, periodSeconds: 10, timeoutSeconds: 5 }
          { type: 'Liveness', tcpSocket: { port: port }, periodSeconds: 30 }
        ]
      }]
      // Jobs and frame buffers are local. Scale-to-zero or multiple replicas would lose/reroute jobs.
      scale: { minReplicas: inference ? 1 : 0, maxReplicas: 1 }
    }
  }
  dependsOn: [pull]
}
output containerAppName string = app.name
output endpoint string = 'https://${app.properties.configuration.ingress.fqdn}'
output deployedImage string = image
