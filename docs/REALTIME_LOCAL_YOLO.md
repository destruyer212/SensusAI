# Tiempo real local con YOLO

## Estado

La app Android usa `react-native-vision-camera` con frame processors y ejecuta
`yolo26n_float32.tflite` en el teléfono mediante `react-native-fast-tflite`.
El VPS queda disponible para análisis remoto y profundidad cuando se necesite,
pero el modo Tiempo real ya no necesita tomar una foto ni subirla para cada
frame.

## Flujo de ejecución

1. VisionCamera entrega frames continuos al frame processor nativo.
2. `vision-camera-resize-plugin` convierte cada frame a RGB `320x320` y valores
   `float32` normalizados.
3. TFLite ejecuta YOLO localmente a aproximadamente 5 FPS.
4. La app decodifica la salida `[1, 300, 6]`, dibuja cajas y clasifica el riesgo
   de forma conservadora por tamaño y posición de la detección.
5. La voz usa cola y antirrepitición para no hablar encima de sí misma.

## Limitación importante

Esta primera integración local reduce mucho la latencia de detección de objetos,
pero la distancia exacta en metros todavía requiere el módulo de profundidad.
Por seguridad, una caja grande o que llega al borde inferior se anuncia como
cuidado/peligro; no debe interpretarse como una medición física exacta.

## APK generado

`SensusAI-local-YOLO.apk` fue compilado localmente con Gradle y contiene el
modelo TFLite y las librerías nativas para `arm64-v8a`, `armeabi-v7a`, `x86` y
`x86_64`. El APK estable anterior no se sobrescribió.

## Prueba recomendada

1. Desinstalar la versión anterior si Android reporta conflicto de firma.
2. Instalar `SensusAI-local-YOLO.apk`.
3. Conceder cámara y micrófono.
4. Pulsar `Tiempo real YOLO`.
5. Comprobar que el estado diga `YOLO local` y que una persona, silla o botella
   aparezca en la sección de detecciones sin esperar una respuesta del servidor.

Si el modelo no carga, la app conserva el modo remoto como respaldo y muestra el
estado de conexión en pantalla.
