# MuseTalk 1.5

Self-hosted portrait lip sync using [MuseTalk 1.5](https://github.com/TMElyralab/MuseTalk).
The bundled female and male presenters use six-second looping reference videos with subtle head movement
and a blink. DWPose landmarks determine the crop for each frame. BiSeNet identifies the skin and lips
for a feathered lower-face blend that preserves the original eyes and head motion. Uploaded photos use
the same preprocessing once per request on CPU. Occlusions, angled portraits and unusual framing can cause
detection failures or visible seams. Use only portraits and speech you have permission to process.

The renderer estimates lighting and color differences on each cheek separately. It fades generated
motion toward the tracked jawline and smooths small frame-to-frame changes outside the mouth.
Lips and teeth retain the current frame's timing. Bundled loops also use adjacent frames to stabilize
mask edges across the loop boundary. This processing reuses the tracked portrait files and weights.

## Deploy

1. Set the environment secret VIDEO_MUSETALK_API_KEY to at least 32 random non-whitespace characters.
2. Run the MuseTalk infrastructure, sync and release workflows in that order in the same environment.
   The dedicated Premium Files share provisions 100 GiB. Sync verifies the pinned revisions and large file
   checksums before marking the version ready. Only the release smoke test runs the model on the GPU.
3. Release the API to pick up the deployment endpoint and secret. For local API configuration use
   TextToVideo__MuseTalk__Endpoint (service origin) and TextToVideo__MuseTalk__ApiKey.
4. Use Manage - Text to Video - MuseTalk to stop or start the service. Stopping discards jobs and
   retains the billable weights share. ACR scaling remains manual.

For an existing deployment upgrading to tracked portraits, run **Sync** and then **Release** for MuseTalk.
The new weights version includes both ONNX models. The previous weights directory lacks these files.
No infrastructure or API change is required.

## Reference video maintenance

After replacing a loop, regenerate both tracks using the MuseTalk dependencies and a local synced
weights directory containing the two ONNX files. Run this from the repository root.

```sh
python backend/TextToVideo/MuseTalk/face_tracking.py <weights-directory>
```

Commit the matching MP4 and NPZ files together. The image build checks their hashes.
When changing tracking models, bump the format in weights.json and regenerate both tracks.

## Playground

Open **Video playgrounds → Presenters → MuseTalk** to test recorded or synthesized speech. The browser automatically splits narration longer than ten seconds and combines the results into one MP4.
Choose a bundled portrait or upload a centered, front-facing photo. Each model keeps its own recent clips.
The timing panel estimates remaining generation time once it has observed batch progress.

In **Video Studio**, select **Animated screens**, turn on narration and choose a MuseTalk presenter.
Use the planned placement or edit individual screens. Studio splits long narration into overlapping requests,
blends the portrait frames and uses the continuous original speech track.

## Advanced settings

Natural keeps the Phase 2 defaults. Expressive shifts the crop center down 5 px and uses 20%
stabilization. Smooth uses 75% stabilization. Adjust a slider or toggle to customize the settings.
Regenerate reuses the prepared speech and current seed. Choose another recent render made with
the same audio under **Compare with**. Play, pause or seek A to control both videos. B is muted.

**Save as default** stores the six settings in this browser for new requests and future Video Studio
renders. Existing clips stay unchanged. To restore the original defaults, choose **Reset to Natural**
and save. For an upgrade from Phase 2, release the MuseTalk service before deploying the frontend.
There are no additional weights.

## API

POST /api/admin/video-playground/musetalk/jobs/presenter with an authenticated administrator session.
Send profile (female or male), pcm (base64 signed 16-bit little-endian mono speech at 24 kHz, up to 10 seconds),
optional seed and optional portrait (base64 832 x 480 JPEG, no data URL). A supplied portrait replaces the
bundled profile. For video profiles, referenceFrame sets the starting frame at 25 fps and wraps at the loop boundary. Motion prompts do not drive MuseTalk. Poll GET /api/admin/video-playground/musetalk/jobs/{id},
download /content under that job and DELETE the job afterwards. Output is a 25 fps 832 x 480 H.264 MP4 with
the original speech encoded as stereo AAC. The service returns a completed file after generation.

The optional MuseTalk-only `quality` object accepts these fields. Numeric values are integers.

| Field | Range | Default | Effect |
| --- | --- | --- | --- |
| audioOffsetMs | -300 to 300 | 0 | Positive delays mouth movement. Output audio stays unchanged. |
| cropOffsetPx | -20 to 20 | 0 | Positive moves the crop center down while keeping the chin anchored. |
| blendStrength | 0 to 100 | 100 | At zero the original portrait plays without generated mouth motion. |
| stabilization | 0 to 100 | 45 | Smooths frame differences outside the lips. |
| skinMatching | boolean | true | Corrects lighting using the cheeks. |
| jawBlending | boolean | true | Fades the generated patch at the jawline. |

Long narration applies the offset once before splitting. Samples beyond either end are trimmed
and the exposed interval is filled with silence. Leave a little silence at both ends for large offsets.

## Model provenance

The pinned [MuseTalk weights](https://huggingface.co/TMElyralab/MuseTalk) include LICENSE.txt and NOTICE.
Review these and the separate terms for [Whisper Tiny](https://huggingface.co/openai/whisper-tiny),
[DWPose](https://huggingface.co/yzd-v/DWPose), [BiSeNet ResNet34](https://huggingface.co/facefusion/models-3.0.0)
and [SD VAE](https://huggingface.co/stabilityai/sd-vae-ft-mse) before deployment or redistribution.
The Docker build packages both MP4 loops and their precomputed tracks. These silent 832 x 480,
25 fps loops were generated from the original bundled portraits using LivePortrait with keyframed poses,
eye retargeting and motion interpolation. No LivePortrait weights are needed at runtime.
Use a fixed camera and small movements so the mouth stays inside the landmark search area.
