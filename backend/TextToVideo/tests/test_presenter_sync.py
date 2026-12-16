import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from sync_weights import sync_presenter


class PresenterSyncTests(unittest.TestCase):
    def test_pinned_sources_have_separate_destinations(self):
        for name in ('MuseTalk', 'LongCat'):
            config = json.loads((ROOT / name / 'weights.json').read_text())
            api, azure = Mock(), Mock()
            sources = [config, config['base']] if name == 'LongCat' else [config, config['vae'], config['whisper']] + config['tracking']
            api.model_info.side_effect = [
                SimpleNamespace(sha=source['revision'], siblings=[
                    SimpleNamespace(rfilename=path, lfs=True) for path in source['files']
                ]) for source in sources
            ]
            azure.completed_shard.return_value = None
            sync_presenter(api, config, ROOT, azure)
            paths = [call.args[2] for call in azure.stream_weight.call_args_list]
            self.assertEqual(len(paths), len(set(paths)))
            if name == 'MuseTalk':
                self.assertIn('dw-ll_ucoco_384.onnx', paths)
                self.assertIn('bisenet_resnet_34.onnx', paths)
                self.assertIn('vae/config.json', paths)
                self.assertIn('whisper/config.json', paths)
                self.assertIn('musetalkV15/unet.pth', paths)
            azure.finish.assert_called_once()
