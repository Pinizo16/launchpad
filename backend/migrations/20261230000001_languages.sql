-- Permite guardar los 22 idiomas de la interfaz (antes solo es, en y auto).
ALTER TABLE user_settings DROP CONSTRAINT IF EXISTS user_settings_language_check;
ALTER TABLE user_settings ADD CONSTRAINT user_settings_language_check CHECK (language IN (
    'es', 'en', 'zh-CN', 'zh-TW', 'ko', 'de', 'fr', 'it', 'da', 'ja', 'pl', 'ru', 'bs',
    'ar', 'no', 'pt-BR', 'th', 'tr', 'uk', 'bn', 'el', 'vi', 'auto'
));
