"""
procesar_video.py — Procesa una sesión de BeachStat con IA.

Uso:
    python procesar_video.py <sesion_id>

Lee `sesion.video_url` (link YouTube no listado), descarga con yt-dlp a un archivo
temporal, corre YOLOv8 + ByteTrack para detectar y trackear personas, y un modelo
público de Roboflow para la pelota (via HTTP directo). Detecta contactos (cambios
bruscos en la trayectoria vertical de la pelota) y los escribe en `evento` con
origen='ia'.

Después borra el archivo local y deja la sesión en estado='procesado'.

Variables de entorno (lee `.env` del root del proyecto si existe):
    SUPABASE_URL              o VITE_SUPABASE_URL
    SUPABASE_SERVICE_KEY      o VITE_SUPABASE_ANON_KEY
    ROBOFLOW_API_KEY          (opcional — si falta, no se detecta pelota)
    ROBOFLOW_BALL_MODEL       (default: 'volleyball-tracking/3')

Calibración de cancha (opcional): crear `python/config_cancha.json` con 4 pares
de puntos imagen↔cancha en metros para mapear coordenadas vía homografía:
    {
      "puntos_imagen":   [[x1,y1], [x2,y2], [x3,y3], [x4,y4]],
      "puntos_cancha_m": [[0,0],   [8,0],   [8,16],  [0,16]]
    }
Sin este archivo, las coordenadas se guardan normalizadas 0-1 sobre el frame.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Optional

# Windows console default is cp1252 — fuerza UTF-8 + line buffering para que
# los prints se vean en tiempo real (no acumulados en buffer).
try:
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    sys.stderr.reconfigure(encoding="utf-8", line_buffering=True)
except Exception:
    pass

# Apuntar httpx/requests/urllib3 al bundle de certifi ANTES de importarlos.
# En Windows + Python 3.14, el módulo `ssl` apunta a paths que no existen y la
# verificación de SSL falla al hablarle a Supabase. certifi siempre está al día.
import certifi as _certifi
os.environ.setdefault("SSL_CERT_FILE", _certifi.where())
os.environ.setdefault("REQUESTS_CA_BUNDLE", _certifi.where())

import cv2
import numpy as np
import yt_dlp
from dotenv import load_dotenv
from postgrest import SyncPostgrestClient

from ml_manager import BeachStatML


THIS_DIR = Path(__file__).parent
PROJECT_ROOT = THIS_DIR.parent

# Carga el .env del root del proyecto (con VITE_SUPABASE_*) y el local si existe.
load_dotenv(PROJECT_ROOT / ".env")
load_dotenv(THIS_DIR / ".env", override=True)

SUPABASE_URL = os.environ.get("SUPABASE_URL") or os.environ.get("VITE_SUPABASE_URL")
SUPABASE_KEY = (
    os.environ.get("SUPABASE_SERVICE_KEY")
    or os.environ.get("SUPABASE_KEY")
    or os.environ.get("VITE_SUPABASE_ANON_KEY")
)
ROBOFLOW_API_KEY = os.environ.get("ROBOFLOW_API_KEY")
ROBOFLOW_BALL_MODEL = os.environ.get("ROBOFLOW_BALL_MODEL", "volleyball-tracking/3")

if not SUPABASE_URL or not SUPABASE_KEY:
    sys.exit("Faltan credenciales de Supabase en variables de entorno.")

# Hiperparámetros del procesamiento.
YOLO_MODEL = "yolov8n.pt"   # nano = rápido. yolov8m.pt para más precisión.
FRAME_STRIDE = 3            # 1 de cada N frames. 3 ≈ 10 fps si video es 30fps.
BALL_CONF_THR = 0.30        # umbral de confianza para detección de pelota.
CONTACT_DIST_PX = 90        # distancia máx jugador-pelota en píxeles para asignar evento.
INSERT_BATCH = 50           # cada N eventos acumulados, flush a Supabase (recuperable).

HOMOGRAPHY_FILE = THIS_DIR / "config_cancha.json"

# Thumbnails (crops del jugador al momento del primer contacto de cada track).
# Se guardan en public/thumbs/<sesion_id>/track_<tid>.jpg y los sirve Vite en /thumbs/...
THUMBS_DIR = PROJECT_ROOT / "public" / "thumbs"
THUMB_PAD_PX = 25

# Cliente PostgREST directo (evitamos el wrapper `supabase` para no requerir
# storage3 → pyiceberg, que aún no tiene wheel para Python 3.14).
db = SyncPostgrestClient(
    f"{SUPABASE_URL}/rest/v1",
    headers={
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
    },
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def descargar_video(url: str, dst: Path) -> Path:
    """Descarga un video de YouTube (incluyendo no listados con link directo)."""
    opciones = {
        "format": "best[height<=720][ext=mp4]/best[ext=mp4]/best",
        "outtmpl": str(dst),
        "quiet": True,
        "noprogress": True,
        "merge_output_format": "mp4",
    }
    with yt_dlp.YoutubeDL(opciones) as ydl:
        ydl.download([url])
    return dst


def cargar_homografia() -> Optional[np.ndarray]:
    if not HOMOGRAPHY_FILE.exists():
        return None
    cfg = json.loads(HOMOGRAPHY_FILE.read_text(encoding="utf-8"))
    src = np.array(cfg.get("puntos_imagen", []), dtype=np.float32)
    dst = np.array(cfg.get("puntos_cancha_m", []), dtype=np.float32)
    if len(src) != 4 or len(dst) != 4:
        print("config_cancha.json debe tener 4 puntos en cada lista. Ignorando.")
        return None
    H, _ = cv2.findHomography(src, dst)
    return H


def proyectar(H: Optional[np.ndarray], px: float, py: float, w: int, h: int) -> tuple[float, float]:
    """Devuelve (x, y) en metros si hay homografía, si no normaliza al frame 0-1."""
    if H is None:
        return (px / max(w, 1), py / max(h, 1))
    pt = np.array([[[px, py]]], dtype=np.float32)
    proj = cv2.perspectiveTransform(pt, H)[0][0]
    return (float(proj[0]), float(proj[1]))


class DetectorContacto:
    """Detecta cambios bruscos en la trayectoria vertical de la pelota como 'contacto'."""

    def __init__(self, ventana: int = 6, cooldown_frames: int = 20, magnitud_min: float = 4.0):
        self.historial: list[tuple[int, float, float]] = []  # (frame_idx, x, y)
        self.ultimo = -10**9
        self.ventana = ventana
        self.cooldown = cooldown_frames
        self.magnitud = magnitud_min

    def push(self, frame_idx: int, x: float, y: float) -> bool:
        self.historial.append((frame_idx, x, y))
        if len(self.historial) > self.ventana:
            self.historial.pop(0)
        if frame_idx - self.ultimo < self.cooldown:
            return False
        if len(self.historial) < self.ventana:
            return False
        ys = [p[2] for p in self.historial]
        vys = [ys[i + 1] - ys[i] for i in range(len(ys) - 1)]
        cambios_signo = sum(1 for i in range(len(vys) - 1) if vys[i] * vys[i + 1] < 0)
        if cambios_signo >= 1 and (max(ys) - min(ys)) > self.magnitud:
            self.ultimo = frame_idx
            return True
        return False


def track_y_jugador_mas_cercano(
    posiciones: dict[int, tuple[float, float]],
    bx: float,
    by: float,
    track_to_jugador: dict[int, str],
) -> tuple[Optional[int], Optional[str]]:
    """Devuelve (track_id, jugador_id) del jugador más cercano a la pelota.
    track_id puede no estar en track_to_jugador (jugador_id queda None) pero igual
    se reporta para que la UI de mapeo pueda asignarlo después."""
    if not posiciones:
        return None, None
    mejor_track, mejor_d = None, float("inf")
    for tid, (px, py) in posiciones.items():
        d = ((px - bx) ** 2 + (py - by) ** 2) ** 0.5
        if d < mejor_d:
            mejor_track, mejor_d = tid, d
    if mejor_d > CONTACT_DIST_PX:
        return None, None
    return mejor_track, track_to_jugador.get(mejor_track)


def actualizar_estado(sesion_id: str, estado: str) -> None:
    db.from_("sesion").update({"estado": estado}).eq("id", sesion_id).execute()


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sesion_id", help="UUID de la sesión a procesar")
    parser.add_argument("--max-frames", type=int, default=0,
                        help="Si >0, procesa solo los primeros N frames (smoke test).")
    args = parser.parse_args()

    # 1. Cargar sesión y etiquetas existentes.
    sesion_res = db.from_("sesion").select("*").eq("id", args.sesion_id).execute()
    sesion = sesion_res.data[0] if sesion_res.data else None
    if not sesion:
        print(f"Sesión {args.sesion_id} no encontrada.")
        return 1
    if not sesion.get("video_url"):
        print("La sesión no tiene video_url.")
        return 1

    etiquetas_res = db.from_("etiqueta_jugador").select("*").eq("sesion_id", args.sesion_id).execute()
    etiquetas = etiquetas_res.data or []
    track_to_jugador: dict[int, str] = {
        e["track_id"]: e["jugador_id"] for e in etiquetas if e.get("track_id") is not None
    }
    if not track_to_jugador:
        print("No hay mapeo track_id → jugador. Los eventos quedarán con jugador_id=null.")

    # 2. Limpiar eventos de IA previos para esta sesión (re-runs idempotentes).
    db.from_("evento").delete().eq("sesion_id", args.sesion_id).eq("origen", "ia").execute()

    # 2.b. Preparar carpeta de thumbnails y limpiar las antiguas (re-runs idempotentes).
    thumbs_dir = THUMBS_DIR / args.sesion_id
    thumbs_dir.mkdir(parents=True, exist_ok=True)
    for f in thumbs_dir.glob("track_*.jpg"):
        try:
            f.unlink()
        except OSError:
            pass

    # 3. Marcar como procesando.
    actualizar_estado(args.sesion_id, "procesando")

    # 3. Descargar video a directorio temporal.
    tmpdir = Path(tempfile.mkdtemp(prefix="beachstat_"))
    video_path = tmpdir / "video.mp4"

    try:
        print(f"Descargando: {sesion['video_url']}")
        try:
            descargar_video(sesion["video_url"], video_path)
        except Exception as e:
            print(f"Error al descargar: {e}")
            actualizar_estado(args.sesion_id, "subido")
            return 1

        # 4. Cargar modelos. BeachStatML concentra YOLO+ByteTrack y Roboflow;
        # el import de ultralytics es tardío (dentro de load_models).
        print("Cargando YOLOv8...")
        ml = BeachStatML(
            yolo_model=YOLO_MODEL,
            roboflow_api_key=ROBOFLOW_API_KEY,
            roboflow_ball_model=ROBOFLOW_BALL_MODEL,
            ball_conf_thr=BALL_CONF_THR,
        ).load_models()

        if not ROBOFLOW_API_KEY:
            print("ROBOFLOW_API_KEY no seteada — la pelota no se detectará en este run.")

        H = cargar_homografia()
        if H is None:
            print("Sin config_cancha.json — coordenadas se guardarán normalizadas 0-1.")

        # 5. Procesar frames.
        cap = cv2.VideoCapture(str(video_path))
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        print(f"Video: {width}x{height} @ {fps:.1f}fps, {total} frames")

        detector = DetectorContacto()
        eventos: list[dict] = []
        pos_jugadores: dict[int, tuple[float, float]] = {}
        bboxes_jugadores: dict[int, tuple[float, float, float, float]] = {}  # xywh por track
        tracks_con_thumb: set[int] = set()

        frame_idx = 0
        procesados = 0
        t_inicio = time.time()
        ultimo_log_wall = t_inicio
        fallos_roboflow_seguidos = 0
        MAX_FALLOS_ROBOFLOW = 5
        try:
            while True:
                if args.max_frames and frame_idx >= args.max_frames:
                    print(f"  ...alcanzado --max-frames={args.max_frames}, detengo.")
                    break
                ok, frame = cap.read()
                if not ok:
                    break
                if frame_idx % FRAME_STRIDE != 0:
                    frame_idx += 1
                    continue

                # Trackeo de personas con ByteTrack. Si el frame no produce
                # tracks (None), se mantienen las posiciones del frame anterior.
                jugadores = ml.detect_players(frame)
                if jugadores is not None:
                    pos_jugadores = {tid: j["pies"] for tid, j in jugadores.items()}
                    bboxes_jugadores = {tid: j["bbox"] for tid, j in jugadores.items()}

                # Pelota.
                pelota, rf_ok = ml.detect_ball(frame)
                if rf_ok:
                    fallos_roboflow_seguidos = 0
                else:
                    fallos_roboflow_seguidos += 1
                    if fallos_roboflow_seguidos >= MAX_FALLOS_ROBOFLOW:
                        raise RuntimeError(
                            f"{MAX_FALLOS_ROBOFLOW} fallos seguidos a Roboflow — abortando."
                        )
                if pelota is not None:
                    bx, by = pelota
                    if detector.push(frame_idx, bx, by):
                        ts = frame_idx / fps
                        tid_cercano, jid = track_y_jugador_mas_cercano(
                            pos_jugadores, bx, by, track_to_jugador
                        )
                        # Primer contacto de este track: guardar crop del jugador para la UI de mapeo.
                        if (tid_cercano is not None
                                and tid_cercano not in tracks_con_thumb
                                and tid_cercano in bboxes_jugadores):
                            tcx, tcy, tw, th = bboxes_jugadores[tid_cercano]
                            x1 = max(0, int(tcx - tw / 2) - THUMB_PAD_PX)
                            y1 = max(0, int(tcy - th / 2) - THUMB_PAD_PX)
                            x2 = min(width,  int(tcx + tw / 2) + THUMB_PAD_PX)
                            y2 = min(height, int(tcy + th / 2) + THUMB_PAD_PX)
                            crop = frame[y1:y2, x1:x2]
                            if crop.size > 0:
                                cv2.imwrite(str(thumbs_dir / f"track_{tid_cercano}.jpg"), crop)
                                tracks_con_thumb.add(tid_cercano)
                        cx, cy = proyectar(H, bx, by, width, height)
                        eventos.append({
                            "sesion_id": args.sesion_id,
                            "jugador_id": jid,
                            "track_id": tid_cercano,
                            "tipo_accion": "contacto",
                            "subtipo": None,
                            "resultado": None,
                            "cancha_x": round(cx, 4),
                            "cancha_y": round(cy, 4),
                            "timestamp_seg": round(ts, 2),
                            "origen": "ia",
                        })
                        # Flush incremental: si el proceso muere/se mata, no se pierde lo ya detectado.
                        if len(eventos) >= INSERT_BATCH:
                            db.from_("evento").insert(eventos).execute()
                            print(f"  [+{len(eventos)} eventos insertados, total acum]")
                            eventos = []

                procesados += 1
                # Log cada 60s de wall-clock para confirmar que sigue avanzando.
                ahora = time.time()
                if ahora - ultimo_log_wall >= 60:
                    ultimo_log_wall = ahora
                    pct = 100 * frame_idx / total if total > 0 else 0
                    elapsed = int(ahora - t_inicio)
                    fps_real = procesados / max(1, ahora - t_inicio)
                    print(
                        f"  [t+{elapsed}s] frame {frame_idx}/{total} ({pct:.1f}%) — "
                        f"{len(eventos)} eventos, {fps_real:.1f} f/s real"
                    )

                frame_idx += 1
        finally:
            cap.release()

        # 6. Insertar eventos restantes (los acumulados después del último flush).
        if eventos:
            print(f"Insertando {len(eventos)} eventos restantes...")
            BATCH = 200
            for i in range(0, len(eventos), BATCH):
                db.from_("evento").insert(eventos[i:i + BATCH]).execute()

        # 7. Marcar sesión como procesada.
        actualizar_estado(args.sesion_id, "procesado")
        print("Listo.")
        return 0

    except Exception as e:
        # Si crashea a mitad de procesamiento, no dejar la sesión colgada en 'procesando'.
        print(f"Error en procesamiento: {e}")
        actualizar_estado(args.sesion_id, "subido")
        raise

    finally:
        # 8. Limpiar archivos temporales.
        try:
            video_path.unlink(missing_ok=True)
            tmpdir.rmdir()
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
