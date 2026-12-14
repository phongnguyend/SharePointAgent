# Text to speech infrastructure

See the [deployment and configuration guide](../../backend/TextToSpeech/README.md). Each model has separate dev and test parameters, an independently managed CPU Container App, and a private blob container. The app identity has ACR pull and Storage Blob Data Reader roles. Sync and release for the same model share a concurrency group. Different models can deploy in parallel.
