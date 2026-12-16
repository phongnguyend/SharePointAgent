# Self-hosted text to speech

The Voice playground has independent Kokoro, KittenTTS and Azure Speech tabs. Each keeps its own request tabs. Video Studio lists configured local voices under **Narration → Self-hosted voices**. Select a specific voice to synthesize locally. **Auto** continues to use Azure Speech. Changing a local voice replaces the saved narration when you run **Generate voice**.

| Deployment | Voice IDs | Model files |
| --- | --- | --- |
| Kokoro | af_heart, am_michael, bf_emma, bm_george | [Kokoro v1.0 INT8](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0) |
| KittenTTS | Bella, Jasper, Luna, Bruno, Rosie, Hugo, Kiki, Leo | [KittenTTS Mini 0.8](https://huggingface.co/KittenML/kitten-tts-mini-0.8/tree/c02725660cea441db4c383af69f1f26f5cd00947) |

Both engines use CPU ONNX inference for English text. The KittenTTS adapter implements the [KittenML v0.8.1 ONNX input format](https://github.com/KittenML/KittenTTS/releases/tag/0.8.1) with eSpeak phonemes and preset voices. Review upstream model and dependency licenses before redistributing images or weights.

## Deploy

1. Deploy the shared infrastructure and configure the same Azure OIDC credentials and resource group as TextToVideo. The deployer needs ACR build, role assignment, and storage account key access for sync and blob checks.
2. In each GitHub environment (dev or test), set a distinct random secret for each selected model. Use at least 32 printable ASCII characters without spaces. For example, generate 32 random bytes encoded as hex.
3. Run **Deploy - Text to Speech - <model> Infrastructure** to bootstrap the app and assign permissions. **Sync - Text to Speech - <model>** provisions storage independently and uploads checksum-verified weights. Run Sync again if the manifest changes or blobs are removed.
4. Run **Release - Text to Speech - <model>**. It reuses content-tagged images, uses nativebuild when available, signs in again before resolving the image digest, and verifies the new revision with real speech. ACR scaling remains manual.
5. Run **Release - API** and publish the frontend. The API release reads the model deployment outputs and uses Container App secret references. Never put keys in browser configuration.

For a region change, Infrastructure stages a bootstrap in the new region and leaves an existing target app intact. The API and Manage workflows continue to read the previous app deployment until the model release updates it. Run **Sync**, then **Release** for the model in the selected environment. After the speech or inference check passes, run **Release - API**. The old app and storage remain in Azure.

| GitHub secret | API endpoint setting | API key setting |
| --- | --- | --- |
| TTS_KOKORO_API_KEY | TextToSpeech__Kokoro__Endpoint | TextToSpeech__Kokoro__ApiKey |
| TTS_KITTENTTS_API_KEY | TextToSpeech__KittenTTS__Endpoint | TextToSpeech__KittenTTS__ApiKey |

Use the root HTTPS URL from the release summary, with or without a trailing slash. HTTP is accepted only for loopback. An unset endpoint or key leaves that playground unconfigured. Each app has one warm 2 vCPU, 4 GiB replica after release. Use **Manage** to stop, start, restart or check it. Stopping leaves the Standard LRS blobs in place. Deleting weights prevents future starts until Sync restores them. **Report capacity** lists both apps.

## Local Docker test

Run in PowerShell from the repository root. Set TTS_API_KEY in the environment before starting the container. Change the model name to KittenTTS to test the other deployment.

```powershell
$model = 'Kokoro'
$folder = Join-Path $env:TEMP "speech-$model"
python backend/TextToSpeech/shared/weights.py "backend/TextToSpeech/$model/weights.json" $folder
docker build -t speech-local -f "backend/TextToSpeech/$model/Dockerfile" backend/TextToSpeech
docker run --rm -p 127.0.0.1:8000:8000 -e TTS_API_KEY -v "${folder}:/tmp/weights:ro" speech-local
```

The health route is GET /health. POST /v1/audio/speech requires a Bearer key and a JSON body such as `{"text":"Hello world","voice":"af_heart","format":"wav"}`. Use a bare voice ID for the container. The global-admin API uses provider-prefixed IDs such as `kokoro:af_heart` to select the configured service. Both return binary WAV or MP3. Each replica accepts one active request, up to 3,000 characters, and returns HTTP 429 when busy. Speech generation is synchronous. Browser cancellation can leave inference running until that request completes.
