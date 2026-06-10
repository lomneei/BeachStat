-- Migración 002: evento.timestamp_seg debe aceptar décimas/centésimas.
-- El script de IA genera timestamps con precisión sub-segundo (frame_idx / fps),
-- y la futura UI de validación necesita saltar al instante exacto del evento.
-- Original: integer → Nuevo: numeric(7,2) (hasta 99999.99 segundos ≈ 27 horas)

ALTER TABLE evento
    ALTER COLUMN timestamp_seg TYPE numeric(7,2)
    USING timestamp_seg::numeric(7,2);
