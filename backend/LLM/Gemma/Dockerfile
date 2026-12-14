FROM ghcr.io/ggml-org/llama.cpp:server-cuda@sha256:9fc5d9d600536164b454a6594d0444b5264c7fadf97950df5023e78455419f01
COPY start.sh /app/start.sh
EXPOSE 8000
ENTRYPOINT ["/bin/sh", "/app/start.sh"]
