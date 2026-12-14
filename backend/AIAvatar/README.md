# Audio2Face-3D

AI Avatar uses the [NVIDIA Audio2Face-3D v2.3.1 Claire](https://huggingface.co/nvidia/Audio2Face-3D-v2.3.1-Claire) ONNX regression checkpoint. Review the NVIDIA Open Model License before using the weights. The service runs on CPU with 2 vCPU and 4 GiB of memory. It fits the predicted skin geometry to the supplied blendshape basis using a constrained least-squares approximation.

Choose Kokoro or KittenTTS narration, or upload a browser-decodable recording up to 12 MB and 60 seconds. The browser converts it to mono 16 kHz PCM. The service accepts one request at a time. After generation, play the audio and switch between female and male 3D humans or the robot without resubmitting speech. Download the audio and JSON separately. The JSON contains the frame rate, ordered names and arrays of facial weights at 30 fps. The service processes complete clips.

The human preview and Video Studio MP4 export share a Three.js renderer. It samples facial weights by name at the current audio time and adds subtle head motion and blinks. WebGL 2 is required for 3D humans. Select an illustrated presenter in Video Studio for a 2D alternative.

The frontend bundles [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox) business female 04 and business male 01 from [these GLB conversions](https://github.com/interviewflowai/talking-avatar/tree/ba8231df85edd82138dbe548371a0e44b203972f/avatars). Keep the [MIT license](../../frontend/public/assets/presenters/LICENSE) with the models. These assets ship with the frontend and do not require a server-side sync.

### MakeHuman profiles

The AI Avatar preview starts with the female MakeHuman model. Select the male profile, either Rocketbox profile or the robot to compare the same performance. Video Studio uses the same MakeHuman models under **3D human**. The selected voice remains independent.

The [MakeHuman assets](../../frontend/public/assets/presenters/MAKEHUMAN.txt) were exported offline with HumanForge using the MPFB2 rig and 2K skin textures. Each self-contained GLB loads on demand. Keep sparse morph offsets as floating-point data when exporting. Verify jaw opening, blinking and speech playback in WebGL after changing the files. The renderer uses the Mixamo head bone, the eye mesh for framing and combined left/right lip controls.

## Deployment

1. Deploy shared infrastructure. Set a unique GitHub environment secret `AIAVATAR_AUDIO2FACE3D_API_KEY` with at least 32 printable ASCII characters without whitespace.
2. Run the Audio2Face-3D **Infrastructure**, **Sync**, and **Release** workflows in order. The weights are stored on a separate Standard Azure Files share with a 5 GiB quota. Sync verifies the SHA-256 of each file. Repeat it after manifest changes.
3. Run **Release - API** and publish the frontend. For local API configuration use `AIAvatar__Audio2Face3D__Endpoint` with the root HTTPS endpoint and `AIAvatar__Audio2Face3D__ApiKey` with the same secret. Only the API needs the key.
4. **Manage - AI Avatar - Audio2Face-3D** supports start, stop, restart and status. Stop the app when idle to release the warm replica.

The entry points are `.github/scripts/release-ai-avatar.ps1` and `.github/scripts/manage-ai-avatar.ps1`. The registry repository is `ai-avatar/audio2face3d`. The runtime exposes GET /health and POST /v1/animate. The latter requires Bearer authentication and raw signed 16-bit little-endian PCM with application/octet-stream content type.

For local Docker testing, export MODEL_API_KEY in your shell, then run from the repository root.

```sh
python .github/scripts/check-model.py backend/AIAvatar/Audio2Face3D ./avatar-weights
docker build -t avatar-local backend/AIAvatar/Audio2Face3D
docker run --rm -e MODEL_API_KEY -v "$PWD/avatar-weights:/models:ro" -p 127.0.0.1:8000:8000 avatar-local
```
