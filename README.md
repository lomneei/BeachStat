# 🏐 BeachStat

![Python](https://img.shields.io/badge/Python-3.12+-3776AB?logo=python&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-5-646CFF?logo=vite&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3FCF8E?logo=supabase&logoColor=white)
![YOLOv8](https://img.shields.io/badge/YOLOv8-Ultralytics-111F68?logo=yolo&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-green)

**AI-powered training analysis for university beach volleyball.**

BeachStat is a web app that turns raw training footage into actionable statistics. Upload a video of an internal match, let the computer-vision pipeline detect players and ball contacts, validate the results in the browser, and explore per-player heatmaps and effectiveness metrics on an interactive court.

Built by a competitive university beach volleyball player in Chile, for real weekly use with his team — entirely on free-tier services.

---

## 📸 Screenshots

> _Screenshots coming soon._

| Screenshot | What it shows |
|---|---|
| `docs/screenshots/dashboard.png` | Landing dashboard: hero, connection status, and summary cards (sessions / players / events) |
| `docs/screenshots/estadisticas.png` | Statistics page: 12-zone density heatmap over the court SVG, point/error markers, player comparison table |
| `docs/screenshots/mapeo-tracks.png` | Track → player mapping modal with per-track thumbnails and spectator/noise discarding |
| `docs/screenshots/validacion.png` | Event validation modal: embedded YouTube player with click-to-seek event timeline and action classification |

---

## 🔄 Pipeline

```
YouTube URL (unlisted)
      │
      ▼
yt-dlp ──► temporary local download (deleted after processing)
      │
      ▼
YOLOv8 + ByteTrack ──► person detection & tracking (track IDs)
Roboflow hosted API ──► ball detection per frame
      │
      ▼
Contact detection ──► abrupt changes in ball vertical trajectory
Homography (OpenCV) ──► pixel coords → court meters (16×8 m)
      │
      ▼
Supabase (PostgreSQL) ──► events, sessions, players, track mappings
      │
      ▼
React + Vite ──► interactive court visualization, heatmaps, validation UI
```

---

## ✨ Features

- **Player CRUD** — roster management with jersey number, position and active flag.
- **Session upload via YouTube unlisted links** — paste a link, get an oEmbed preview (thumbnail + title), session saved with lifecycle state (`subido → etiquetado → procesando → procesado → validado`).
- **2-step tagging modal** — embedded video plus a visual descriptor per player ("blue shirt = Juan") to seed track identification.
- **Video processing script** (`python/procesar_video.py`) — downloads, runs YOLOv8 + ByteTrack + Roboflow ball detection, detects ball contacts, projects coordinates through a per-camera homography, writes events in recoverable batches, cleans up after itself.
- **Track → player mapping modal** — shows every track the AI found with an auto-cropped thumbnail from its first contact, supports M:1 mapping (many tracks per player, see [ID-switching](#-key-technical-decisions)) and a "spectator/noise" option that persistently discards junk tracks.
- **Event validation modal** — embedded YouTube player with click-to-seek; classify each event into 7 action types (serve, reception, set, attack, tip, block, dig) and point/error outcome.
- **Statistics page** — 12-zone court heatmap (density gradient), point/error scatter, effectiveness percentages, and a cross-player comparison table — all filterable by session and action type.

---

## 🧱 Tech Stack

| Layer | Technology | Why |
|---|---|---|
| Frontend | React 18 + Vite | Fast dev loop, no framework overhead for an MVP |
| Database | Supabase (PostgreSQL) | Free tier, instant REST API, row-level security |
| Video storage | YouTube (unlisted) | No file-size limit, free, streamable in the validation UI |
| CV pipeline | Python · YOLOv8 · ByteTrack · Roboflow | Local person tracking + hosted ball model |
| Deploy | Vercel | Free static hosting for the React app |

---

## 🚀 Getting Started

### Frontend

```bash
npm install
cp .env.example .env   # fill in your Supabase credentials
npm run dev            # http://localhost:5173
```

### Database

Run the SQL migrations in `sql/` (in order) against your Supabase project via the SQL Editor.

### Processing pipeline

```bash
cd python
pip install -r requirements.txt
python procesar_video.py <sesion_id>            # full processing
python procesar_video.py <sesion_id> --max-frames 300   # smoke test
```

Environment variables (read from the project root `.env`):

| Variable | Required | Purpose |
|---|---|---|
| `VITE_SUPABASE_URL` | ✅ | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | ✅ | Supabase key (anon works with open RLS) |
| `ROBOFLOW_API_KEY` | ⬜ | Ball detection (skipped if absent) |
| `ROBOFLOW_BALL_MODEL` | ⬜ | Defaults to `volleyball-tracking/3` |

Court calibration: create `python/config_cancha.json` with 4 image↔court point pairs (meters). Without it, coordinates are stored normalized 0–1. To recalibrate an already-processed session without re-running the pipeline, use `python/recalcular_coords.py` (composes the new and old homographies).

---

## 🧠 Key Technical Decisions

**YouTube unlisted instead of Supabase Storage.**
Supabase free tier caps file uploads (and the project needed 20–25 min videos weekly). Unlisted YouTube links are free, unlimited, and double as the streaming source for the in-browser validation UI. `yt-dlp` downloads a temporary local copy only during processing.

**Local YOLO instead of a cloud detection API.**
Person detection runs locally with YOLOv8-nano + ByteTrack — zero cost per frame at ~10 fps effective sampling. Only ball detection uses a hosted API (Roboflow public volleyball model) because no good local free model was available.

**ByteTrack ID-switching → M:1 track mapping.**
With 4 players plus spectators in frame, ByteTrack loses identities on occlusions and reassigns new track IDs constantly (~40 tracks for 4 players in a 20-min session). Instead of fighting the tracker, the mapping UI embraces it: every track can be assigned to a player (many-to-one) or flagged as spectator/noise, which persistently discards its events (`evento.descartado`).

**Homography calibration per camera setup.**
The camera is fixed per session but may move between recording setups. Each setup gets 4 reference points (image pixels ↔ court meters) producing an OpenCV homography. Re-calibration of existing data is done by composing `H_new · H_old⁻¹` — no video re-processing needed.

---

## 🗺️ Roadmap

### Phase 2 — Smarter classification
- [x] `MLManager` refactor: isolate all model calls behind a single `BeachStatML` class (`python/ml_manager.py`)
- [ ] Action classification model: train on manually validated events (serve / reception / set / attack / tip / block / dig) once 5–10 sessions are labeled
- [ ] Auto-suggest action type in the validation UI with model confidence

### Phase 3 — Clips & sharing
- [ ] Automatic clip generation per event (±3 s around each contact)
- [ ] Per-player highlight reels (all attacks, all errors, etc.)
- [ ] Shareable session reports

---

## 📁 Project Structure

```
BeachStat/
├── python/                  # CV processing pipeline
│   ├── ml_manager.py        # BeachStatML: all model calls in one place
│   ├── procesar_video.py    # main orchestrator (download → detect → store)
│   ├── detectar_rallies.py  # active-play segment detection
│   ├── recalcular_coords.py # re-project coords after recalibration
│   └── config_cancha.json   # homography calibration (per camera setup)
├── sql/                     # numbered migrations (run in order)
├── src/
│   ├── components/          # tagging, track-mapping & validation modals
│   ├── lib/                 # supabase & youtube helpers
│   └── pages/               # Dashboard, Jugadores, Sesiones, Estadísticas
└── public/thumbs/           # auto-generated track thumbnails
```

---

## 📄 License

MIT — free for any use. The app UI is in Spanish (target users are a Chilean university team).
