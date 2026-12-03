# Idea a futuro: servidor de visión en laptop con GPU

> Estado: **idea / prueba pendiente**. No implementado todavía.
> Fecha: 2026-11-16

## Problema

Hoy el modo "Tiempo real YOLO" actualiza cajas, voz y mapa de calor solo **~1–2 veces por segundo**.
El video de la cámara sí va fluido (~30 fps) porque lo muestra el teléfono, pero cada detección hace:

1. Captura de imagen en el teléfono.
2. Subida por internet a AWS (`100.24.55.64:8000`).
3. YOLO + Depth Anything en la **CPU** del servidor (lo más lento es la profundidad).
4. Respuesta de vuelta al teléfono.

## Idea

Correr el backend en una laptop con GPU NVIDIA en la misma red Wi-Fi que el teléfono.

Laptop disponible (no es la PC de desarrollo actual, que tiene AMD Radeon 860M):

- GPU: GTX 1050 4 GB
- RAM: 16 GB
- Disco: SSD 1 TB

## Rendimiento esperado (estimado, sin medir)

| Parte | AWS CPU (hoy) | Laptop GTX 1050 |
|---|---|---|
| YOLO11n | lento | ~50–100 fps solo |
| Depth Anything V2 Small | muy lento | ~10–15 fps |
| YOLO + profundidad juntos | ~1–2 por segundo | ~8–12 por segundo |
| En la app (con captura + Wi-Fi) | ~1–2 por segundo | **~5–10 por segundo** |

## ¿Llegaríamos a 30 por segundo solo con la laptop?

**No.** Con el método actual, la laptop sola daría ~5–10 por segundo. Hay dos cuellos de botella:

1. **Cómo se envían las imágenes.** Hoy el teléfono hace foto → sube → espera respuesta → recién manda la siguiente. Ese ida y vuelta cuesta ~100–200 ms aunque la GPU responda al instante, y eso limita a ~5–10 por segundo.
2. **La profundidad.** En una GTX 1050, Depth Anything Small da ~10–15 por segundo. YOLO sí puede ir a 30 o más.

### Qué haría falta para ~30 por segundo

- **Video continuo** del teléfono a la laptop (WebRTC o WebSocket) en vez de foto por foto, para que lleguen frames sin parar.
- **YOLO a 30 por segundo** (cajas y avisos) y **profundidad + mapa de calor a ~10 por segundo**, reutilizando el último mapa de profundidad entre medio. Se ve fluido y la GTX 1050 lo aguanta.
- Alternativa: **YOLO en el teléfono**, que puede llegar a 30 en un teléfono bueno, sin laptop ni red.

### ¿Hace falta 30 por segundo?

Para la persona ciega, **no es necesario**. Lo importante es que el aviso de "cuidado" llegue rápido: con 5–10 por segundo el aviso llega en ~0.1–0.2 s, ya mucho mejor que hoy (~0.5–1 s). Las 30 por segundo sirven sobre todo para que las cajas se vean suaves en pantalla (por ejemplo, en una demo).

## Requisitos y condiciones

- La laptop debe estar **encendida con el backend corriendo** mientras se usa la app.
- Teléfono y laptop en la **misma red Wi-Fi**. Para usarlo fuera de casa: túnel (ej. Tailscale) y dependería del internet.
- Drivers NVIDIA actualizados + PyTorch **con CUDA**. Ojo: la GTX 1050 es arquitectura Pascal (sm_61); las builds recientes de PyTorch con CUDA 12.8+ pueden no traerla. Probar primero la build `cu126` y, si falla, `cu118`. Verificar con una operación real en GPU, no solo `torch.cuda.is_available()`.
- Abrir el puerto 8000 en el firewall de Windows de la laptop.
- `.env` y los pesos `backend/models/*.pt` están en `.gitignore`: si se clona el repo hay que copiarlos o volver a descargarlos (YOLO se descarga solo por nombre, ej. `yolo11n.pt`).

## Plan de implementación (cuando se decida hacerlo)

1. **Script para la laptop** (`.bat` que llama a PowerShell):
   - Crear un entorno virtual.
   - Instalar PyTorch con CUDA (cu126 → fallback cu118) y verificar la GPU.
   - Instalar `backend/requirements-yolo.txt` (incluye profundidad).
   - Variables: `YOLO_ENABLED=true`, `DEPTH_ENABLED=true`, `RELOAD=false`.
   - Abrir el firewall en el puerto 8000 y mostrar la IP local de la laptop.
   - Arrancar `backend/app.py`.
   - El código ya usa la GPU solo: `depth_estimator` elige `cuda` si está disponible y Ultralytics también.
2. **En la app**: campo para escribir la dirección del servidor (IP de la laptop o AWS), guardado en el teléfono, para cambiar sin recompilar el APK. Hoy la URL está fija en `frontend/app.config.js` (`apiBaseUrl`).
3. **Ajustes de velocidad**: enviar imágenes más pequeñas y bajar la pausa entre envíos (`REALTIME_GAP_MS` en `frontend/App.js`).
4. Medir de verdad los fps en la laptop y actualizar esta tabla.

## Alternativas consideradas

| Opción | Detecciones por segundo | Costo / esfuerzo |
|---|---|---|
| **Laptop GTX 1050 (esta idea)** | ~5–10 | Sin costo; laptop encendida y misma Wi-Fi |
| **YOLO dentro del teléfono** + servidor solo para profundidad/calor | cajas ~10–30, calor ~1–2 | Trabajo en la app; funciona sin internet para los avisos. Hay un intento previo: `SensusAI-YOLO-local-arm64.apk` |
| **AWS con GPU** | ~10–20 | Instancia GPU bastante más cara por hora |
| **Quitar profundidad en AWS** | ~3–5 | Fácil, pero se pierden distancias y mapa de calor |

Recomendación hasta ahora: a largo plazo, **YOLO en el teléfono** para avisos rápidos (no depende de la red), y la laptop/servidor para profundidad y mapa de calor.
