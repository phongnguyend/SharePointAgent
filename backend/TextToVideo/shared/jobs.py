"""Bounded, owner-scoped ephemeral jobs; independent of GPU libraries for testing."""
import threading
import time
import uuid
import logging
import traceback
import re
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


class Cancelled(Exception):
    pass


class Jobs:
    def __init__(self, output, generate, capacity=8, retention=3600):
        self.output = Path(output)
        self.output.mkdir(parents=True, exist_ok=True)
        # A process restart loses metadata; remove only this service's orphan files.
        for path in self.output.glob('*.mp4'):
            if re.fullmatch(r'[a-f0-9]{32}', path.stem):
                path.unlink(missing_ok=True)
        self.generate = generate
        self.capacity = capacity
        self.retention = retention
        self.lock = threading.RLock()
        self.executor = ThreadPoolExecutor(max_workers=1)
        self.items = {}

    def cleanup(self):
        with self.lock:
            expired = [key for key, job in self.items.items()
                       if job['finished'] and time.monotonic() - job['finished'] > self.retention]
            for key in expired:
                (self.output / f'{key}.mp4').unlink(missing_ok=True)
                del self.items[key]

    def create(self, owner, request):
        with self.lock:
            self.cleanup()
            if len(self.items) >= self.capacity:
                raise OverflowError('Video capacity reached. Delete a finished job or try later.')
            key = uuid.uuid4().hex
            self.items[key] = dict(owner=owner, status='queued', progress=0, error=None,
                                   cancel=threading.Event(), finished=None, seed=request['seed'],
                                   frames=deque(maxlen=81), emitted=0)
            self.executor.submit(self.run, key, request)
            return self.get(key, owner)

    def get(self, key, owner):
        with self.lock:
            job = self.items.get(key)
            if not job or job['owner'] != owner:
                raise KeyError(key)
            return dict(id=key, status=job['status'], progress=job['progress'],
                        error=job['error'], seed=job['seed'])

    def delete(self, key, owner):
        with self.lock:
            self.get(key, owner)
            job = self.items[key]
            job['cancel'].set()
            if job['finished']:
                (self.output / f'{key}.mp4').unlink(missing_ok=True)
                del self.items[key]

    def run(self, key, request):
        job = self.items[key]
        path = self.output / f'{key}.mp4'

        def progress(value):
            with self.lock:
                if job['cancel'].is_set():
                    raise Cancelled()
                job['progress'] = value

        def emit(frame):
            progress(job['progress'])
            with self.lock:
                if job['emitted'] >= request.get('frames', 81):
                    raise ValueError('Frame limit exceeded')
                job['frames'].append((job['emitted'], frame))
                job['emitted'] += 1

        try:
            progress(0)
            with self.lock:
                job['status'] = 'running'
            self.generate(request, path, progress, emit)
            progress(100)
            with self.lock:
                if job['cancel'].is_set():
                    raise Cancelled()
                job['status'] = 'completed'
        except Cancelled:
            path.unlink(missing_ok=True)
            with self.lock:
                job['status'] = 'cancelled'
        except Exception as error:
            # Do not log prompts or include provider exception details in responses.
            frames = traceback.extract_tb(error.__traceback__, limit=-8)
            trace = ' > '.join(f'{Path(f.filename).name}:{f.lineno}:{f.name}' for f in frames)
            logging.error('Video generation failed (%s) job=%s progress=%d%% stack=%s',
                          type(error).__name__, key, job['progress'], trace)
            path.unlink(missing_ok=True)
            with self.lock:
                job['status'] = 'failed'
                job['error'] = 'Generation failed. Check GPU memory and model installation.'
        finally:
            with self.lock:
                job['finished'] = time.monotonic()
