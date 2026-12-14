FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime
WORKDIR /app
RUN useradd --uid 10001 --create-home --user-group videoapp && install -d -o videoapp -g videoapp /outputs /models/ltx2
COPY LTX2/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && python -c "from diffusers import LTX2Pipeline; import torchaudio, imageio_ffmpeg; imageio_ffmpeg.get_ffmpeg_exe()"
USER videoapp
RUN test -w /outputs
ENV VIDEO_MODEL=ltx2 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY shared/ ./
COPY LTX2/ltx_model.py ./
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
