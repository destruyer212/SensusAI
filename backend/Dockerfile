FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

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

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
