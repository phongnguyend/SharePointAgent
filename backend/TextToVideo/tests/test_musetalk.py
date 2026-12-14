import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'shared'), str(ROOT / 'MuseTalk')]
from musetalk_model import MuseTalkModel, face_region, mouth_mask, speech_context


class MuseTalkTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec('cv2') and importlib.util.find_spec('PIL'), 'Requires OpenCV and Pillow')
    def test_portrait_detection_and_blend(self):
        from PIL import Image, ImageOps

        for name in ['female', 'male']:
            with Image.open(ROOT / 'MuseTalk' / 'portraits' / (name + '.png')) as source:
                image = ImageOps.fit(source.convert('RGB'), (832, 480))
            x, y, right, bottom = face_region(image)
            self.assertTrue(x < 416 < right and y < 240 < bottom)
            w, h = right - x, bottom - y
            mask = mouth_mask((w, h))
            self.assertEqual(0, mask.getpixel((w // 2, h // 4)))
            self.assertGreater(mask.getpixel((w // 2, h * 3 // 4)), 245)
        with self.assertRaises(ValueError):
            face_region(Image.new('RGB', (832, 480)))

    @unittest.skipUnless(importlib.util.find_spec('numpy'), 'Requires NumPy')
    def test_whisper_alignment_including_partial_final_batch(self):
        import numpy as np

        features = np.broadcast_to(np.arange(1, 501)[:, None, None], (500, 5, 384))
        result = speech_context(features, 250)
        self.assertEqual((250, 50, 384), result.shape)
        self.assertEqual([0, 0, 0, 0, 1, 2, 3, 4, 5, 6], result[0, ::5, 0].tolist())
        self.assertEqual([495, 496, 497, 498, 499, 500, 0, 0, 0, 0], result[-1, ::5, 0].tolist())
        self.assertEqual([0, 0, 0, 0, 1, 2, 0, 0, 0, 0], speech_context(features, 1)[0, ::5, 0].tolist())

    @unittest.skipUnless(all(importlib.util.find_spec(mod) for mod in ('torch', 'PIL', 'scipy')), 'CPU model dependencies')
    def test_batched_render_keeps_upper_face_and_final_partial_batch(self):
        import torch
        from PIL import Image

        model = MuseTalkModel()
        model.extractor = Mock(return_value=SimpleNamespace(input_features=torch.zeros(1, 80, 3000)))
        model.encoder = Mock(return_value=SimpleNamespace(hidden_states=[torch.zeros(1, 1500, 384)] * 5))
        model.vae = Mock()
        model.vae.config.scaling_factor = .18215
        model.vae.encode.return_value.latent_dist.sample.return_value = torch.zeros(2, 4, 32, 32)
        model.vae.decode.side_effect = lambda x: SimpleNamespace(sample=torch.ones(len(x), 3, 256, 256))
        model.unet = Mock(device=torch.device('cpu'))
        model.unet.side_effect = lambda x, t, encoder_hidden_states: SimpleNamespace(sample=x[:, :4])
        image = Image.new('RGB', (832, 480))
        progress = []
        chunks = list(model.render(image, (300, 100, 500, 300), dict(pcm=bytes(9 * 1920), seed=42),
                                   9, progress.append))
        self.assertEqual([8, 1], list(map(len, chunks)))
        self.assertEqual((8, 8, 32, 32), model.unet.call_args_list[0].args[0].shape)
        self.assertEqual((1, 50, 384), model.unet.call_args.kwargs['encoder_hidden_states'].shape)
        self.assertFalse(chunks[0][0, 150, 400].any())
        self.assertTrue(chunks[1][0, 250, 400].all())
        self.assertEqual(95, progress[-1])
