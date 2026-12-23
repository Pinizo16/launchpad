-- Bloque F: apariencia (paleta, temas personalizados, fondo) y espacios de trabajo (disposiciones de Inicio).
-- config.appearance y config.workspaces; NULL = clave no guardada (el cliente usa su valor por defecto).
ALTER TABLE user_settings
    ADD COLUMN appearance jsonb,
    ADD COLUMN workspaces jsonb;
