# LongCat Video Avatar 1.6 trial

Use **Video playgrounds → Presenters** to generate a 480p talking shot. The browser automatically splits narration longer than ten seconds and combines the results into one MP4. The service is independent of LTX2. It uses the same video admin proxy and job protocol, with a separate key, endpoint, GPU app and checkpoint share.

In **Video Studio**, choose **Animated screens**, enable narration and select **Female** or **Male** under **Photorealistic · LongCat**. Use the planned presenter placement or edit individual screens.

Studio splits long narration into requests of up to ten seconds near quiet passages. It blends four overlapping Studio frames at each cut and uses the original uninterrupted voice track. Each request starts from the same bundled portrait, so pose changes may be visible. Completed screens are saved for resume. An interrupted screen restarts from its first request.

## First deployment

1. Configure the environment secret `VIDEO_LONGCAT_API_KEY` with at least 32 random non-whitespace characters. Use the same environment for the model and API releases.
2. Run **Deploy - Text to Video - LongCat Infrastructure** in the target environment with A100 quota. The initial deployment uses a placeholder.
3. Run **Sync - Text to Video - LongCat**. It provisions a 100 GiB Premium Files share and stages about 58.8 GiB from the two pinned repositories. A completed version includes both revisions. Plan additional storage before retaining a second version.
4. Run **Release - Text to Video - LongCat**. The release checks the weight marker, builds the image, deploys it by digest, then submits a two-second synthetic audio test. It checks 25 fps, dimensions, frame count and non-silent stereo AAC. The first request loads weights. A healthy HTTP endpoint alone does not confirm GPU inference.
5. Release the API and frontend. For local API configuration use `TextToVideo__LongCat__Endpoint` and `TextToVideo__LongCat__ApiKey`. The endpoint is the Container App origin without a route suffix.
6. Use **Manage - Text to Video - LongCat** to stop the app after testing. Stopping discards server jobs and retains the billable share. ACR capacity remains manually managed.

## Evaluate

Use a bundled portrait, seed 42 and a four-second Kokoro narration. Check the first syllable, lip closure, teeth, gaze and identity across the first continuation around 3.72 seconds. Use **Try new seed** to reuse the same speech. Repeat with a ten-second clip and check the revision logs for peak GPU allocation. Actual single-A100 performance and visual quality require this test.

For a custom image, use an authorized portrait and check the center crop before generation. The browser sends an 832 × 480 JPEG. Portraits and speech are sent through the authenticated API to the deployed model. Generated clips remain in the current tab until evicted from the three-clip history for that model or the tab closes. Download the selected MP4 to retain it.

## Implementation

The Dockerfile pins [LongCat-Video](https://github.com/meituan-longcat/LongCat-Video/tree/58eb336edc5c8c63389838727e40b8c18434e54e) and retains its license. The [avatar weights](https://huggingface.co/meituan-longcat/LongCat-Video-Avatar-1.6) and [base components](https://huggingface.co/meituan-longcat/LongCat-Video) are listed in weights.json. The adapter uses Whisper, eight distilled steps and mixed LoRA adapters. It bypasses vocal separation for speech-only input. Each continuation conditions on 13 previous frames and appends up to 80 new frames. The service trims the output to the narration rounded up to a video frame and muxes the original speech.

POST `/api/admin/video-playground/longcat/jobs/presenter` with `profile` (female or male), `pcm` (base64 raw mono signed PCM16 little-endian at 24 kHz), optional `portrait` (base64 JPEG without a data URL prefix), `prompt` and `seed`. Poll, download and delete using the usual LongCat video job endpoints.
