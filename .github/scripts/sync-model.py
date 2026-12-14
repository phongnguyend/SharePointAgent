"""Sync verified checkpoints directly to a read-only-at-runtime Azure Files mount."""
import hashlib
import json
from pathlib import Path
import sys

from huggingface_hub import HfApi

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend" / "TextToVideo"))
from sync_weights import AzureFiles


def sync(path, account, group):
    manifest = path.read_bytes()
    config = json.loads(manifest)
    version = hashlib.sha256(manifest).hexdigest()
    info = HfApi().model_info(config["repo"], revision=config["revision"], files_metadata=True)
    files = {item.rfilename: item for item in info.siblings}
    if info.sha != config["revision"] or not config["files"]:
        raise ValueError("Unexpected model revision or empty manifest")
    target = AzureFiles(account, group, version)
    ready = target.ready()
    for name, sha in config["files"].items():
        item = files[name]
        if Path(name).name != name or not item.lfs or item.lfs.sha256 != sha:
            raise ValueError(f"Invalid weight metadata for {name}")
        if target.completed_shard(name) is not None:
            continue
        if ready:
            target.share.get_directory_client(version + "/_ready").delete_directory()
            ready = False
        print("Syncing", name, item.size, "bytes", flush=True)
        target.stream_weight(config, item, name)
    if not ready:
        target.finish()


if __name__ == "__main__":
    sync(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
