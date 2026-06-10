# BeachStat - Contexto del Proyecto

> Este archivo le da a Claude Code todo el contexto necesario para continuar el desarrollo. Última actualización: 2026-06-10.

---

## Quién soy

Soy un jugador de volleyball playa a nivel competitivo nacional, seleccionado de mi universidad en Chile. Este proyecto lo hago tanto para uso real con mi equipo como para tener un proyecto serio en mi currículum. No es un producto comercial. **TODO debe ser gratuito.**

## Qué es BeachStat

Plataforma web de análisis de entrenamiento para volleyball playa universitario. Permite:
- Subir videos semanales de partidos internos del equipo (20-25 minutos cada uno)
- Procesar el video con IA para detectar jugadores, pelota y eventos
- Validar y clasificar los eventos detectados sobre el video
- Visualizar estadísticas por jugador sobre una cancha interactiva con heatmap

## Stack técnico

- **Frontend:** React 18 + Vite (react-router-dom, @supabase/supabase-js). UI rediseñada: navbar superior, paleta oscura (#0D1117 / cyan #00D4FF / naranja #FF6B35), tipografía Inter + Barlow Condensed.
- **Base de datos:** Supabase (PostgreSQL), 6 tablas: `jugador`, `sesion`, `etiqueta_jugador`, `evento`, `estadistica`, `rally`.
- **Storage de video:** YouTube no listado (`sesion.video_url`). Se descartó Supabase Storage por límites del free tier.
- **Procesamiento IA:** Python — yt-dlp (descarga temporal), YOLOv8 + ByteTrack (personas), Roboflow API hosted (pelota), OpenCV (homografía). Los modelos están encapsulados en `python/ml_manager.py` (clase `BeachStatML`); `procesar_video.py` es el orquestador.
- **Deploy:** Vercel (gratuito, sin configurar todavía). Repo GitHub no creado todavía.

## Estado actual: pipeline end-to-end FUNCIONAL ✅

El flujo completo ya corrió con un video real (sesión `a929dc33`, video frontal):
subir link YouTube → etiquetar jugadores → `procesar_video.py` → mapear tracks → validar eventos → ver estadísticas.

### Lo que YA está hecho

1. **CRUD de jugadores** (pestaña Jugadores).
2. **Página de Sesiones**: form con validación de link YouTube, preview oEmbed, estados del ciclo de vida (`subido → etiquetado → procesando → procesado → validado`).
3. **Modal de etiquetado 2 pasos** (`ModalEtiquetarSesion.jsx`): video embebido + descriptor visual por jugador.
4. **Script de procesamiento** (`python/procesar_video.py`): descarga, YOLOv8+ByteTrack, Roboflow para pelota, detección de contactos por cambio brusco en trayectoria vertical, homografía píxel→metros, inserción por lotes recuperable, thumbnails por track (crop al primer contacto → `public/thumbs/<sesion_id>/`), limpieza de temporales. Refactorizado: toda la inferencia vive en `BeachStatML` (`ml_manager.py`) con métodos `detect_players`, `detect_ball`, `is_active_play`, `classify_action` (placeholder Fase 2).
5. **Mapeo track → jugador M:1** (`ModalMapearTracks.jsx`): ByteTrack hace ID-switching (~40 tracks para 4 jugadores), así que el modal muestra TODOS los tracks con thumbnail, permite asignar varios tracks a un mismo jugador y marcar tracks como "🚫 Espectador/Ruido" (persiste en `evento.descartado=true`). Contadores asignados/ruido/sin asignar + filtros.
6. **Validación de eventos** (`ModalValidarEventos.jsx`): player de YouTube embebido (IFrame API), click en evento salta al segundo exacto, clasificación por 7 tipos de acción + resultado punto/error, filtros por jugador y sin-clasificar, eliminación de eventos.
7. **Tipos de acción extendidos** (7 subtipos en orden de rally): `saque → recepcion → armar → ataque/toque → bloqueo → defensa`, más `contacto` (crudo de IA). CHECK constraint en BD.
8. **Estadísticas**: layout 3 columnas (filtros | cancha | métricas), heatmap de **12 zonas** (4 bandas × 3 columnas, 6 por lado, numeración 1-6 espejada) con gradiente cyan→naranja por densidad, scatter punto/error, vistas conmutables (heatmap/puntos/ambos), tabla comparativa entre jugadores con barra de efectividad. Todo filtra `descartado=false`.
9. **Calibración por video** (`python/config_cancha.json`): 4 puntos imagen↔cancha en metros (cancha completa 16×8). **Recalibración sin re-procesar**: `recalcular_coords.py` compone H_nueva·H_vieja⁻¹ y re-proyecta los eventos existentes (dry-run por defecto, `--aplicar` para escribir).
10. **Detección de rallies** (`detectar_rallies.py`): score ponderado de 3 señales (frame diff global, frame diff en cancha, conteo YOLO), tabla `rally`.
11. **Migraciones SQL 002–010 aplicadas** en Supabase. Las relevantes recientes:
    - `007` tabla `rally` + `008` RLS
    - `009` CHECK de `tipo_accion` extendido a 8 valores
    - `010` columna `evento.descartado` + índice `(sesion_id, descartado)`
12. **README.md profesional en inglés** para GitHub (badges, pipeline, decisiones técnicas, roadmap).

### Lo que FALTA (en orden de prioridad)

1. **Subir a GitHub + deploy en Vercel.**
2. **Fase 2 — clasificador de acciones**: entrenar con los eventos validados manualmente (necesita 5-10 sesiones etiquetadas). Integrar en `BeachStatML.classify_action()` y sugerir tipo en el modal de validación.
3. **Fase 3 — clips automáticos**: generar clip ±3s por evento, highlights por jugador.
4. **Más datos**: procesar y validar más sesiones para robustecer estadísticas y dataset.

## Decisiones técnicas importantes

- **YouTube no listado vs Supabase Storage**: sin límite de tamaño, gratis, y sirve de player en la UI de validación. yt-dlp descarga copia temporal solo durante el procesamiento.
- **YOLO local vs API cloud**: detección de personas gratis y local (yolov8n); solo la pelota usa API hosted (Roboflow, modelo público de volleyball).
- **ID-switching de ByteTrack → mapeo M:1**: en vez de pelear con el tracker, la UI de mapeo acepta muchos tracks por jugador y descarta ruido de forma persistente (`evento.descartado`).
- **Homografía por setup de cámara**: la cámara es fija por sesión pero puede cambiar entre setups. Si cambia, recalibrar `config_cancha.json` (el anterior se respalda como `config_cancha_anterior.json`) y correr `recalcular_coords.py`.
- **Cámara/luz/ropa**: ángulo fijo desde el extremo de la cancha, mediodía, ropa acordada por sesión para identificar jugadores por descriptor visual.
- **Filosofía MVP**: la IA detecta lo que puede, el usuario valida y corrige; eso alimenta el entrenamiento del clasificador propio (Fase 2).

## Estructura actual

```
BeachStat/
├── python/
│   ├── ml_manager.py             (BeachStatML: todas las llamadas a modelos)
│   ├── procesar_video.py         (orquestador: descarga → detecta → guarda)
│   ├── detectar_rallies.py       (segmentos de juego activo → tabla rally)
│   ├── recalcular_coords.py      (re-proyección tras recalibrar homografía)
│   ├── extraer_frames.py         (frames para calibración)
│   ├── stats_sesion.py / debug_rallies.py  (utilidades de inspección)
│   ├── config_cancha.json        (calibración actual, cancha 16×8 m)
│   ├── config_cancha_anterior.json (backup calibración previa)
│   └── requirements.txt
├── sql/                          (migraciones 002–010, correr en orden)
├── src/
│   ├── components/
│   │   ├── ModalEtiquetarSesion.jsx
│   │   ├── ModalMapearTracks.jsx
│   │   └── ModalValidarEventos.jsx
│   ├── lib/  (supabase.js, youtube.js)
│   ├── pages/ (Dashboard, Jugadores, Sesiones, Estadisticas)
│   ├── App.jsx  (topbar + rutas)
│   └── styles.css  (design system: variables, topbar, cards, tabla, hero)
├── public/thumbs/<sesion_id>/    (crops por track, generados por el script)
├── .env  (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, ROBOFLOW_API_KEY)
└── README.md  (inglés, para GitHub)
```

## Convenciones del código

- Comentarios, nombres de variables y mensajes al usuario en español (la UI es para el equipo chileno). README en inglés.
- CSS variables + clases utilitarias en `styles.css`; estilos inline solo para casos específicos del componente.
- Cliente `supabase` exportado desde `src/lib/supabase.js`.
- Python: scripts CLI con argparse, dry-run por defecto en operaciones destructivas, UTF-8 forzado en stdout (Windows).

## Próximo paso inmediato

**Subir el repo a GitHub y deployar en Vercel.** El pipeline ya funciona end-to-end y el README está listo. Después, acumular sesiones validadas para entrenar el clasificador de acciones (Fase 2).

## Notas finales

- Supabase activo con migraciones 002–010 aplicadas.
- Cuenta de GitHub y Vercel existen; repo y deploy pendientes.
- Node.js v24, Python 3.14 (por eso se usa `postgrest` directo en vez del wrapper `supabase` — storage3 no tiene wheel para 3.14), Git, VS Code.
- Sesión de prueba real: `a929dc33` (video frontal, 86 eventos, calibración actual corresponde a este setup).
