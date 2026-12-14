"""NVIDIA Audio2Face-3D Claire regression inference with a constrained skin fit."""
from pathlib import Path

import numpy as np
import onnxruntime as ort

RATE = 16000
FPS = 30
HALF_WINDOW = 4160


def windows(samples):
    padded = np.pad(samples, HALF_WINDOW)
    view = np.lib.stride_tricks.sliding_window_view(padded, HALF_WINDOW * 2)
    for offset in range(0, len(samples), RATE):
        indices = offset + np.arange(FPS) * RATE // FPS
        yield view[indices[indices < len(samples)], None, :]


class Face:
    def __init__(self, folder: Path):
        config = ort.SessionOptions()
        config.intra_op_num_threads = 2
        self.session = ort.InferenceSession(str(folder / "network.onnx"), config, providers=["CPUExecutionProvider"])
        with np.load(folder / "bs_skin.npz") as rig, np.load(folder / "model_data.npz") as model:
            self.names = [key for key in rig.files if key not in ("poseNames", "neutral", "frontalMask")]
            # The rig stores offsets. Fold the geometry decoder into the solve once at startup.
            basis = np.stack([rig[key].ravel() for key in self.names])
            self.projection = model["shapes_matrix_skin"].reshape(140, -1) @ basis.T
            self.bias = (model["shapes_mean_skin"] - rig["neutral"]).ravel() @ basis.T
            gram = basis @ basis.T
        # Normalize large and small facial movements before projected gradient descent.
        self.norm = np.sqrt(np.maximum(gram.diagonal(), 1e-6))
        self.gram = gram / np.outer(self.norm, self.norm) + 0.01 * np.eye(len(self.names))
        self.step = 1.0 / np.linalg.eigvalsh(self.gram)[-1]

    def fit(self, coefficients):
        target = (coefficients @ self.projection + self.bias) / self.norm
        weights = np.zeros_like(target)
        for _ in range(50):
            weights = np.clip(weights + self.step * (target - weights @ self.gram), 0, self.norm)
        return weights / self.norm

    def animate(self, pcm):
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        frames = []
        for batch in windows(samples):
            result = self.session.run(["result"], {
                "input": batch, "emotion": np.zeros((len(batch), 1, 26), np.float32),
            })[0]
            frames.extend(self.fit(result[:, 0, :140]).round(4).tolist())
        return {"fps": FPS, "names": self.names, "frames": frames}
