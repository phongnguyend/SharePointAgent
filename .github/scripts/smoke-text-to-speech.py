import io
import json
import os
import urllib.request
import wave

endpoint = os.environ["TTS_ENDPOINT"].rstrip("/")
model = os.environ["TTS_MODEL_ID"]
voice = {"kokoro": "af_heart", "kittentts": "Bella"}[model]
with urllib.request.urlopen(endpoint + "/health", timeout=30) as response:
    if json.load(response)["model"] != model:
        raise RuntimeError("Wrong speech deployment")
payload = json.dumps({"text": "Welcome to the speech playground.", "voice": voice, "format": "wav"})
request = urllib.request.Request(endpoint + "/v1/audio/speech", data=payload.encode(),
                                 headers={"Authorization": "Bearer " + os.environ["TTS_API_KEY"],
                                          "Content-Type": "application/json"})
with urllib.request.urlopen(request, timeout=120) as response:
    with wave.open(io.BytesIO(response.read())) as audio:
        if audio.getframerate() != 24000 or audio.getnchannels() != 1 or not any(audio.readframes(audio.getnframes())):
            raise RuntimeError("Expected nonempty mono speech at 24 kHz")
        print(model, "speech generated:", audio.getnframes(), "samples")
