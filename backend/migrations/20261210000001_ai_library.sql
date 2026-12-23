-- Biblioteca de la IA en Drive: ids de las subcarpetas notes / images / prompts de «Launchpad/AI»
-- (en PHP, `libSub` dentro de ai_drive.json). Solo identificadores, nunca contenido.
ALTER TABLE ai_drive_state
    ADD COLUMN lib_sub jsonb NOT NULL DEFAULT '{}'::jsonb;
