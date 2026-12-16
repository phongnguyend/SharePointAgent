targetScope = 'resourceGroup'

param workloadName string
@allowed(['dev', 'test'])
param environmentName string
param location string
@allowed(['gemma', 'qwen4', 'audio2face3d'])
param modelName string

// Separate accounts isolate SMB credentials and allow concurrent model syncs.
resource account 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'aim${take(modelName, 3)}${uniqueString(resourceGroup().id, workloadName, environmentName, location)}'
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    allowSharedKeyAccess: true
  }
}

resource files 'Microsoft.Storage/storageAccounts/fileServices@2023-05-01' = {
  parent: account
  name: 'default'
  properties: {}
}

resource share 'Microsoft.Storage/storageAccounts/fileServices/shares@2023-05-01' = {
  parent: files
  name: 'weights'
  properties: {
    enabledProtocols: 'SMB'
    // Allow a new checkpoint to be staged while the old version is still serving.
    shareQuota: modelName == 'qwen4' ? 128 : (modelName == 'gemma' ? 64 : 5)
  }
}

output storageAccountName string = account.name
output storageLocation string = location
output shareQuotaGiB int = share.properties.shareQuota
