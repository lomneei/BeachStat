"""
debug_rallies.py — Diagnóstica los rallies detectados de una sesión.

Para cada rally en `rally` (sesion_id), imprime S1/S2/S3/score por segundo y
guarda el frame del peak en python/debug_rallies/<sesion_id>/. Sobre el frame
dibuja el polígono de cancha y los bboxes que YOLO contó como "personas
separadas en cancha" (los que entran al S3).

Uso:
    python debug_rallies.py <sesion_id>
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
import numpy as np

from detectar_rallies import (
    DIST_MIN_PERSONAS_PX,
    PESOS,
    S3_ABSDIFF_FUERTE,
    S3_DENOMINADOR,
    S3_DESPLAZA_MIN_PX,
    THIS_DIR,
    YOLO_MODEL,
    calcular_score,
    cargar_poligono_cancha,
    crear_mascara,
    db,
    descargar_video,
    diff_normalizado,
    punto_en_poligono,
)


def detectar_personas_anotadas(frame, gray, prev_gray, prev_centros_bbox,
                                person_model, poligono):
    """Replica calcular_s3 devolviendo info por bbox para debug."""
    result = person_model(source=frame, classes=[0], verbose=False)
    if not result or result[0].boxes is None or len(result[0].boxes) == 0:
        return [], 0.0, []
    xywh = result[0].boxes.xywh.cpu().numpy()
    centros_pies = [(float(b[0]), float(b[1] + b[3] / 2)) for b in xywh]
    centros_bbox = [(float(b[0]), float(b[1])) for b in xywh]

    info = []  # (xywh, cp, cuenta, en_cancha, separada, se_mueve, desplaz, absdiff)
    for i, (cp, cb, b) in enumerate(zip(centros_pies, centros_bbox, xywh)):
        en_cancha = poligono is None or punto_en_poligono(cp, poligono)
        separada = all(
            ((cp[0] - c2[0]) ** 2 + (cp[1] - c2[1]) ** 2) ** 0.5 > DIST_MIN_PERSONAS_PX
            for j, c2 in enumerate(centros_pies) if i != j
        )
        desplaz = float("inf")
        if prev_centros_bbox:
            desplaz = min(
                ((cb[0] - pc[0]) ** 2 + (cb[1] - pc[1]) ** 2) ** 0.5
                for pc in prev_centros_bbox
            )
        absdiff = 0.0
        if prev_gray is not None:
            cx, cy, bw, bh = b
            x1 = max(0, int(cx - bw / 2)); y1 = max(0, int(cy - bh / 2))
            x2 = min(gray.shape[1], int(cx + bw / 2)); y2 = min(gray.shape[0], int(cy + bh / 2))
            if x2 > x1 and y2 > y1:
                absdiff = float(cv2.absdiff(gray[y1:y2, x1:x2], prev_gray[y1:y2, x1:x2]).mean())
        se_mueve = (desplaz >= S3_DESPLAZA_MIN_PX) or (absdiff >= S3_ABSDIFF_FUERTE)
        cuenta = en_cancha and separada and se_mueve
        info.append((b, cp, cuenta, en_cancha, separada, se_mueve, desplaz, absdiff))

    candidatos = sum(1 for _, _, c, _, _, _, _, _ in info if c)
    s3 = min(1.0, candidatos / float(S3_DENOMINADOR))
    return info, s3, centros_bbox


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sesion_id")
    args = parser.parse_args()

    sesion_res = db.from_("sesion").select("*").eq("id", args.sesion_id).execute()
    if not sesion_res.data:
        print("Sesión no encontrada.")
        return 1
    sesion = sesion_res.data[0]

    rallies_res = (
        db.from_("rally").select("*").eq("sesion_id", args.sesion_id)
        .order("indice", desc=False).execute()
    )
    rallies = rallies_res.data or []
    if not rallies:
        print("No hay rallies en BD para esta sesión.")
        return 1

    out_dir = THIS_DIR / "debug_rallies" / args.sesion_id
    out_dir.mkdir(parents=True, exist_ok=True)

    tmp = Path(tempfile.mkdtemp(prefix="bs_debug_"))
    video_path = tmp / "video.mp4"

    try:
        print(f"Descargando: {sesion['video_url']}")
        descargar_video(sesion["video_url"], video_path)

        cap = cv2.VideoCapture(str(video_path))
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

        poligono = cargar_poligono_cancha()
        mascara = crear_mascara(poligono, h, w) if poligono is not None else None

        print("Cargando YOLOv8...")
        from ultralytics import YOLO
        person_model = YOLO(YOLO_MODEL)

        for r in rallies:
            ini = int(float(r["inicio_seg"]))
            fin = int(float(r["fin_seg"]))
            indice = r["indice"]
            print(f"\n=== Rally {indice}: {ini}s → {fin}s ===")
            print(f"{'seg':>5} {'s1':>6} {'s2':>6} {'s3':>6} {'score':>6}  notas")

            # Leer un frame inmediatamente anterior para que S1/S2 tengan prev_gray.
            prev_seg = max(0, ini - 1)
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(prev_seg * fps))
            ok_prev, frame_prev = cap.read()
            prev_gray = cv2.cvtColor(frame_prev, cv2.COLOR_BGR2GRAY) if ok_prev else None
            prev_centros_bbox: list[tuple[float, float]] = []

            peak_seg = ini
            peak_score = -1.0
            peak_frame = None
            peak_info = []

            for seg in range(ini, fin + 1):
                cap.set(cv2.CAP_PROP_POS_FRAMES, int(seg * fps))
                ok, frame = cap.read()
                if not ok:
                    print(f"{seg:>5}    no se pudo leer frame")
                    continue
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                s1 = diff_normalizado(gray, prev_gray)
                s2 = diff_normalizado(gray, prev_gray, mascara) if mascara is not None else 0.0
                info, s3, prev_centros_bbox = detectar_personas_anotadas(
                    frame, gray, prev_gray, prev_centros_bbox, person_model, poligono
                )
                score = calcular_score(s1, s2, s3)

                n_total = len(info)
                n_cuentan = sum(1 for _, _, c, _, _, _, _, _ in info if c)
                desplaz_list = sorted([d if d != float("inf") else 999 for _, _, _, _, _, _, d, _ in info], reverse=True)
                desplaz_str = " ".join(f"{d:.0f}" for d in desplaz_list)
                print(
                    f"{seg:>5} {s1:>6.2f} {s2:>6.2f} {s3:>6.2f} {score:>6.2f}  "
                    f"personas: {n_total} ({n_cuentan} cuentan)  desplaz: [{desplaz_str}]"
                )

                if score > peak_score:
                    peak_score = score
                    peak_seg = seg
                    peak_frame = frame.copy()
                    peak_info = info
                prev_gray = gray

            if peak_frame is not None:
                vis = peak_frame.copy()
                if poligono is not None:
                    cv2.polylines(vis, [poligono], True, (0, 255, 0), 2)
                for b, c1, cuenta, en_cancha, separada, se_mueve, desplaz, _ in peak_info:
                    cx, cy, bw, bh = b
                    x1 = int(cx - bw / 2); y1 = int(cy - bh / 2)
                    x2 = int(cx + bw / 2); y2 = int(cy + bh / 2)
                    color = (0, 255, 0) if cuenta else (0, 0, 255)
                    cv2.rectangle(vis, (x1, y1), (x2, y2), color, 1)
                    if cuenta:
                        etq = "OK"
                    elif not en_cancha:
                        etq = "fuera"
                    elif not separada:
                        etq = "junta"
                    else:
                        etq = "parada"
                    cv2.putText(vis, etq, (x1, max(10, y1 - 4)),
                                cv2.FONT_HERSHEY_SIMPLEX, 0.4, color, 1)
                cv2.rectangle(vis, (0, 0), (w, 22), (0, 0, 0), -1)
                cv2.putText(
                    vis, f"Rally {indice} peak={peak_seg}s score={peak_score:.2f}",
                    (8, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1
                )
                out_path = out_dir / f"rally_{indice}_peak_{peak_seg}s.jpg"
                cv2.imwrite(str(out_path), vis)
                print(f"  peak={peak_seg}s, frame guardado: {out_path.name}")

        cap.release()
        print(f"\nFrames en: {out_dir}")
        return 0
    finally:
        try:
            video_path.unlink(missing_ok=True)
            tmp.rmdir()
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
