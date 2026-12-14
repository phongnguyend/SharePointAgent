import os

import engine
from service import create_app
from weights import runtime_folder

engine.load(runtime_folder())
app = create_app(engine, os.environ["TTS_API_KEY"])
