import asyncio
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'shared'))
from app import app, stream
from jobs import Jobs
from fastapi.testclient import TestClient


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.started = threading.Event()
        self.release = threading.Event()

        def generate(request, path, progress, emit):
            emit('anBlZw==')
            self.started.set()
            self.release.wait(5)
            progress(95)
            path.write_bytes(b'\x00\x00\x00\x18ftypisom')

        self.jobs = Jobs(self.directory.name, generate, capacity=2)
        app.state.jobs = self.jobs
        app.state.key = 'a' * 32
        self.client = TestClient(app)
        self.headers = {'Authorization': 'Bearer ' + 'a' * 32, 'X-Video-Owner': 'alice'}

    def tearDown(self):
        self.release.set()
        self.jobs.executor.shutdown(wait=True)
        self.client.close()
        self.directory.cleanup()

    def create(self):
        response = self.client.post('/v1/videos', json={'prompt': 'a boat'}, headers=self.headers)
        self.assertEqual(202, response.status_code)
        self.assertTrue(self.started.wait(2))
        return response.json()['id']

    def test_presenter_uses_longcat_queue_with_bounded_pcm_and_local_profile(self):
        path = '/v1/videos/presenter'
        body = {'profile': 'male', 'pcm': 'AQI='}
        self.assertEqual(401, self.client.post(path, json=body).status_code)
        with patch.dict(os.environ, VIDEO_MODEL='wan21'):
            self.assertEqual(404, self.client.post(path, headers=self.headers, json=body).status_code)
        with patch.dict(os.environ, VIDEO_MODEL='ltx2'):
            self.assertEqual(404, self.client.post(path, headers=self.headers, json=body).status_code)
        with patch.dict(os.environ, VIDEO_MODEL='longcat'):
            for invalid in ({'profile': '../x'}, {'pcm': '????'}, {'pcm': 'AA=='},
                            {'pcm': 'A' * 640004}, {'url': 'file:///tmp/test'}):
                response = self.client.post(path, headers=self.headers, json={**body, **invalid})
                self.assertEqual(422, response.status_code)
            with patch.object(self.jobs, 'create', wraps=self.jobs.create) as create:
                response = self.client.post(path, headers=self.headers, json=body)
                self.assertEqual(202, response.status_code)
                self.assertEqual(b'\x01\x02', create.call_args.args[1]['pcm'])
                self.assertEqual('alice', create.call_args.args[0])
                self.assertNotIn('pcm', response.json())

    def test_avatar_models_only_accept_presenter_inputs(self):
        for model in ('longcat', 'musetalk'):
            with self.subTest(model=model), patch.dict(os.environ, VIDEO_MODEL=model):
                self.check_presenter_inputs()

    def check_presenter_inputs(self):
        body = {'profile': 'male', 'pcm': 'AQI='}
        endpoint = '/v1/videos/presenter'
        self.assertEqual(404, self.client.post('/v1/videos', headers=self.headers, json={'prompt': 'Hi'}).status_code)
        for invalid in [{'steps': 30}, {'keepLowMotion': True}, {'pcm': '???='}]:
            response = self.client.post(endpoint, headers=self.headers, json={**body, **invalid})
            self.assertEqual(422, response.status_code)
        self.assertEqual(202, self.client.post(endpoint, headers=self.headers, json=body).status_code)

    def test_quality_settings_are_bounded_and_musetalk_only(self):
        endpoint = '/v1/videos/presenter'
        body = {'profile': 'female', 'pcm': 'AQI=', 'quality': {'audioOffsetMs': -300, 'cropOffsetPx': 20}}
        with patch.dict(os.environ, VIDEO_MODEL='longcat'):
            self.assertEqual(422, self.client.post(endpoint, headers=self.headers, json=body).status_code)
        with patch.dict(os.environ, VIDEO_MODEL='musetalk'):
            for invalid in ({'audioOffsetMs': 301}, {'cropOffsetPx': -21}, {'blendStrength': 101},
                            {'stabilization': -1}, {'skinMatching': 1}, {'jawBlending': 'yes'}, {'other': 1}):
                response = self.client.post(endpoint, headers=self.headers, json={**body, 'quality': invalid})
                self.assertEqual(422, response.status_code)
            self.assertEqual(202, self.client.post(endpoint, headers=self.headers, json=body).status_code)

    def test_reference_frame_requires_bundled_musetalk(self):
        endpoint = '/v1/videos/presenter'
        body = {'profile': 'female', 'pcm': 'AQI=', 'referenceFrame': 246}
        with patch.dict(os.environ, VIDEO_MODEL='longcat'):
            self.assertEqual(422, self.client.post(endpoint, headers=self.headers, json=body).status_code)
        with patch.dict(os.environ, VIDEO_MODEL='musetalk'):
            for invalid in ({'referenceFrame': -1}, {'portrait': 'AAAA'}):
                response = self.client.post(endpoint, headers=self.headers, json={**body, **invalid})
                self.assertEqual(422, response.status_code)
            self.assertEqual(202, self.client.post(endpoint, headers=self.headers, json=body).status_code)

    def wait_finished(self, key):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            state = self.jobs.get(key, 'alice')
            if state['status'] in ('completed', 'cancelled', 'failed'):
                return state
            time.sleep(0.01)
        self.fail('Worker did not finish')

    def test_authentication_validation_and_owner_isolation(self):
        self.assertEqual(401, self.client.post('/v1/videos', json={'prompt': 'boat'}).status_code)
        for body in ({'prompt': ' '}, {'prompt': 'x' * 2001}, {'prompt': 'boat', 'frames': 1000},
                     {'prompt': 'boat', 'steps': 51}, {'prompt': 'boat', 'seed': -1},
                     {'prompt': 'boat', 'model': 'arbitrary-download'}):
            self.assertEqual(422, self.client.post('/v1/videos', json=body, headers=self.headers).status_code)
        key = self.create()
        bob = {**self.headers, 'X-Video-Owner': 'bob'}
        for suffix in ('', '/content', '/stream'):
            self.assertEqual(404, self.client.get('/v1/videos/' + key + suffix, headers=bob).status_code)
        self.assertEqual(404, self.client.delete('/v1/videos/' + key, headers=bob).status_code)
        self.assertEqual(409, self.client.get('/v1/videos/' + key + '/content', headers=self.headers).status_code)

    def test_bounded_queue_cancellation_and_expiry(self):
        key = self.create()
        queued = self.client.post('/v1/videos', json={'prompt': 'two'}, headers=self.headers).json()['id']
        self.assertEqual(429, self.client.post('/v1/videos', json={'prompt': 'three'}, headers=self.headers).status_code)
        self.client.delete('/v1/videos/' + key, headers=self.headers)
        self.client.delete('/v1/videos/' + queued, headers=self.headers)
        self.release.set()
        self.assertEqual('cancelled', self.wait_finished(key)['status'])
        self.assertEqual('cancelled', self.wait_finished(queued)['status'])
        self.assertFalse(list(Path(self.directory.name).glob('*.mp4')))
        self.jobs.retention = -1
        self.jobs.cleanup()
        self.assertEqual({}, self.jobs.items)

    def test_incremental_frames_before_completion_then_mp4(self):
        key = self.create()

        async def read_first():
            with patch.dict(os.environ, VIDEO_MODEL='self-forcing'):
                response = stream(key, 'alice')
                iterator = response.body_iterator
                first = json.loads(await anext(iterator))
                self.assertEqual('frame', first['type'])
                self.assertEqual('anBlZw==', first['data'])
                state = json.loads(await anext(iterator))
                self.assertEqual('running', state['status'])
                self.assertFalse(self.release.is_set())
                await iterator.aclose()

        asyncio.run(read_first())
        self.release.set()
        self.assertEqual('completed', self.wait_finished(key)['status'])
        response = self.client.get('/v1/videos/' + key + '/content', headers=self.headers)
        self.assertEqual('video/mp4', response.headers['content-type'])
        self.assertEqual('no-store', response.headers['cache-control'])
        self.assertIn(b'ftyp', response.content)
        self.client.delete('/v1/videos/' + key, headers=self.headers)
        self.assertFalse(list(Path(self.directory.name).glob('*.mp4')))

    def test_interpolation_is_opt_in_and_self_forcing_only(self):
        for model in ('wan21', 'ltx2', 'self-forcing'):
            with patch.dict(os.environ, VIDEO_MODEL=model):
                for fps in (16, 32, 48):
                    body = {'prompt': 'boat', 'steps': 4 if model == 'self-forcing' else 10, 'outputFps': fps}
                    with self.subTest(model=model, fps=fps), patch.object(self.jobs, 'create', return_value={}) as create:
                        response = self.client.post('/v1/videos', json=body, headers=self.headers)
                        if model == 'self-forcing' and fps in (16, 32):
                            self.assertEqual(202, response.status_code)
                            self.assertEqual(fps, create.call_args.args[1]['outputFps'])
                        else:
                            self.assertEqual(422, response.status_code)
                            create.assert_not_called()

    def test_long_durations_are_model_specific(self):
        allowed = {'wan21': (160, 240, 480), 'ltx2': (240, 360, 720), 'self-forcing': (240, 480, 960)}
        for model in ('wan21', 'ltx2', 'self-forcing'):
            with patch.dict(os.environ, VIDEO_MODEL=model):
                for frames in (160, 240, 241, 360, 480, 720, 960, 961):
                    body = {'prompt': 'boat', 'frames': frames, 'steps': 4 if model == 'self-forcing' else 10}
                    with self.subTest(model=model, frames=frames), patch.object(self.jobs, 'create', return_value={}) as create:
                        response = self.client.post('/v1/videos', json=body, headers=self.headers)
                        if frames in allowed[model]:
                            self.assertEqual(202, response.status_code)
                            self.assertEqual(frames, create.call_args.args[1]['frames'])
                        else:
                            self.assertEqual(422, response.status_code)
                            create.assert_not_called()

    def test_long_preview_rolls_over_without_truncating_output(self):
        def generate(request, path, progress, emit):
            with path.open('wb') as output:
                for index in range(request['frames']):
                    emit(str(index))
                    output.write(b'x')
                    if index == 239:
                        self.started.set()
                        self.release.wait(5)

        async def read_stream():
            response = stream(key, 'alice')
            events = response.body_iterator
            first = json.loads(await anext(events))
            self.assertEqual(240 - 81, first['index'])
            self.release.set()
            self.assertEqual('completed', self.wait_finished(key)['status'])
            frames = [first['index']]
            async for line in events:
                event = json.loads(line)
                if event['type'] == 'frame':
                    frames.append(event['index'])
                    self.assertEqual(str(event['index']), event['data'])
            self.assertEqual(sorted(set(frames)), frames)
            self.assertEqual(959, frames[-1])

        self.jobs.generate = generate
        with patch.dict(os.environ, VIDEO_MODEL='self-forcing'):
            response = self.client.post('/v1/videos', json={'prompt': 'boat', 'frames': 960, 'steps': 4},
                                        headers=self.headers)
            key = response.json()['id']
            self.assertTrue(self.started.wait(2))
            asyncio.run(read_stream())
            self.assertEqual(81, len(self.jobs.items[key]['frames']))
            self.assertEqual(960, len(self.client.get('/v1/videos/' + key + '/content', headers=self.headers).content))

    def test_failure_is_sanitized_and_partial_file_removed(self):
        def fail(request, path, progress, emit):
            path.write_bytes(b'partial')
            raise RuntimeError('secret provider details')

        self.jobs.generate = fail
        with self.assertLogs(level='ERROR') as logs:
            key = self.jobs.create('alice', {'seed': 42})['id']
            state = self.wait_finished(key)
        self.assertIn(key, logs.output[0])
        self.assertIn('RuntimeError', logs.output[0])
        self.assertIn('test_service.py:', logs.output[0])
        self.assertNotIn('secret', logs.output[0])
        self.assertEqual('failed', state['status'])
        self.assertNotIn('secret', state['error'])
        self.assertFalse(list(Path(self.directory.name).glob('*.mp4')))


    def test_model_specific_settings(self):
        with patch.dict(os.environ, VIDEO_MODEL='self-forcing'):
            for body in ({'prompt': 'boat', 'steps': 10}, {'prompt': 'boat', 'steps': 4, 'negativePrompt': 'blur'}):
                self.assertEqual(422, self.client.post('/v1/videos', json=body, headers=self.headers).status_code)
            self.assertEqual(202, self.client.post('/v1/videos', json={'prompt': 'boat', 'steps': 4}, headers=self.headers).status_code)


if __name__ == '__main__':
    unittest.main()
