import importlib.util
import io
import json
import subprocess
import tempfile
import time
import os
import runpy
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch


def response(body, content_type='application/json'):
    result = io.BytesIO(body)
    result.status = 200
    result.headers = Message()
    result.headers['Content-Type'] = content_type
    return result


class ReleaseSmokeTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec('imageio_ffmpeg'), 'Requires FFmpeg')
    @patch.dict(os.environ, VIDEO_ENDPOINT='https://video.example', VIDEO_API_KEY='test',
                VIDEO_STREAMING='false')
    @patch('urllib.request.urlopen')
    def test_presenter_smoke_submits_speech_and_decodes_25fps(self, open_url):
        import base64
        from imageio_ffmpeg import get_ffmpeg_exe

        with tempfile.TemporaryDirectory() as scratch:
            clip = Path(scratch) / 'test.mp4'
            subprocess.run([get_ffmpeg_exe(), '-loglevel', 'error', '-f', 'lavfi', '-i',
                            'color=size=832x480:rate=25:duration=2', '-f', 'lavfi', '-i',
                            'sine=sample_rate=24000:duration=2', '-ac', '2', '-c:a', 'aac',
                            '-c:v', 'libx264', '-preset', 'ultrafast', str(clip)], check=True, timeout=30)
            for model in ('longcat', 'musetalk'):
                with self.subTest(model=model), patch.dict(os.environ, VIDEO_MODEL_ID=model):
                    open_url.reset_mock()
                    open_url.side_effect = [
                        response(b'{"status":"ready"}'), response(b'{"id":"abc"}'),
                        response(b'{"status":"completed"}'), response(clip.read_bytes(), 'video/mp4'), response(b''),
                    ]
                    runpy.run_path(str(Path(__file__).resolve().parents[3] / '.github/scripts/smoke-text-to-video.py'))
                    request = open_url.call_args_list[1].args[0]
                    self.assertEqual('/v1/videos/presenter', request.selector)
                    self.assertEqual(96000, len(base64.b64decode(json.loads(request.data)['pcm'])))
                    self.assertEqual('DELETE', open_url.call_args.args[0].method)

    @unittest.skipUnless(importlib.util.find_spec('imageio_ffmpeg'), 'Requires FFmpeg')
    @patch.dict(os.environ, VIDEO_ENDPOINT='https://video.example', VIDEO_API_KEY='test',
                VIDEO_STREAMING='false', VIDEO_MODEL_ID='ltx2')
    @patch('urllib.request.urlopen')
    def test_ltx2_smoke_decodes_ten_seconds_of_both_tracks(self, open_url):
        from imageio_ffmpeg import get_ffmpeg_exe

        with tempfile.TemporaryDirectory() as scratch:
            clip = Path(scratch) / 'test.mp4'
            subprocess.run([get_ffmpeg_exe(), '-loglevel', 'error', '-f', 'lavfi', '-i',
                            'color=size=832x480:rate=24:duration=10', '-f', 'lavfi', '-i',
                            'sine=sample_rate=24000:duration=10', '-ac', '2', '-c:a', 'aac',
                            '-c:v', 'libx264', '-preset', 'ultrafast', str(clip)], check=True, timeout=30)
            open_url.side_effect = [
                response(b'{"status":"ready"}'),
                response(b'{"id":"abc"}'),
                response(b'{"status":"completed"}'),
                response(clip.read_bytes(), 'video/mp4'),
                response(b''),
            ]
            script = Path(__file__).resolve().parents[3] / '.github/scripts/smoke-text-to-video.py'
            runpy.run_path(str(script))
            self.assertEqual(240, json.loads(open_url.call_args_list[1].args[0].data)['frames'])
            self.assertEqual('DELETE', open_url.call_args.args[0].method)

    @unittest.skipUnless(importlib.util.find_spec('imageio_ffmpeg'), 'Requires FFmpeg')
    @patch.dict(os.environ, VIDEO_ENDPOINT='https://video.example', VIDEO_API_KEY='test',
                VIDEO_STREAMING='true', VIDEO_MODEL_ID='self-forcing')
    @patch('urllib.request.urlopen')
    def test_streaming_smoke_decodes_full_clip_after_preview_rollover(self, open_url):
        from imageio_ffmpeg import get_ffmpeg_exe

        with tempfile.TemporaryDirectory() as scratch:
            clip = Path(scratch) / 'test.mp4'
            subprocess.run([get_ffmpeg_exe(), '-loglevel', 'error', '-f', 'lavfi', '-i',
                            'color=size=832x480:rate=32:duration=15', '-c:v', 'libx264',
                            '-preset', 'ultrafast', str(clip)], check=True, timeout=30)
            open_url.side_effect = [
                response(b'{"status":"ready"}'),
                response(b'{"id":"abc"}'),
                response(b'{"type":"frame","index":0}\n{"type":"status","status":"running"}\n'
                         b'{"type":"frame","index":239}\n{"type":"status","status":"completed"}\n'),
                response(b'{"status":"completed"}'),
                response(clip.read_bytes(), 'video/mp4'),
                response(b''),
            ]
            script = Path(__file__).resolve().parents[3] / '.github/scripts/smoke-text-to-video.py'
            runpy.run_path(str(script))
            payload = json.loads(open_url.call_args_list[1].args[0].data)
            self.assertEqual(240, payload['frames'])
            self.assertEqual(32, payload['outputFps'])
            self.assertEqual(4, payload['steps'])
            self.assertEqual('DELETE', open_url.call_args.args[0].method)

    @unittest.skipUnless(importlib.util.find_spec('imageio_ffmpeg'), 'Requires FFmpeg')
    @patch.dict(os.environ, VIDEO_ENDPOINT='https://video.example', VIDEO_API_KEY='test',
                VIDEO_STREAMING='false', VIDEO_MODEL_ID='wan21')
    @patch('time.sleep', side_effect=lambda seconds, wait=time.sleep: None if seconds == 10 else wait(seconds))
    @patch('urllib.request.urlopen')
    def test_waits_for_video_health_before_creating_one_job(self, open_url, sleep):
        import sys
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'Wan21'))
        self.addCleanup(sys.path.pop, 0)
        from wan_model import encode

        with tempfile.TemporaryDirectory() as scratch:
            clip = Path(scratch) / 'wan.mp4'
            frame = bytes(832 * 480 * 3)
            encode(clip, (frame for _ in range(160)))
            content = clip.read_bytes()
        open_url.side_effect = [
            response(b'', 'text/html'),
            response(b''),
            response(b'{"status":"starting"}'),
            response(b'{"status":"ready"}'),
            response(b'{"id":"123"}'),
            response(b'{"status":"completed"}'),
            response(content, 'video/mp4'),
            response(b''),
        ]
        script = Path(__file__).resolve().parents[3] / '.github/scripts/smoke-text-to-video.py'
        runpy.run_path(str(script))
        requests = [call.args[0] for call in open_url.call_args_list]
        self.assertEqual([req.selector for req in requests[:4]], ['/health'] * 4)
        self.assertEqual([i for i, req in enumerate(requests) if req.method == 'POST'], [4])
        self.assertEqual(json.loads(requests[4].data)['frames'], 160)
        self.assertEqual(sum(call.args == (10,) for call in sleep.call_args_list), 3)
        self.assertEqual(requests[-1].method, 'DELETE')

    @patch.dict(os.environ, VIDEO_ENDPOINT='https://video.example', VIDEO_API_KEY='test',
                VIDEO_STREAMING='false', VIDEO_MODEL_ID='ltx2')
    @patch('urllib.request.urlopen')
    def test_failed_generation_reports_progress_and_cleans_up(self, open_url):
        open_url.side_effect = [
            response(b'{"status":"ready"}'),
            response(b'{"id":"abc123"}'),
            response(b'{"status":"failed","progress":90,"error":"private details"}'),
            response(b''),
        ]
        script = Path(__file__).resolve().parents[3] / '.github/scripts/smoke-text-to-video.py'
        with self.assertRaisesRegex(RuntimeError, 'abc123 failed at 90%') as failure:
            runpy.run_path(str(script))
        self.assertNotIn('private details', str(failure.exception))
        self.assertEqual(open_url.call_args.args[0].method, 'DELETE')
