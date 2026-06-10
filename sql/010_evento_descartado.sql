-- Migración 010: agregar evento.descartado para marcar eventos de tracks que
-- son ruido (espectadores, ID-switching de ByteTrack que no corresponde a un
-- jugador real). El mapeo track → jugador en ModalMapearTracks permite ahora
-- elegir "Espectador/Ruido" para un track, lo que setea descartado=true en
-- todos sus eventos. La validación y las estadísticas filtran descartados.

ALTER TABLE evento ADD COLUMN IF NOT EXISTS descartado BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_evento_descartado ON evento (sesion_id, descartado);
