"""MuseTalk 1.5 portrait lip sync, using offline checkpoints and bounded frame batches."""
import math
from contextlib import contextmanager
from pathlib import Path

from presenter_media import FPS, RATE, decode_portrait, encode

ROOT = Path('/models/musetalk')
BATCH = 8


def shift_voice(voice, milliseconds):
    # Shift the driving signal only. The original PCM is muxed unchanged.
    import numpy as np

    shift = round(milliseconds * RATE / 1000)
    if not shift:
        return voice
    output = np.zeros_like(voice)
    if 0 < shift < len(voice):
        output[shift:] = voice[:-shift]
    elif -len(voice) < shift < 0:
        output[:shift] = voice[-shift:]
    return output


def adjust_crop(face, offset):
    # Move the crop midpoint while anchoring the chin and mask in image space.
    left, top, right, bottom = face.region
    new_top = max(0, min(top + 2 * offset, int(face.points[29, 1]) - 1))
    mask = face.mask.crop((0, new_top - top, right - left, bottom - top))
    return face._replace(region=(left, new_top, right, bottom), mask=mask)


def speech_context(features, frames):
    # Whisper produces 50 time steps/s. Each frame sees five video frames
    # of context with all five encoder hidden states interleaved by time.
    import numpy as np

    padded = np.pad(features[:frames * 2], ((4, 6), (0, 0), (0, 0)))
    indices = 2 * np.arange(frames)[:, None] + np.arange(10)
    return padded[indices].reshape(frames, -1, 384)


@contextmanager
def portrait_source(request):
    if request.get('portrait'):
        yield decode_portrait(request['portrait']), None
        return

    import cv2
    from PIL import Image

    path = Path(__file__).with_name('portraits') / (request['profile'] + '.mp4')
    capture = cv2.VideoCapture(str(path))
    try:
        length = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        if length < 2 or capture.get(cv2.CAP_PROP_FPS) != FPS:
            raise ValueError('Expected a 25 fps portrait loop')

        def read_frame():
            ok, data = capture.read()
            if not ok or data.shape != (480, 832, 3):
                raise ValueError('Invalid MuseTalk portrait frame')
            return Image.fromarray(cv2.cvtColor(data, cv2.COLOR_BGR2RGB))

        first = read_frame()
        offset = request.get('referenceFrame', 0) % length

        def frames():
            index = offset
            if index == 0:
                yield 0, first
                index = 1
            elif not capture.set(cv2.CAP_PROP_POS_FRAMES, index):
                raise ValueError('Cannot seek MuseTalk portrait')
            while True:
                if index == length:
                    if not capture.set(cv2.CAP_PROP_POS_FRAMES, 0):
                        raise ValueError('Cannot restart MuseTalk portrait')
                    index = 0
                yield index, read_frame()
                index += 1

        yield first, frames()
    finally:
        capture.release()


class MuseTalkModel:
    def __init__(self):
        self.loaded = False
        self.references = {}
        self.tracks = {}
        self.tracker = None

    def face_track(self, request, image):
        from face_tracking import FaceTracker, PORTRAITS, load_track

        if request.get('portrait'):
            if self.tracker is None:
                self.tracker = FaceTracker(ROOT)
            return [self.tracker.photo(image)]

        profile = request['profile']
        if profile not in self.tracks:
            self.tracks[profile] = load_track(PORTRAITS / (profile + '.mp4'))
        return self.tracks[profile]

    def load(self):
        import torch
        from diffusers import AutoencoderKL, UNet2DConditionModel
        from transformers import WhisperFeatureExtractor, WhisperModel

        if not torch.cuda.is_available():
            raise RuntimeError('MuseTalk requires CUDA')
        folder = ROOT / 'musetalkV15'
        config = UNet2DConditionModel.load_config(str(folder / 'musetalk.json'))
        unet = UNet2DConditionModel.from_config(config)
        unet.load_state_dict(torch.load(folder / 'unet.pth', map_location='cpu', weights_only=True))
        self.unet = unet.eval().half().cuda()
        self.vae = AutoencoderKL.from_pretrained(ROOT / 'vae', use_safetensors=True).eval().float().cuda()
        self.extractor = WhisperFeatureExtractor.from_pretrained(ROOT / 'whisper')
        self.encoder = WhisperModel.from_pretrained(ROOT / 'whisper', use_safetensors=True).encoder.eval().half().cuda()
        self.loaded = True

    def generate(self, request, path, progress, emit):
        import torch

        progress(1)
        with portrait_source(request) as (image, source):
            track = self.face_track(request, image)
            if not self.loaded:
                self.load()
            progress(5)
            frames = math.ceil(len(request['pcm']) * FPS / (2 * RATE))
            with torch.inference_mode():
                chunks = self.render(image, track, request, frames, progress, source)
                encode(path, chunks, request['pcm'], frames)
        progress(99)

    def render(self, image, track, request, frames, progress, source=None):
        import numpy as np
        import torch
        from PIL import Image
        from scipy.signal import resample_poly
        from face_blending import FaceBlender

        quality = request.get('quality') or {}
        blender = FaceBlender(quality)
        crop_offset = quality.get('cropOffsetPx', 0)
        adjusted = {}

        def tracked(index):
            if not crop_offset:
                return track[index]
            if index not in adjusted:
                adjusted[index] = adjust_crop(track[index], crop_offset)
            return adjusted[index]

        device = self.unet.device
        voice = np.frombuffer(request['pcm'], dtype='<i2').astype(np.float32) / 32768
        voice = shift_voice(voice, quality.get('audioOffsetMs', 0))
        features = self.extractor(resample_poly(voice, 2, 3), sampling_rate=16000, return_tensors='pt')
        states = self.encoder(features.input_features.half().to(device), output_hidden_states=True).hidden_states
        hidden = torch.stack(states, dim=2)[0].cpu().numpy()
        audio = torch.from_numpy(speech_context(hidden, frames)).to(device)
        position = torch.arange(audio.shape[1], device=device)[:, None]
        angles = position * torch.exp(torch.arange(0, 384, 2, device=device) * (-math.log(10000) / 384))
        audio += torch.stack((angles.sin(), angles.cos()), dim=-1).flatten(1).half()

        generator = torch.Generator(device=device).manual_seed(request['seed'])
        scale = self.vae.config.scaling_factor
        # Reuse the same noise across frames to avoid flicker. Only bundled
        # portraits are cached. User uploads stay local to their request.
        noise = torch.randn((2, 4, 32, 32), generator=generator, device=device)
        cache = self.references.setdefault(request['profile'], {}) if source is not None and not crop_offset else {}

        def reference(index, canvas):
            if index not in cache:
                crop = canvas.crop(tracked(index).region).resize((256, 256), Image.Resampling.LANCZOS)
                inputs = torch.from_numpy(np.array(crop)).to(device).permute(2, 0, 1).float().repeat(2, 1, 1, 1)
                inputs[0, :, 128:] = 0
                dist = self.vae.encode(inputs / 127.5 - 1).latent_dist
                cache[index] = dist.mean, dist.std
            mean, std = cache[index]
            return ((mean + std * noise) * scale).reshape(8, 32, 32).half()

        timestep = torch.zeros(1, device=device, dtype=torch.long)
        for start in range(0, frames, BATCH):
            progress(10 + start * 85 // frames)
            batch = audio[start:start + BATCH]
            originals = [next(source) for _ in batch] if source is not None else [(0, image)] * len(batch)
            references = torch.stack([reference(index, frame) for index, frame in originals])
            predicted = self.unet(references, timestep,
                                  encoder_hidden_states=batch).sample
            decoded = self.vae.decode(predicted.float() / scale).sample
            rgb = ((decoded + 1) * 127.5).clamp(0, 255).round().byte().permute(0, 2, 3, 1).cpu().numpy()
            output = []
            for (index, original), frame in zip(originals, rgb, strict=True):
                output.append(blender.blend(original, frame, tracked(index)))
            yield np.stack(output)
        progress(95)
