"""LongCat Avatar 1.6, one GPU, clean mono speech, eight-step mixed LoRA inference."""
import math
import tempfile
from pathlib import Path
from presenter_media import FPS, RATE, decode_portrait, encode

WINDOW = 93
OVERLAP = 13
STRIDE = WINDOW - OVERLAP
# Upstream routes v1.6 through the v1.5 Whisper architecture.
ARCH = 'avatar-v1.5'


def timing(samples):
    frames = math.ceil(samples * FPS / RATE)
    segments = 1 + max(0, math.ceil((frames - WINDOW) / STRIDE))
    return frames, segments


class LongCatModel:
    def __init__(self):
        # Load weights on the queue worker so health probes work during a cold start.
        self.pipe = None

    def load(self):
        import torch
        import torch.distributed as dist
        from transformers import AutoTokenizer, UMT5EncoderModel
        from longcat_video.pipeline_longcat_video_avatar import LongCatVideoAvatarPipeline
        from longcat_video.modules.scheduling_flow_match_euler_discrete import FlowMatchEulerDiscreteScheduler
        from longcat_video.modules.autoencoder_kl_wan import AutoencoderKLWan
        from longcat_video.modules.avatar.longcat_video_dit_avatar import LongCatVideoAvatarTransformer3DModel
        from longcat_video.audio_process import get_audio_encoder, get_audio_feature_extractor
        from longcat_video.context_parallel import context_parallel_util

        if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
            raise RuntimeError('LongCat requires a BF16 GPU')
        torch.cuda.set_device(0)
        if not dist.is_initialized():
            with tempfile.TemporaryDirectory() as folder:
                dist.init_process_group('nccl', init_method=(Path(folder) / 'rank').as_uri(), rank=0, world_size=1)
            context_parallel_util.init_context_parallel(1, 0, 1)
        root = '/models/longcat'
        whisper = root + '/whisper-large-v3'
        dit = LongCatVideoAvatarTransformer3DModel.from_pretrained(
            root, subfolder='base_model', cp_split_hw=[1, 1], torch_dtype=torch.bfloat16).to('cuda')
        for folder, key in [('loraA', 'dmd'), ('loraB', 'opsd')]:
            dit.load_lora(f'{root}/{folder}/lora.safetensors', key, multiplier=1.0,
                          lora_network_dim=128, lora_network_alpha=64)
        dit.enable_lora_mix('dmd', 'opsd', 1.0, 4)
        pipe = LongCatVideoAvatarPipeline(
            tokenizer=AutoTokenizer.from_pretrained(root, subfolder='tokenizer'),
            text_encoder=UMT5EncoderModel.from_pretrained(root, subfolder='text_encoder', torch_dtype=torch.bfloat16),
            vae=AutoencoderKLWan.from_pretrained(root, subfolder='vae', torch_dtype=torch.bfloat16),
            scheduler=FlowMatchEulerDiscreteScheduler.from_pretrained(root, subfolder='scheduler'),
            dit=dit, audio_encoder=get_audio_encoder(whisper, ARCH).to('cuda'),
            audio_feature_extractor=get_audio_feature_extractor(whisper, ARCH), model_type=ARCH)
        return pipe.to('cuda')

    def generate(self, request, path, progress, emit):
        import torch
        from PIL import Image, ImageOps

        if request.get('portrait'):
            image = decode_portrait(request['portrait'])
        else:
            portrait = Path(__file__).with_name('portraits') / (request['profile'] + '.png')
            with Image.open(portrait) as source:
                image = ImageOps.fit(source.convert('RGB'), (832, 480))
        progress(1)
        if self.pipe is None:
            self.pipe = self.load()
        progress(5)
        frames, segments = timing(len(request['pcm']) // 2)
        torch.cuda.reset_peak_memory_stats()
        with torch.no_grad():
            chunks = self.render(image, request, frames, segments, progress)
            encode(path, chunks, request['pcm'], frames)
        print(f'LongCat peak allocated GPU memory: {torch.cuda.max_memory_allocated() / 2**30:.2f} GiB')

    def render(self, image, request, frames, segments, progress):
        import numpy as np
        import torch
        from scipy.signal import resample_poly
        from PIL import Image

        samples = np.frombuffer(request['pcm'], dtype='<i2').astype(np.float32) / 32768
        voice = resample_poly(samples, 2, 3)
        length = (WINDOW + STRIDE * (segments - 1) + FPS) * 16000 // FPS
        embedding = self.pipe.get_audio_embedding(
            np.pad(voice, (0, length - len(voice))), fps=FPS, device='cuda', sample_rate=16000,
            model_type=ARCH, use_loudness_norm=False)
        if not torch.isfinite(embedding).all():
            raise ValueError('Invalid speech features')
        generator = torch.Generator(device='cuda').manual_seed(request['seed'])
        remaining = frames
        for index in range(segments):
            progress(10 + index * 85 // segments)
            centers = torch.arange(WINDOW)[:, None] + index * STRIDE + torch.arange(-2, 3)
            audio = embedding[centers.clamp(0, len(embedding) - 1)][None].to('cuda')
            options = dict(prompt=request['prompt'], negative_prompt='static, subtitles, blurry, deformed face',
                           num_frames=WINDOW, num_inference_steps=8, text_guidance_scale=1.0,
                           audio_guidance_scale=1.0, output_type='both', generator=generator,
                           audio_emb=audio, use_distill=True)
            if index == 0:
                output, latent = self.pipe.generate_ai2v(image=image, resolution='480p', **options)
                reference = latent[:, :, :1].clone()
            else:
                output, latent = self.pipe.generate_avc(
                    video=video, video_latent=latent, height=480, width=832, num_cond_frames=OVERLAP,
                    use_kv_cache=False, offload_kv_cache=False, enhance_hf=False, ref_latent=reference,
                    ref_img_index=10, mask_frame_range=0, **options)
            pixels = (output[0] * 255).astype(np.uint8)
            del output
            if index + 1 < segments:
                video = [Image.fromarray(frame) for frame in pixels]
            start = OVERLAP if index else 0
            chunk = pixels[start:start + remaining]
            remaining -= len(chunk)
            progress(10 + (index + 1) * 85 // segments)
            yield chunk
