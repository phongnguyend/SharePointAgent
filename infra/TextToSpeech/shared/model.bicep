targetScope = 'resourceGroup'

@minLength(2)
@maxLength(15)
param workloadName string
@allowed(['dev', 'test'])
param environmentName string
@allowed(['kokoro', 'kittentts'])
param modelName string
param location string
param containerRegistryName string
param logAnalyticsWorkspaceName string
@description('Immutable ACR image digest, built by the model release workflow.')
param image string
param weightsAccount string
@secure()
@minLength(32)
param apiKey string

var prefix = '${workloadName}-${environmentName}'
var suffix = take(uniqueString(resourceGroup().id, modelName, location), 6)
var shortModel = modelName == 'kokoro' ? 'kok' : 'kit'
var name = '${prefix}-${shortModel}-${suffix}'
var acrPullRole = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var inference = image != 'mcr.microsoft.com/k8se/quickstart:latest'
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
    ]
  }
}
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: weightsAccount
}
var reader = '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1'
resource readWeights 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, identity.id, reader)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', reader)
  }
}
resource app 'Microsoft.App/containerApps@2025-01-01' = {
  name: name
  location: location
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: { external: true, allowInsecure: false, targetPort: port, transport: 'http' }
      registries: [{ server: registry.properties.loginServer, identity: identity.id }]
      secrets: [{ name: 'tts-api-key', value: apiKey }]
    }
    template: {
      containers: [{
        name: 'speech'
        image: image
        env: inference ? [
          { name: 'TTS_API_KEY', secretRef: 'tts-api-key' }
          { name: 'AZURE_CLIENT_ID', value: identity.properties.clientId }
          { name: 'TTS_STORAGE_ACCOUNT', value: weightsAccount }
        ] : []
        resources: { cpu: json('2.0'), memory: '4Gi' }
        probes: [
          { type: 'Startup', httpGet: { path: healthPath, port: port }, periodSeconds: 30, failureThreshold: 60, timeoutSeconds: 5 }
          { type: 'Readiness', httpGet: { path: healthPath, port: port }, periodSeconds: 10, timeoutSeconds: 5 }
          { type: 'Liveness', tcpSocket: { port: port }, periodSeconds: 30 }
        ]
      }]
      scale: { minReplicas: inference ? 1 : 0, maxReplicas: 1 }
    }
  }
  dependsOn: [pull, readWeights]
}
output containerAppName string = app.name
output endpoint string = 'https://${app.properties.configuration.ingress.fqdn}'
output deployedImage string = image
