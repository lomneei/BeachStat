-- Migración 006: agregar track_id a evento.
-- track_id es el ID de ByteTrack del jugador más cercano a la pelota al momento
-- del contacto. Se guarda aunque no haya mapeo track_id → jugador_id (en cuyo
-- caso jugador_id queda null). La UI de mapeo luego permite asignar tracks a
-- jugadores y backfillar jugador_id en todos los eventos de ese track.

ALTER TABLE evento ADD COLUMN IF NOT EXISTS track_id integer;

CREATE INDEX IF NOT EXISTS idx_evento_track_id ON evento(sesion_id, track_id);
