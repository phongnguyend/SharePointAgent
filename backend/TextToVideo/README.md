# Text to video playground

Global Admins can open **Playgrounds → Video** to generate 832×480 videos using independently hosted models. Shared request tabs support maximize/restore, seeds, cancellation, progress, MP4 preview, and download.

| Model | Behavior |
| --- | --- |
| [Wan21](Wan21/README.md) | Wan 2.1 1.3B, 10–50 denoising steps, negative prompts, completed MP4 |
| [SelfForcing](SelfForcing/README.md) | Self Forcing 1.3B DMD, four fixed steps, native previews and 16 fps or RIFE-interpolated 32 fps MP4 |
| [LTX2](LTX2/README.md) | LTX-2 19B, 10–50 steps, negative prompts, completed MP4 with generated stereo audio |

Wan21 and SelfForcing use Apache-2.0. LTX2 has separate model terms. All three models pin checkpoints in `weights.json` and load them from read-only directories. Inference runs offline.

## Local builds and configuration

Each model owns its Dockerfile and dependencies. `shared/` contains the authenticated HTTP service and bounded job worker; `tests/` runs without GPU libraries. The build context is **`backend/TextToVideo`**, not the model subfolder:

```powershell
docker build -f backend/TextToVideo/Wan21/Dockerfile -t video-wan21 backend/TextToVideo
docker build -f backend/TextToVideo/SelfForcing/Dockerfile -t video-self-forcing backend/TextToVideo
docker build -f backend/TextToVideo/LTX2/Dockerfile -t video-ltx2 backend/TextToVideo
```

For local video runs, prepare weights outside the Docker context using Python 3.11. Select the desired command. Wan21 also needs CPU PyTorch, NumPy and safetensors. The destination includes a version subdirectory. Use the path printed at completion as `WAN_WEIGHTS`, `SELF_FORCING_WEIGHTS` or `LTX_WEIGHTS`.

```powershell
pip install huggingface-hub==0.36.0
pip install torch==2.6.0 --index-url https://download.pytorch.org/whl/cpu
pip install numpy==1.26.4 safetensors==0.5.3
python backend/TextToVideo/sync_weights.py Wan21 --local ../weights/wan21
python backend/TextToVideo/sync_weights.py SelfForcing --local ../weights/self-forcing
python backend/TextToVideo/sync_weights.py LTX2 --local ../weights/ltx2
```

Use a Linux NVIDIA host with the NVIDIA Container Toolkit. Set `VIDEO_API_KEY` to a random token of at least 32 non-whitespace characters.

```powershell
docker run --rm --gpus all -p 127.0.0.1:8001:8000 -e VIDEO_API_KEY --mount "type=bind,source=$env:WAN_WEIGHTS,target=/models/wan,readonly" video-wan21
docker run --rm --gpus all -p 127.0.0.1:8002:8000 -e VIDEO_API_KEY --mount "type=bind,source=$env:SELF_FORCING_WEIGHTS,target=/models/self-forcing,readonly" video-self-forcing
docker run --rm --gpus all -p 127.0.0.1:8003:8000 -e VIDEO_API_KEY --mount "type=bind,source=$env:LTX_WEIGHTS,target=/models/ltx2,readonly" video-ltx2
```

Configure the main API using user secrets or environment variables:

| Model | Endpoint setting | Credential setting |
| --- | --- | --- |
| Wan21 | `TextToVideo__Wan21__Endpoint` | `TextToVideo__Wan21__ApiKey` |
| SelfForcing | `TextToVideo__SelfForcing__Endpoint` | `TextToVideo__SelfForcing__ApiKey` |
| LTX2 | `TextToVideo__LTX2__Endpoint` | `TextToVideo__LTX2__ApiKey` |

Use `http://localhost:8001` / `http://localhost:8002` / `http://localhost:8003` locally, or the deployment's HTTPS endpoint. The credential must match that container's `VIDEO_API_KEY`. Only HTTPS and loopback HTTP endpoints are accepted. Credentials stay on the server. Unconfigured models remain visible but cannot run.

## Service contract

The admin proxy is `/api/admin/video-playground/{wan21|self-forcing|ltx2}/jobs`. POST creates a job; GET/DELETE `/{id}` reads/cancels/deletes it; `/{id}/content` downloads MP4; `/{id}/stream` streams SelfForcing frames. All operations require Global Admin. The API supplies the authenticated user ID and service key.

The inference service exposes equivalent routes under `/v1/videos`. Except for `GET /health`, all requests require `Authorization: Bearer <key>` and `X-Video-Owner`. Direct callers are trusted: possession of the service key allows specifying an owner. Browser-supplied owner headers are never forwarded by the main API.

POST accepts `prompt` (1–2,000 characters), `negativePrompt` (up to 2,000), `frames` (17, 33, 49, or 81), `steps`, and `seed` (0–2,147,483,647). [SelfForcing](SelfForcing/README.md#long-videos) also accepts 240, 480 and 960 native frames and requires four steps and an empty negative prompt. Its optional `outputFps` selects 16 (default) or 32 fps for the silent MP4. Wan and LTX2 default to 30 steps. [Wan21](Wan21/README.md#image-conditioned-continuation) produces silent video at 16 fps and also accepts 160, 240 and 480 frames (10, 15 and 30 seconds). [LTX2](LTX2/README.md#long-videos) produces video with stereo audio at 24 fps and also accepts 240, 360 and 720 frames (10, 15 and 30 seconds).

SelfForcing streams newline-delimited JSON. `frame` messages contain `index` and a base64 JPEG in `data`; `status` messages include job status and progress. Decoded frames arrive before the whole clip completes. The browser plays a bounded frame queue and downloads the final MP4. This is finite-clip streaming, not an unlimited live session or mid-generation prompt editing. Actual throughput depends on GPU, startup, and network; no fixed real-time FPS is guaranteed.

Jobs are serialized on one GPU worker, capped at eight including retained results, and isolated by owner. Cancellation takes effect at the next denoising/frame boundary. Completed jobs/files/frame buffers expire after one hour or can be deleted immediately. Closing a request tab attempts cancellation/deletion; disconnected browsers can leave bounded jobs until expiry. No database or SystemOne usage records are created. Restarts, revisions, and stop operations discard all jobs; startup removes orphaned service MP4 files.

Keep one Uvicorn worker and one replica. Multiple replicas or scale-to-zero require a durable shared queue/object store first. This wrapper does not log prompts. Generated files temporarily exist on the server; downloaded blobs remain in the browser until the request tab closes.

## Presenters

[MuseTalk 1.5](MuseTalk/README.md) and [LongCat Avatar 1.6](LongCat/README.md) support long narration in **Presenters** and **Video Studio → Animated screens**.

Open **Video playgrounds → Presenters** to test a bundled or uploaded portrait. For speech over ten seconds the browser submits overlapping clips, blends the cuts and exports a single 25 fps MP4 with continuous audio. Long renders require WebCodecs and can show slight changes in pose at cuts. LTX2 remains available for general video generation.

## Video Studio

For **Animated screens**, choose a narration voice and a **Presenter**. Specify placement in the brief, for example “Show the presenter only on screens 2 and 4.” Otherwise the director chooses where a presenter fits. Review the plan and change **Presenter on this screen** in **Edit scene**. Placement follows the scene when reordered. Selecting **None** or **Captions only** disables presenters without clearing the plan. The voice is selected separately.

- **3D human** and **Illustrated** use the self-hosted [Audio2Face-3D service](../AIAvatar/README.md) and API key (`AIAvatar__Audio2Face3D__Endpoint` and `AIAvatar__Audio2Face3D__ApiKey`). Each presenter screen supports up to 60 seconds of speech. The 3D option requires WebGL 2 and uses the same human models as the AI Avatar preview. Voice selection is independent of the presenter.

To change the presenter on an existing timeline, select a new option and render or resume output. This reuses the saved narration and unchanged clips. Pausing cancels an in-progress presenter request. Resume generates that clip again.

Choose Azure OpenAI or [self-hosted Gemma or Qwen4](../LLM/README.md) as director for new storyboards.

For local narration, select a configured [Kokoro or KittenTTS voice](../TextToSpeech/README.md) instead of Auto.

Open **Video Studio** alongside Wan21, SelfForcing and LTX2. Enter a single brief of up to 32,000 characters. Include any exact facts, desired chapters, length, language and visual direction. **Generate video** plans and renders in one step. **Plan scenes** lets you review or edit the result first. Review factual claims, numbers and narration before publishing.

The global-admin API route `POST /api/admin/video-playground/studio/plan` accepts `prompt`, `engine` and optional `director`. It sends the brief to the selected director using structured output. The plan contains 2 to 24 scenes of 3 to 90 seconds each and up to 10 minutes of planned material. Each output has a separate Studio timeline stored in this browser. Existing manual model timelines stay separate. Replacing a plan requires confirmation. Resume reuses completed clips.

Deploy the API and frontend together. Every new Studio scene requires a composition, even for footage, so switching outputs keeps the planned layout. Use **Plan scenes** again for timelines created with the previous format. Download any old clips you want to keep before replacing the timeline.

- **Animated screens** renders dynamic compositions at 1920 x 1080 and 30 fps. Each scene has one to six blocks in up to three rows. Edit the theme, row grouping, relative widths, block styles and reveal order in the scene editor. Choose highlights, facts, numbered steps and notes. The browser uses WebCodecs H.264 and native or local WebAssembly AAC encoding. A common background, masthead and fades connect screens. Auto narration uses Azure Speech and prefers the requested locale, then another voice in the same language. Missing configuration or unavailable voices stop generation with an error. Select a named voice to override Auto, or Captions only for a silent export. To add audio to a silent timeline, select a narrator and generate voice before rendering. Choose **Plan scenes** to see estimates, **Generate voice** to measure and save every narration track, then **Render output**. **Generate video** runs all three stages automatically. Each narrated screen lasts the measured audio length plus 200 ms before speech and 400 ms after, rounded up to a whole frame. The timeline updates after each measurement. The original planned duration remains visible and applies to captions-only output. Saved audio is reused after visual edits and regenerated when narration or voice changes. Captions and animations share estimated speech timing. A presenter can appear alongside the composition on selected narrated screens.
- **Wan21**, **SelfForcing** and **LTX2** use the selected service for every shot. Studio rounds each duration to the closest supported frame count. The existing timeline joins the clips with hard cuts. Choose **Original soundtrack** for LTX2 audio or **Silent** for silent models. Azure narration replaces any original audio and adjusts playback speed to fit each measured voice track.

Change **Output** to reuse the current storyboard and measured voice tracks in an empty timeline. If the destination contains a different saved plan, choose **Use previous storyboard** and confirm replacement. **Regenerate voice** requests fresh speech without running the planner or the video model. Use the microphone button to preview or download a scene's WAV. Animated screens with changed narration need rendering again for timing and captions. **Regenerate output** renders fresh clips using saved voice tracks. **Assemble MP4** reuses completed clips and can apply new narration to existing GPU footage.

Release the API and frontend together. Studio reuses existing Azure OpenAI and optional Speech settings. The screens renderer needs no GPU deployment. Keep the browser open for rendering and download the finished MP4 before clearing site data.

### Narration cues and transitions

Choose **Edit** on a screen. Enter a short, distinctive phrase from its narration in **Narration cue**
for a block or an individual chart entry. The first matching phrase triggers the reveal. Leave the field
empty for automatic timing. A missing phrase shows a warning and uses automatic timing.
Choose **One at a time** for independent block cues. **By row** and **Together** share the earliest cue
within each group. Keep items in spoken order.

The browser estimates word positions from word lengths and the voiced portions of the saved recording.
The speech services provide audio without word timestamps, so timing can differ from the spoken phrase.
Captions-only output uses the planned duration. Choose **Fade**, **Slide** or **Zoom** under **Transition**.
Transitions use each screen's own frames and meet on a shared background, keeping audio and duration intact.

### Animated components

Choose **Video Studio > Animated screens** and describe the data, sequence or milestones in the brief.
Use **Plan scenes**, edit a screen and pick the **Style** for each item. Reuse saved narration by editing
only the visuals and then rendering output. Animations use the scene clock and finish before the closing fade.

| Style | Input |
| --- | --- |
| Animated counter | One nonnegative target such as GBP 1,250.50 or 42%. The count starts at zero. |
| Bar, line and area charts | Two to four categories with nonnegative decimal values in the same unit. Put the unit in the subtitle. |
| Pie chart | Two to four parts of a whole with a positive total. Slice sizes use the relative values. |
| Dashboard | Two to four indicators with formatted values. |
| Timeline | Two to four dates or milestones in display order. |
| Flow diagram | Two to four stages and their actions, connected from left to right. |

Screens with a chart, dashboard, timeline or diagram can use up to two rows. A row containing one of
these components can hold up to two items. Give a graphic its own row for longer labels or a presenter.
For charts use a decimal point and omit grouping separators. For formatted text or negative figures,
use dashboard indicators. Check generated values against the brief before publishing.

## Multi-scene timelines

Select **Timeline** in a model playground. Set the prompt, duration, seed and other options, then select **Add scene** for each shot. Each model has one timeline per signed-in account in the current browser profile. SelfForcing scenes must use the same output frame rate. The timeline shows the start and end time of each shot. Move scenes with the arrows, preview a completed scene or edit and save it to regenerate only that shot.

**Generate timeline** processes scenes sequentially, then joins the encoded tracks with hard cuts into one downloadable MP4. Each scene starts independently. The browser stores prompts, settings, job IDs and completed clips in IndexedDB. Removing a scene deletes its local copy. Browser storage is local to the device and may be cleared or evicted. Download the finished MP4 for long-term storage. Use a private browser profile for sensitive content.

**Pause** stops polling and further submissions. A submitted GPU job can finish in the background. Use **Cancel job** to stop it. After a refresh, reopen Timeline and choose **Resume timeline**. Expired jobs are regenerated at scene granularity. Completed local clips are reused. If all scenes are ready, **Assemble MP4** exports them in the current order without GPU work. Multiple tabs can open the same timeline. Saved changes appear in other tabs automatically. Editing and rendering are serialized to protect saved clips.

Run `npm run test:timeline` in `frontend` with FFmpeg on PATH or set the `FFMPEG` environment variable to its executable. The tests use mock jobs and synthetic clips.

## Verification

```powershell
python -B -m unittest discover -s backend/TextToVideo/tests -v
dotnet test backend/SharePointAgent.Tests/SharePointAgent.Tests.csproj --filter FullyQualifiedName~VideoPlaygroundTests
```

Contract tests use a fake generator. Releases generate a clip on the GPU, check the MP4 and delete the test job. Wan21 generates 160 frames and verifies the completed continuation MP4. SelfForcing checks incremental delivery of 240 frames and a 480-frame interpolated MP4. LTX2 generates 240 frames and verifies the video format, frame count, audio length and nonzero audio samples. See [Azure setup and independent workflows](../../infra/TextToVideo/README.md).
