-- Migración 004: evento.subtipo y evento.resultado deben aceptar NULL.
-- La IA solo detecta contactos genéricos (tipo_accion='contacto'). El subtipo
-- (saque/recepción/ataque/bloqueo) y el resultado (punto/error/continuación) se
-- llenan en la UI de validación humana, no en el insert inicial.

ALTER TABLE evento
    ALTER COLUMN subtipo DROP NOT NULL,
    ALTER COLUMN resultado DROP NOT NULL;
