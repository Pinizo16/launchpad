-- Bloque F: se retira el editor de diseño de Inicio, así que ya no se guardan «espacios de trabajo».
-- Esta migración sustituye a la edición de 20261215000001 (que no debe modificarse una vez aplicada).
ALTER TABLE user_settings
    DROP COLUMN IF EXISTS workspaces;
