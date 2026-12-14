targetScope = 'resourceGroup'
param workloadName string
param environmentName string
param location string
@allowed(['kokoro', 'kittentts'])
param modelName string

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'tts${uniqueString(resourceGroup().id, workloadName, environmentName, modelName, location)}'
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}
resource blobs 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' existing = {
  parent: storage
  name: 'default'
}
resource weights 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobs
  name: 'weights'
  properties: { publicAccess: 'None' }
}
output storageAccountName string = storage.name
