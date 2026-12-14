# LTX2

This playground uses the [Lightricks LTX-2 19B Diffusers checkpoint](https://huggingface.co/Lightricks/LTX-2/tree/64f65d09e0b76c96202b5bc09997673184cf9b5d) with its Gemma encoder. Review the model license and Gemma terms before deployment. The sync workflow downloads roughly 92 GB from the revision pinned in `weights.json`. Mount the completed directory read-only at `/models/ltx2`. Inference runs offline with CUDA bfloat16, CPU offload and tiled video decoding.

Describe sounds alongside visible actions, for example “A drummer strikes a cymbal. A bright crash echoes in the room.” The service generates both tracks together and encodes H.264 video and stereo AAC in one MP4. Playback is available after completion. Choose 17, 33, 49 or 81 frames for a short clip, or 240, 360 or 720 frames for 10, 15 or 30 seconds. All durations use 24 fps and 10–50 steps.

## Long videos

LTX2 generates both tracks in one pass with one extra video frame to match its temporal compression. The decoder blends 17 shared frames between adjacent 49-frame windows and sends each output frame to FFmpeg once. The encoder excludes the extra frame and trims the continuous stereo track to the requested duration.

Windowing limits decoder memory. Denoising still processes the entire sequence, so longer clips require more GPU memory and time. Start with 10 seconds and a single scene. Treat 30 seconds as experimental and check for visual drift and audio timing.

Follow the [local setup](../README.md) or [Azure deployment guide](../../../infra/TextToVideo/README.md). Release LTX2 before deploying the updated playground. Existing weights and infrastructure can be reused. The release smoke test requests 10 seconds, checks for 240 frames at 832×480 and 24 fps, and verifies audio length and nonzero samples. Listen to the result to judge audio quality and timing.
