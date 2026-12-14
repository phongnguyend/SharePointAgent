FROM python:3.11-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OMP_NUM_THREADS=2
WORKDIR /service
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libespeak-ng1 ca-certificates \
    && rm -rf /var/lib/apt/lists/* && useradd -m -u 10001 speech
COPY shared/requirements.txt common.txt
COPY KittenTTS/requirements.txt requirements.txt
RUN pip install --no-cache-dir -r common.txt -r requirements.txt
COPY shared/*.py ./
COPY KittenTTS/engine.py KittenTTS/weights.json ./
USER speech
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
