import importlib.util
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'SelfForcing'))
from rife import FrameWriter, load_interpolator


@unittest.skipUnless(importlib.util.find_spec('torch') and importlib.util.find_spec('safetensors'),
                     'Requires CPU torch and safetensors')
class InterpolationTests(unittest.TestCase):
    def test_native_frames_do_not_change(self):
        import torch

        writer = Mock()
        output = FrameWriter(writer)
        frame = torch.linspace(-1, 1, 3 * 8 * 8).reshape(3, 8, 8)
        expected = ((frame + 1) * 127.5).byte().permute(1, 2, 0).numpy()
        self.assertTrue((output.append(frame) == expected).all())
        output.finish()
        writer.append_data.assert_called_once()

    def test_interpolation_spans_blocks_and_preserves_native_previews(self):
        import torch

        def midpoint(pair):
            first, second = pair.chunk(2, dim=1)
            return (first + second) / 2

        writer = Mock()
        output = FrameWriter(writer, midpoint)
        preview = []
        for block in ([-1.0, -0.5], [0.5, 1.0]):
            for level in block:
                frame = torch.full((3, 8, 8), level)
                preview.append(output.append(frame)[0, 0, 0])
        output.finish()
        encoded = [call.args[0][0, 0, 0] for call in writer.append_data.call_args_list]
        self.assertEqual([0, 31, 63, 127, 191, 223, 255, 255], encoded)
        self.assertEqual(encoded[::2], preview)

    def test_corrupt_checkpoint_rejected_before_loading(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            (root / 'rife-4b953bee2017bea5e71aae69c36a9caf316071788f9956b7099c015c75ee6af7.safetensors').write_bytes(b'truncated')
            with self.assertRaisesRegex(ValueError, 'checksum'):
                load_interpolator(root, 'cpu')
