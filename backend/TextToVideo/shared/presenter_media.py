import base64
import io
import subprocess
import tempfile
from pathlib import Path

FPS = 25
RATE = 24000


def decode_portrait(data):
    from PIL import Image

    try:
        with Image.open(io.BytesIO(base64.b64decode(data, validate=True)), formats=['JPEG']) as image:
            if image.size != (832, 480):
                raise ValueError('Expected 832x480 portrait')
            return image.convert('RGB')
    except Image.DecompressionBombError as error:
        raise ValueError('Oversized portrait') from error


def encode(path, chunks, pcm, frames):
    from imageio_ffmpeg import get_ffmpeg_exe

    with tempfile.TemporaryDirectory() as folder:
        audio = Path(folder) / 'audio.pcm'
        audio.write_bytes(pcm.ljust(frames * (RATE // FPS) * 2, b'\0'))
        command = [get_ffmpeg_exe(), '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                   '-s', '832x480', '-r', str(FPS), '-i', 'pipe:0', '-f', 's16le', '-ar', str(RATE),
                   '-ac', '1', '-i', str(audio), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '17',
                   '-threads', '4', '-c:a', 'aac', '-ac', '2', '-movflags', '+faststart', str(path)]
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
            try:
                count = 0
                for chunk in chunks:
                    if chunk.shape[1:] != (480, 832, 3):
                        raise ValueError('Unexpected presenter dimensions')
                    encoder.stdin.write(chunk.tobytes())
                    count += len(chunk)
                encoder.stdin.close()
                if encoder.wait() or count != frames:
                    raise ValueError('Incomplete presenter MP4')
            except BaseException:
                encoder.kill()
                raise
