import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from imageio_ffmpeg import get_ffmpeg_exe

FPS = 24
WIDTH = 832
HEIGHT = 480


def rgb_chunks(video, frames, progress):
    # Convert only a few frames at a time.
    if video.shape[0] < frames or video.shape[1:] != (HEIGHT, WIDTH, 3):
        raise ValueError('Unexpected decoded video dimensions')
    for start in range(0, frames, 8):
        progress(92 + start * 7 // frames)
        batch = video[start:min(start + 8, frames)]
        yield (batch.clip(0, 1) * 255).round().astype('uint8').tobytes()


def decode_windows(pipeline, latents, frames, progress):
    """Decode aligned 49-frame windows, blending the 17 shared frames once."""
    import torch

    vae = pipeline.vae
    if vae.config.timestep_conditioning or vae.temporal_compression_ratio != 8:
        raise ValueError('Unsupported LTX2 video decoder')
    previous = None
    for start in range(0, frames, 32):
        progress(84 + 14 * start // frames)
        # Each window spans six 8-frame intervals plus the initial frame.
        window = latents[:, :, start // 8:start // 8 + 7].to(vae.dtype)
        pixels = vae.decode(window, None, return_dict=False)[0]
        count = min(49, frames - start)
        if pixels.shape[2] < count:
            raise ValueError('Truncated LTX2 video window')
        pixels = pixels[:, :, :count].float()
        if previous is not None:
            shared = previous.shape[2]
            ramp = torch.linspace(0, 1, shared, device=pixels.device).view(1, 1, -1, 1, 1)
            pixels[:, :, :shared] = torch.lerp(previous, pixels[:, :, :shared], ramp)
        final = start + count == frames
        keep = count if final else 32
        previous = None if final else pixels[:, :, keep:].clone()
        yield ((pixels[0, :, :keep].clamp(-1, 1) + 1) * 127.5).round().byte().permute(1, 2, 3, 0).cpu().numpy().tobytes()
        if final:
            return


def encode_mp4(path, chunks, frames, stereo_float32, sample_rate):
    if not stereo_float32 or frames < 1:
        raise ValueError('Missing audio or video')
    samples = round(frames * sample_rate / FPS)
    with TemporaryDirectory() as scratch:
        audio = Path(scratch) / 'audio.f32'
        audio.write_bytes(stereo_float32)
        command = [
            get_ffmpeg_exe(), '-nostdin', '-loglevel', 'error', '-y',
            '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{WIDTH}x{HEIGHT}',
            '-r', str(FPS), '-i', 'pipe:0',
            '-f', 'f32le', '-ar', str(sample_rate), '-ac', '2', '-i', str(audio),
            '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-af', f'apad,atrim=end_sample={samples}', '-movflags', '+faststart', str(path)
        ]
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
            try:
                for chunk in chunks:
                    encoder.stdin.write(chunk)
                encoder.stdin.close()
                if encoder.wait(timeout=120):
                    raise subprocess.CalledProcessError(encoder.returncode, command)
            except BaseException:
                encoder.kill()
                raise


class LTXModel:
    def __init__(self):
        import torch
        from diffusers import LTX2Pipeline

        if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
            raise RuntimeError('LTX2 requires a CUDA GPU with bfloat16 support.')
        self.pipeline = LTX2Pipeline.from_pretrained(
            '/models/ltx2', torch_dtype=torch.bfloat16, local_files_only=True)
        self.pipeline.enable_model_cpu_offload()
        # Width triggers tiling on both axes. The default 448px vertical stride
        # leaves one latent row at 480p, too small for reflection padding.
        self.pipeline.vae.enable_tiling(tile_sample_stride_height=HEIGHT)

    def generate(self, request, path, progress, emit):
        import torch

        frames = request['frames']
        long_clip = frames > 81
        # LTX2 needs 8n+1 frames. The final anchor is excluded from the MP4.
        model_frames = frames + 1 if long_clip else frames

        def on_step(pipeline, step, timestep, tensors):
            progress(round((step + 1) * 80 / request['steps']))
            return tensors

        completed = False
        try:
            with torch.inference_mode():
                video, audio = self.pipeline(
                    prompt=request['prompt'], negative_prompt=request['negativePrompt'],
                    width=WIDTH, height=HEIGHT, frame_rate=float(FPS), num_frames=model_frames,
                    num_inference_steps=request['steps'], output_type='latent' if long_clip else 'np',
                    return_dict=False, generator=torch.Generator(device='cuda').manual_seed(request['seed']),
                    callback_on_step_end=on_step)
                progress(81)
                if long_clip:
                    # The pinned pipeline returns denormalized, unpacked latents.
                    # Decode one continuous soundtrack so no speech crosses a splice.
                    audio_vae = self.pipeline.audio_vae
                    mel = audio_vae.decode(audio.to(audio_vae.dtype), return_dict=False)[0]
                    audio = self.pipeline.vocoder(mel)
                    chunks = decode_windows(self.pipeline, video, frames, progress)
                else:
                    chunks = rgb_chunks(video[0], frames, progress)
                waveform = audio[0].float().cpu()
                if waveform.ndim != 2 or waveform.shape[0] != 2:
                    raise ValueError('Expected stereo vocoder output')
                sample_rate = self.pipeline.vocoder.config.output_sampling_rate
                if long_clip and waveform.shape[1] < frames * sample_rate // FPS:
                    raise ValueError('Incomplete long-form audio')
                encode_mp4(path, chunks, frames, waveform.T.contiguous().numpy().tobytes(), sample_rate)
                completed = True
                progress(99)
        finally:
            # Normal short calls already release their hooks in Diffusers.
            if long_clip or not completed:
                self.pipeline.maybe_free_model_hooks()
