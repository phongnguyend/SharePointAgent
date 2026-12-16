"""MuseTalk 1.5 landmark crops and lower-face segmentation for 832x480 portraits."""
import hashlib
from pathlib import Path
from typing import NamedTuple

import cv2
import numpy as np
from PIL import Image

PORTRAITS = Path(__file__).with_name('portraits')
POSE = 'dw-ll_ucoco_384.onnx'
PARSER = 'bisenet_resnet_34.onnx'


class Face(NamedTuple):
    region: tuple[int, int, int, int]
    mask: Image.Image
    points: np.ndarray


def locate(image):
    # One coarse box anchors DWPose's search area, never the generative crop.
    detector = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
    boxes = detector.detectMultiScale(cv2.cvtColor(image, cv2.COLOR_RGB2GRAY), 1.1, 5, minSize=(80, 80))
    if len(boxes) != 1:
        raise ValueError('Expected one front-facing face')
    return boxes[0]


def crop_box(points):
    # Mirror the distance to the chin about landmark 29, then include the
    # extra chin margin used by the v1.5 inference path.
    bottom = points[:, 1].max()
    top = 2 * points[29, 1] - bottom
    box = np.rint([points[:, 0].min(), top, points[:, 0].max(), bottom + 10])
    left, top, right, bottom = map(int, np.clip(box, 0, [832, 480, 832, 480]))
    if right - left < 48 or bottom - top < 64 or not (top < points[33, 1] < points[62, 1] < bottom):
        raise ValueError('Invalid face landmarks')
    return left, top, right, bottom


def lower_face_mask(labels, points, region):
    left, top, right, bottom = region
    w = right - left
    # BiSeNet classes for skin, mouth interior and both lips. Preserve nose,
    # upper face, neck, hair and background, even inside the generation crop.
    skin = labels == 1
    lips = np.isin(labels, [11, 12, 13])
    mask = (skin | lips).astype(np.uint8) * 255
    mask = cv2.erode(mask, np.ones((3, 3), np.uint8))
    mask[lips] = 255
    boundary = round((points[33, 1] + points[51, 1]) / 2) - top
    mask[:max(0, boundary)] = 0
    if not mask.any():
        raise ValueError('Missing lower face in portrait')
    # Feather inward at the outer edges of the tracked face.
    mask = cv2.GaussianBlur(mask, (0, 0), max(1, w * .025), borderType=cv2.BORDER_CONSTANT)
    mask[:max(0, round(points[30, 1]) - top)] = 0
    return mask


def normalized(image):
    rgb = (image.astype(np.float32) - np.float32([123.675, 116.28, 103.53])) / np.float32([58.395, 57.12, 57.375])
    return np.ascontiguousarray(rgb.transpose(2, 0, 1)[None])


class FaceTracker:
    def __init__(self, root):
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        options.add_session_config_entry('session.intra_op.allow_spinning', '0')
        self.pose = ort.InferenceSession(str(root / POSE), options, providers=['CPUExecutionProvider'])
        self.parser = ort.InferenceSession(str(root / PARSER), options, providers=['CPUExecutionProvider'])

    def landmarks(self, image, anchor):
        x, y, w, h = anchor
        scale = w * 1.75 / 288
        origin = [x + w / 2 - 144 * scale, y + h * .62 - 192 * scale]
        matrix = np.float32([[scale, 0, origin[0]], [0, scale, origin[1]]])
        patch = cv2.warpAffine(image, matrix, (288, 384), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
        sx, sy = self.pose.run(['simcc_x', 'simcc_y'], {'input': normalized(patch)})
        # COCO WholeBody positions 23 through 90 are the 68 facial points.
        sx, sy = sx[0, 23:91], sy[0, 23:91]
        if min(sx.max(1).mean(), sy.max(1).mean()) < .35:
            raise ValueError('Low confidence face landmarks')
        xy = np.stack((sx.argmax(1), sy.argmax(1)), axis=1)
        return (xy * (scale / 2) + origin).astype(np.float32)

    def parse(self, image, points):
        left, top, right, bottom = region = crop_box(points)
        # Give the parser surrounding context, then extract labels in exact crop coordinates.
        side = round(max(right - left, bottom - top) * 1.5)
        x, y = (left + right - side) // 2, (top + bottom - side) // 2
        transform = np.float32([[side / 512, 0, x], [0, side / 512, y]])
        patch = cv2.warpAffine(image, transform, (512, 512), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
        scores = self.parser.run(['output'], {'input': normalized(patch)})[0][0]
        labels = cv2.resize(scores.argmax(0).astype(np.uint8), (side, side), interpolation=cv2.INTER_NEAREST)
        mask = lower_face_mask(labels[top-y:bottom-y, left-x:right-x], points, region)
        return Face(region, Image.fromarray(mask), points)

    def photo(self, image):
        pixels = np.asarray(image)
        return self.parse(pixels, self.landmarks(pixels, locate(pixels)))


def video_frames(path):
    capture = cv2.VideoCapture(str(path))
    try:
        count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        if count < 2 or capture.get(cv2.CAP_PROP_FPS) != 25:
            raise ValueError('Invalid reference video')
        for _ in range(count):
            ok, frame = capture.read()
            if not ok or frame.shape != (480, 832, 3):
                raise ValueError('Missing reference frame')
            yield cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
    finally:
        capture.release()


def precompute(tracker, path, destination):
    points = []
    for i, frame in enumerate(video_frames(path)):
        if i == 0:
            anchor = locate(frame)
        points.append(tracker.landmarks(frame, anchor))
    # Smooth landmark quantization across the loop seam as well as within it.
    points = np.stack(points)
    points = (np.roll(points, 1, axis=0) + 2 * points + np.roll(points, -1, axis=0)) / 4
    masks = []
    for frame, landmarks in zip(video_frames(path), points, strict=True):
        face = tracker.parse(frame, landmarks)
        masks.append(np.asarray(face.mask).ravel())
    np.savez_compressed(destination, video=hashlib.sha256(path.read_bytes()).hexdigest(),
                        points=points, masks=np.concatenate(masks))


def stabilize_masks(track):
    # Smooth the loop once, including the last-to-first transition. Align
    # adjacent masks in mouth coordinates before averaging soft edges.
    result = []
    for index, face in enumerate(track):
        current = np.asarray(face.mask)
        alpha = current.astype(np.float32) * .5
        for other in (track[index - 1], track[(index + 1) % len(track)]):
            dx, dy = (face.points[62] - face.region[:2]) - (other.points[62] - other.region[:2])
            aligned = cv2.warpAffine(np.asarray(other.mask), np.float32([[1, 0, dx], [0, 1, dy]]),
                                     face.mask.size)
            alpha += aligned * .25
        edge = (current > 0) & (current < 255)
        stable = np.where(edge, np.rint(alpha).astype(np.uint8), current)
        result.append(face._replace(mask=Image.fromarray(stable)))
    return result


def load_track(path):
    with np.load(path.with_suffix('.npz'), allow_pickle=False) as data:
        if data['video'].item() != hashlib.sha256(path.read_bytes()).hexdigest():
            raise ValueError('Portrait changed. Regenerate its face track.')
        points, masks = data['points'], data['masks']
    track = []
    offset = 0
    for landmarks in points:
        left, top, right, bottom = region = crop_box(landmarks)
        size = (right - left) * (bottom - top)
        mask = masks[offset:offset+size].reshape(bottom - top, right - left)
        track.append(Face(region, Image.fromarray(mask), landmarks))
        offset += size
    if not track or offset != len(masks):
        raise ValueError('Invalid face track')
    return stabilize_masks(track)


if __name__ == '__main__':
    import argparse

    parser = argparse.ArgumentParser(description='Cache tracked face crops and blending masks for bundled videos.')
    parser.add_argument('weights', type=Path)
    parser.add_argument('--output', type=Path, default=PORTRAITS)
    args = parser.parse_args()
    tracker = FaceTracker(args.weights)
    for name in ('female', 'male'):
        precompute(tracker, PORTRAITS / (name + '.mp4'), args.output / (name + '.npz'))
        print('Prepared', name, flush=True)
