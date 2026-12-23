-- Recomendaciones de cambios del panel generadas por la IA (ai_suggestions.json en PHP).
-- `rejected`: {clave: epoch} de lo que el usuario descartó (no se vuelve a proponer durante 60 días).
-- `last_run` vive aquí (no en user_settings) para que el cliente no lo pise al guardar ajustes.
CREATE TABLE ai_suggestions (
    user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    generated_at bigint NOT NULL DEFAULT 0 CHECK (generated_at >= 0),
    last_run     bigint NOT NULL DEFAULT 0 CHECK (last_run >= 0),
    seen         boolean NOT NULL DEFAULT true,
    items        jsonb NOT NULL DEFAULT '[]'::jsonb,
    rejected     jsonb NOT NULL DEFAULT '{}'::jsonb,
    debug        jsonb
);
