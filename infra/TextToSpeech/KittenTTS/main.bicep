targetScope = 'resourceGroup'
param workloadName string = 'sharepointagent'
param environmentName string
param location string = 'swedencentral'
param containerRegistryName string
param logAnalyticsWorkspaceName string
param image string
param weightsAccount string
@secure()
param apiKey string

module deployment '../shared/model.bicep' = {
  name: 'tts-kittentts'
  params: {
    workloadName: workloadName
    environmentName: environmentName
    modelName: 'kittentts'
    location: location
    containerRegistryName: containerRegistryName
    logAnalyticsWorkspaceName: logAnalyticsWorkspaceName
    image: image
    weightsAccount: weightsAccount
    apiKey: apiKey
  }
}
output containerAppName string = deployment.outputs.containerAppName
output endpoint string = deployment.outputs.endpoint
output deployedImage string = deployment.outputs.deployedImage
output deployedWeightsAccount string = weightsAccount
