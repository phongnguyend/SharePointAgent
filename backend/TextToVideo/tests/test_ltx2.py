import importlib.util
import subprocess
import sys
import unittest
from unittest.mock import Mock, patch
from array import array
from pathlib import Path
from tempfile import TemporaryDirectory


@unittest.skipUnless(importlib.util.find_spec('imageio_ffmpeg'), 'Requires LTX2 FFmpeg dependency')
class LTX2Tests(unittest.TestCase):
    def test_wide_video_uses_one_full_height_decoder_tile(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'LTX2'))
        self.addCleanup(sys.path.pop, 0)
        from ltx_model import LTXModel, HEIGHT, WIDTH

        pipeline = Mock()
        diffusers = Mock()
        diffusers.LTX2Pipeline.from_pretrained.return_value = pipeline
        with patch.dict(sys.modules, torch=Mock(), diffusers=diffusers):
            LTXModel()
        self.assertGreater(WIDTH, 512)
        self.assertLessEqual(HEIGHT, 512)
        pipeline.vae.enable_tiling.assert_called_once_with(tile_sample_stride_height=HEIGHT)

    @unittest.skipUnless(importlib.util.find_spec('torch'), 'Requires CPU torch')
    def test_long_windows_preserve_every_frame_and_one_audio_timeline(self):
        import torch

        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'LTX2'))
        self.addCleanup(sys.path.pop, 0)
        from ltx_model import LTXModel

        for frames in (240, 360, 720):
            with self.subTest(frames=frames):
                model = LTXModel.__new__(LTXModel)
                pipe = model.pipeline = Mock()
                pipe.vae.temporal_compression_ratio = 8
                pipe.vae.config.timestep_conditioning = False
                pipe.vae.dtype = pipe.audio_vae.dtype = torch.float32
                pipe.vocoder.config.output_sampling_rate = 24000
                pipe.return_value = (torch.arange(frames // 8 + 1).reshape(1, 1, -1, 1, 1), torch.ones(1))
                pipe.audio_vae.decode.return_value = (torch.ones(1),)
                pipe.vocoder.return_value = torch.zeros(1, 2, frames * 1000 + 240)

                def decode(window, timestep, return_dict):
                    start = int(window.flatten()[0]) * 8
                    count = (window.shape[2] - 1) * 8 + 1
                    self.assertLessEqual(count, 49)
                    values = torch.arange(start, start + count) % 256
                    return ((values.float() / 127.5 - 1).reshape(1, 1, count, 1, 1).repeat(1, 3, 1, 1, 1),)

                pipe.vae.decode.side_effect = decode

                def encode(path, chunks, count, pcm, rate):
                    self.assertEqual(count, frames)
                    self.assertEqual(rate, 24000)
                    self.assertEqual(b''.join(chunks), bytes(i % 256 for i in range(frames) for _ in range(3)))

                request = dict(prompt='bell', negativePrompt='', seed=42, steps=10, frames=frames)
                progress = []
                with patch.object(torch, 'Generator'), patch('ltx_model.encode_mp4', side_effect=encode) as mux:
                    model.generate(request, None, progress.append, None)
                self.assertEqual(frames + 1, pipe.call_args.kwargs['num_frames'])
                self.assertEqual('latent', pipe.call_args.kwargs['output_type'])
                self.assertEqual(progress, sorted(progress))
                pipe.assert_called_once()
                pipe.vocoder.assert_called_once()
                pipe.maybe_free_model_hooks.assert_called_once()
                mux.assert_called_once()

    def test_mp4_contains_video_and_stereo_audio(self):
        from imageio_ffmpeg import get_ffmpeg_exe

        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'LTX2'))
        self.addCleanup(sys.path.pop, 0)
        from ltx_model import encode_mp4, WIDTH, HEIGHT

        with TemporaryDirectory() as scratch:
            path = Path(scratch) / 'clip.mp4'
            samples = array('f', [0.1, -0.1] * 17000)
            encode_mp4(path, [bytes(WIDTH * HEIGHT * 3 * 17)], 17, samples.tobytes(), 24000)
            result = subprocess.run([
                get_ffmpeg_exe(), '-xerror', '-i', str(path), '-map', '0:v:0', '-f', 'null', '-',
                '-map', '0:a:0', '-f', 's16le', 'pipe:1'
            ], check=True, capture_output=True, timeout=30)
            self.assertIn(b'Video: h264', result.stderr)
            self.assertIn(b'Audio: aac', result.stderr)
            self.assertIn(b'24000 Hz, stereo', result.stderr)
            self.assertTrue(any(result.stdout))
