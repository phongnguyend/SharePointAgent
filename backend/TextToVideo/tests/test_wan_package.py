import importlib.util
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sync_weights


def fixture():
    files = {
        'model_index.json': b'{}',
        'tokenizer/tokenizer.json': b'{}',
        'scheduler/scheduler_config.json': b'{}',
        'vae/config.json': b'{}',
        'vae/diffusion_pytorch_model.safetensors': b'vae',
    }
    for component, index in sync_weights.INDEXES.items():
        files[f'{component}/config.json'] = b'{}'
        files[f'{component}/{index}'] = json.dumps({'weight_map': {'a': 'a.safetensors', 'b': 'b.safetensors'}}).encode()
        files[f'{component}/a.safetensors'] = b'a'
        files[f'{component}/b.safetensors'] = b'b'
    return files


class SyncTests(unittest.TestCase):
    def test_resume_requires_verified_shard_metadata(self):
        target = sync_weights.AzureFiles.__new__(sync_weights.AzureFiles)
        target.version = 'revision'
        target.share = Mock()
        remote = target.share.get_file_client.return_value
        remote.exists.return_value = True
        props = SimpleNamespace(size=42, metadata={})
        remote.get_file_properties.return_value = props
        self.assertIsNone(target.completed_shard('shard'))
        props.metadata = {'uploaded': '42', 'tensor_bytes': '12'}
        self.assertEqual(target.completed_shard('shard'), 12)
        props.size = 41
        self.assertIsNone(target.completed_shard('shard'))

    @unittest.skipUnless(importlib.util.find_spec('huggingface_hub'), 'Requires sync dependencies')
    def test_wan_upgrade_reuses_ready_base_and_retries_incomplete_transformer(self):
        config = json.loads((sync_weights.ROOT / 'Wan21/weights.json').read_text())
        extra = config['continuation']
        remote = Mock()
        remote.ready.return_value = True
        target = remote.child.return_value
        target.ready.side_effect = [False, False, True]
        with TemporaryDirectory() as directory, patch.object(sync_weights, 'sync_components') as sync:
            sync.side_effect = [IOError('interrupted'), None]
            root = Path(directory)
            with self.assertRaises(IOError):
                sync_weights.sync('Wan21', config, root, remote)
            sync_weights.sync('Wan21', config, root, remote)
            sync_weights.sync('Wan21', config, root, remote)
            self.assertEqual(sync.call_count, 2)
            for call in sync.call_args_list:
                self.assertEqual(call.args, ('Wan21', extra, root / ('vace-' + extra['revision']), target))

    def test_selects_only_declared_files(self):
        files = fixture()
        siblings = [SimpleNamespace(rfilename=name) for name in [
            *files, 'text_encoder/diffusion_pytorch_model-00001-of-00011.safetensors', 'other/config.json']]
        config = json.loads((sync_weights.ROOT / 'Wan21/weights.json').read_text())
        self.assertEqual(set(sync_weights.select_files(config, siblings)), set(files))
        with self.assertRaises(ValueError):
            sync_weights.select_files(config, siblings[1:])

    @unittest.skipUnless(importlib.util.find_spec('huggingface_hub'), 'Requires sync dependencies')
    def test_no_publication_after_failed_upload_and_completed_version_is_immutable(self):
        files = fixture()
        config = json.loads((sync_weights.ROOT / 'Wan21/weights.json').read_text())
        remote = Mock()
        remote.ready.return_value = False
        remote.completed_shard.return_value = None
        remote.publish.side_effect = IOError('upload interrupted')
        with TemporaryDirectory() as directory, patch('huggingface_hub.HfApi') as api:
            api.return_value.model_info.return_value = SimpleNamespace(
                sha=config['revision'], siblings=[SimpleNamespace(rfilename=name) for name in files])

            def download(config, item, work):
                path = work / item.rfilename
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(files[item.rfilename])
                return path

            with patch.object(sync_weights, 'download', side_effect=download):
                with self.assertRaises(IOError):
                    sync_weights.sync('LTX2', config, Path(directory), remote)
                remote.finish.assert_not_called()
                remote.publish.side_effect = None
                sync_weights.sync('LTX2', config, Path(directory), remote)
                remote.finish.assert_called_once()
                self.assertFalse(list(Path(directory).rglob('*.safetensors')))
                remote.ready.return_value = True
                sync_weights.sync('LTX2', config, Path(directory), remote)
                self.assertEqual(api.return_value.model_info.call_count, 2)


@unittest.skipUnless(all(importlib.util.find_spec(name) for name in ('torch', 'safetensors', 'huggingface_hub')),
                     'Requires the Wan21 packaging dependencies')
class WanPackagingTests(unittest.TestCase):
    def test_two_shards_keep_index_shapes_and_integer_values(self):
        import torch
        from safetensors.torch import load_file, save_file

        config = json.loads((sync_weights.ROOT / 'Wan21/weights.json').read_text())
        files = fixture()
        original = {'a': torch.tensor([0.125, 0.7]), 'b': torch.tensor([42])}

        def download(config, item, work):
            path = work / item.rfilename
            path.parent.mkdir(exist_ok=True)
            if path.stem in original:
                save_file({path.stem: original[path.stem]}, str(path))
            else:
                path.write_bytes(files[item.rfilename])
            return path

        with TemporaryDirectory() as directory, patch('huggingface_hub.HfApi') as api:
            api.return_value.model_info.side_effect = [
                SimpleNamespace(sha=item['revision'], siblings=[SimpleNamespace(rfilename=name) for name in files])
                for item in (config, config['continuation'])]
            root = Path(directory)
            with patch.object(sync_weights, 'download', side_effect=download):
                sync_weights.sync('Wan21', config, root)
            extra = root / ('vace-' + config['continuation']['revision'])
            self.assertEqual(list(extra.iterdir()), [extra / 'transformer'])
            self.assertTrue((extra / 'transformer' / sync_weights.INDEXES['transformer']).is_file())
            self.assertEqual((root / 'vae/diffusion_pytorch_model.safetensors').read_bytes(), b'vae')
            for component, filename in sync_weights.INDEXES.items():
                folder = root / component
                result = json.loads((folder / filename).read_text())
                self.assertEqual(result['metadata']['total_size'], 12)
                for key, expected in [('a', original['a'].bfloat16()), ('b', original['b'])]:
                    actual = load_file(str(folder / result['weight_map'][key]))[key]
                    torch.testing.assert_close(actual, expected)
