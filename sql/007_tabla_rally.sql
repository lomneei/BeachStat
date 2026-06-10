-- Migración 007: tabla rally + FK en evento.
-- Un rally es un segmento de juego activo (5-30s típicamente). Se detecta con
-- detectar_rallies.py combinando 4 señales (movimiento global, movimiento en
-- zona cancha, YOLO de personas, audio RMS). El humano luego puede asignar
-- ganador_lado/notas. evento.rally_id permite agrupar eventos por rally.

CREATE TABLE IF NOT EXISTS rally (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    sesion_id uuid NOT NULL REFERENCES sesion(id) ON DELETE CASCADE,
    indice integer NOT NULL,
    inicio_seg numeric(7,2) NOT NULL,
    fin_seg numeric(7,2) NOT NULL,
    ganador_lado text,
    notas text,
    created_at timestamptz DEFAULT now(),
    UNIQUE (sesion_id, indice),
    CHECK (fin_seg > inicio_seg),
    CHECK (ganador_lado IS NULL OR ganador_lado IN ('a', 'b'))
);

CREATE INDEX IF NOT EXISTS idx_rally_sesion ON rally(sesion_id, inicio_seg);

ALTER TABLE evento ADD COLUMN IF NOT EXISTS rally_id uuid REFERENCES rally(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_evento_rally ON evento(rally_id);
