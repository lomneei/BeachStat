-- Migración 003: evento.jugador_id debe aceptar NULL.
-- El script de IA detecta contactos antes de que exista el mapeo track_id↔jugador_id.
-- Los eventos sin jugador asignado quedan en null y se resuelven en la UI de validación.

ALTER TABLE evento
    ALTER COLUMN jugador_id DROP NOT NULL;
