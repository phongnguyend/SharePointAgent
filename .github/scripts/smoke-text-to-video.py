"""Authenticated generation smoke test; never prints prompts or credentials."""
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import urllib.request
import urllib.error

endpoint = os.environ['VIDEO_ENDPOINT'].rstrip('/')
headers = {'Authorization': 'Bearer ' + os.environ['VIDEO_API_KEY'],
           'X-Video-Owner': 'release-smoke', 'Content-Type': 'application/json'}


def call(path, method='GET', body=None):
    request = urllib.request.Request(endpoint + path, method=method, headers=headers,
                                     data=json.dumps(body).encode() if body else None)
    return urllib.request.urlopen(request, timeout=120)


ready_deadline = time.monotonic() + 180
while True:
    try:
        with call('/health') as response:
            # The Azure quickstart placeholder also answers /health with an empty 200.
            if response.status == 200 and response.headers.get_content_type() == 'application/json':
                health = json.load(response)
                if isinstance(health, dict) and health.get('status') == 'ready':
                    break
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, UnicodeDecodeError):
        pass
    if time.monotonic() >= ready_deadline:
        raise TimeoutError('Ingress did not return the video service ready JSON within 3 minutes')
    time.sleep(10)
avatar = os.environ.get('VIDEO_MODEL_ID') in ('longcat', 'musetalk')
audio = avatar or os.environ.get('VIDEO_MODEL_ID') == 'ltx2'
streaming = os.environ.get('VIDEO_STREAMING') == 'true'
# Exercise several attention cache rollovers on the actual GPU.
expected_frames = 240 if streaming or audio else 160
prompt = 'A tower bell swings and rings loudly.' if audio else 'A sailboat moving slowly on a calm lake at sunrise.'
settings = {'prompt': prompt, 'frames': expected_frames, 'steps': 4 if streaming else 10, 'seed': 42}
if streaming:
    settings['outputFps'] = 32
if avatar:
    import base64
    import math
    import struct

    # Synthetic audio exercises the real avatar pipeline and original-audio mux.
    expected_frames = 50
    pcm = b''.join(struct.pack('<h', int(6000 * math.sin(i * 0.06))) for i in range(48000))
    settings = {'profile': 'female', 'pcm': base64.b64encode(pcm).decode(),
                'prompt': 'A professional presenter speaks to camera.', 'seed': 42}
with call('/v1/videos/presenter' if avatar else '/v1/videos', 'POST', settings) as response:
    job = json.load(response)
path = '/v1/videos/' + job['id']
try:
    if streaming:
        last_frame = -1
        incremental = False
        with call(path + '/stream') as response:
            for line in response:
                event = json.loads(line)
                if event['type'] == 'frame':
                    assert last_frame < event['index'] < expected_frames, 'Invalid preview frame order'
                    last_frame = event['index']
                elif event['type'] == 'status' and last_frame >= 0 and event['status'] == 'running':
                    incremental = True
    deadline = time.monotonic() + (900 if streaming else 1800)
    while True:
        with call(path) as response:
            state = json.load(response)
        if state['status'] in ('completed', 'failed', 'cancelled'):
            break
        if time.monotonic() > deadline:
            raise TimeoutError('GPU generation smoke test timed out')
        time.sleep(5)
    if state['status'] != 'completed':
        raise RuntimeError(f"Video job {job['id']} {state['status']} at {state.get('progress', 0)}%. "
                           "Check the revision console for this job ID.")
    with call(path + '/content') as response:
        assert response.headers.get_content_type() == 'video/mp4'
        header = response.read(32)
        assert b'ftyp' in header, 'Expected an MP4 container'
        if not audio:
            from imageio_ffmpeg import read_frames

            if streaming:
                assert incremental and last_frame == expected_frames - 1, 'Incomplete live preview'
            multiplier = 2 if streaming else 1
            with TemporaryDirectory() as scratch:
                clip = Path(scratch) / 'clip.mp4'
                clip.write_bytes(header + response.read())
                decoded = read_frames(str(clip))
                metadata = next(decoded)
                assert metadata['fps'] == 16 * multiplier and metadata['size'] == (832, 480), 'Unexpected video format'
                assert sum(1 for _ in decoded) == expected_frames * multiplier, 'Incorrect video length'
        if audio:
            from imageio_ffmpeg import get_ffmpeg_exe, read_frames

            with TemporaryDirectory() as scratch:
                clip = Path(scratch) / 'clip.mp4'
                clip.write_bytes(header + response.read())
                frames = read_frames(str(clip))
                metadata = next(frames)
                assert metadata['fps'] == (25 if avatar else 24) and metadata['size'] == (832, 480), 'Unexpected video format'
                assert sum(1 for _ in frames) == expected_frames, 'Incorrect video length'
                decoded = subprocess.run([
                    get_ffmpeg_exe(), '-v', 'error', '-xerror', '-i', str(clip),
                    '-map', '0:a:0', '-f', 's16le', 'pipe:1'
                ], check=True, timeout=60, stdout=subprocess.PIPE)
                # Each 24 kHz stereo sample uses four bytes. Allow one AAC block of padding.
                assert abs(len(decoded.stdout) // 4 - expected_frames * (960 if avatar else 1000)) <= 1024, 'Incorrect audio length'
                assert any(decoded.stdout), 'Expected non-silent generated audio'
    print('GPU generation and MP4 smoke test passed.')
finally:
    with call(path, 'DELETE'):
        pass
