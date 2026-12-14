FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-devel
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/self-forcing
ARG SOURCE_REVISION=33593df3e81fa3ec10239271dd2c100facac6de1
RUN git init . && git remote add origin https://github.com/guandeh17/Self-Forcing.git && git fetch --depth 1 origin ${SOURCE_REVISION} && git checkout --detach FETCH_HEAD && rm -rf .git
COPY SelfForcing/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && MAX_JOBS=4 pip install --no-cache-dir flash-attn==2.7.4.post1 --no-build-isolation
# Keep the upstream relative paths without mounting over the application source.
RUN mkdir -p wan_models checkpoints /models/self-forcing && \
    ln -sT /models/self-forcing/wan wan_models/Wan2.1-T2V-1.3B && \
    ln -sT /models/self-forcing/checkpoints/self_forcing_dmd.pt checkpoints/self_forcing_dmd.pt
COPY shared/ /app/
COPY SelfForcing/streaming_model.py /app/
COPY SelfForcing/rife/ /app/rife/
ENV PYTHONPATH=/app:/opt/self-forcing VIDEO_MODEL=self-forcing HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN useradd --uid 10001 --create-home --user-group videoapp && install -d -o videoapp -g videoapp /outputs
USER videoapp
RUN test -w /outputs
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
