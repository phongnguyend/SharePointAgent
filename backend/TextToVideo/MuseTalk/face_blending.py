"""Request-local blending for tracked MuseTalk face crops."""
import cv2
import numpy as np
from PIL import Image


def jaw_mask(mask, points):
    # Let generated cheek and chin motion reach the jaw, fading inward
    # from the silhouette so the neck and background stay in the source.
    jaw = np.zeros(mask.shape, dtype=np.uint8)
    cv2.fillPoly(jaw, [np.rint(points[:17]).astype(np.int32)], 255)
    distance = cv2.distanceTransform(jaw, cv2.DIST_L2, 3)
    fade = np.clip(distance / max(2, mask.shape[1] * .055), 0, 1)
    return mask * fade


def cheek_offsets(delta, alpha, points):
    # Estimate the RGB lighting difference independently on each cheek.
    # Reject strongly mismatched pixels (hair, shadows, teeth).
    width = alpha.shape[1]
    left, right = sorted(points[[48, 54], 0])
    top = max(0, round(points[33, 1]))
    bottom = round(points[57, 1] + width * .04)
    samples = []
    for start, end in ((0, left - width * .04), (right + width * .04, width)):
        area = np.s_[top:bottom, max(0, round(start)):max(0, round(end))]
        pixels = delta[area][alpha[area] > .7]
        pixels = pixels[(np.abs(pixels) < 48).all(axis=1)]
        if len(pixels) >= 24:
            samples.append(np.clip(np.median(pixels, axis=0), -18, 18))
        else:
            samples.append(None)
    if samples[0] is None and samples[1] is None:
        return np.zeros((2, 3), dtype=np.float32)
    return np.stack([value if value is not None else samples[1 - i] for i, value in enumerate(samples)])


class FaceBlender:
    def __init__(self, quality=None):
        quality = quality or {}
        self.strength = quality.get('blendStrength', 100) / 100
        self.stabilization = quality.get('stabilization', 45) / 100
        self.match = quality.get('skinMatching', True)
        self.jaw = quality.get('jawBlending', True)
        self.previous = None
        self.offsets = None

    def blend(self, original, generated, face):
        if not self.strength:
            return np.asarray(original)
        left, top, _, _ = face.region
        points = face.points - np.float32([left, top])
        mask = np.asarray(face.mask, dtype=np.float32) / 255
        alpha = jaw_mask(mask, points) if self.jaw else mask
        height, width = alpha.shape
        source = np.asarray(original.crop(face.region), dtype=np.float32)
        patch = Image.fromarray(generated).resize(face.mask.size, Image.Resampling.LANCZOS)
        delta = np.asarray(patch, dtype=np.float32) - source

        # Keep an expanded area around the lips responsive during wide vowels.
        x, y = points[62]
        rows, cols = np.ogrid[:height, :width]
        radius = max(width * .25, np.linalg.norm(points[54] - points[48]) * .62)
        distance = np.hypot((cols.astype(np.float32) - x) / radius,
                            (rows.astype(np.float32) - y - width * .035) / (width * .19))
        skin = np.clip((distance - .95) * 3, 0, 1)
        if self.match:
            offsets = cheek_offsets(delta, alpha, points)
            if self.offsets is not None:
                offsets = .65 * offsets + .35 * self.offsets
            self.offsets = offsets
            mix = np.clip((cols.astype(np.float32) - x) / (width * .65) + .5, 0, 1)
            lighting = offsets[0] + mix[..., None] * (offsets[1] - offsets[0])
            delta -= lighting * skin[..., None]

        # Stabilize only the generated contribution. Align it to the current
        # mouth position and reject large changes to avoid trailing motion.
        residual = delta * alpha[..., None]
        if self.stabilization and self.previous is not None:
            prior, anchor = self.previous
            dx, dy = points[62] - anchor
            aligned = cv2.warpAffine(prior, np.float32([[1, 0, dx], [0, 1, dy]]), (width, height))
            change = aligned - residual
            confidence = np.clip(1 - np.max(np.abs(change), axis=2) / 32, 0, 1)
            weight = self.stabilization * skin * confidence * np.minimum(alpha * 5, 1)
            residual += change * weight[..., None]
        self.previous = residual, points[62].copy()
        result = np.clip(np.rint(source + self.strength * residual), 0, 255).astype(np.uint8)
        canvas = original.copy()
        canvas.paste(Image.fromarray(result), face.region)
        return np.asarray(canvas)
