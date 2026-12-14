import hmac
import subprocess
import threading
from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Response
import imageio_ffmpeg
from pydantic import BaseModel, Field


class Synthesis(BaseModel):
    text: str = Field(min_length=1, max_length=3000)
    voice: str
    format: Literal["wav", "mp3"]


def create_app(engine, key):
    if len(key) < 32 or not key.isascii() or any(c.isspace() for c in key):
        raise RuntimeError("Configure TTS_API_KEY with at least 32 ASCII characters without spaces.")
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    gate = threading.Lock()

    @app.get("/health")
    def health():
        return {"model": engine.name}

    @app.post("/v1/audio/speech")
    def synthesize(body: Synthesis, authorization: str = Header(default="")):
        if not hmac.compare_digest(authorization.encode(), ("Bearer " + key).encode()):
            raise HTTPException(401, "Unauthorized")
        if body.voice not in engine.voices or not body.text.strip():
            raise HTTPException(400, "Invalid text or voice")
        if not gate.acquire(blocking=False):
            raise HTTPException(429, "Speech engine busy")
        try:
            pcm, rate = engine.speak(body.text, body.voice)
            if not pcm or len(pcm) > rate * 2 * 600:
                raise HTTPException(422, "Empty or overlong speech")
            if body.format == "mp3":
                audio = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error",
                                        "-f", "s16le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0",
                                        "-f", "mp3", "-b:a", "96k", "pipe:1"],
                                       input=pcm, stdout=subprocess.PIPE, check=True, timeout=60).stdout
            else:
                import io
                import wave
                stream = io.BytesIO()
                with wave.open(stream, "wb") as wav:
                    wav.setparams((1, 2, rate, 0, "NONE", ""))
                    wav.writeframes(pcm)
                audio = stream.getvalue()
            return Response(audio, media_type="audio/wav" if body.format == "wav" else "audio/mpeg",
                            headers={"Cache-Control": "no-store"})
        finally:
            gate.release()

    return app
