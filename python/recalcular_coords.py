"""
recalcular_coords.py — Re-proyecta (cancha_x, cancha_y) de eventos existentes
a una nueva homografía, sin re-procesar el video.

Idea: si los eventos guardan (xm, ym) = H_vieja(pixel_xy), entonces
    (xn, yn) = H_nueva(pixel_xy) = H_nueva · H_vieja^-1 · (xm, ym)
La composición H_nueva · H_vieja^-1 es otra homografía 3x3.

Uso:
    python recalcular_coords.py --sesion <id> \
        --from python/config_cancha_anterior.json \
        --to   python/config_cancha.json

Por seguridad, primero hace un dry-run mostrando 10 ejemplos y rangos antes/
después. Confirma con --aplicar para escribir en BD.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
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
import numpy as np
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


def cargar_H(path: Path) -> np.ndarray:
    cfg = json.loads(path.read_text(encoding="utf-8"))
    src = np.array(cfg["puntos_imagen"], dtype=np.float32)
    dst = np.array(cfg["puntos_cancha_m"], dtype=np.float32)
    if len(src) != 4 or len(dst) != 4:
        sys.exit(f"{path}: deben ser 4 puntos en cada lista.")
    H, _ = cv2.findHomography(src, dst)
    if H is None:
        sys.exit(f"{path}: findHomography devolvió None.")
    return H


def transformar(T: np.ndarray, x: float, y: float) -> tuple[float, float]:
    p = T @ np.array([x, y, 1.0], dtype=np.float64)
    w = p[2] if p[2] != 0 else 1e-9
    return float(p[0] / w), float(p[1] / w)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--sesion", required=True)
    p.add_argument("--from", dest="src", required=True, help="config_cancha viejo (H_vieja)")
    p.add_argument("--to",   dest="dst", required=True, help="config_cancha nuevo (H_nueva)")
    p.add_argument("--aplicar", action="store_true", help="Escribir en BD. Sin esto, solo dry-run.")
    args = p.parse_args()

    H_old = cargar_H(Path(args.src))
    H_new = cargar_H(Path(args.dst))
    T = H_new @ np.linalg.inv(H_old)
    print(f"T = H_nueva · H_vieja^-1:\n{T}\n")

    res = (db.from_("evento")
             .select("id, cancha_x, cancha_y")
             .eq("sesion_id", args.sesion)
             .execute())
    evs = [e for e in (res.data or []) if e.get("cancha_x") is not None and e.get("cancha_y") is not None]
    print(f"Eventos con coords: {len(evs)}")
    if not evs:
        return 0

    xs_old = [e["cancha_x"] for e in evs]
    ys_old = [e["cancha_y"] for e in evs]
    nuevos = [(e["id"], *transformar(T, e["cancha_x"], e["cancha_y"])) for e in evs]
    xs_new = [n[1] for n in nuevos]
    ys_new = [n[2] for n in nuevos]

    def stats(name, vs):
        print(f"  {name}: min={min(vs):8.3f}  max={max(vs):8.3f}  mean={sum(vs)/len(vs):8.3f}")

    print("\nANTES:")
    stats("cancha_x", xs_old)
    stats("cancha_y", ys_old)
    print("DESPUÉS:")
    stats("cancha_x", xs_new)
    stats("cancha_y", ys_new)

    print("\n10 ejemplos:")
    for i, (eid, xn, yn) in enumerate(nuevos[:10]):
        xo, yo = evs[i]["cancha_x"], evs[i]["cancha_y"]
        print(f"  {eid}  ({xo:7.2f}, {yo:7.2f}) → ({xn:6.2f}, {yn:6.2f})")

    if not args.aplicar:
        print("\n[dry-run] Volvé a correr con --aplicar para escribir en BD.")
        return 0

    print(f"\nAplicando UPDATE a {len(nuevos)} eventos...")
    for eid, xn, yn in nuevos:
        db.from_("evento").update({"cancha_x": xn, "cancha_y": yn}).eq("id", eid).execute()
    print("OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
