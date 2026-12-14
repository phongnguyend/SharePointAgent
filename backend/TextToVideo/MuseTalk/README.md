# MuseTalk 1.5

Self-hosted portrait lip sync using [MuseTalk 1.5](https://github.com/TMElyralab/MuseTalk).
This adapter uses a single front-facing portrait, OpenCV face detection and a feathered lower-face mask.
The upper face, head and background stay still. Occlusions, angled portraits and unusual framing can cause
detection failures or visible seams. Use only portraits and speech you have permission to process.

## Deploy

1. Set the environment secret VIDEO_MUSETALK_API_KEY to at least 32 random non-whitespace characters.
2. Run the MuseTalk infrastructure, sync and release workflows in that order in the same environment.
   The dedicated Premium Files share provisions 100 GiB. Sync verifies the pinned revisions and large file
   checksums before marking the version ready. Only the release smoke test runs the model on the GPU.
3. Release the API to pick up the deployment endpoint and secret. For local API configuration use
   TextToVideo__MuseTalk__Endpoint (service origin) and TextToVideo__MuseTalk__ApiKey.
4. Use Manage - Text to Video - MuseTalk to stop or start the service. Stopping discards jobs and
   retains the billable weights share. ACR scaling remains manual.

## Playground

Open **Video playgrounds → Presenters → MuseTalk** to test recorded or synthesized speech. The browser automatically splits narration longer than ten seconds and combines the results into one MP4.
Choose a bundled portrait or upload a centered, front-facing photo. Each model keeps its own recent clips.
The timing panel estimates remaining generation time once it has observed batch progress.

In **Video Studio**, select **Animated screens**, turn on narration and choose a MuseTalk presenter.
Use the planned placement or edit individual screens. Studio splits long narration into overlapping requests,
blends the portrait frames and uses the continuous original speech track.

## API

POST /api/admin/video-playground/musetalk/jobs/presenter with an authenticated administrator session.
Send profile (female or male), pcm (base64 signed 16-bit little-endian mono speech at 24 kHz, up to 10 seconds),
optional seed and optional portrait (base64 832 x 480 JPEG, no data URL). A supplied portrait replaces the
bundled profile. Motion prompts do not drive MuseTalk. Poll GET /api/admin/video-playground/musetalk/jobs/{id},
download /content under that job and DELETE the job afterwards. Output is a 25 fps 832 x 480 H.264 MP4 with
the original speech encoded as stereo AAC. The service returns a completed file after generation.

## Model provenance

The pinned [MuseTalk weights](https://huggingface.co/TMElyralab/MuseTalk) include LICENSE.txt and NOTICE.
Review these and the separate terms for [Whisper Tiny](https://huggingface.co/openai/whisper-tiny)
and [SD VAE](https://huggingface.co/stabilityai/sd-vae-ft-mse) before deployment or redistribution.
The Docker build packages female.png and male.png from MuseTalk/portraits/. Replace these files and rebuild to change the default portraits.
