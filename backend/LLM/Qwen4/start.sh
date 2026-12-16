#!/bin/sh
set -eu
: "${LLAMA_API_KEY:?Missing LLAMA_API_KEY}"
exec /app/llama-server --host 0.0.0.0 --port 8000 --no-webui \
  --model /models/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf --alias qwen4 \
  --ctx-size 65536 --parallel 1 --n-gpu-layers 99 --jinja --reasoning off --chat-template-kwargs '{"reasoning_effort":"off","enable_thinking":false}'
