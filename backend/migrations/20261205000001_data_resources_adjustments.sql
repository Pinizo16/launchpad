-- Ajustes tras leer el código de los saneadores de PHP (config, links, seeding):
--  1. links.section_id es una clave libre (en PHP links.json y sections.json son independientes):
--     se quita la FK compuesta hacia sections y se conserva la FK hacia users.
--  2. config.searchEngine existe en PHP y faltaba en user_settings.
--  3. users.data_seeded_at marca si ya se sembraron los datos por defecto (equivale a "el fichero no existía").
ALTER TABLE links DROP CONSTRAINT IF EXISTS links_user_id_section_id_fkey;
ALTER TABLE links ADD CONSTRAINT links_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE user_settings
    ADD COLUMN IF NOT EXISTS search_engine text
    CHECK (search_engine IN ('google', 'duckduckgo', 'bing', 'brave', 'ecosia', 'yahoo'));

ALTER TABLE users ADD COLUMN IF NOT EXISTS data_seeded_at timestamptz;
