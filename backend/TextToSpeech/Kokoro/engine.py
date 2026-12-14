import numpy as np
from kokoro_onnx import Kokoro

name = "kokoro"
voices = {"af_heart", "am_michael", "bf_emma", "bm_george"}


def load(folder):
    global model
    model = Kokoro(str(folder / "kokoro-v1.0.int8.onnx"), str(folder / "voices-v1.0.bin"))


def speak(text, voice):
    samples, rate = model.create(text, voice=voice, lang="en-gb" if voice.startswith("b") else "en-us")
    return (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes(), rate
