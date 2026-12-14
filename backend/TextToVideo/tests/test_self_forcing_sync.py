import hashlib
import importlib.util
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sync_weights as weights


@unittest.skipUnless(importlib.util.find_spec('huggingface_hub'), 'Requires sync dependencies')
class SelfForcingSyncTests(unittest.TestCase):
    def setUp(self):
        self.config = json.loads((weights.ROOT / 'SelfForcing/weights.json').read_text())
        self.base = SimpleNamespace(sha=self.config['base']['revision'], siblings=[
            SimpleNamespace(rfilename=name, lfs=True) for name in weights.WAN_BASE_FILES])
        self.checkpoint = SimpleNamespace(sha=self.config['revision'], siblings=[
            SimpleNamespace(rfilename=weights.STREAM_CHECKPOINT, lfs=True)])
        spec = json.loads((weights.ROOT / 'SelfForcing/rife/checkpoint.json').read_text())
        self.rife = SimpleNamespace(sha=spec['revision'], siblings=[
            SimpleNamespace(rfilename='flownet.safetensors', size=spec['size'],
                            lfs=SimpleNamespace(sha256=spec['sha256']))])
        self.name = f"rife-{spec['sha256']}.safetensors"

    @patch.object(weights, 'download')
    @patch('huggingface_hub.HfApi')
    def test_sync_uses_all_pins_and_resumes_only_completed_files(self, api, download):
        remote = Mock()
        remote.ready.return_value = False
        remote.completed_shard.side_effect = lambda name: 0 if name == 'wan/Wan2.1_VAE.pth' else None
        api.return_value.model_info.side_effect = [self.base, self.checkpoint, self.rife]
        with TemporaryDirectory() as directory:
            weights.sync('SelfForcing', self.config, Path(directory), remote)
        calls = api.return_value.model_info.call_args_list
        self.assertEqual([call.kwargs['revision'] for call in calls], [self.base.sha, self.checkpoint.sha, self.rife.sha])
        remote.publish.assert_called_once_with(self.name, download.return_value, 0)
        transfers = [call.args[2] for call in remote.stream_weight.call_args_list]
        self.assertNotIn('wan/Wan2.1_VAE.pth', transfers)
        self.assertIn('wan/google/umt5-xxl/tokenizer.json', transfers)
        self.assertIn('wan/models_t5_umt5-xxl-enc-bf16.pth', transfers)
        self.assertEqual(transfers[-1], 'checkpoints/self_forcing_dmd.pt')
        remote.finish.assert_called_once()

    @patch.object(weights, 'download')
    @patch('huggingface_hub.HfApi')
    def test_ready_installation_only_adds_missing_rife_weights(self, api, download):
        remote = Mock()
        remote.ready.return_value = True
        remote.completed_shard.side_effect = [None, 0]
        api.return_value.model_info.return_value = self.rife
        with TemporaryDirectory() as directory:
            for _ in range(2):
                weights.sync('SelfForcing', self.config, Path(directory), remote)
        api.return_value.model_info.assert_called_once()
        remote.stream_weight.assert_not_called()
        remote.publish.assert_called_once_with(self.name, download.return_value, 0)
        remote.finish.assert_not_called()

    @patch('huggingface_hub.HfApi')
    def test_invalid_rife_metadata_blocks_publication(self, api):
        remote = Mock()
        remote.ready.return_value = False
        remote.completed_shard.return_value = None
        self.rife.siblings[0].lfs.sha256 = 'wrong'
        api.return_value.model_info.side_effect = [self.base, self.checkpoint, self.rife]
        with TemporaryDirectory() as directory, self.assertRaisesRegex(ValueError, 'RIFE'):
            weights.sync('SelfForcing', self.config, Path(directory), remote)
        remote.finish.assert_not_called()
        remote.publish.assert_not_called()

    @patch('huggingface_hub.HfApi')
    def test_missing_checkpoint_blocks_ready_marker(self, api):
        remote = Mock()
        remote.ready.return_value = False
        self.checkpoint.siblings = []
        api.return_value.model_info.side_effect = [self.base, self.checkpoint]
        with TemporaryDirectory() as directory, self.assertRaises(ValueError):
            weights.sync('SelfForcing', self.config, Path(directory), remote)
        remote.finish.assert_not_called()

    @patch('requests.get')
    def test_stream_checks_size_and_hash_before_recording_completion(self, get):
        response = get.return_value.__enter__.return_value
        response.status_code = 200
        response.iter_content.return_value = [b'weight', b's']
        target = weights.AzureFiles.__new__(weights.AzureFiles)
        target.share = Mock()
        target.version = 'test'
        remote = target.share.get_file_client.return_value
        remote.upload_file.side_effect = lambda data, **kwargs: b''.join(data)
        remote.get_file_properties.return_value.size = 7
        item = SimpleNamespace(rfilename=weights.STREAM_CHECKPOINT, size=7, lfs=SimpleNamespace(sha256='wrong'))
        with self.assertRaises(ValueError):
            target.stream_weight(self.config, item, item.rfilename)
        remote.set_file_metadata.assert_not_called()
        item.lfs.sha256 = hashlib.sha256(b'weights').hexdigest()
        target.stream_weight(self.config, item, item.rfilename)
        remote.set_file_metadata.assert_called_once_with({'uploaded': '7', 'tensor_bytes': '0'})
