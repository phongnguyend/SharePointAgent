"""Convert one verified Wan checkpoint shard to its inference precision."""
from safetensors import safe_open
from safetensors.torch import load_file, save_file


def convert_shard(source, expected):
    tensors = load_file(str(source), device='cpu')
    if set(tensors) != expected:
        raise ValueError(f'Checkpoint index mismatch for {source.name}')
    converted = {key: value.bfloat16() if value.is_floating_point() else value.clone()
                 for key, value in tensors.items()}
    del tensors
    output = source.with_suffix('.bf16')
    save_file(converted, str(output), metadata={'format': 'pt'})
    total = 0
    with safe_open(str(output), framework='pt', device='cpu') as saved:
        for key, tensor in converted.items():
            if saved.get_slice(key).get_shape() != list(tensor.shape):
                raise ValueError(f'Invalid packaged tensor shape in {source.name}')
            total += tensor.numel() * tensor.element_size()
    output.replace(source)
    return total
