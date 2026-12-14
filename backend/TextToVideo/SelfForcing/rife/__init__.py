"""Optional RIFE v4 midpoint synthesis for Self Forcing MP4 output."""
import hashlib
import json
from pathlib import Path


def load_interpolator(root, device):
    from safetensors.torch import load
    from .interpolation_model import IFNet

    config = json.loads(Path(__file__).with_name('checkpoint.json').read_text())
    digest = config['sha256']
    data = (root / f'rife-{digest}.safetensors').read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError('RIFE checkpoint checksum mismatch')
    model = IFNet()
    model.load_state_dict(load(data))
    return model.eval().requires_grad_(False).to(device)


def rgb8(frame):
    return (frame * 255).byte().permute(1, 2, 0).cpu().numpy()


class FrameWriter:
    """Hold one source frame across decoder blocks. Stream only native previews."""

    def __init__(self, writer, interpolator=None):
        self.writer = writer
        self.interpolator = interpolator
        self.previous = None

    def append(self, frame):
        import torch

        current = (frame.float().clamp(-1, 1) + 1) * 0.5
        if self.interpolator is not None:
            if self.previous is not None:
                pair = torch.cat((self.previous, current), dim=0).unsqueeze(0)
                midpoint = self.interpolator(pair)[0].clamp(0, 1)
                self.writer.append_data(rgb8(midpoint))
            self.previous = current
        source = rgb8(current)
        self.writer.append_data(source)
        return source

    def finish(self):
        # N originals and N-1 midpoints need one final hold to preserve N/16 seconds.
        if self.previous is not None:
            self.writer.append_data(rgb8(self.previous))
            self.previous = None
