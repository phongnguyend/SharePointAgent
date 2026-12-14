# Wan21

Runs [Wan-AI/Wan2.1-T2V-1.3B-Diffusers](https://huggingface.co/Wan-AI/Wan2.1-T2V-1.3B-Diffusers), Apache-2.0, through `WanPipeline`. `weights.json` pins checkpoint revision `0fad780a534b6463e45facd96134c9f345acfa5b`. The runtime uses PyTorch 2.6/CUDA 12.4, and Diffusers 0.34.0. The build checks Wan VAE tiling and CPU offload support before pushing the runtime image. VAE decoding uses float32 and diffusion uses bfloat16. Use a CUDA GPU with bfloat16 support. Azure uses A100 and 64 GiB host memory.

The sync workflow converts the text encoder and transformer to bfloat16 one shard at a time. Mount the completed directory read-only at `/models/wan`. The original shards stay in temporary storage during conversion. The decoder retains its original float32 weights.

## Image-conditioned continuation

Choose 10, 15 or 30 seconds (160, 240 or 480 frames at 16 fps). The first segment uses the original text-to-video model. [Wan VACE 1.3B](https://huggingface.co/Wan-AI/Wan2.1-VACE-1.3B-diffusers/tree/ec4d2cb062b548996b179d493fdd05340de702a1) conditions each continuation on the preceding nine frames. The worker encodes only new frames into a single silent 832 x 480 MP4. A single seed drives the sequence. Use one subject and consistent motion. Check for changes in appearance or motion at segment boundaries, particularly on longer shots.

Run **Sync - Text to Video - Wan21** before **Release - Text to Video - Wan21**, then deploy the playground. Sync adds the pinned VACE transformer under the existing weights directory and reuses completed base weights on Azure Files. Local users should sync into a fresh destination. Both pipelines share the tokenizer, text encoder and VAE. The release test generates a 10-second clip and checks its frame count, dimensions and frame rate.

This model returns a completed MP4. Use [SelfForcing](../SelfForcing/README.md) for incremental output.

Build from the [parent context](../README.md). Independent pipelines: `wan21-ci.yml`, `sync-wan21.yml`, `infra-wan21.yml`, `release-wan21.yml`, and `manage-wan21.yml`. Azure parameters are under `infra/TextToVideo/Wan21`.
