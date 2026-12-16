import importlib.util
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'MuseTalk'))


@unittest.skipUnless(all(importlib.util.find_spec(mod) for mod in ('cv2', 'PIL', 'numpy')), 'Image dependencies')
class FaceBlendingTests(unittest.TestCase):
    def setUp(self):
        import numpy as np
        from PIL import Image
        from face_tracking import PORTRAITS, load_track

        self.face = load_track(PORTRAITS / 'female.mp4')[0]
        self.source = Image.new('RGB', (832, 480), (120, 110, 100))
        self.patch = np.array(self.source.crop(self.face.region))
        self.x, self.y = np.rint(self.face.points[62]).astype(int)
        self.left, self.top = self.face.region[:2]

    def test_cheeks_match_asymmetric_lighting_and_preserve_lips(self):
        import numpy as np
        from face_blending import FaceBlender

        width = self.patch.shape[1]
        self.patch[:, :width // 2] += np.uint8([12, 6, 8])
        self.patch[:, width // 2:] += np.uint8([6, 12, 4])
        self.patch[self.y - self.top, self.x - self.left] = 20
        out = FaceBlender().blend(self.source, self.patch, self.face)
        np.testing.assert_array_equal(out[self.y, self.x], [20] * 3)
        for x in (self.x - 57, self.x + 57):
            np.testing.assert_allclose(out[self.y, x], [120, 110, 100], atol=1)

    def test_small_chin_flicker_is_damped_but_mouth_changes_immediately(self):
        import numpy as np
        from face_blending import FaceBlender

        blender = FaceBlender()
        blender.blend(self.source, self.patch, self.face)
        self.patch[:, self.x - self.left - 4:self.x - self.left + 4] += 12
        out = blender.blend(self.source, self.patch, self.face)
        self.assertEqual(132, out[self.y, self.x, 0])
        self.assertTrue(120 < out[self.y + 43, self.x, 0] < 132)
        fresh = FaceBlender().blend(self.source, self.patch, self.face)
        self.assertEqual(132, fresh[self.y + 43, self.x, 0])
        np.testing.assert_array_equal(out[:self.y - 35], np.asarray(self.source)[:self.y - 35])

    def test_jaw_fades_before_background(self):
        import numpy as np
        from face_blending import jaw_mask

        alpha = jaw_mask(np.ones(self.patch.shape[:2], dtype=np.float32),
                         self.face.points - [self.left, self.top])
        x, y = np.rint(self.face.points[8]).astype(int) - [self.left, self.top]
        self.assertEqual(1, alpha[y - 15, x])
        self.assertTrue(0 < alpha[y - 3, x] < 1)
        self.assertEqual(0, alpha[y + 3, x])

    def test_soft_edges_wrap_and_follow_shifted_crop(self):
        import numpy as np
        from PIL import Image
        from face_tracking import stabilize_masks

        masks = [Image.new('L', (8, 8), 0) for _ in range(3)]
        masks[0].putpixel((3, 3), 100)
        masks[2].putpixel((4, 3), 200)
        faces = [self.face._replace(mask=mask) for mask in masks]
        faces[2] = faces[2]._replace(points=self.face.points + np.float32([1, 0]))
        stable = stabilize_masks(faces)
        self.assertEqual(100, stable[0].mask.getpixel((3, 3)))
        self.assertEqual(0, stable[1].mask.getpixel((3, 3)))

    def test_strength_and_switches(self):
        import numpy as np
        from face_blending import FaceBlender

        self.patch += 20
        off = FaceBlender({'blendStrength': 0})
        np.testing.assert_array_equal(off.blend(self.source, self.patch, self.face), self.source)
        half = FaceBlender({'blendStrength': 50, 'jawBlending': False, 'skinMatching': False, 'stabilization': 0})
        half.blend(self.source, self.patch - 10, self.face)
        out = half.blend(self.source, self.patch, self.face)
        self.assertEqual(130, out[self.y, self.x, 0])
        self.assertEqual(130, out[self.y + 43, self.x, 0])
        self.assertIsNone(half.offsets)
