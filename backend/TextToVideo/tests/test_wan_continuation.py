import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'Wan21'))
import wan_model


@unittest.skipUnless(importlib.util.find_spec('PIL'), 'Requires Pillow')
class ContinuationTests(unittest.TestCase):
    @patch.multiple(wan_model, WIDTH=2, HEIGHT=2)
    def test_context_and_output_order(self):
        from PIL import Image

        for count in (160, 240, 480):
            with self.subTest(count=count):
                progress = []
                history = []
                rng = object()

                def generate(**args):
                    length = args['num_frames']
                    self.assertIs(args['generator'], rng)
                    self.assertEqual(args['negative_prompt'], 'blur')
                    self.assertEqual(length % 4, 1)
                    self.assertLessEqual(length, 81)
                    prefix = []
                    if history:
                        prefix = history[-9:]
                        self.assertEqual(args['video'][:9], prefix)
                        self.assertEqual(len(args['video']), length)
                        self.assertEqual([mask.getpixel((0, 0)) for mask in args['mask']],
                                         [0] * 9 + [255] * (length - 9))
                    else:
                        self.assertNotIn('video', args)
                    for step in range(10):
                        args['callback_on_step_end'](None, step, None, {})
                    frames = [Image.new('RGB', (2, 2), (i % 256, 0, 0))
                              for i in range(len(history), len(history) + length - len(prefix))]
                    history.extend(frames)
                    return SimpleNamespace(frames=[prefix + frames])

                base = Mock(side_effect=generate)
                extend = Mock(side_effect=generate)
                request = dict(frames=count, steps=10, prompt='boat', negativePrompt='blur')
                output = wan_model.generate_segments(base, extend, request, rng, progress.append)
                self.assertEqual([frame[0] for frame in output], [i % 256 for i in range(count)])
                base.assert_called_once()
                self.assertGreater(extend.call_count, 0)
                self.assertEqual(progress, sorted(progress))
                self.assertEqual(progress[-1], 99)

    def test_cancel_before_next_segment(self):
        from PIL import Image

        def first(**args):
            return SimpleNamespace(frames=[[Image.new('RGB', (832, 480))] * args['num_frames']])

        extend = Mock()
        progress = Mock(side_effect=[None, InterruptedError()])
        request = dict(frames=160, steps=10, prompt='boat', negativePrompt='')
        with self.assertRaises(InterruptedError):
            for _ in wan_model.generate_segments(first, extend, request, object(), progress):
                pass
        extend.assert_not_called()
