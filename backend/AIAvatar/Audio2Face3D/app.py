import hmac
import os
from pathlib import Path
import threading

from fastapi import FastAPI, Header, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from face import Face, RATE

key = os.environ["MODEL_API_KEY"]
if len(key) < 32 or not key.isascii() or any(c.isspace() for c in key):
    raise RuntimeError("Set MODEL_API_KEY to at least 32 printable ASCII characters without spaces")
face = Face(Path(os.getenv("MODEL_DIR", "/models")))
gate = threading.Lock()
app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)


@app.get("/health")
def health():
    return {"model": "audio2face3d"}


@app.post("/v1/animate")
async def animate(request: Request, authorization: str = Header(default="")):
    if not hmac.compare_digest(authorization.encode(), ("Bearer " + key).encode()):
        raise HTTPException(401, "Unauthorized")
    if request.headers.get("content-type") != "application/octet-stream":
        raise HTTPException(415, "Send mono 16 kHz signed little-endian PCM")
    if not gate.acquire(blocking=False):
        raise HTTPException(429, "Avatar is busy")
    try:
        pcm = bytearray()
        async for chunk in request.stream():
            if len(pcm) + len(chunk) > RATE * 2 * 60:
                raise HTTPException(413, "Audio must be at most 60 seconds")
            pcm.extend(chunk)
        if not pcm or len(pcm) % 2:
            raise HTTPException(400, "Expected complete PCM samples")
        return await run_in_threadpool(face.animate, pcm)
    finally:
        gate.release()
