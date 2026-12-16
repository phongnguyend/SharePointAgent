import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'shared'), str(ROOT / 'MuseTalk')]
from musetalk_model import MuseTalkModel, portrait_source, speech_context


class MuseTalkTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec('cv2') and importlib.util.find_spec('PIL'), 'Requires OpenCV and Pillow')
    def test_portrait_detection_and_blend(self):
        import numpy as np
        from face_tracking import PORTRAITS, locate

        model = MuseTalkModel()
        for name in ['female', 'male']:
            with portrait_source({'profile': name, 'referenceFrame': 149}) as (image, source):
                self.assertEqual((832, 480), image.size)
                last_index, last = next(source)
                zero_index, first = next(source)
                self.assertEqual((149, 0), (last_index, zero_index))
                np.testing.assert_array_equal(np.asarray(image), np.asarray(first))
                self.assertLess(np.abs(np.asarray(last, dtype=float) - np.asarray(first)).mean(), 4)
                for _ in range(36):
                    index, blink = next(source)
                self.assertEqual(index, 36)
                eyes = np.s_[145:210, 340:490]
                self.assertGreater(np.abs(np.asarray(blink, dtype=float)[eyes] - np.asarray(first)[eyes]).mean(), 3)
            track = model.face_track({'profile': name}, image)
            self.assertIs(track, model.face_track({'profile': name}, image))
            self.assertEqual(150, len(track))
            self.assertGreater(len({face.region for face in track}), 1)
            with np.load(PORTRAITS / (name + '.npz')) as data:
                for face, points in zip(track, data['points'], strict=True):
                    x, y, right, bottom = face.region
                    self.assertEqual((right - x, bottom - y), face.mask.size)
                    eyes_end = round(points[36:48, 1].max()) - y + 1
                    self.assertFalse(np.asarray(face.mask)[:eyes_end].any())
                    mouth = tuple(np.rint(points[62]).astype(int) - [x, y])
                    self.assertEqual(255, face.mask.getpixel(mouth))
        with self.assertRaises(ValueError):
            locate(np.zeros((480, 832, 3), dtype=np.uint8))

    @unittest.skipUnless(importlib.util.find_spec('cv2') and importlib.util.find_spec('PIL'), 'Requires OpenCV and Pillow')
    def test_uploaded_photos_do_not_reuse_bundled_tracks(self):
        model = MuseTalkModel()
        model.tracker = Mock()
        for image in (object(), object()):
            track = model.face_track({'profile': 'male', 'portrait': 'uploaded'}, image)
            model.tracker.photo.assert_called_with(image)
            self.assertEqual([model.tracker.photo.return_value], track)
        self.assertEqual(2, model.tracker.photo.call_count)
        self.assertFalse(model.tracks)

    @unittest.skipUnless(importlib.util.find_spec('numpy'), 'Requires NumPy')
    def test_whisper_alignment_including_partial_final_batch(self):
        import numpy as np

        features = np.broadcast_to(np.arange(1, 501)[:, None, None], (500, 5, 384))
        result = speech_context(features, 250)
        self.assertEqual((250, 50, 384), result.shape)
        self.assertEqual([0, 0, 0, 0, 1, 2, 3, 4, 5, 6], result[0, ::5, 0].tolist())
        self.assertEqual([495, 496, 497, 498, 499, 500, 0, 0, 0, 0], result[-1, ::5, 0].tolist())
        self.assertEqual([0, 0, 0, 0, 1, 2, 0, 0, 0, 0], speech_context(features, 1)[0, ::5, 0].tolist())

    @unittest.skipUnless(all(importlib.util.find_spec(mod) for mod in ('torch', 'PIL', 'scipy', 'cv2')), 'CPU model dependencies')
    def test_batched_render_keeps_upper_face_and_final_partial_batch(self):
        import numpy as np
        from face_tracking import PORTRAITS, load_track
        import torch
        from PIL import Image

        model = MuseTalkModel()
        model.extractor = Mock(return_value=SimpleNamespace(input_features=torch.zeros(1, 80, 3000)))
        model.encoder = Mock(return_value=SimpleNamespace(hidden_states=[torch.zeros(1, 1500, 384)] * 5))
        model.vae = Mock()
        model.vae.config.scaling_factor = .18215
        model.vae.encode.return_value.latent_dist.mean = torch.zeros(2, 4, 32, 32)
        model.vae.encode.return_value.latent_dist.std = torch.ones(2, 4, 32, 32)
        model.vae.decode.side_effect = lambda x: SimpleNamespace(sample=torch.ones(len(x), 3, 256, 256))
        model.unet = Mock(device=torch.device('cpu'))
        model.unet.side_effect = lambda x, t, encoder_hidden_states: SimpleNamespace(sample=x[:, :4])
        image = Image.new('RGB', (832, 480))
        face = load_track(PORTRAITS / 'female.mp4')[0]
        x, y, right, bottom = face.region
        track = [face, face._replace(region=(x + 100, y, right + 100, bottom),
                                     points=face.points + np.float32([100, 0]))]
        lip_x, lip_y = np.rint(face.points[62]).astype(int)
        progress = []
        chunks = list(model.render(image, track, dict(pcm=bytes(9 * 1920), seed=42),
                                   9, progress.append))
        self.assertEqual([8, 1], list(map(len, chunks)))
        self.assertEqual((8, 8, 32, 32), model.unet.call_args_list[0].args[0].shape)
        self.assertEqual((1, 50, 384), model.unet.call_args.kwargs['encoder_hidden_states'].shape)
        self.assertFalse(chunks[0][0, 150, 400].any())
        self.assertTrue(chunks[1][0, lip_y, lip_x].all())
        self.assertEqual(95, progress[-1])

        self.assertEqual(1, model.vae.encode.call_count)
        self.assertFalse(model.references)
        source = iter([(0, image), (1, Image.new('RGB', image.size, 'gray')), (0, image)])
        frames = next(model.render(image, track, dict(profile='male', pcm=bytes(3 * 1920), seed=42),
                                   3, progress.append, source))
        self.assertEqual(255, frames[1, lip_y, lip_x + 100, 0])
        self.assertEqual(0, frames[0, lip_y, lip_x + 100, 0])
        self.assertEqual([0, 128, 0], frames[:, 150, 400, 0].tolist())
        self.assertEqual(3, model.vae.encode.call_count)

    @unittest.skipUnless(importlib.util.find_spec('numpy'), 'Requires NumPy')
    def test_audio_offset(self):
        from musetalk_model import shift_voice
        import numpy as np

        samples = np.zeros(96)
        samples[48] = 1
        for offset in (-1, 0, 1):
            shifted = shift_voice(samples, offset)
            self.assertEqual(96, len(shifted))
            self.assertEqual(48 + offset * 24, shifted.argmax())
        self.assertEqual(1, samples[48])
        self.assertFalse(shift_voice(samples, 300).any())

    @unittest.skipUnless(importlib.util.find_spec('cv2') and importlib.util.find_spec('PIL'), 'Image dependencies')
    def test_crop_keeps_mask_registered_and_does_not_mutate_track(self):
        from face_tracking import PORTRAITS, load_track
        from musetalk_model import adjust_crop
        from PIL import Image
        import numpy as np

        face = load_track(PORTRAITS / 'male.mp4')[0]
        original = Image.new('L', (832, 480))
        original.paste(face.mask, face.region)
        for offset in (-20, 20):
            adjusted = adjust_crop(face, offset)
            self.assertEqual(face.region[1] + offset * 2, adjusted.region[1])
            canvas = Image.new('L', original.size)
            canvas.paste(adjusted.mask, adjusted.region)
            np.testing.assert_array_equal(canvas, original)
