'''Wan 2.1 text-to-video with masked VACE continuation for longer shots.'''
import json
import math
import subprocess
from pathlib import Path

WIDTH, HEIGHT, FPS = 832, 480, 16
CONTEXT = 9
MAX_FRAMES = 81


def segment_lengths(frames):
    # Balance the work to avoid a tiny final segment. Each model call needs 4n+1 frames.
    intervals = math.ceil((frames - CONTEXT) / 4)
    count = math.ceil(intervals / ((MAX_FRAMES - CONTEXT) // 4))
    size, extra = divmod(intervals, count)
    return [CONTEXT + 4 * (size + (index < extra)) for index in range(count)]


def generate_segments(base, continuation, request, generator, progress):
    from PIL import Image

    total = request['frames']
    lengths = segment_lengths(total)
    context = []
    done = 0
    size = (WIDTH, HEIGHT)
    blank = Image.new('RGB', size, (127, 127, 127))
    fixed = Image.new('L', size, 0)
    missing = Image.new('L', size, 255)

    for index, length in enumerate(lengths):
        def on_step(pipe, step, timestep, tensors):
            progress(int(99 * (index + (step + 1) / request['steps']) / len(lengths)))
            return tensors

        progress(int(99 * index / len(lengths)))
        conditions = {}
        if context:
            conditions = dict(video=context + [blank] * (length - CONTEXT),
                              mask=[fixed] * CONTEXT + [missing] * (length - CONTEXT))
        pipe = continuation if context else base
        result = pipe(prompt=request['prompt'], negative_prompt=request['negativePrompt'],
                      width=WIDTH, height=HEIGHT, num_frames=length, generator=generator,
                      num_inference_steps=request['steps'], guidance_scale=6.0,
                      callback_on_step_end=on_step, output_type='pil', **conditions).frames[0]
        if len(result) != length:
            raise ValueError('Incomplete Wan21 segment')
        # Context already went to the encoder. Only emit newly generated frames.
        for frame in result[len(context):]:
            if frame.size != size or frame.mode != 'RGB':
                raise ValueError('Unexpected Wan21 output format')
            yield frame.tobytes()
            done += 1
            if done == total:
                return
        context = result[-CONTEXT:]
        del result
    raise ValueError('Incomplete Wan21 video')


def encode(path, frames):
    from imageio_ffmpeg import get_ffmpeg_exe

    command = [get_ffmpeg_exe(), '-nostdin', '-loglevel', 'error', '-y', '-f', 'rawvideo',
               '-pix_fmt', 'rgb24', '-s', f'{WIDTH}x{HEIGHT}', '-r', str(FPS), '-i', 'pipe:0',
               '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(path)]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
        try:
            for frame in frames:
                encoder.stdin.write(frame)
            encoder.stdin.close()
            if encoder.wait(timeout=120):
                raise subprocess.CalledProcessError(encoder.returncode, command)
        except BaseException:
            encoder.kill()
            raise


class WanModel:
    def __init__(self, model):
        import torch
        from diffusers import AutoencoderKLWan, WanPipeline, WanVACEPipeline, WanVACETransformer3DModel

        if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
            raise RuntimeError('A CUDA GPU supporting bfloat16 is required (Azure A100).')
        vae = AutoencoderKLWan.from_pretrained(model, subfolder='vae', torch_dtype=torch.float32, local_files_only=True)
        base = WanPipeline.from_pretrained(model, vae=vae, torch_dtype=torch.bfloat16, local_files_only=True)
        vae.enable_tiling()
        revision = json.loads(Path(__file__).with_name('weights.json').read_text())['continuation']['revision']
        transformer = WanVACETransformer3DModel.from_pretrained(
            str(Path(model) / f'vace-{revision}'), subfolder='transformer',
            torch_dtype=torch.bfloat16, local_files_only=True)
        self.base = base
        self.continuation = WanVACEPipeline(
            tokenizer=base.tokenizer, text_encoder=base.text_encoder, transformer=transformer,
            scheduler=type(base.scheduler).from_config(base.scheduler.config), vae=vae)
        self.active = None
        self.activate(base)

    def activate(self, pipe):
        # The single job worker switches offload hooks on the shared encoder and VAE.
        if self.active is not pipe:
            if self.active is not None:
                self.active.remove_all_hooks()
            pipe.enable_model_cpu_offload()
            self.active = pipe
        return pipe

    def generate(self, request, path, progress, emit):
        import torch
        from diffusers.utils import export_to_video

        def step_callback(pipeline, step, timestep, kwargs):
            progress(round((step + 1) * 95 / request['steps']))
            return kwargs

        def extend(**kwargs):
            return self.activate(self.continuation)(**kwargs)

        with torch.inference_mode():
            self.activate(self.base)
            generator = torch.Generator(device='cuda').manual_seed(request['seed'])
            try:
                if request['frames'] > MAX_FRAMES:
                    encode(path, generate_segments(self.base, extend, request, generator, progress))
                    return
                frames = self.base(
                    prompt=request['prompt'], negative_prompt=request['negativePrompt'],
                    width=WIDTH, height=HEIGHT, num_frames=request['frames'],
                    num_inference_steps=request['steps'], guidance_scale=6.0,
                    generator=generator, callback_on_step_end=step_callback,
                ).frames[0]
                export_to_video(frames, str(path), fps=FPS)
            except Exception:
                self.active.maybe_free_model_hooks()
                raise
