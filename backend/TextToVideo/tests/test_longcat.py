import base64
import importlib.util
import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'shared'))
sys.path.insert(0, str(ROOT / 'LongCat'))
from longcat_model import LongCatModel, timing, encode, decode_portrait


class LongCatTests(unittest.TestCase):
    def test_windows_cover_narration(self):
        self.assertEqual((1, 1), timing(1))
        self.assertEqual((93, 1), timing(93 * 960))
        self.assertEqual((94, 2), timing(93 * 960 + 1))
        self.assertEqual((250, 3), timing(240000))

    @unittest.skipUnless(importlib.util.find_spec('PIL'), 'Requires Pillow')
    def test_only_normalized_jpeg_portraits(self):
        from PIL import Image

        for size, fmt in [((832, 480), 'JPEG'), ((80, 80), 'JPEG'), ((832, 480), 'PNG')]:
            buffer = io.BytesIO()
            Image.new('RGB', size).save(buffer, fmt)
            encoded = base64.b64encode(buffer.getvalue()).decode()
            if size == (832, 480) and fmt == 'JPEG':
                self.assertEqual(size, decode_portrait(encoded).size)
            else:
                with self.assertRaises((ValueError, OSError)):
                    decode_portrait(encoded)

    @unittest.skipUnless(all(importlib.util.find_spec(name) for name in ('torch', 'PIL', 'scipy')), 'CPU pipeline dependencies')
    def test_continuation_uses_aligned_audio_and_skips_overlap(self):
        import numpy as np
        import torch

        starts = []

        def generate(**kw):
            starts.append(kw['audio_emb'][0, 0, 2].item())
            return np.zeros((1, 93, 4, 4, 3), np.float32), torch.zeros(1, 1, 1)

        model = LongCatModel()
        model.pipe = unittest.mock.Mock()
        model.pipe.get_audio_embedding.return_value = torch.arange(300)
        model.pipe.generate_ai2v.side_effect = generate
        model.pipe.generate_avc.side_effect = generate
        request = dict(pcm=bytes(480000), seed=42, prompt='Hello')
        with patch.object(torch, 'Generator'), patch.object(torch.Tensor, 'to', lambda tensor, *args: tensor):
            chunks = list(model.render(None, request, 250, 3, lambda _: None))
        self.assertEqual([0, 80, 160], starts)
        self.assertEqual([93, 80, 77], list(map(len, chunks)))

    @unittest.skipUnless(all(importlib.util.find_spec(name) for name in ('numpy', 'imageio_ffmpeg')), 'MP4 dependencies')
    def test_mp4_contains_original_audio_and_trimmed_frames(self):
        import imageio_ffmpeg
        import numpy as np
        import subprocess

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'test.mp4'
            pcm = (np.sin(np.arange(9500) * .04) * 12000).astype('<i2').tobytes()
            encode(path, [np.zeros((10, 480, 832, 3), np.uint8)], pcm, 10)
            frames = imageio_ffmpeg.read_frames(str(path))
            self.assertEqual(25, next(frames)['fps'])
            self.assertEqual(10, sum(1 for _ in frames))
            raw = subprocess.check_output([imageio_ffmpeg.get_ffmpeg_exe(), '-v', 'error', '-i', str(path),
                                           '-map', '0:a:0', '-f', 's16le', 'pipe:1'])
            self.assertTrue(any(raw))
            self.assertLessEqual(abs(len(raw) // 4 - 9600), 1024)
