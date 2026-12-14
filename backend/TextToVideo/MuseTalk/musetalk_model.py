"""MuseTalk 1.5 portrait lip sync, using offline checkpoints and bounded frame batches."""
import math
from pathlib import Path

from presenter_media import FPS, RATE, decode_portrait, encode

ROOT = Path('/models/musetalk')
BATCH = 8


def face_region(image):
    import cv2
    import numpy as np

    detector = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
    gray = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2GRAY)
    boxes = detector.detectMultiScale(gray, 1.1, 5, minSize=(80, 80))
    if len(boxes) != 1:
        raise ValueError('Expected one front-facing face')
    x, y, w, h = map(int, boxes[0])
    return x, y, x + w, min(image.height, y + h + 10)


def mouth_mask(size):
    from PIL import Image, ImageDraw, ImageFilter

    width, height = size
    mask = Image.new('L', size)
    ImageDraw.Draw(mask).ellipse((width * .16, height * .52, width * .84, height * .95), fill=255)
    return mask.filter(ImageFilter.GaussianBlur(width * .035))


def speech_context(features, frames):
    # Whisper produces 50 time steps/s. Each frame sees five video frames
    # of context with all five encoder hidden states interleaved by time.
    import numpy as np

    padded = np.pad(features[:frames * 2], ((4, 6), (0, 0), (0, 0)))
    indices = 2 * np.arange(frames)[:, None] + np.arange(10)
    return padded[indices].reshape(frames, -1, 384)


class MuseTalkModel:
    def __init__(self):
        self.loaded = False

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
        from PIL import Image, ImageOps

        progress(1)
        if request.get('portrait'):
            image = decode_portrait(request['portrait'])
        else:
            with Image.open(Path(__file__).with_name('portraits') / (request['profile'] + '.png')) as source:
                image = ImageOps.fit(source.convert('RGB'), (832, 480))
        region = face_region(image)
        if not self.loaded:
            self.load()
        progress(5)
        frames = math.ceil(len(request['pcm']) * FPS / (2 * RATE))
        with torch.inference_mode():
            chunks = self.render(image, region, request, frames, progress)
            encode(path, chunks, request['pcm'], frames)
        progress(99)

    def render(self, image, region, request, frames, progress):
        import numpy as np
        import torch
        from PIL import Image
        from scipy.signal import resample_poly

        device = self.unet.device
        voice = np.frombuffer(request['pcm'], dtype='<i2').astype(np.float32) / 32768
        features = self.extractor(resample_poly(voice, 2, 3), sampling_rate=16000, return_tensors='pt')
        states = self.encoder(features.input_features.half().to(device), output_hidden_states=True).hidden_states
        hidden = torch.stack(states, dim=2)[0].cpu().numpy()
        audio = torch.from_numpy(speech_context(hidden, frames)).to(device)
        position = torch.arange(audio.shape[1], device=device)[:, None]
        angles = position * torch.exp(torch.arange(0, 384, 2, device=device) * (-math.log(10000) / 384))
        audio += torch.stack((angles.sin(), angles.cos()), dim=-1).flatten(1).half()

        face = image.crop(region)
        mask = mouth_mask(face.size)
        pixels = np.array(face.resize((256, 256), Image.Resampling.LANCZOS))
        inputs = torch.from_numpy(pixels).to(device).permute(2, 0, 1).float().repeat(2, 1, 1, 1)
        inputs[0, :, 128:] = 0
        generator = torch.Generator(device=device).manual_seed(request['seed'])
        scale = self.vae.config.scaling_factor
        latents = self.vae.encode(inputs / 127.5 - 1).latent_dist.sample(generator=generator) * scale
        reference = latents.reshape(1, 8, 32, 32).half()
        timestep = torch.zeros(1, device=device, dtype=torch.long)
        for start in range(0, frames, BATCH):
            progress(10 + start * 85 // frames)
            batch = audio[start:start + BATCH]
            predicted = self.unet(reference.expand(len(batch), -1, -1, -1), timestep,
                                  encoder_hidden_states=batch).sample
            decoded = self.vae.decode(predicted.float() / scale).sample
            rgb = ((decoded + 1) * 127.5).clamp(0, 255).round().byte().permute(0, 2, 3, 1).cpu().numpy()
            output = []
            for frame in rgb:
                canvas = image.copy()
                canvas.paste(Image.fromarray(frame).resize(face.size, Image.Resampling.LANCZOS), region, mask)
                output.append(np.asarray(canvas))
            yield np.stack(output)
        progress(95)
