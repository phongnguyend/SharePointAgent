targetScope = 'resourceGroup'

param workloadName string
@allowed(['dev', 'test'])
param environmentName string
param location string
@allowed(['wan21', 'ltx2', 'self-forcing', 'longcat', 'musetalk'])
param modelName string

var storageId = modelName == 'musetalk' ? 'mt' : modelName == 'longcat' ? 'lc' : modelName == 'self-forcing' ? 'sf' : (modelName == 'wan21' ? 'wan21' : 'ltx2')

// Separate accounts isolate SMB credentials and allow concurrent model syncs.
resource account 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'video${storageId}${uniqueString(resourceGroup().id, workloadName, environmentName, location)}'
  location: location
  sku: { name: 'Premium_LRS' }
  kind: 'FileStorage'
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
    shareQuota: modelName == 'ltx2' ? 200 : 100
  }
}

output storageAccountName string = account.name
output storageLocation string = location
output shareQuotaGiB int = share.properties.shareQuota
