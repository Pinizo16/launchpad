-- Añade Perplexity a los buscadores permitidos de Inicio (config.searchEngine).
-- La restricción de la columna se creó sin nombre en 20261205000001 (user_settings_search_engine_check).
ALTER TABLE user_settings DROP CONSTRAINT IF EXISTS user_settings_search_engine_check;
ALTER TABLE user_settings
    ADD CONSTRAINT user_settings_search_engine_check
    CHECK (search_engine IS NULL OR search_engine IN ('google', 'duckduckgo', 'bing', 'brave', 'ecosia', 'yahoo', 'perplexity'));
