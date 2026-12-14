"""Content-addressed weights. Only sync and local setup contact upstream hosts."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request


def valid(path, digest):
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == digest


def prepare(manifest, folder, account=None):
    config = json.loads(manifest.read_text())
    folder.mkdir(parents=True, exist_ok=True)
    for name, digest in config["files"].items():
        path = folder / name
        if valid(path, digest):
            continue
        tmp = path.with_suffix(".part")
        with tmp.open("wb") as out:
            if account:
                from azure.identity import ManagedIdentityCredential
                from azure.storage.blob import BlobClient
                with ManagedIdentityCredential(client_id=os.environ["AZURE_CLIENT_ID"]) as credential:
                    with BlobClient(f"https://{account}.blob.core.windows.net", "weights", digest,
                                    credential=credential) as blob:
                        blob.download_blob().readinto(out)
            else:
                with urllib.request.urlopen(config["source"] + "/" + name, timeout=120) as response:
                    shutil.copyfileobj(response, out)
        if not valid(tmp, digest):
            raise RuntimeError(f"Weight checksum failed for {name}")
        tmp.replace(path)
    return config["files"]


def runtime_folder():
    folder = Path(os.getenv("TTS_WEIGHTS", "/tmp/weights"))
    manifest = Path(__file__).with_name("weights.json")
    if os.getenv("TTS_STORAGE_ACCOUNT"):
        prepare(manifest, folder, os.environ["TTS_STORAGE_ACCOUNT"])
    else:
        for name, digest in json.loads(manifest.read_text())["files"].items():
            if not valid(folder / name, digest):
                raise RuntimeError(f"Missing or invalid {name}. Sync weights first.")
    return folder


if __name__ == "__main__":
    manifest = Path(sys.argv[1])
    if len(sys.argv) == 3:
        prepare(manifest, Path(sys.argv[2]))
    else:
        with tempfile.TemporaryDirectory() as temp:
            for filename, sha in prepare(manifest, Path(temp)).items():
                subprocess.run(["az", "storage", "blob", "upload", "--account-name", os.environ["TTS_STORAGE_ACCOUNT"],
                                "--auth-mode", "key", "--container-name", "weights", "--name", sha,
                                "--file", str(Path(temp) / filename), "--overwrite", "true", "--validate-content",
                                "--only-show-errors", "--output", "none"], check=True)
