"""
extraer_frames.py — Saca varios frames de muestra de una sesión.

Uso:
    python extraer_frames.py <sesion_id>          # 6 frames por defecto
    python extraer_frames.py <sesion_id> --n 10

Guarda en: python/frames_calibracion/<sesion_id>/frame_<seg>s.jpg

Pensado para calibrar config_cancha.json: abre el frame donde mejor se vea la
cancha y anota los 4 puntos [x, y] en píxeles de las esquinas.
"""

from __future__ import annotations

import argparse
import os
import sys
import tempfile
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

import certifi as _certifi
os.environ.setdefault("SSL_CERT_FILE", _certifi.where())
os.environ.setdefault("REQUESTS_CA_BUNDLE", _certifi.where())

import cv2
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
    sys.exit("Faltan credenciales de Supabase.")

db = SyncPostgrestClient(
    f"{SUPABASE_URL}/rest/v1",
    headers={"apikey": SUPABASE_KEY, "Authorization": f"Bearer {SUPABASE_KEY}"},
)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sesion_id")
    parser.add_argument("--n", type=int, default=6, help="Cantidad de frames a extraer.")
    args = parser.parse_args()

    res = db.from_("sesion").select("*").eq("id", args.sesion_id).execute()
    if not res.data:
        print("Sesión no encontrada.")
        return 1
    url = res.data[0].get("video_url")
    if not url:
        print("La sesión no tiene video_url.")
        return 1

    out_dir = THIS_DIR / "frames_calibracion" / args.sesion_id
    out_dir.mkdir(parents=True, exist_ok=True)

    tmp = Path(tempfile.mkdtemp(prefix="bs_frames_"))
    video_path = tmp / "video.mp4"

    try:
        print(f"Descargando: {url}")
        opts = {
            "format": "best[height<=720][ext=mp4]/best[ext=mp4]/best",
            "outtmpl": str(video_path),
            "quiet": True,
            "noprogress": True,
            "merge_output_format": "mp4",
        }
        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.download([url])

        cap = cv2.VideoCapture(str(video_path))
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        duracion = total / fps
        print(f"Video {w}x{h} @ {fps:.1f}fps, {duracion:.0f}s. Extrayendo {args.n} frames...")

        for i in range(args.n):
            pct = (0.05 + 0.90 * i / (args.n - 1)) if args.n > 1 else 0.5
            seg = int(duracion * pct)
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(seg * fps))
            ok, frame = cap.read()
            if not ok:
                continue
            path = out_dir / f"frame_{seg:04d}s.jpg"
            cv2.imwrite(str(path), frame)
            print(f"  {path.name}  ({seg}s)")
        cap.release()

        print(f"\nFrames en: {out_dir}")
        print(f"Tamaño de imagen: {w}x{h} px (eje X horizontal, eje Y desde arriba)")
        print("Cuando tengas las 4 esquinas, pásame los [x, y] en este orden:")
        print("  1) esquina superior-izquierda")
        print("  2) esquina superior-derecha")
        print("  3) esquina inferior-derecha")
        print("  4) esquina inferior-izquierda")
        return 0
    finally:
        try:
            video_path.unlink(missing_ok=True)
            tmp.rmdir()
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
