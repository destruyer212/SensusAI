"""Optional YOLO adapter. Gemini remains the semantic fallback.

Author and code owner: Carlos Jesus Ascarate Riega
"""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
from typing import Any

from settings import ROOT_DIR, settings

try:  # Optional so local installs can still run without the YOLO extras.
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None

try:  # Optional until the first local YOLO test installs requirements-yolo.txt.
    from ultralytics import YOLO
except ImportError:  # pragma: no cover
    YOLO = None


class YoloDetector:
    def __init__(self) -> None:
        self._model: Any | None = None

    @property
    def available(self) -> bool:
        return bool(settings.yolo_enabled and YOLO and self.model_path.exists())

    @property
    def model_path(self) -> Path:
        path = Path(settings.yolo_model_path)
        return path if path.is_absolute() else ROOT_DIR / path

    def status(self) -> dict[str, Any]:
        return {
            "enabled": settings.yolo_enabled,
            "available": self.available,
            "model": str(self.model_path),
            "dependency_installed": YOLO is not None,
            "model_loaded": self._model is not None,
        }

    def warmup(self) -> None:
        """Load the model during application startup, not on the first frame."""
        self._load()

    def _load(self) -> None:
        if self._model is not None:
            return
        if not self.available:
            raise RuntimeError(
                "YOLO no esta disponible. Instala backend/requirements-yolo.txt, "
                "incluye el peso configurado y activa YOLO_ENABLED=true."
            )
        self._model = YOLO(str(self.model_path))

    def detect(self, image_bytes: bytes) -> list[dict[str, Any]]:
        self._load()
        if Image is None:
            raise RuntimeError("Pillow es necesario para el adaptador YOLO.")

        image = Image.open(BytesIO(image_bytes)).convert("RGB")
        results = self._model.predict(
            source=image,
            imgsz=settings.yolo_image_size,
            conf=settings.yolo_confidence_threshold,
            max_det=settings.yolo_max_detections,
            verbose=False,
        )
        detections: list[dict[str, Any]] = []
        for result in results:
            boxes = getattr(result, "boxes", None)
            names = getattr(result, "names", {})
            if boxes is None:
                continue
            xyxyn = boxes.xyxyn.cpu().tolist()
            confidences = boxes.conf.cpu().tolist()
            classes = boxes.cls.cpu().tolist()
            for bbox, confidence, class_id in zip(xyxyn, confidences, classes):
                detections.append(
                    {
                        "label": names.get(int(class_id), str(int(class_id))),
                        "confidence": float(confidence),
                        "bbox": [float(value) for value in bbox],
                    }
                )
        return detections


yolo_detector = YoloDetector()
