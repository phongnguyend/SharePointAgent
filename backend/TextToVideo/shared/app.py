import asyncio
import base64
import hmac
import os
import json
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from jobs import Jobs


class Generation(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    prompt: str = Field(min_length=1, max_length=2000)
    negativePrompt: str = Field(default='', max_length=2000)
    frames: Literal[17, 33, 49, 81, 160, 240, 360, 480, 720, 960] = 33
    outputFps: Literal[16, 32] | None = None
    steps: int = Field(default=30, ge=4, le=50)
    seed: int = Field(default=42, ge=0, le=2147483647)


@asynccontextmanager
async def lifespan(application):
    key = os.environ.get('VIDEO_API_KEY', '')
    if len(key) < 32 or any(char.isspace() for char in key):
        raise RuntimeError('VIDEO_API_KEY must have at least 32 characters and no whitespace.')
    if os.environ.get('VIDEO_MODEL') == 'self-forcing':
        from streaming_model import StreamingModel
        generator = StreamingModel().generate
    elif os.environ.get('VIDEO_MODEL') == 'musetalk':
        from musetalk_model import MuseTalkModel
        generator = MuseTalkModel().generate
    elif os.environ.get('VIDEO_MODEL') == 'longcat':
        from longcat_model import LongCatModel
        generator = LongCatModel().generate
    elif os.environ.get('VIDEO_MODEL') == 'ltx2':
        from ltx_model import LTXModel
        generator = LTXModel().generate
    else:
        from wan_model import WanModel
        generator = WanModel(os.environ.get('MODEL_PATH', '/models/wan')).generate
    application.state.key = key
    application.state.jobs = Jobs(os.environ.get('OUTPUT_PATH', '/outputs'), generator)

    async def sweep():
        while True:
            await asyncio.sleep(60)
            application.state.jobs.cleanup()

    cleanup = asyncio.create_task(sweep())
    yield
    cleanup.cancel()
    application.state.jobs.executor.shutdown(wait=False, cancel_futures=True)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def authenticate(authorization: str = Header(default=''), x_video_owner: str = Header(default='')):
    if not hmac.compare_digest(authorization, 'Bearer ' + app.state.key):
        raise HTTPException(401, 'Unauthorized')
    if not x_video_owner or len(x_video_owner) > 128:
        raise HTTPException(400, 'Owner is required')
    return x_video_owner


@app.middleware('http')
async def no_store(request, call_next):
    response = await call_next(request)
    response.headers['Cache-Control'] = 'no-store'
    return response


@app.get('/health')
def health():
    return {'status': 'ready'}


@app.post('/v1/videos', status_code=202)
def create(request: Generation, owner=Depends(authenticate)):
    model = os.environ.get('VIDEO_MODEL', 'wan21')
    if model in ('longcat', 'musetalk'):
        raise HTTPException(404, 'Avatar model requires the presenter route')
    if request.frames > 81:
        durations = {'wan21': (160, 240, 480), 'self-forcing': (240, 480, 960), 'ltx2': (240, 360, 720)}
        if request.frames not in durations.get(model, ()):
            raise HTTPException(422, 'Unsupported duration for this model')
    if model == 'self-forcing':
        if request.negativePrompt or request.steps != 4:
            raise HTTPException(422, 'Self Forcing uses four fixed steps and no negative prompt')
    elif request.outputFps is not None:
        raise HTTPException(422, 'Output frame rate selection requires Self Forcing')
    elif request.steps < 10:
        raise HTTPException(422, 'This model requires 10 to 50 steps')
    try:
        return app.state.jobs.create(owner, request.model_dump())
    except OverflowError as error:
        raise HTTPException(429, str(error)) from None


class MuseTalkQuality(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    audioOffsetMs: int = Field(default=0, ge=-300, le=300)
    cropOffsetPx: int = Field(default=0, ge=-20, le=20)
    blendStrength: int = Field(default=100, ge=0, le=100)
    stabilization: int = Field(default=45, ge=0, le=100)
    skinMatching: bool = True
    jawBlending: bool = True


class Presenter(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    portrait: str | None = Field(default=None, min_length=4, max_length=1000000)
    profile: Literal['female', 'male']
    quality: MuseTalkQuality | None = None
    referenceFrame: int = Field(default=0, ge=0, le=2147483647)
    pcm: str = Field(min_length=4, max_length=640000)
    prompt: str = Field(default='A presenter speaks directly to the camera. The lips part immediately and repeatedly open, round and close with the spoken syllables. The jaw moves with the speech, showing glimpses of teeth. Natural blinks. Continuous close-up.', min_length=1, max_length=2000)
    seed: int = Field(default=42, ge=0, le=2147483647)


@app.post('/v1/videos/presenter', status_code=202)
def create_presenter(request: Presenter, owner=Depends(authenticate)):
    model = os.environ.get('VIDEO_MODEL')
    if model not in ('longcat', 'musetalk'):
        raise HTTPException(404, 'Presenter unavailable')
    if request.quality is not None and model != 'musetalk':
        raise HTTPException(422, 'Quality settings require MuseTalk')
    if request.referenceFrame and (model != 'musetalk' or request.portrait is not None):
        raise HTTPException(422, 'Frame offsets require a bundled MuseTalk presenter')
    if request.portrait is not None:
        from presenter_media import decode_portrait
        try:
            decode_portrait(request.portrait)
        except (ValueError, OSError, SyntaxError) as error:
            raise HTTPException(422, 'Invalid JPEG portrait') from error
    try:
        pcm = base64.b64decode(request.pcm, validate=True)
    except ValueError:
        raise HTTPException(422, 'Expected base64 narration') from None
    if not pcm or len(pcm) % 2 or len(pcm) > 480000:
        raise HTTPException(422, 'Expected up to 10 seconds of 24 kHz mono PCM16')
    try:
        return app.state.jobs.create(owner, {**request.model_dump(), 'pcm': pcm})
    except OverflowError as error:
        raise HTTPException(429, str(error)) from None


@app.get('/v1/videos/{key}')
def status(key: str, owner=Depends(authenticate)):
    try:
        return app.state.jobs.get(key, owner)
    except KeyError:
        raise HTTPException(404, 'Video job not found or expired') from None


@app.delete('/v1/videos/{key}', status_code=204)
def delete(key: str, owner=Depends(authenticate)):
    try:
        app.state.jobs.delete(key, owner)
    except KeyError:
        raise HTTPException(404, 'Video job not found or expired') from None


@app.get('/v1/videos/{key}/content')
def content(key: str, owner=Depends(authenticate)):
    job = status(key, owner)
    if job['status'] != 'completed':
        raise HTTPException(409, 'Video is not ready')
    return FileResponse(app.state.jobs.output / f'{key}.mp4', media_type='video/mp4', filename='video.mp4')


@app.get('/v1/videos/{key}/stream')
def stream(key: str, owner=Depends(authenticate)):
    status(key, owner)
    if os.environ.get('VIDEO_MODEL') != 'self-forcing':
        raise HTTPException(409, 'This model does not stream frames')

    async def events():
        cursor = 0
        while True:
            try:
                with app.state.jobs.lock:
                    job = app.state.jobs.get(key, owner)
                    # Slow or late subscribers resume at the oldest retained preview.
                    # The MP4 writer receives every frame independently.
                    frames = [(index, data) for index, data in app.state.jobs.items[key]['frames']
                              if index >= cursor]
            except KeyError:
                yield json.dumps({'type': 'status', 'status': 'cancelled'}) + '\n'
                return
            for index, frame in frames:
                yield json.dumps({'type': 'frame', 'index': index, 'data': frame}) + '\n'
                cursor = index + 1
            yield json.dumps({'type': 'status', **job}) + '\n'
            if job['status'] in ('completed', 'failed', 'cancelled'):
                return
            await asyncio.sleep(0.1)

    return StreamingResponse(events(), media_type='application/x-ndjson', headers={'X-Accel-Buffering': 'no'})
