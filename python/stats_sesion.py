"""
stats_sesion.py — Imprime un resumen de los eventos detectados por IA en una sesión.

Uso:
    python stats_sesion.py <sesion_id>
"""

from __future__ import annotations

import argparse
import os
import sys
from collections import Counter

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

import certifi as _certifi
os.environ.setdefault("SSL_CERT_FILE", _certifi.where())
os.environ.setdefault("REQUESTS_CA_BUNDLE", _certifi.where())

from dotenv import load_dotenv
from pathlib import Path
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
    args = parser.parse_args()

    sesion = db.from_("sesion").select("*").eq("id", args.sesion_id).execute().data
    if not sesion:
        print("Sesión no encontrada.")
        return 1
    s = sesion[0]
    print(f"Sesión {args.sesion_id}  fecha={s.get('fecha')}  estado={s.get('estado')}")

    evs = db.from_("evento").select("*").eq("sesion_id", args.sesion_id).execute().data or []
    print(f"\nTotal eventos: {len(evs)}")
    if not evs:
        return 0

    ia = [e for e in evs if e.get("origen") == "ia"]
    manual = [e for e in evs if e.get("origen") != "ia"]
    print(f"  IA:      {len(ia)}")
    print(f"  Manual:  {len(manual)}")

    tracks = Counter(e.get("track_id") for e in evs if e.get("track_id") is not None)
    print(f"\nTracks únicos con eventos: {len(tracks)}")
    if tracks:
        print(f"{'track_id':>10} {'eventos':>10}")
        for tid, n in sorted(tracks.items(), key=lambda kv: -kv[1]):
            print(f"{tid:>10} {n:>10}")

    sin_jugador = sum(1 for e in evs if e.get("jugador_id") is None)
    con_jugador = len(evs) - sin_jugador
    print(f"\nEventos con jugador_id asignado:  {con_jugador}")
    print(f"Eventos con jugador_id = NULL:    {sin_jugador}")

    sin_track = sum(1 for e in evs if e.get("track_id") is None)
    if sin_track:
        print(f"Eventos con track_id = NULL:      {sin_track}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
