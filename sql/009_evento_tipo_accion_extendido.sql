-- Migración 009: ampliar evento.tipo_accion con recepcion, armar, toque.
-- Antes: 'contacto, ataque, saque, defensa, bloqueo'.
-- Después: separamos defensa (de ataque) vs recepcion (de saque), ataque (remate)
-- vs toque (tip/finta) y agregamos armar (set/colocación). El orden lógico del
-- rally en voley playa: saque → recepcion → armar → ataque/toque → bloqueo → defensa.

ALTER TABLE evento DROP CONSTRAINT IF EXISTS evento_tipo_accion_check;

ALTER TABLE evento ADD CONSTRAINT evento_tipo_accion_check
    CHECK (tipo_accion IN (
        'contacto',
        'saque',
        'recepcion',
        'armar',
        'ataque',
        'toque',
        'bloqueo',
        'defensa'
    ));
