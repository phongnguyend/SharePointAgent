targetScope = 'resourceGroup'
param workloadName string = 'sharepointagent'
param environmentName string
param location string = 'swedencentral'
param containerRegistryName string
param logAnalyticsWorkspaceName string
param image string
param weightsAccount string
param weightsVersion string
@secure()
param apiKey string

module deployment '../../Models/model.bicep' = {
  name: 'model-audio2face3d'
  params: {
    workloadName: workloadName
    environmentName: environmentName
    modelName: 'audio2face3d'
    location: location
    containerRegistryName: containerRegistryName
    logAnalyticsWorkspaceName: logAnalyticsWorkspaceName
    image: image
    weightsAccount: weightsAccount
    weightsVersion: weightsVersion
    apiKey: apiKey
  }
}
output containerAppName string = deployment.outputs.containerAppName
output endpoint string = deployment.outputs.endpoint
output deployedImage string = deployment.outputs.deployedImage
output deployedWeightsAccount string = weightsAccount
output deployedWeightsVersion string = weightsVersion
