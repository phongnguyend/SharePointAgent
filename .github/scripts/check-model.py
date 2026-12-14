"""Validate model pins and optionally stage an offline Docker mount."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import urllib.request


def check(folder, destination=None):
    config = json.loads((folder / "weights.json").read_text())
    if not re.fullmatch("[0-9a-f]{40}", config["revision"]) or not config["files"]:
        raise ValueError("Pin the model revision and checkpoint files")
    for name, digest in config["files"].items():
        if not re.fullmatch("[0-9a-f]{64}", digest) or Path(name).name != name:
            raise ValueError(f"Invalid file or checksum: {name}")
        if destination:
            destination.mkdir(exist_ok=True, parents=True)
            path = destination / name
            url = f"https://huggingface.co/{config['repo']}/resolve/{config['revision']}/{name}"
            with urllib.request.urlopen(url, timeout=180) as response, path.open("wb") as output:
                shutil.copyfileobj(response, output)
            with path.open("rb") as source:
                if hashlib.file_digest(source, "sha256").hexdigest() != digest:
                    path.unlink()
                    raise ValueError(f"Corrupt file: {name}")


if __name__ == "__main__":
    check(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else None)
