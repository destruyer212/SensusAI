# Sensus AI Mobile

> Autor del proyecto y dueño del codigo: **Carlos Jesus Ascarate Riega**

Frontend movil de Sensus AI construido con React Native y modulos Expo, distribuido como APK Android independiente. Expo Go no es parte del flujo oficial.

El frontend no contiene la inteligencia principal. Solo:

- Abre la camara.
- Captura una imagen.
- Envia la imagen al backend.
- Lee en voz alta la respuesta del backend.

La API de producción es `https://sensusai.arsoftwareconsulting.nom.pe`. Coolify publica el contenedor YOLO en el puerto interno 8000 y Cloudflare resuelve el subdominio hacia el VPS.

## Compilar APK Android local

```powershell
cd "C:\proyecto para ciegos app\SensusAI\frontend\android"
.\gradlew.bat assembleRelease
```

El APK queda en `android/app/build/outputs/apk/release/app-release.apk` y usa el backend YOLO del VPS `arsoftwareconsulting`.

## Importante para celular físico

La APK usa directamente la API pública HTTPS:

```text
https://sensusai.arsoftwareconsulting.nom.pe
```

Ya no requiere Tailscale ni Expo Go para comunicarse con el backend. Si se cambia la URL, hay que recompilar la APK porque la dirección queda incluida en el build Android.
