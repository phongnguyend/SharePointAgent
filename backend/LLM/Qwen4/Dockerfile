FROM ghcr.io/ggml-org/llama.cpp:server-cuda@sha256:758a96907834290d4768c2c283c425d6b36d0c919bce526929bb458e3bfe2293
COPY start.sh /app/start.sh
EXPOSE 8000
ENTRYPOINT ["/bin/sh", "/app/start.sh"]
