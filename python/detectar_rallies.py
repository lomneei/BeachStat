"""
detectar_rallies.py — Detecta rallies (segmentos de juego activo) en una sesión.

Uso:
    python detectar_rallies.py <sesion_id>
    python detectar_rallies.py <sesion_id> --max-segundos 120   # smoke test

Combina 3 señales por segundo de video, con score ponderado:

    S1  frame diff global (grayscale)                  peso 0.20
    S2  frame diff dentro de zona cancha               peso 0.30
    S3  YOLO: >=4 personas separadas y en cancha       peso 0.50

Score >= 0.6 sostenido durante >=3 segundos consecutivos (con gaps <=2s
permitidos dentro del rally) = rally activo. Padding de +-1s alrededor.

Borra rallies anteriores de la sesión y los reemplaza.

Requisito opcional:
    config_cancha.json — sin él, S2 queda en 0 y S3 no filtra por cancha.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Optional

# Windows console default es cp1252 — fuerza UTF-8 para flechas/acentos.
try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

# Apunta requests/httpx al bundle de certifi (mismo motivo que procesar_video.py).
import certifi as _certifi
os.environ.setdefault("SSL_CERT_FILE", _certifi.where())
os.environ.setdefault("REQUESTS_CA_BUNDLE", _certifi.where())

import cv2
import numpy as np
import yt_dlp
from dotenv import load_dotenv
from postgrest import SyncPostgrestClient


THIS_DIR = Path(__file__).parent
PROJECT_ROOT = THIS_DIR.parent

load_dotenv(PROJECT_ROOT / ".env")
load_dotenv(THIS_DIR / ".env", override=True)

SUPABASE_URL = os.environ.get("SUPABASE_URL") or os.environ.get("VITE_SUPABASE_URL")
SUPABASE_KEY = (
    os.environ.get("SUPABASE_SERVICE_KEY")
    or os.environ.get("SUPABASE_KEY")
    or os.environ.get("VITE_SUPABASE_ANON_KEY")
)

if not SUPABASE_URL or not SUPABASE_KEY:
    sys.exit("Faltan credenciales de Supabase en variables de entorno.")

YOLO_MODEL = "yolov8n.pt"
HOMOGRAPHY_FILE = THIS_DIR / "config_cancha.json"

# Pesos del score combinado (suman 1.0).
PESOS = {"s1": 0.20, "s2": 0.30, "s3": 0.50}

# Umbrales y parámetros de la segmentación.
SCORE_UMBRAL = 0.50        # score por segundo para considerarlo "activo"
MIN_RALLY_S = 3            # segundos consecutivos mínimos para constituir rally
MAX_GAP_S = 2              # segundos inactivos permitidos dentro de un rally
PAD_S = 1                  # padding +/- alrededor del rally
DIST_MIN_PERSONAS_PX = 50    # distancia mínima entre personas para considerarlas separadas
NORM_DIFF = 30.0             # divisor de magnitud frame diff para normalizar a [0, 1]
S3_DENOMINADOR = 3           # n personas separadas+en-cancha+en-movimiento para S3=1.0
S3_DESPLAZA_MIN_PX = 18      # bbox se desplaza esto vs frame anterior = "se mueve"
S3_ABSDIFF_FUERTE = 60.0     # OR: absdiff dentro del bbox tan alto = movimiento explosivo
S3_GATE = 0.5                # si S3 < esto, score=0 (evita falsos por ruido de cámara)
SUAVIZADO_S = 1              # ventana media móvil sobre score (1 = sin suavizado)

db = SyncPostgrestClient(
    f"{SUPABASE_URL}/rest/v1",
    headers={
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
    },
)


# ---------------------------------------------------------------------------
# Helpers IO
# ---------------------------------------------------------------------------

def descargar_video(url: str, dst: Path) -> Path:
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


def cargar_poligono_cancha() -> Optional[np.ndarray]:
    """Polígono para máscara/filtro de cancha. Prefiere area_cancha_imagen
    (cancha completa estimada) sobre puntos_imagen (solo media cancha, usado
    para homografía precisa)."""
    if not HOMOGRAPHY_FILE.exists():
        return None
    cfg = json.loads(HOMOGRAPHY_FILE.read_text(encoding="utf-8"))
    pts = cfg.get("area_cancha_imagen") or cfg.get("puntos_imagen", [])
    if len(pts) < 3:
        return None
    return np.array(pts, dtype=np.int32)


def crear_mascara(poligono: np.ndarray, h: int, w: int) -> np.ndarray:
    mask = np.zeros((h, w), dtype=np.uint8)
    cv2.fillPoly(mask, [poligono], 255)
    return mask


def punto_en_poligono(p: tuple[float, float], poligono: np.ndarray) -> bool:
    return cv2.pointPolygonTest(poligono, p, False) >= 0


# ---------------------------------------------------------------------------
# Señales
# ---------------------------------------------------------------------------

def calcular_score(s1: float, s2: float, s3: float) -> float:
    """Score combinado con gate sobre S3: sin presencia activa en cancha,
    cualquier movimiento global se descarta como ruido (mano frente cámara,
    sombras, paneo, etc)."""
    if s3 < S3_GATE:
        return 0.0
    return PESOS["s1"] * s1 + PESOS["s2"] * s2 + PESOS["s3"] * s3


def diff_normalizado(gray, prev_gray, mask: Optional[np.ndarray] = None) -> float:
    if prev_gray is None:
        return 0.0
    diff = cv2.absdiff(gray, prev_gray)
    if mask is not None:
        diff = cv2.bitwise_and(diff, diff, mask=mask)
        n = int(cv2.countNonZero(mask))
        if n == 0:
            return 0.0
        magnitud = float(diff.sum()) / n
    else:
        magnitud = float(diff.mean())
    return min(1.0, magnitud / NORM_DIFF)


def calcular_s3(frame, gray, prev_gray, prev_centros_bbox, person_model,
                poligono: Optional[np.ndarray]) -> tuple[float, list[tuple[float, float]]]:
    """S3: cuantos jugadores SEPARADOS, EN CANCHA y EN MOVIMIENTO hay.
    Movimiento se mide como:
      - bbox se desplazó >= S3_DESPLAZA_MIN_PX vs el bbox más cercano del frame
        anterior (nearest neighbor), O BIEN
      - absdiff dentro del bbox >= S3_ABSDIFF_FUERTE (acción explosiva sin
        desplazamiento — saque, salto en el lugar, etc).
    Esto elimina falsos positivos por presencia durante tiempos muertos.
    Retorna (s3, centros_bbox_actuales) para mantener estado entre frames."""
    result = person_model(source=frame, classes=[0], verbose=False)
    if not result or result[0].boxes is None or len(result[0].boxes) == 0:
        return 0.0, []
    xywh = result[0].boxes.xywh.cpu().numpy()
    centros_pies = [(float(b[0]), float(b[1] + b[3] / 2)) for b in xywh]
    centros_bbox = [(float(b[0]), float(b[1])) for b in xywh]

    candidatos = 0
    for i, (cp, cb, b) in enumerate(zip(centros_pies, centros_bbox, xywh)):
        if poligono is not None and not punto_en_poligono(cp, poligono):
            continue
        separada = all(
            ((cp[0] - c2[0]) ** 2 + (cp[1] - c2[1]) ** 2) ** 0.5 > DIST_MIN_PERSONAS_PX
            for j, c2 in enumerate(centros_pies) if i != j
        )
        if not separada:
            continue
        # Movimiento: desplazamiento vs nearest neighbor del frame anterior
        desplazamiento = float("inf")
        if prev_centros_bbox:
            desplazamiento = min(
                ((cb[0] - pc[0]) ** 2 + (cb[1] - pc[1]) ** 2) ** 0.5
                for pc in prev_centros_bbox
            )
        # OR: absdiff explosivo dentro del bbox
        absdiff_bbox = 0.0
        if prev_gray is not None:
            cx, cy, bw, bh = b
            x1 = max(0, int(cx - bw / 2)); y1 = max(0, int(cy - bh / 2))
            x2 = min(gray.shape[1], int(cx + bw / 2)); y2 = min(gray.shape[0], int(cy + bh / 2))
            if x2 > x1 and y2 > y1:
                absdiff_bbox = float(cv2.absdiff(gray[y1:y2, x1:x2], prev_gray[y1:y2, x1:x2]).mean())
        se_mueve = (desplazamiento >= S3_DESPLAZA_MIN_PX) or (absdiff_bbox >= S3_ABSDIFF_FUERTE)
        if se_mueve:
            candidatos += 1
    return min(1.0, candidatos / float(S3_DENOMINADOR)), centros_bbox


# ---------------------------------------------------------------------------
# Segmentación
# ---------------------------------------------------------------------------

def agrupar_segmentos(scores: list[float]) -> list[tuple[int, int]]:
    """Devuelve [(inicio_seg, fin_seg)] no-solapados, con padding aplicado."""
    activos = [s >= SCORE_UMBRAL for s in scores]
    crudos: list[tuple[int, int]] = []
    inicio = None
    inactivos = 0
    for seg, act in enumerate(activos):
        if act:
            if inicio is None:
                inicio = seg
            inactivos = 0
        else:
            if inicio is not None:
                inactivos += 1
                if inactivos > MAX_GAP_S:
                    fin = seg - inactivos + 1
                    if fin - inicio >= MIN_RALLY_S:
                        crudos.append((inicio, fin))
                    inicio = None
                    inactivos = 0
    if inicio is not None:
        fin = len(activos) - inactivos
        if fin - inicio >= MIN_RALLY_S:
            crudos.append((inicio, fin))

    # Padding y merge si solapan.
    out: list[tuple[int, int]] = []
    for ini, fin in crudos:
        ini_p = max(0, ini - PAD_S)
        fin_p = min(len(scores), fin + PAD_S)
        if out and ini_p <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], fin_p))
        else:
            out.append((ini_p, fin_p))
    return out


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sesion_id", help="UUID de la sesión a analizar")
    parser.add_argument("--max-segundos", type=int, default=0,
                        help="Si >0, analiza solo los primeros N segundos (smoke).")
    args = parser.parse_args()

    sesion_res = db.from_("sesion").select("*").eq("id", args.sesion_id).execute()
    sesion = sesion_res.data[0] if sesion_res.data else None
    if not sesion or not sesion.get("video_url"):
        print("Sesión no encontrada o sin video_url.")
        return 1

    # Borrar rallies viejos (idempotente). Eventos quedan con rally_id=NULL por la FK.
    db.from_("rally").delete().eq("sesion_id", args.sesion_id).execute()

    tmpdir = Path(tempfile.mkdtemp(prefix="beachstat_rally_"))
    video_path = tmpdir / "video.mp4"

    try:
        print(f"Descargando: {sesion['video_url']}")
        descargar_video(sesion["video_url"], video_path)

        cap = cv2.VideoCapture(str(video_path))
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        duracion = int(total / fps) if fps > 0 else 0
        if args.max_segundos > 0:
            duracion = min(duracion, args.max_segundos)
        print(f"Video: {width}x{height} @ {fps:.1f}fps, {duracion}s a analizar.")

        poligono = cargar_poligono_cancha()
        if poligono is None:
            print("  Sin config_cancha.json — S2 será 0 y S3 no filtrará por cancha.")
        mascara = crear_mascara(poligono, height, width) if poligono is not None else None

        print("Cargando YOLOv8...")
        from ultralytics import YOLO
        person_model = YOLO(YOLO_MODEL)

        # 1 muestra por segundo.
        senales: list[dict] = []
        prev_gray = None
        prev_centros_bbox: list[tuple[float, float]] = []
        for seg in range(duracion):
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(seg * fps))
            ok, frame = cap.read()
            if not ok:
                senales.append({"seg": seg, "s1": 0.0, "s2": 0.0, "s3": 0.0, "score": 0.0})
                continue

            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            s1 = diff_normalizado(gray, prev_gray)
            s2 = diff_normalizado(gray, prev_gray, mascara) if mascara is not None else 0.0
            s3, prev_centros_bbox = calcular_s3(
                frame, gray, prev_gray, prev_centros_bbox, person_model, poligono
            )

            score = calcular_score(s1, s2, s3)
            senales.append({"seg": seg, "s1": s1, "s2": s2, "s3": s3, "score": score})

            if seg % 10 == 0 and duracion > 0:
                pct = 100 * (seg + 1) / duracion
                print(
                    f"  ...{seg + 1}/{duracion}s ({pct:.0f}%) "
                    f"s1={s1:.2f} s2={s2:.2f} s3={s3:.2f} score={score:.2f}"
                )
            prev_gray = gray
        cap.release()

        scores_crudos = [s["score"] for s in senales]
        if SUAVIZADO_S <= 1 or len(scores_crudos) < SUAVIZADO_S:
            scores = list(scores_crudos)
        else:
            h_izq = SUAVIZADO_S // 2
            h_der = SUAVIZADO_S - 1 - h_izq
            scores = [
                float(np.mean(scores_crudos[max(0, i - h_izq):min(len(scores_crudos), i + h_der + 1)]))
                for i in range(len(scores_crudos))
            ]

        if scores:
            arr = np.array(scores)
            arr_crudo = np.array(scores_crudos)
            print(
                f"\nStats score crudo:     max={arr_crudo.max():.2f} p90={np.percentile(arr_crudo,90):.2f} "
                f"p75={np.percentile(arr_crudo,75):.2f} mean={arr_crudo.mean():.2f}"
            )
            print(
                f"Stats score suavizado: max={arr.max():.2f} p90={np.percentile(arr,90):.2f} "
                f"p75={np.percentile(arr,75):.2f} mean={arr.mean():.2f}"
            )
            for u in (0.6, 0.5, 0.4, 0.3):
                n = int((arr >= u).sum())
                print(f"  Segundos suavizados con score >= {u:.1f}: {n}/{len(scores)} ({100*n/len(scores):.0f}%)")
        segmentos = agrupar_segmentos(scores)
        print(f"\n{len(segmentos)} rallies detectados:")
        for i, (ini, fin) in enumerate(segmentos, 1):
            print(f"  Rally {i}: {ini}s → {fin}s ({fin - ini}s)")

        if segmentos:
            filas = [
                {
                    "sesion_id": args.sesion_id,
                    "indice": i + 1,
                    "inicio_seg": float(ini),
                    "fin_seg": float(fin),
                }
                for i, (ini, fin) in enumerate(segmentos)
            ]
            db.from_("rally").insert(filas).execute()
            print(f"Insertados {len(filas)} rallies en Supabase.")
        else:
            print("Sin rallies que insertar.")

        return 0

    finally:
        try:
            video_path.unlink(missing_ok=True)
            tmpdir.rmdir()
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
