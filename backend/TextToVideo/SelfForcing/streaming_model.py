"""Self Forcing streaming adapter.

Inference algorithm adapted from guandeh17/Self-Forcing demo.py (Apache-2.0).
Changes: bounded owner-scoped jobs, deterministic RNG, no Flask/global broadcast,
no prompt logging, incremental JPEG delivery and MP4 export. Upstream LICENSE is
retained at /opt/self-forcing/LICENSE in the image.
"""
import base64
import math
from io import BytesIO
from pathlib import Path

import imageio.v2 as imageio
import torch
from PIL import Image
from omegaconf import OmegaConf
from pipeline import CausalInferencePipeline
from demo_utils.constant import ZERO_VAE_CACHE
from demo_utils.vae_block3 import VAEDecoderWrapper
from utils.wan_wrapper import WanDiffusionWrapper, WanTextEncoder
from rife import FrameWriter, load_interpolator


class StreamingModel:
    def __init__(self):
        self.interpolator = None
        config = OmegaConf.merge(OmegaConf.load('configs/default_config.yaml'),
                                 OmegaConf.load('configs/self_forcing_dmd.yaml'))
        self.encoder = WanTextEncoder().eval().requires_grad_(False).to(device='cuda', dtype=torch.bfloat16)
        # Enable upstream KV eviction at the original 21-latent capacity.
        # Retain the first block as an attention sink while recent blocks roll.
        self.transformer = WanDiffusionWrapper(is_causal=True, local_attn_size=21, sink_size=3)
        weights = torch.load('checkpoints/self_forcing_dmd.pt', map_location='cpu', weights_only=True)
        self.transformer.load_state_dict(weights['generator_ema'])
        del weights
        self.transformer.eval().requires_grad_(False).to(device='cuda', dtype=torch.float16)
        self.decoder = VAEDecoderWrapper()
        weights = torch.load('wan_models/Wan2.1-T2V-1.3B/Wan2.1_VAE.pth', map_location='cpu', weights_only=True)
        self.decoder.load_state_dict({key: value for key, value in weights.items() if 'decoder.' in key or 'conv2' in key})
        self.decoder.eval().requires_grad_(False).to(device='cuda', dtype=torch.float16)
        self.pipeline = CausalInferencePipeline(config, device=torch.device('cuda'),
                                                generator=self.transformer, text_encoder=self.encoder, vae=self.decoder)

    @torch.inference_mode()
    def generate(self, request, path, progress, emit):
        pipeline = self.pipeline
        fps = request.get('outputFps') or 16
        if fps == 32 and self.interpolator is None:
            self.interpolator = load_interpolator(Path('/models/self-forcing'), 'cuda')
        condition = {key: value.half() for key, value in self.encoder(text_prompts=[request['prompt']]).items()}
        cache = [value.to(device='cuda', dtype=torch.float16).clone() for value in ZERO_VAE_CACHE]
        rng = torch.Generator(device='cuda').manual_seed(request['seed'])
        # The first three latents decode to 9 usable frames, then 12 per block.
        blocks = math.ceil((request['frames'] + 3) / 12)
        sent = 0
        try:
            pipeline._initialize_kv_cache(batch_size=1, dtype=torch.float16, device='cuda')
            pipeline._initialize_crossattn_cache(batch_size=1, dtype=torch.float16, device='cuda')
            # Preserve the original RNG sequence for short clips.
            noise = None
            if blocks <= 7:
                noise = torch.randn([1, blocks * 3, 16, 60, 104], device='cuda', dtype=torch.float16, generator=rng)
            with imageio.get_writer(str(path), fps=fps, codec='libx264', pixelformat='yuv420p') as writer:
                output = FrameWriter(writer, self.interpolator if fps == 32 else None)
                for block in range(blocks):
                    current = block * 3
                    if noise is None:
                        noisy = torch.randn([1, 3, 16, 60, 104], device='cuda', dtype=torch.float16, generator=rng)
                    else:
                        noisy = noise[:, current:current + 3]
                    for index, timestep_value in enumerate(pipeline.denoising_step_list):
                        progress(round(sent * 99 / request['frames']))
                        timestep = torch.ones([1, 3], device='cuda', dtype=torch.int64) * timestep_value
                        _, prediction = self.transformer(
                            noisy_image_or_video=noisy, conditional_dict=condition, timestep=timestep,
                            kv_cache=pipeline.kv_cache1, crossattn_cache=pipeline.crossattn_cache,
                            current_start=current * pipeline.frame_seq_length)
                        if index + 1 < len(pipeline.denoising_step_list):
                            flat = prediction.flatten(0, 1)
                            next_time = pipeline.denoising_step_list[index + 1] * torch.ones([3], device='cuda', dtype=torch.long)
                            noisy = pipeline.scheduler.add_noise(flat,
                                torch.randn(flat.shape, device=flat.device, dtype=flat.dtype, generator=rng),
                                next_time).unflatten(0, prediction.shape[:2])
                    self.transformer(noisy_image_or_video=prediction, conditional_dict=condition,
                        timestep=torch.zeros_like(timestep), kv_cache=pipeline.kv_cache1,
                        crossattn_cache=pipeline.crossattn_cache, current_start=current * pipeline.frame_seq_length)
                    pixels, cache = self.decoder(prediction.half(), *cache)
                    if block == 0:
                        pixels = pixels[:, 3:]
                    for frame in pixels[0]:
                        if sent >= request['frames']:
                            break
                        array = output.append(frame)
                        buffer = BytesIO()
                        Image.fromarray(array).save(buffer, format='JPEG', quality=80)
                        emit(base64.b64encode(buffer.getvalue()).decode('ascii'))
                        sent += 1
                    progress(round(sent * 99 / request['frames']))
                output.finish()
            if sent != request['frames']:
                raise RuntimeError('Unexpected decoded frame count')
        finally:
            pipeline.kv_cache1 = None
            pipeline.crossattn_cache = None
