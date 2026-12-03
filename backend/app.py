import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware

from routes.vision import router as vision_router
from routes.spatial import router as spatial_router
from routes.command import router as command_router
from settings import settings
from services.yolo_detector import yolo_detector
from services.depth_estimator import depth_estimator


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Warm the production models before the service accepts real traffic."""
    if settings.yolo_enabled:
        try:
            await asyncio.to_thread(yolo_detector.warmup)
            print("[startup] YOLO cargado")
        except Exception as error:
            print(f"[startup] YOLO no pudo precargarse: {error}")
    if settings.depth_enabled:
        try:
            await asyncio.to_thread(depth_estimator.warmup)
            print("[startup] Depth cargado")
        except Exception as error:
            print(f"[startup] Depth no pudo precargarse: {error}")
    yield


def create_app() -> FastAPI:
    app = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        description="Backend API de Sensus AI para inteligencia espacial asistida.",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(vision_router, prefix="/api")
    app.include_router(spatial_router, prefix="/api")
    app.include_router(command_router, prefix="/api")

    @app.get("/", tags=["system"])
    def root() -> dict:
        return {
            "app": settings.app_name,
            "type": "backend-api",
            "docs": "/docs",
            "health": "/health",
        }

    @app.get("/health", tags=["system"])
    def health() -> dict:
        return {
            "ok": True,
            "app": settings.app_name,
            "gemini_enabled": settings.gemini_enabled,
            "yolo_enabled": settings.yolo_enabled,
            "yolo_available": yolo_detector.available,
        }

    @app.get("/health/ready", tags=["system"])
    def readiness() -> dict:
        yolo_ready = not settings.yolo_enabled or (
            yolo_detector.available and yolo_detector.status()["model_loaded"]
        )
        depth_ready = not settings.depth_enabled or (
            depth_estimator.available and depth_estimator.status()["model_loaded"]
        )
        payload = {
            "ready": yolo_ready and depth_ready,
            "yolo_ready": yolo_ready,
            "depth_ready": depth_ready,
        }
        if not payload["ready"]:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=payload)
        return payload

    return app


app = create_app()


if __name__ == "__main__":
    from pathlib import Path

    import uvicorn

    uvicorn.run(
        "app:app",
        host=settings.host,
        port=settings.port,
        reload=settings.reload,
        app_dir=str(Path(__file__).parent),
    )
