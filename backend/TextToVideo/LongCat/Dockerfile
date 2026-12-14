FROM alpine/git AS source
WORKDIR /src
RUN git init && git fetch --depth 1 https://github.com/meituan-longcat/LongCat-Video.git 58eb336edc5c8c63389838727e40b8c18434e54e && git checkout FETCH_HEAD -- longcat_video LICENSE

FROM python:3.11-slim-bookworm
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libsndfile1 libgomp1 gcc libc6-dev && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --user-group videoapp && install -d -o videoapp -g videoapp /outputs /models/longcat
RUN pip install --no-cache-dir torch==2.6.0 torchvision==0.21.0 --index-url https://download.pytorch.org/whl/cu124
COPY LongCat/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && pip install --no-cache-dir --no-deps https://github.com/Dao-AILab/flash-attention/releases/download/v2.7.4.post1/flash_attn-2.7.4.post1+cu12torch2.6cxx11abiFALSE-cp311-cp311-linux_x86_64.whl
COPY --from=source /src/longcat_video ./longcat_video
COPY --from=source /src/LICENSE ./LongCat-LICENSE
COPY shared/ ./
COPY LongCat/longcat_model.py ./
COPY LongCat/portraits/ ./portraits/
USER videoapp
ENV VIDEO_MODEL=longcat HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN python -c "import torch, flash_attn, app, longcat_model; from longcat_video.pipeline_longcat_video_avatar import LongCatVideoAvatarPipeline"
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
