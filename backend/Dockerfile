FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HOME=/cache/huggingface \
    TRANSFORMERS_CACHE=/cache/huggingface

WORKDIR /app

# OpenCV (used by Ultralytics) needs these runtime libraries in slim images.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libgl1 \
        libglib2.0-0 \
        libsm6 \
        libxext6 \
        libxrender1 \
        libxcb1 \
    && rm -rf /var/lib/apt/lists/*

# Build from the repository root in Coolify so the image contains the
# complete YOLO + depth backend, not only the small Gemini profile.
COPY backend/requirements-yolo.txt /app/backend/requirements-yolo.txt
COPY backend/requirements-vision.txt /app/backend/requirements-vision.txt
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install -r /app/backend/requirements-yolo.txt

COPY backend /app/backend

WORKDIR /app/backend
ENV PYTHONPATH=/app/backend

EXPOSE 8000

# Coolify/Docker should only consider this container ready after both models
# have been loaded. The cache path is mounted persistently in Coolify.
VOLUME ["/cache"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=180s --retries=10 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health/ready', timeout=3)"

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
