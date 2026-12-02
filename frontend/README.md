# Sensus AI Mobile

> Autor del proyecto y dueño del codigo: **Carlos Jesus Ascarate Riega**

Frontend movil de Sensus AI construido con React Native y modulos Expo, distribuido como APK Android independiente. Expo Go no es parte del flujo oficial.

El frontend no contiene la inteligencia principal. Solo:

- Abre la camara.
- Captura una imagen.
- Envia la imagen al backend.
- Lee en voz alta la respuesta del backend.

## Compilar APK Android local

```powershell
cd "C:\proyecto para ciegos app\SensusAI\frontend\android"
.\gradlew.bat assembleRelease
```

El APK queda en `android/app/build/outputs/apk/release/app-release.apk` y usa el backend YOLO del VPS `arsoftwareconsulting`.

## Importante para celular fisico

La app está configurada para usar la API del VPS mediante Tailscale:

```json
"apiBaseUrl": "http://100.65.154.116:8000"
```

Para probar desde un celular físico, instala Tailscale en el celular, inicia sesión en la misma red del VPS y verifica que el backend esté accesible en:

```text
http://100.65.154.116:8000

La APK debe recompilarse después de este cambio. La URL de Tailscale es para pruebas; para producción se debe publicar el backend mediante un dominio HTTPS y Cloudflare Tunnel.
```
