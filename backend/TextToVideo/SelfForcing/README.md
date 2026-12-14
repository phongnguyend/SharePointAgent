# SelfForcing

Runs the Apache-2.0 [Self Forcing](https://github.com/guandeh17/Self-Forcing) DMD checkpoint, based on Wan 2.1 1.3B. The Dockerfile pins upstream source `33593df3e81fa3ec10239271dd2c100facac6de1`. [weights.json](weights.json) pins the [checkpoint revision](https://huggingface.co/gdhe17/Self-Forcing/tree/2f8b779212da279d212c22a509b66ad6552f350e) and Wan base revision. Source and license remain at `/opt/self-forcing` in the image.

Run **Sync - Text to Video - SelfForcing** before the first release and when either model revision changes. The workflow streams large files into Azure Premium Files, verifies SHA-256 checksums and resumes completed files on retry. The container mounts that version at `/models/self-forcing` read-only. Links in the image expose the base model and checkpoint at the paths expected by the upstream loader.

The adapter retains attention and VAE context across causal blocks, decodes each block, and immediately emits JPEG frames. It uses four distilled denoising steps and a fixed prompt/seed per clip. Negative prompts are not supported. Frames stream as generated; MP4 export runs alongside streaming.

## Long videos

Select 15, 30 or 60 seconds in the Self Forcing duration menu (240, 480 or 960 frames at 16 fps). Each request generates a single silent 832 × 480 shot. A stable subject and simple camera movement help limit drift. Longer shots can still lose detail or change subject over time.

The attention cache holds 21 latent frames. It retains the first three and rolls the remaining context as new blocks arrive. Blocks share decoder state and write into one MP4. The server retains the most recent 81 JPEG previews per job. Late or slow subscribers may see gaps in the frame indices. The finished MP4 includes all frames. Cancelling discards the partial MP4.

## Optional 32 fps playback

Select **32 fps · RIFE** for smoother motion in the downloaded MP4. The default is 16 fps. The API accepts `outputFps` of 16 or 32 on SelfForcing only. The `frames` field always counts native frames at 16 fps. For example, 240 frames with `outputFps` set to 32 produces 480 frames over 15 seconds. Previews still stream the 240 originals.

The worker loads [RIFE v4](https://huggingface.co/TensorForger/RIFE-safetensors/tree/78a62b7c2dd910536432d6c2c3a25e76f14fbf78) on the first interpolated request. The [MIT license](rife/LICENSE) and adapted architecture ship with the image. RIFE estimates one midpoint per adjacent pair, including across block boundaries, and holds the last frame for one extra tick. This adds GPU work and can introduce artifacts during fast motion or occlusion.

Run **Sync - Text to Video - SelfForcing** once before releasing this version. Sync adds the 12 MB checkpoint pinned in [checkpoint.json](rife/checkpoint.json) to an already complete share without replacing the base weights. Then release SelfForcing and the frontend in that order. The GPU smoke test checks incremental previews across cache rollover and decodes the full 15-second 32 fps MP4.

This implementation keeps the encoder and generator on GPU. Use an A100 (80 GB recommended) and at least 64 GiB host memory. The Docker build compiles pinned Flash Attention with the CUDA development image in ACR. Measure performance on the deployed GPU. Playback rate and generation speed can differ.

Build from the [parent context](../README.md). Independent pipelines: `self-forcing-ci.yml`, `sync-self-forcing.yml`, `infra-self-forcing.yml`, `release-self-forcing.yml`, and `manage-self-forcing.yml`. Azure parameters are under `infra/TextToVideo/SelfForcing`.
