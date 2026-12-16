FROM python:3.11-slim-bookworm
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --user-group videoapp && install -d -o videoapp -g videoapp /outputs /models/musetalk
RUN pip install --no-cache-dir torch==2.6.0 torchvision==0.21.0 --index-url https://download.pytorch.org/whl/cu124
COPY MuseTalk/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY shared/ ./
COPY MuseTalk/musetalk_model.py MuseTalk/face_tracking.py MuseTalk/face_blending.py ./
COPY MuseTalk/portraits/*.mp4 MuseTalk/portraits/*.npz ./portraits/
USER videoapp
ENV VIDEO_MODEL=musetalk HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN python -c "import app, musetalk_model, cv2, onnxruntime, face_tracking, face_blending; from diffusers import AutoencoderKL, UNet2DConditionModel; from transformers import WhisperFeatureExtractor, WhisperModel"
RUN python -c "from face_tracking import PORTRAITS, load_track; [load_track(PORTRAITS / (name + '.mp4')) for name in ('female', 'male')]"
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
