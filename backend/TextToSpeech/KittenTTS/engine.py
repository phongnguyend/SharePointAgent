"""KittenTTS Mini v0.8 ONNX ABI and vocabulary from KittenML/KittenTTS (Apache-2.0)."""
import json
import re
import string
import textwrap

import espeakng_loader
import numpy as np
import onnxruntime as ort
from phonemizer.backend import EspeakBackend
from phonemizer.backend.espeak.wrapper import EspeakWrapper

name = "kittentts"
# Repeated symbols are significant because the embedding table is indexed by position.
symbols = ('$;:,.!?¡¿—…"«»"" ' + string.ascii_uppercase + string.ascii_lowercase
           + "ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃ"
           + "ˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘'̩'ᵻ")
vocab = {symbol: i for i, symbol in enumerate(symbols)}


def load(folder):
    global session, styles, voices, phonemizer
    config = json.loads((folder / "config.json").read_text())
    voices = config["voice_aliases"]
    with np.load(folder / config["voices"]) as data:
        styles = {key: data[alias] for key, alias in voices.items()}
    session = ort.InferenceSession(str(folder / config["model_file"]), providers=["CPUExecutionProvider"])
    EspeakWrapper.set_data_path(espeakng_loader.get_data_path())
    EspeakWrapper.set_library(espeakng_loader.get_library_path())
    phonemizer = EspeakBackend("en-us", preserve_punctuation=True, with_stress=True)


def speak(text, voice):
    parts = []
    for phrase in textwrap.wrap(text, width=170):
        ipa = phonemizer.phonemize([phrase], strip=True)[0]
        spaced = " ".join(re.findall(r"\w+|[^\w\s]", ipa))
        ids = [vocab[c] for c in spaced if c in vocab]
        for start in range(0, len(ids), 395):
            index = min(len(phrase), len(styles[voice]) - 1)
            samples = session.run(None, {
                "input_ids": np.array([[0, *ids[start:start + 395], 10, 0]], dtype=np.int64),
                "style": styles[voice][index:index + 1],
                "speed": np.ones(1, dtype=np.float32),
            })[0].reshape(-1)
            parts.append((np.clip(samples[:-5000], -1, 1) * 32767).astype("<i2").tobytes())
    return b"".join(parts), 24000
