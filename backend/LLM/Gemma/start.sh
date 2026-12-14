#!/bin/sh
set -eu
: "${LLAMA_API_KEY:?Missing LLAMA_API_KEY}"
exec /app/llama-server --host 0.0.0.0 --port 8000 --no-webui \
  --model /models/gemma-4-26B-A4B-it-Q4_K_M.gguf --alias gemma \
  --ctx-size 49152 --parallel 1 --n-gpu-layers 99 --jinja
