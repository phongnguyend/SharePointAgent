FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime
WORKDIR /app
COPY Wan21/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# Check the runtime API before pushing the image.
RUN python -c "from diffusers import AutoencoderKLWan, WanPipeline, WanVACEPipeline, WanVACETransformer3DModel; from diffusers.utils import export_to_video; assert callable(AutoencoderKLWan.enable_tiling) and callable(WanPipeline.enable_model_cpu_offload)"
ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 MODEL_PATH=/models/wan PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY shared/ ./
COPY Wan21/wan_model.py Wan21/weights.json ./
RUN useradd --uid 10001 --create-home --user-group videoapp && install -d -o videoapp -g videoapp /outputs
USER videoapp
RUN test -w /outputs
EXPOSE 8000
# One process and one replica: jobs and cancellation state are local.
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
