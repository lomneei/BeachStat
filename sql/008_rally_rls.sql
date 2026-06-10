-- Migración 008: habilita RLS en rally y crea políticas permisivas.
-- Patrón consistente con las otras tablas del MVP (single-user). Cuando se
-- agregue auth multiusuario, restringir por auth.uid().

ALTER TABLE rally ENABLE ROW LEVEL SECURITY;

CREATE POLICY "rally_select_all" ON rally FOR SELECT USING (true);
CREATE POLICY "rally_insert_all" ON rally FOR INSERT WITH CHECK (true);
CREATE POLICY "rally_update_all" ON rally FOR UPDATE USING (true);
CREATE POLICY "rally_delete_all" ON rally FOR DELETE USING (true);
