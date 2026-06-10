"""
ml_manager.py — Capa de modelos de IA de BeachStat.

Concentra todas las llamadas a modelos de visión en una sola clase, BeachStatML,
para que los scripts (procesar_video.py, detectar_rallies.py) sean orquestadores
limpios sin detalles de inferencia.

Modelos:
    detect_players(frame)   YOLOv8 + ByteTrack (personas, clase 0). Stateful:
                            el tracker mantiene IDs entre llamadas consecutivas.
    detect_ball(frame)      Roboflow hosted API (modelo público de pelota).
    is_active_play(frames)  Heurística de juego activo por conteo de personas.
    classify_action(frame)  Placeholder Fase 2: clasificador de tipo de acción
                            entrenado con los eventos validados manualmente.
"""

from __future__ import annotations

import base64
from typing import Optional

import cv2
import numpy as np
import requests


class BeachStatML:
    """Orquestador de modelos de visión de BeachStat.

    Uso:
        ml = BeachStatML(roboflow_api_key="...").load_models()
        jugadores = ml.detect_players(frame)   # None si el frame no tiene tracks
        pelota, ok = ml.detect_ball(frame)
    """

    def __init__(
        self,
        yolo_model: str = "yolov8n.pt",
        roboflow_api_key: Optional[str] = None,
        roboflow_ball_model: str = "volleyball-tracking/3",
        ball_conf_thr: float = 0.30,
    ):
        self.yolo_model_name = yolo_model
        self.roboflow_api_key = roboflow_api_key
        self.roboflow_ball_model = roboflow_ball_model
        self.ball_conf_thr = ball_conf_thr
        self._person_model = None

    def load_models(self) -> "BeachStatML":
        """Carga YOLO. Import tardío para que los scripts arranquen rápido
        cuando solo necesitan descargar o consultar BD."""
        if self._person_model is None:
            from ultralytics import YOLO
            self._person_model = YOLO(self.yolo_model_name)
        return self

    # ------------------------------------------------------------------
    # Jugadores
    # ------------------------------------------------------------------

    def detect_players(self, frame: np.ndarray) -> Optional[dict[int, dict]]:
        """Trackea personas con ByteTrack sobre un frame.

        Devuelve {track_id: {"pies": (x, y), "bbox": (cx, cy, w, h)}} en píxeles.
        "pies" es (centro_x, centro_y + h/2): el punto de contacto con la arena,
        que es lo que se proyecta a coordenadas de cancha.

        Devuelve None si este frame no produjo tracks (el caller decide si
        mantiene las posiciones del frame anterior, como hace procesar_video.py).
        """
        if self._person_model is None:
            self.load_models()
        result = self._person_model.track(
            source=frame,
            persist=True,
            classes=[0],
            tracker="bytetrack.yaml",
            verbose=False,
        )
        if not result or result[0].boxes is None or result[0].boxes.id is None:
            return None
        boxes = result[0].boxes
        ids = boxes.id.int().cpu().tolist()
        xywh = boxes.xywh.cpu().numpy()
        return {
            tid: {
                "pies": (float(xy[0]), float(xy[1] + xy[3] / 2)),
                "bbox": (float(xy[0]), float(xy[1]), float(xy[2]), float(xy[3])),
            }
            for tid, xy in zip(ids, xywh)
        }

    # ------------------------------------------------------------------
    # Pelota
    # ------------------------------------------------------------------

    def detect_ball(self, frame: np.ndarray) -> tuple[Optional[tuple[float, float]], bool]:
        """Detecta la pelota vía la API hosted de Roboflow.

        Retorna (centro, ok): centro=(x, y) en píxeles o None si no hay pelota;
        ok=False solo si la llamada HTTP falló (timeout/excepción), para que el
        caller pueda cortar tras N fallos seguidos. Sin api_key retorna (None, True).
        """
        if not self.roboflow_api_key:
            return None, True
        ok_enc, buf = cv2.imencode(".jpg", frame)
        if not ok_enc:
            return None, True
        b64 = base64.b64encode(buf.tobytes())
        try:
            r = requests.post(
                f"https://detect.roboflow.com/{self.roboflow_ball_model}",
                params={
                    "api_key": self.roboflow_api_key,
                    "confidence": int(self.ball_conf_thr * 100),
                },
                data=b64,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                timeout=5,
            )
            r.raise_for_status()
            res = r.json()
        except Exception as e:
            print(f"  Roboflow falló: {e}")
            return None, False
        preds = [p for p in res.get("predictions", []) if p.get("confidence", 0) >= self.ball_conf_thr]
        if not preds:
            return None, True
        p = max(preds, key=lambda x: x["confidence"])
        return (float(p["x"]), float(p["y"])), True

    # ------------------------------------------------------------------
    # Juego activo
    # ------------------------------------------------------------------

    def is_active_play(self, frames: list[np.ndarray], min_personas: int = 4) -> bool:
        """Heurística simple: hay juego activo si la mayoría de los frames de la
        ventana tiene >= min_personas detectadas (señal S3 de detectar_rallies.py;
        las señales de frame-diff siguen viviendo en ese script).

        Usa predict (sin tracking) para no contaminar el estado de ByteTrack.
        """
        if not frames:
            return False
        if self._person_model is None:
            self.load_models()
        activos = 0
        for frame in frames:
            result = self._person_model.predict(frame, classes=[0], verbose=False)
            n = len(result[0].boxes) if result and result[0].boxes is not None else 0
            if n >= min_personas:
                activos += 1
        return activos > len(frames) / 2

    # ------------------------------------------------------------------
    # Clasificación de acción (Fase 2)
    # ------------------------------------------------------------------

    def classify_action(self, frame: np.ndarray) -> str:
        """Placeholder Fase 2: clasificador de tipo de acción (saque, recepción,
        armar, ataque, toque, bloqueo, defensa) entrenado con los eventos
        validados manualmente en la app. Por ahora todo evento nace 'contacto'
        y el usuario lo refina en el modal de validación."""
        return "contacto"
