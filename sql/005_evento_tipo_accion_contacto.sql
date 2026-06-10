-- Migración 005: evento.tipo_accion debe aceptar 'contacto'.
-- La IA detecta cambios bruscos en la trayectoria de la pelota pero no clasifica
-- la acción (saque/ataque/defensa/bloqueo). Inserta tipo_accion='contacto' y la
-- validación humana refina el subtipo.

ALTER TABLE evento DROP CONSTRAINT IF EXISTS evento_tipo_accion_check;

ALTER TABLE evento ADD CONSTRAINT evento_tipo_accion_check
    CHECK (tipo_accion IN ('contacto', 'ataque', 'saque', 'defensa', 'bloqueo'));
