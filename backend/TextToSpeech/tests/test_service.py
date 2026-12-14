import io
from pathlib import Path
import sys
import unittest
import wave

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "shared"))
from service import create_app


class Engine:
    name = "mock"
    voices = {"speaker"}

    def speak(self, text, voice):
        return b"\x01\x02" * 24000, 24000


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.key = "a" * 32
        self.client = TestClient(create_app(Engine(), self.key))
        self.body = {"text": "Hello", "voice": "speaker", "format": "wav"}
        self.headers = {"Authorization": "Bearer " + self.key}

    def post(self, **overrides):
        return self.client.post("/v1/audio/speech", json=self.body | overrides, headers=self.headers)

    def test_authentication(self):
        self.assertRaises(RuntimeError, create_app, Engine(), "")
        self.assertEqual(self.client.get("/health").json(), {"model": "mock"})
        self.assertEqual(self.client.post("/v1/audio/speech", json=self.body).status_code, 401)

    def test_validation(self):
        self.assertEqual(self.post(text=" ").status_code, 400)
        self.assertEqual(self.post(voice="other").status_code, 400)
        self.assertEqual(self.post(text="a" * 3001).status_code, 422)
        self.assertEqual(self.post(format="other").status_code, 422)

    def test_audio(self):
        response = self.post()
        self.assertEqual(response.headers["cache-control"], "no-store")
        with wave.open(io.BytesIO(response.content)) as audio:
            self.assertEqual(audio.getnframes(), 24000)
        mp3 = self.post(format="mp3")
        self.assertEqual(mp3.headers["content-type"], "audio/mpeg")
        self.assertGreater(len(mp3.content), 1000)
