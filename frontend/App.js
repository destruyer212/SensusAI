import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Image,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  Vibration,
  View,
} from "react-native";
import { Camera, useCameraDevice, useCameraPermission, useFrameProcessor } from "react-native-vision-camera";
import { useTensorflowModel } from "react-native-fast-tflite";
import { NitroModules } from "react-native-nitro-modules";
import { useResizePlugin } from "vision-camera-resize-plugin";
import { useRunOnJS } from "react-native-worklets-core";
import * as Speech from "expo-speech";
import { StatusBar as ExpoStatusBar } from "expo-status-bar";

import {
  analyzeScene,
  getApiBaseUrl,
  getVisionCapabilities,
  getEmergencyGuidance,
  getRoute,
  interpretCommand,
  realtimeDetectScene,
  resolveQr,
} from "./src/api/sensusClient";
import { colors } from "./src/theme/colors";

const OFFICE_TEST_QR = "SENSUS:office_demo:office_entrance";
const MIN_REPEAT_SPEECH_MS = 12000;
// El bucle sigue siendo remoto en esta fase. Reducimos el tamaño del frame
// para bajar latencia sin aumentar el número de peticiones concurrentes.
const REALTIME_GAP_MS = 250;
const REALTIME_IMAGE_QUALITY = 45;
const CAMERA_RETRY_MS = 1500;
const LOCAL_MODEL_INPUT = 320;
const LOCAL_MODEL_INTERVAL_MS = 180;
const COCO_LABELS = [
  "persona", "bicicleta", "auto", "motocicleta", "avion", "autobus", "tren", "camion", "bote", "semaforo",
  "hidrante", "senal de alto", "parquimetro", "banca", "ave", "gato", "perro", "caballo", "oveja", "vaca",
  "elefante", "oso", "cebra", "jirafa", "mochila", "paraguas", "bolso", "corbata", "maleta", "frisbee",
  "esquis", "snowboard", "pelota", "cometa", "bate", "guante", "patineta", "tabla de surf", "raqueta", "botella",
  "copa", "taza", "tenedor", "cuchillo", "cuchara", "tazon", "banana", "manzana", "sandwich", "naranja",
  "brocoli", "zanahoria", "hot dog", "pizza", "dona", "pastel", "silla", "sofa", "planta", "cama", "mesa",
  "inodoro", "monitor", "laptop", "mouse", "control remoto", "teclado", "celular", "microondas", "horno", "tostadora",
  "lavabo", "refrigerador", "libro", "reloj", "florero", "tijeras", "oso de peluche", "secadora", "cepillo"
];

export default function App() {
  const cameraRef = useRef(null);
  const isAnalyzingRef = useRef(false);
  const realtimeActiveRef = useRef(false);
  const activeTaskRef = useRef("navigation");
  const requestSeqRef = useRef(0);
  const fastVisionEnabledRef = useRef(false);
  const visionSessionRef = useRef(`mobile-${Date.now()}`);
  const lastSpokenRef = useRef({ text: "", at: 0 });
  const speechBusyRef = useRef(false);
  const pendingSpeechRef = useRef(null);
  const lastRiskRef = useRef("unknown");
  const { hasPermission, requestPermission } = useCameraPermission();
  const [cameraFacing, setCameraFacing] = useState("back");
  const device = useCameraDevice(cameraFacing);
  const [isRealtime, setIsRealtime] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const isCameraReadyRef = useRef(false);
  const [appActive, setAppActive] = useState(AppState.currentState === "active");
  const [cameraKey, setCameraKey] = useState(0);
  const cameraRetryRef = useRef(null);
  // La heatmap es útil para depurar, pero añade bytes y tiempo de respuesta.
  // Se deja disponible como opción manual y apagada en el modo normal.
  const [showHeatmap, setShowHeatmap] = useState(false);
  const showHeatmapRef = useRef(false);
  showHeatmapRef.current = showHeatmap;
  const [heatmapUri, setHeatmapUri] = useState(null);
  const [fastVisionEnabled, setFastVisionEnabled] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const voiceEnabledRef = useRef(true);
  voiceEnabledRef.current = voiceEnabled;
  const [status, setStatus] = useState("Camara pendiente");
  const [lastResult, setLastResult] = useState("Concede permiso de camara para iniciar Sensus AI.");
  const [currentLocation, setCurrentLocation] = useState(null);
  const [detections, setDetections] = useState([]);
  const [riskLevel, setRiskLevel] = useState("unknown");
  const [activeTask, setActiveTask] = useState("navigation");
  const localModelResource = useTensorflowModel(require("./assets/yolo26n_float32.tflite"), []);
  const localModel = localModelResource.state === "loaded" ? localModelResource.model : undefined;
  const localYoloState = localModelResource.state;
  const boxedLocalModel = useMemo(
    () => (localModel ? NitroModules.box(localModel) : undefined),
    [localModel]
  );
  const { resize } = useResizePlugin();

  function handleLocalDetections(items) {
    if (!realtimeActiveRef.current) return;
    const next = Array.isArray(items) ? items : [];
    setDetections(next);
    if (next.length === 0) {
      setRiskLevel("clear");
      lastRiskRef.current = "clear";
      setStatus("YOLO local activo");
      setLastResult("Camino despejado.");
      return;
    }
    const urgent = next.find((item) => item.risk_level === "danger");
    const caution = next.find((item) => item.risk_level === "caution");
    const risk = urgent ? "danger" : caution ? "caution" : "clear";
    setRiskLevel(risk);
    lastRiskRef.current = risk;
    setStatus(`YOLO local ${risk}`);
    const main = urgent || caution || next[0];
    const message = urgent
      ? `Cuidado. ${main.label_es || main.label} muy cerca.`
      : caution
        ? `Atencion. ${main.label_es || main.label} adelante.`
        : `Detecto ${main.label_es || main.label}.`;
    setLastResult(message);
    speak(message, { force: urgent != null, riskLevelOverride: risk });
    if (urgent) Vibration.vibrate([0, 180, 80, 180]);
  }

  const onLocalDetections = useRunOnJS(handleLocalDetections, []);
  const localFrameProcessor = useFrameProcessor((frame) => {
    "worklet";
    if (boxedLocalModel == null) return;
    const tflite = boxedLocalModel.unbox();
    const resized = resize(frame, {
      scale: { width: LOCAL_MODEL_INPUT, height: LOCAL_MODEL_INPUT },
      pixelFormat: "rgb",
      dataType: "float32",
    });
    const inputBuffer = resized.buffer.slice(resized.byteOffset, resized.byteOffset + resized.byteLength);
    const outputs = tflite.runSync([inputBuffer]);
    const raw = new Float32Array(outputs[0]);
    const detections = [];
    for (let offset = 0; offset + 5 < raw.length && detections.length < 12; offset += 6) {
      const confidence = raw[offset + 4];
      if (confidence < 0.35) continue;
      let x1 = raw[offset];
      let y1 = raw[offset + 1];
      let x2 = raw[offset + 2];
      let y2 = raw[offset + 3];
      if (Math.max(x1, y1, x2, y2) > 1.5) {
        x1 /= LOCAL_MODEL_INPUT; y1 /= LOCAL_MODEL_INPUT; x2 /= LOCAL_MODEL_INPUT; y2 /= LOCAL_MODEL_INPUT;
      }
      x1 = Math.max(0, Math.min(1, x1)); y1 = Math.max(0, Math.min(1, y1));
      x2 = Math.max(0, Math.min(1, x2)); y2 = Math.max(0, Math.min(1, y2));
      const area = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
      const risk = area > 0.28 || y2 > 0.97 ? "danger" : area > 0.12 || y2 > 0.88 ? "caution" : "clear";
      const classId = Math.max(0, Math.round(raw[offset + 5]));
      detections.push({
        label: COCO_LABELS[classId] || `objeto ${classId}`,
        label_es: COCO_LABELS[classId] || `objeto ${classId}`,
        confidence: `${Math.round(confidence * 100)}%`,
        bbox: [x1, y1, x2, y2],
        risk_level: risk,
        position: x1 < 0.33 ? "izquierda" : x2 > 0.67 ? "derecha" : "centro",
        zone: risk === "danger" ? "cuidado" : risk === "caution" ? "atencion" : "seguro",
      });
    }
    onLocalDetections(detections);
  }, [boxedLocalModel, onLocalDetections, resize]);

  useEffect(() => {
    activeTaskRef.current = activeTask;
  }, [activeTask]);

  useEffect(() => {
    isCameraReadyRef.current = isCameraReady;
  }, [isCameraReady]);

  // Android bloquea la camara en segundo plano: la soltamos al salir y la reabrimos al volver.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      const active = state === "active";
      setAppActive(active);
      if (!active) {
        setIsCameraReady(false);
        isCameraReadyRef.current = false;
      } else {
        setCameraKey((k) => k + 1);
      }
    });
    return () => {
      sub.remove();
      if (cameraRetryRef.current) clearTimeout(cameraRetryRef.current);
    };
  }, []);

  // Bucle de tiempo real: captura, envia a YOLO, espera la respuesta y repite.
  useEffect(() => {
    if (!isRealtime || !appActive || localModel != null) return undefined;
    let cancelled = false;
    (async () => {
      while (!cancelled && realtimeActiveRef.current) {
        if (isCameraReadyRef.current && !isAnalyzingRef.current) {
          await realtimeTick();
        }
        await new Promise((resolve) => setTimeout(resolve, REALTIME_GAP_MS));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isRealtime, appActive, localModel]);

  useEffect(() => {
    if (!hasPermission) {
      requestPermission();
    }

    return () => {
      realtimeActiveRef.current = false;
      Speech.stop();
      speechBusyRef.current = false;
      pendingSpeechRef.current = null;
    };
  }, [hasPermission, requestPermission]);

  useEffect(() => {
    if (localYoloState === "loaded") {
      setStatus((current) => (current === "Camara pendiente" || current.includes("cargando") ? "YOLO local listo" : current));
      setLastResult((current) => (current.startsWith("Concede permiso") ? "YOLO local listo. Pulsa Tiempo real YOLO." : current));
    } else if (localYoloState === "error") {
      setStatus("Respaldo remoto activo");
      setLastResult("YOLO local no pudo cargar; usaré el servidor como respaldo.");
    }
  }, [localYoloState]);

  useEffect(() => {
    getVisionCapabilities()
      .then((capabilities) => {
        const available = capabilities?.yolo?.available === true;
        fastVisionEnabledRef.current = available;
        setFastVisionEnabled(available);
      })
      .catch(() => {
        fastVisionEnabledRef.current = false;
      });
  }, []);

  function speak(text, { force = false, riskLevelOverride = "unknown" } = {}) {
    if (!voiceEnabledRef.current) return;
    const normalized = text.trim().toLowerCase();
    const now = Date.now();
    const isUrgent = ["caution", "danger"].includes(riskLevelOverride);
    const isRepeat = normalized === lastSpokenRef.current.text;
    const tooSoon = now - lastSpokenRef.current.at < MIN_REPEAT_SPEECH_MS;

    if (!force && isRepeat && tooSoon && !isUrgent) return;

    const priority = force || riskLevelOverride === "danger" ? 3 : isUrgent ? 2 : 1;
    const pending = pendingSpeechRef.current;
    if (speechBusyRef.current) {
      if (!pending || priority >= pending.priority) {
        pendingSpeechRef.current = { text, force, riskLevelOverride, priority };
      }
      return;
    }

    lastSpokenRef.current = { text: normalized, at: now };
    speechBusyRef.current = true;
    Speech.speak(text, {
      language: "es-PE",
      rate: 1,
      pitch: 1,
      onDone: flushPendingSpeech,
      onStopped: flushPendingSpeech,
      onError: flushPendingSpeech,
    });
  }

  function flushPendingSpeech() {
    speechBusyRef.current = false;
    const pending = pendingSpeechRef.current;
    pendingSpeechRef.current = null;
    if (pending) {
      speak(pending.text, {
        force: pending.force,
        riskLevelOverride: pending.riskLevelOverride,
      });
    }
  }

  function handleAnalysisResult(result) {
    const nextDetections = Array.isArray(result.detections) ? result.detections : [];
    const nextRisk = result.risk_level || "unknown";
    setLastResult(result.text || "Camino despejado. No detecto obstaculos.");
    setDetections(nextDetections);
    setRiskLevel(nextRisk);
    lastRiskRef.current = nextRisk;
    setStatus(result.mode === "gemini" ? `Gemini ${nextRisk}` : result.mode === "hybrid" ? `YOLO + profundidad ${nextRisk}` : result.mode === "yolo" ? `YOLO ${nextRisk}` : "Modo demo");

    if (["caution", "danger"].includes(nextRisk) || result.action === "stop") {
      Vibration.vibrate([0, 180, 80, 180]);
    }

    if (!result.text) return;
    speak(result.text, {
      force: result.action === "stop" || nextRisk === "danger",
      riskLevelOverride: nextRisk,
    });
  }

  async function realtimeTick() {
    if (!cameraRef.current) return;
    const requestId = requestSeqRef.current + 1;
    requestSeqRef.current = requestId;
    isAnalyzingRef.current = true;
    try {
      const startedAt = Date.now();
      const snapshot = await cameraRef.current.takeSnapshot({ quality: REALTIME_IMAGE_QUALITY });
      const imageUri = snapshot.path.startsWith("file://") ? snapshot.path : `file://${snapshot.path}`;
      const result = fastVisionEnabledRef.current
        ? await realtimeDetectScene(imageUri, visionSessionRef.current, { heatmap: showHeatmapRef.current })
        : await analyzeScene(imageUri, activeTaskRef.current);
      if (!realtimeActiveRef.current || requestId !== requestSeqRef.current) return;
      setHeatmapUri(result.heatmap_jpeg_base64 ? `data:image/jpeg;base64,${result.heatmap_jpeg_base64}` : null);
      handleAnalysisResult(result);
      console.debug("Sensus realtime latency", Date.now() - startedAt, "ms");
    } catch (error) {
      console.error("realtime error", error);
      if (realtimeActiveRef.current) {
        setStatus("YOLO esperando conexion");
        speak("Sin conexion con el servidor de vision.");
      }
    } finally {
      isAnalyzingRef.current = false;
    }
  }

  async function scanScene(taskOverride = activeTaskRef.current) {
    if (!cameraRef.current || isAnalyzingRef.current) return;
    if (!isCameraReady) {
      const message = "La camara aun no esta lista. Espera un momento e intenta otra vez.";
      setLastResult(message);
      setStatus("Camara cargando");
      speak(message);
      return;
    }

    try {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      isAnalyzingRef.current = true;
      setIsAnalyzing(true);
      setStatus("Analizando entorno");
      const snapshot = await cameraRef.current.takeSnapshot({
        quality: 75,
      });
      const imageUri = snapshot.path.startsWith("file://") ? snapshot.path : `file://${snapshot.path}`;
      const result = await analyzeScene(imageUri, taskOverride);
      if (requestId !== requestSeqRef.current) return;
      handleAnalysisResult(result);
    } catch (error) {
      console.error(error);
      const shortError = error instanceof Error ? error.message.slice(0, 90) : "error desconocido";
      const message = `No pude analizar la escena. Detente y vuelve a intentar. ${shortError}`;
      setLastResult(message);
      setStatus("Error de analisis");
      speak(message);
    } finally {
      isAnalyzingRef.current = false;
      setIsAnalyzing(false);
    }
  }

  function testVoice() {
    const message = "Sensus voz activa. Si escuchas esto, el audio funciona.";
    setLastResult(message);
    setStatus("Probando voz");
    speak(message);
  }

  function findKeys() {
    setActiveTask("find_keys");
    setStatus("Buscando llave");
    scanScene("find_keys");
  }

  async function runCommand(commandText) {
    try {
      setStatus("Escuchando comando");
      const command = await interpretCommand(commandText, currentLocation?.site?.id, currentLocation?.landmark?.id);
      setLastResult(command.text);
      speak(command.text, { force: true });

      if (command.intent === "find_object" || command.intent === "scan_scene") {
        setActiveTask(command.task);
        await scanScene(command.task);
        return;
      }

      if (command.intent === "route") {
        if (!currentLocation) {
          setStatus("Falta ubicacion");
          return;
        }

        const route = await getRoute(currentLocation.site.id, currentLocation.landmark.id, command.destination_id);
        setLastResult(route.text);
        speak(route.text, { force: true });
        setStatus("Ruta por comando");
        return;
      }

      if (command.intent === "emergency") {
        await emergencyMode();
      }
    } catch (error) {
      const message = "No pude ejecutar el comando de voz.";
      setLastResult(message);
      setStatus("Comando fallo");
      speak(message, { force: true });
    }
  }

  function flipCamera() {
    setIsCameraReady(false);
    setCameraFacing((current) => (current === "back" ? "front" : "back"));
    setStatus("Cambiando camara");
  }

  async function simulateOfficeQr() {
    try {
      setStatus("Leyendo QR");
      const result = await resolveQr(OFFICE_TEST_QR);
      setCurrentLocation(result);
      setLastResult(result.text);
      speak(result.text);
      setStatus("Ubicacion detectada");
    } catch (error) {
      const message = "No pude reconocer este QR.";
      setLastResult(message);
      speak(message);
      setStatus("QR no registrado");
    }
  }

  async function routeToMensBathroom() {
    if (!currentLocation) {
      const message = "Primero escanea un QR o usa el QR de prueba.";
      setLastResult(message);
      speak(message);
      return;
    }

    try {
      setStatus("Calculando ruta");
      const result = await getRoute(
        currentLocation.site.id,
        currentLocation.landmark.id,
        currentLocation.site.id === "office_demo" ? "office_mens_bathroom" : "u_p7_mens_bathroom"
      );
      setLastResult(result.text);
      speak(result.text);
      setStatus("Ruta lista");
    } catch (error) {
      const message = "No encontre una ruta segura para ese destino.";
      setLastResult(message);
      speak(message);
      setStatus("Ruta no encontrada");
    }
  }

  async function emergencyMode() {
    if (!currentLocation) {
      const message = "Modo emergencia. Detente y pide apoyo cercano. No tengo una ubicacion confirmada.";
      setLastResult(message);
      speak(message);
      setStatus("Emergencia sin ubicacion");
      return;
    }

    try {
      setStatus("Modo emergencia");
      const result = await getEmergencyGuidance(currentLocation.site.id, currentLocation.landmark.id);
      setLastResult(result.text);
      speak(result.text);
    } catch (error) {
      const message = "Modo emergencia. Detente y pide apoyo cercano.";
      setLastResult(message);
      speak(message);
    }
  }

  function toggleRealtime() {
    const next = !isRealtime;
    setIsRealtime(next);
    realtimeActiveRef.current = next;

    if (next) {
      setStatus("Tiempo real iniciando");
      speak("Tiempo real activado.", { force: true });
    } else {
      requestSeqRef.current += 1;
      isAnalyzingRef.current = false;
      setHeatmapUri(null);
      setDetections([]);
      setStatus("Tiempo real detenido");
      speak("Tiempo real detenido.", { force: true });
    }
  }

  if (!hasPermission) {
    return (
      <SafeAreaView style={styles.permissionScreen}>
        <ExpoStatusBar style="light" />
        <Text style={styles.brand}>Sensus AI</Text>
        <Text style={styles.title}>Inteligencia espacial asistida</Text>
        <Text style={styles.permissionText}>
          Sensus necesita la camara para enviar imagenes al backend y recibir una descripcion hablada del entorno.
        </Text>
        <Text style={styles.permissionHint}>API: {getApiBaseUrl()}</Text>
        <Pressable style={styles.primaryButton} onPress={requestPermission}>
          <Text style={styles.primaryButtonText}>Permitir camara</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />
      <ExpoStatusBar style="light" />
      <SafeAreaView style={styles.screen}>
        <View style={styles.topBar}>
          <View>
            <Text style={styles.brand}>Sensus AI</Text>
            <Text style={styles.subtitle}>Assistive Spatial Intelligence</Text>
          </View>
          <View style={styles.statusPill}>
            <Text style={styles.statusText}>{status}</Text>
          </View>
        </View>

        <View style={styles.cameraPanel}>
          {device ? <Camera
            key={`${cameraFacing}-${cameraKey}`}
            ref={cameraRef}
            style={styles.cameraPreview}
            device={device}
            isActive={hasPermission && appActive}
            photo={true}
            video={true}
            frameProcessor={isRealtime && boxedLocalModel ? localFrameProcessor : undefined}
            frameProcessorFps={Math.round(1000 / LOCAL_MODEL_INTERVAL_MS)}
            onInitialized={() => {
              setIsCameraReady(true);
              setStatus(realtimeActiveRef.current ? "Tiempo real activo" : "Camara nativa lista");
              setLastResult((current) => (current.startsWith("Concede permiso") ? "Camara lista. Pulsa Tiempo real YOLO." : current));
            }}
            onError={(error) => {
              setIsCameraReady(false);
              isCameraReadyRef.current = false;
              // Si Android la bloqueo (segundo plano / otra app), reintentar en silencio.
              if (cameraRetryRef.current) clearTimeout(cameraRetryRef.current);
              cameraRetryRef.current = setTimeout(() => {
                if (AppState.currentState === "active") setCameraKey((k) => k + 1);
              }, CAMERA_RETRY_MS);
              const restricted = /restricted|disabled|in use|in-use/i.test(error.message || "");
              setStatus(restricted ? "Reabriendo camara" : "Camara no disponible");
              if (!restricted) {
                const message = `No pude abrir la camara: ${error.message || "dispositivo no disponible"}`;
                setLastResult(message);
                speak(message);
              }
            }}
          /> : <View style={styles.cameraPreview} />}
          {isRealtime ? (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              {detections.map((item, index) => {
                const [x1, y1, x2, y2] = Array.isArray(item.bbox) ? item.bbox : [0, 0, 0, 0];
                if (x2 <= x1 || y2 <= y1) return null;
                const tone = item.risk_level === "danger" || item.zone === "cuidado"
                  ? colors.danger
                  : item.risk_level === "caution" || item.zone === "atención"
                    ? colors.warning
                    : colors.accent;
                const distance = typeof item.distance_m === "number" ? ` ${item.distance_m.toFixed(1)} m` : "";
                return (
                  <View
                    key={`box-${item.label}-${index}`}
                    style={[styles.detectionBox, {
                      left: `${x1 * 100}%`,
                      top: `${y1 * 100}%`,
                      width: `${(x2 - x1) * 100}%`,
                      height: `${(y2 - y1) * 100}%`,
                      borderColor: tone,
                    }]}
                  >
                    <Text style={[styles.detectionBoxLabel, { backgroundColor: tone }]} numberOfLines={1}>
                      {(item.label_es || item.label) + distance}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}
          {isRealtime && showHeatmap && heatmapUri ? (
            <View pointerEvents="none" style={styles.heatmapPip}>
              <Image source={{ uri: heatmapUri }} style={styles.heatmapImage} resizeMode="cover" />
              <Text style={styles.heatmapLegend}>Rojo cerca · Azul lejos</Text>
            </View>
          ) : null}
          {isRealtime ? (
            <Pressable style={styles.heatmapToggle} onPress={() => setShowHeatmap((v) => !v)}>
              <Text style={styles.cameraBadgeText}>{showHeatmap ? "Ocultar calor" : "Ver calor"}</Text>
            </Pressable>
          ) : null}
          <View style={styles.cameraBadge}>
            <Text style={styles.cameraBadgeText}>
              {isRealtime ? "Tiempo real activo" : isCameraReady ? "Visor camara" : "Cargando camara"}
            </Text>
          </View>
        </View>

        <ScrollView style={isRealtime ? styles.bottomScrollCompact : styles.bottomScroll} contentContainerStyle={styles.bottomStack}>
          {!isCameraReady ? (
            <View style={styles.cameraNotice}>
              <ActivityIndicator color={colors.accent} />
              <Text style={styles.cameraNoticeText}>Cargando camara nativa. Si la pantalla sigue negra, revisa el permiso de camara del APK.</Text>
            </View>
          ) : null}

          {isRealtime && localYoloState !== "loaded" ? (
            <View style={styles.cameraNotice}>
              <ActivityIndicator color={colors.warning} />
              <Text style={styles.cameraNoticeText}>
                {localYoloState === "error" ? "YOLO local no disponible; usando respaldo remoto." : "Cargando YOLO local..."}
              </Text>
            </View>
          ) : null}

          <View style={styles.resultPanel}>
            <Text style={styles.resultLabel}>Ultima lectura</Text>
            <Text style={styles.resultText}>{lastResult}</Text>
          </View>

          <View style={styles.debugPanel}>
            <View style={styles.debugHeader}>
              <Text style={styles.debugTitle}>Detecciones</Text>
              <Text style={styles.riskBadge}>{riskLevel}</Text>
            </View>
            {detections.length > 0 ? (
              <ScrollView style={styles.detectionList}>
                {detections.map((item, index) => (
                  <Text key={`${item.label}-${index}`} style={styles.detectionText}>
                    {item.label || "objeto"} · {item.position || "posicion?"} · {item.distance || "distancia?"} · {item.confidence || "confianza?"}
                  </Text>
                ))}
              </ScrollView>
            ) : (
              <Text style={styles.emptyDetections}>Sin detecciones estructuradas todavia.</Text>
            )}
          </View>

          <View style={styles.controls}>
            <Pressable
              style={[styles.actionButton, isAnalyzing && styles.disabledButton]}
              disabled={isAnalyzing}
              onPress={scanScene}
            >
              {isAnalyzing ? (
                <ActivityIndicator color={colors.inkDark} />
              ) : (
                <Text style={styles.actionButtonText}>Leer ahora</Text>
              )}
            </Pressable>

            <Pressable
              style={[styles.actionButton, styles.secondaryButton, isRealtime && styles.stopButton]}
              onPress={toggleRealtime}
            >
              <Text style={styles.actionButtonText}>
                {isRealtime ? "Detener" : fastVisionEnabled ? "Tiempo real YOLO" : "Tiempo real IA"}
              </Text>
            </Pressable>
          </View>

          <View style={styles.utilityControls}>
            <Pressable style={styles.utilityButton} onPress={findKeys}>
              <Text style={styles.utilityButtonText}>Buscar llave</Text>
            </Pressable>
            <Pressable style={styles.utilityButton} onPress={testVoice}>
              <Text style={styles.utilityButtonText}>Probar voz</Text>
            </Pressable>
            <Pressable style={styles.utilityButton} onPress={flipCamera}>
              <Text style={styles.utilityButtonText}>Voltear</Text>
            </Pressable>
          </View>

          <View style={styles.commandControls}>
            <Pressable style={styles.commandButton} onPress={() => runCommand("Sensus quiero ir al bano")}>
              <Text style={styles.commandButtonText}>Sensus baño</Text>
            </Pressable>
            <Pressable style={styles.commandButton} onPress={() => runCommand("Sensus quiero buscar mis llaves")}>
              <Text style={styles.commandButtonText}>Sensus llaves</Text>
            </Pressable>
            <Pressable style={styles.commandButton} onPress={() => runCommand("Sensus emergencia")}>
              <Text style={styles.commandButtonText}>Sensus ayuda</Text>
            </Pressable>
          </View>

          <View style={styles.spatialControls}>
            <Pressable style={styles.spatialButton} onPress={simulateOfficeQr}>
              <Text style={styles.spatialButtonText}>QR oficina</Text>
            </Pressable>
            <Pressable style={styles.spatialButton} onPress={routeToMensBathroom}>
              <Text style={styles.spatialButtonText}>Bano H</Text>
            </Pressable>
            <Pressable style={[styles.spatialButton, styles.emergencyButton]} onPress={emergencyMode}>
              <Text style={styles.spatialButtonText}>Emergencia</Text>
            </Pressable>
          </View>

          <View style={styles.voiceRow}>
            <Text style={styles.voiceText}>Voz</Text>
            <Switch value={voiceEnabled} onValueChange={setVoiceEnabled} />
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

function LoadingScreen({ text }) {
  return (
    <SafeAreaView style={styles.permissionScreen}>
      <ActivityIndicator color={colors.accent} size="large" />
      <Text style={styles.permissionText}>{text}</Text>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  screen: {
    flex: 1,
    padding: 18,
    gap: 12,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  brand: {
    color: colors.ink,
    fontSize: 30,
    fontWeight: "900",
    letterSpacing: 0,
  },
  subtitle: {
    marginTop: 4,
    color: colors.muted,
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0,
  },
  statusPill: {
    maxWidth: 150,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.line,
  },
  statusText: {
    color: colors.ink,
    fontSize: 12,
    fontWeight: "800",
    textAlign: "center",
  },
  cameraPanel: {
    flex: 1,
    minHeight: 270,
    overflow: "hidden",
    borderRadius: 8,
    backgroundColor: "#000",
    borderWidth: 1,
    borderColor: colors.line,
  },
  cameraPreview: {
    flex: 1,
  },
  cameraBadge: {
    position: "absolute",
    left: 10,
    bottom: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.line,
  },
  cameraBadgeText: {
    color: colors.ink,
    fontSize: 12,
    fontWeight: "900",
  },
  bottomScroll: {
    maxHeight: "54%",
  },
  bottomScrollCompact: {
    maxHeight: "32%",
  },
  detectionBox: {
    position: "absolute",
    borderWidth: 3,
    borderRadius: 6,
  },
  detectionBoxLabel: {
    position: "absolute",
    top: -22,
    left: -3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    color: colors.inkDark,
    fontSize: 13,
    fontWeight: "800",
    overflow: "hidden",
  },
  heatmapPip: {
    position: "absolute",
    right: 10,
    top: 10,
    width: "34%",
    aspectRatio: 0.75,
    borderRadius: 10,
    overflow: "hidden",
    borderWidth: 2,
    borderColor: colors.ink,
    backgroundColor: "#000",
  },
  heatmapImage: {
    flex: 1,
  },
  heatmapLegend: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingVertical: 3,
    textAlign: "center",
    color: colors.ink,
    fontSize: 10,
    fontWeight: "700",
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  heatmapToggle: {
    position: "absolute",
    right: 10,
    bottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.glass,
  },
  bottomStack: {
    gap: 12,
    paddingBottom: 10,
  },
  resultPanel: {
    padding: 18,
    borderRadius: 8,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  resultLabel: {
    marginBottom: 8,
    color: colors.accent,
    fontSize: 12,
    fontWeight: "900",
    textTransform: "uppercase",
  },
  resultText: {
    color: colors.ink,
    fontSize: 19,
    fontWeight: "800",
    lineHeight: 25,
  },
  debugPanel: {
    padding: 12,
    borderRadius: 8,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.line,
  },
  debugHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  debugTitle: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: "900",
    textTransform: "uppercase",
  },
  riskBadge: {
    color: colors.ink,
    fontSize: 12,
    fontWeight: "900",
  },
  detectionList: {
    maxHeight: 82,
  },
  detectionText: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 19,
  },
  emptyDetections: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: "700",
  },
  controls: {
    flexDirection: "row",
    gap: 12,
  },
  spatialControls: {
    flexDirection: "row",
    gap: 8,
  },
  utilityControls: {
    flexDirection: "row",
    gap: 8,
  },
  commandControls: {
    flexDirection: "row",
    gap: 8,
  },
  commandButton: {
    flex: 1,
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: "rgba(247, 201, 72, 0.18)",
    borderWidth: 1,
    borderColor: colors.warning,
  },
  commandButtonText: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: "900",
  },
  utilityButton: {
    flex: 1,
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: "rgba(71, 215, 172, 0.22)",
    borderWidth: 1,
    borderColor: colors.accent,
  },
  utilityButtonText: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: "900",
  },
  spatialButton: {
    flex: 1,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.line,
  },
  spatialButtonText: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: "900",
  },
  emergencyButton: {
    backgroundColor: "rgba(255, 107, 107, 0.78)",
  },
  actionButton: {
    flex: 1,
    minHeight: 58,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.accent,
  },
  secondaryButton: {
    backgroundColor: colors.warning,
  },
  stopButton: {
    backgroundColor: colors.danger,
  },
  disabledButton: {
    opacity: 0.65,
  },
  actionButtonText: {
    color: colors.inkDark,
    fontSize: 16,
    fontWeight: "900",
  },
  voiceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.line,
  },
  voiceText: {
    color: colors.ink,
    fontSize: 16,
    fontWeight: "800",
  },
  permissionScreen: {
    flex: 1,
    justifyContent: "center",
    gap: 18,
    padding: 24,
    backgroundColor: colors.bg,
  },
  title: {
    color: colors.ink,
    fontSize: 38,
    fontWeight: "900",
    lineHeight: 42,
  },
  permissionText: {
    color: colors.muted,
    fontSize: 17,
    lineHeight: 24,
  },
  permissionHint: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: "800",
  },
  cameraNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 8,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.line,
  },
  cameraNoticeText: {
    flex: 1,
    color: colors.ink,
    fontSize: 13,
    fontWeight: "800",
  },
  primaryButton: {
    minHeight: 58,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.accent,
  },
  primaryButtonText: {
    color: colors.inkDark,
    fontSize: 17,
    fontWeight: "900",
  },
});
