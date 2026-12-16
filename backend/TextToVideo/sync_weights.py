"""Stage a versioned, offline checkpoint locally or on the model's Azure Files share."""
import argparse
from copy import copy
import hashlib
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
WAN_BASE_FILES = (
    'config.json', 'diffusion_pytorch_model.safetensors', 'Wan2.1_VAE.pth',
    'models_t5_umt5-xxl-enc-bf16.pth', 'google/umt5-xxl/special_tokens_map.json',
    'google/umt5-xxl/spiece.model', 'google/umt5-xxl/tokenizer.json',
    'google/umt5-xxl/tokenizer_config.json',
)
STREAM_CHECKPOINT = 'checkpoints/self_forcing_dmd.pt'
INDEXES = {'text_encoder': 'model.safetensors.index.json',
           'transformer': 'diffusion_pytorch_model.safetensors.index.json'}


def select_files(config, siblings):
    files = {}
    for item in siblings:
        name = item.rfilename
        component, _, filename = name.partition('/')
        if name != 'model_index.json' and component not in config['components']:
            continue
        # LTX-2 also publishes a second copy of the encoder with Diffusers names.
        if component == 'text_encoder' and filename.startswith('diffusion_pytorch_model'):
            continue
        if name != 'model_index.json' and (filename in ('', '.', '..') or '/' in filename or '\\' in name):
            raise ValueError(f'Unexpected checkpoint path {name}')
        files[name] = item
    required = {'model_index.json', 'tokenizer/tokenizer.json', 'scheduler/scheduler_config.json'}
    if config['components'] == ['transformer']:
        required.clear()
        files.pop('model_index.json', None)
    for component in config['components']:
        if component not in ('scheduler', 'tokenizer'):
            required.add(f'{component}/config.json')
            required.add(f'{component}/' + INDEXES.get(component, 'diffusion_pytorch_model.safetensors'))
    if missing := required.difference(files):
        raise ValueError(f'Missing checkpoint files: {sorted(missing)}')
    return files


def download(config, item, work):
    from huggingface_hub import hf_hub_download

    path = Path(hf_hub_download(repo_id=config['repo'], revision=config['revision'],
                                filename=item.rfilename, local_dir=work))
    if path.stat().st_size != item.size:
        raise ValueError(f'Incomplete download of {item.rfilename}')
    if item.lfs:
        with path.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != item.lfs.sha256:
                raise ValueError(f'Checksum mismatch for {item.rfilename}')
    return path


class AzureFiles:
    def __init__(self, account, group, version):
        from azure.storage.fileshare import ShareClient

        key = subprocess.check_output(['az', 'storage', 'account', 'keys', 'list', '-g', group,
                                       '-n', account, '--query', '[0].value', '-o', 'tsv'], text=True).strip()
        self.share = ShareClient(f'https://{account}.file.core.windows.net', 'weights', credential=key)
        self.version = version
        self.root = self.share.get_directory_client(version)
        if not self.root.exists():
            self.root.create_directory()

    def child(self, name):
        child = copy(self)
        child.version = f'{self.version}/{name}'
        child.root = self.share.get_directory_client(child.version)
        if not child.root.exists():
            child.root.create_directory()
        return child

    def ready(self):
        return self.share.get_directory_client(f'{self.version}/_ready').exists()

    def completed_shard(self, name):
        remote = self.share.get_file_client(f'{self.version}/{name}')
        if remote.exists():
            props = remote.get_file_properties()
            if props.metadata.get('uploaded') == str(props.size) and 'tensor_bytes' in props.metadata:
                return int(props.metadata['tensor_bytes'])
        return None

    def publish(self, name, path, tensor_bytes=None):
        remote = self.share.get_file_client(f'{self.version}/{name}')
        size = path.stat().st_size
        with path.open('rb') as stream:
            remote.upload_file(stream, length=size, max_concurrency=8, validate_content=True)
        if remote.get_file_properties().size != size:
            raise ValueError(f'Incomplete upload of {name}')
        # Azure Files preallocates the final length, so size alone cannot prove completion.
        if tensor_bytes is not None:
            remote.set_file_metadata({'uploaded': str(size), 'tensor_bytes': str(tensor_bytes)})

    def stream_weight(self, config, item, name):
        """Upload the large original weights without staging them on the runner disk."""
        import requests
        from huggingface_hub import hf_hub_url

        remote = self.share.get_file_client(f'{self.version}/{name}')
        url = hf_hub_url(config['repo'], item.rfilename, revision=config['revision'])
        digest = hashlib.sha256()
        received = 0

        def chunks(response):
            nonlocal received
            for chunk in response.iter_content(chunk_size=4 * 1024 * 1024):
                digest.update(chunk)
                received += len(chunk)
                yield chunk

        with requests.get(url, stream=True, timeout=(30, 120)) as response:
            if response.status_code != 200:
                raise RuntimeError(f'Download of {name} returned HTTP {response.status_code}')
            remote.upload_file(chunks(response), length=item.size, max_concurrency=8, validate_content=True)
        if received != item.size or digest.hexdigest() != item.lfs.sha256 or remote.get_file_properties().size != item.size:
            raise ValueError(f'Incomplete or corrupt upload of {name}')
        remote.set_file_metadata({'uploaded': str(received), 'tensor_bytes': '0'})

    def prepare(self, components):
        for component in components:
            folder = self.share.get_directory_client(f'{self.version}/{component}')
            if not folder.exists():
                folder.create_directory()

    def finish(self):
        self.root.create_subdirectory('_ready')


def sync_self_forcing(api, config, directory, azure):
    sources = [(config['base'], 'wan/', WAN_BASE_FILES), (config, '', (STREAM_CHECKPOINT,))]
    if azure:
        azure.prepare(['wan', 'wan/google', 'wan/google/umt5-xxl', 'checkpoints'])
    for source, prefix, required in sources:
        info = api.model_info(source['repo'], revision=source['revision'], files_metadata=True)
        if info.sha != source['revision']:
            raise ValueError('SelfForcing source revision mismatch')
        files = {item.rfilename: item for item in info.siblings}
        if missing := set(required).difference(files):
            raise ValueError(f'Missing SelfForcing files: {sorted(missing)}')
        for filename in required:
            item = files[filename]
            name = prefix + filename
            if azure and azure.completed_shard(name) is not None:
                print(f'Reusing {name}')
                continue
            print(f'Preparing {name}')
            if azure and item.lfs:
                azure.stream_weight(source, item, name)
            else:
                path = download(source, item, directory / prefix)
                if azure:
                    azure.publish(name, path, 0)
                    path.unlink()


def sync_rife(api, directory, azure):
    config = json.loads((ROOT / 'SelfForcing/rife/checkpoint.json').read_text())
    name = f"rife-{config['sha256']}.safetensors"
    if azure and azure.completed_shard(name) is not None:
        print(f'Reusing {name}')
        return
    info = api.model_info(config['repo'], revision=config['revision'], files_metadata=True)
    item = next((file for file in info.siblings if file.rfilename == 'flownet.safetensors'), None)
    if (info.sha != config['revision'] or not item or item.size != config['size']
            or not item.lfs or item.lfs.sha256 != config['sha256']):
        raise ValueError('RIFE checkpoint metadata mismatch')
    path = download(config, item, directory)
    if azure:
        azure.publish(name, path, 0)
    else:
        path.rename(directory / name)


def sync_presenter(api, config, directory, azure):
    sources = [('', config), ('', config['base'])] if 'base' in config else [
        ('', config), ('vae/', config['vae']), ('whisper/', config['whisper'])]
    sources.extend(('', source) for source in config.get('tracking', []))
    for prefix, source in sources:
        info = api.model_info(source['repo'], revision=source['revision'], files_metadata=True)
        files = {item.rfilename: item for item in info.siblings}
        if info.sha != source['revision'] or set(source['files']).difference(files):
            raise ValueError('Presenter revision or file list mismatch')
        if azure:
            azure.prepare(sorted({(prefix + name).split('/')[0] for name in source['files'] if '/' in prefix + name}))
        for filename in source['files']:
            item = files[filename]
            name = prefix + filename
            print(f'Preparing {name}')
            if azure and item.lfs:
                if azure.completed_shard(name) is None:
                    azure.stream_weight(source, item, name)
            else:
                path = download(source, item, directory / prefix)
                if azure:
                    azure.publish(name, path)
                    path.unlink()
    if azure:
        azure.finish()


def sync(model, config, directory, azure=None):
    from huggingface_hub import HfApi

    ready = azure and azure.ready()
    if model in ('LongCat', 'MuseTalk'):
        if not ready:
            sync_presenter(HfApi(), config, directory, azure)
        return
    if model == 'SelfForcing':
        # RIFE has its own content-addressed file so existing installations
        # can add interpolation without replacing the base model directory.
        api = HfApi()
        if not ready:
            sync_self_forcing(api, config, directory, azure)
        sync_rife(api, directory, azure)
        if azure and not ready:
            azure.finish()
        return
    if not ready:
        sync_components(model, config, directory, azure)
    else:
        print('Base checkpoint is already complete.')
    if model == 'Wan21':
        extra = config['continuation']
        name = 'vace-' + extra['revision']
        target = azure.child(name) if azure else None
        if not target or not target.ready():
            folder = directory / name
            folder.mkdir(exist_ok=True)
            sync_components(model, extra, folder, target)


def sync_components(model, config, directory, azure):
    from huggingface_hub import HfApi

    info = HfApi().model_info(config['repo'], revision=config['revision'], files_metadata=True)
    if info.sha != config['revision']:
        raise ValueError('Model revision mismatch')
    files = select_files(config, info.siblings)
    if azure:
        azure.prepare(config['components'])

    def publish(path, tensor_bytes=None):
        name = path.relative_to(directory).as_posix()
        if azure:
            azure.publish(name, path, tensor_bytes)
            path.unlink()
        print(f'Prepared {name}')

    # Use the pinned indexes to determine exactly which shards the loaders need.
    for component, filename in INDEXES.items():
        if component not in config['components']:
            continue
        index_path = download(config, files.pop(f'{component}/{filename}'), directory)
        index = json.loads(index_path.read_text())
        mapping = index['weight_map']
        if not mapping:
            raise ValueError(f'Empty {component} index')
        total = 0
        for shard in sorted(set(mapping.values())):
            name = f'{component}/{shard}'
            if name not in files or '/' in shard:
                raise ValueError(f'Missing shard {name}')
            item = files.pop(name)
            completed = azure.completed_shard(name) if azure else None
            if completed is not None:
                total += completed
                print(f'Reusing {name}')
                continue
            print(f'Downloading {name}')
            source = download(config, item, directory)
            tensor_bytes = 0
            if model == 'Wan21':
                from Wan21.package_weights import convert_shard
                tensor_bytes = convert_shard(source, {key for key, value in mapping.items() if value == shard})
                total += tensor_bytes
            publish(source, tensor_bytes)
        if model == 'Wan21':
            index.setdefault('metadata', {})['total_size'] = total
            index_path.write_text(json.dumps(index, sort_keys=True))
        publish(index_path)
    for name, item in files.items():
        if name.split('/')[0] in INDEXES and name.endswith('.safetensors'):
            raise ValueError(f'Unindexed shard {name}')
        publish(download(config, item, directory))
    if azure:
        azure.finish()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model', choices=['Wan21', 'SelfForcing', 'LTX2', 'LongCat', 'MuseTalk'])
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument('--account')
    target.add_argument('--local', type=Path)
    parser.add_argument('--group')
    args = parser.parse_args()
    config = json.loads((ROOT / args.model / 'weights.json').read_text())
    version = f"{config['revision']}-{config['format']}"
    if args.model == 'MuseTalk':
        version = f"{config['vae']['revision']}-{config['whisper']['revision']}-{version}"
    if args.model in ('SelfForcing', 'LongCat'):
        version = f"{config['base']['revision']}-{version}"
    if args.account:
        if not args.group:
            parser.error('--account requires --group')
        with TemporaryDirectory() as work:
            sync(args.model, config, Path(work), AzureFiles(args.account, args.group, version))
    else:
        destination = args.local.resolve() / version
        if destination.exists():
            parser.error(f'Use an empty destination. {destination} already exists.')
        destination.mkdir(parents=True)
        sync(args.model, config, destination)
        print(destination)


if __name__ == '__main__':
    main()
