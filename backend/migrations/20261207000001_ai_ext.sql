-- IAs (bloque D de main): preferencias de la pestaña y consumo de tokens. Equivale a ai_ext.json y ai_usage.json.

CREATE TABLE ai_ext_prefs (
    user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    quick_prefix boolean NOT NULL DEFAULT true,
    voice        boolean NOT NULL DEFAULT true,
    news         boolean NOT NULL DEFAULT true,
    currency     text NOT NULL DEFAULT '$',
    -- clave "proveedor|modelo" -> {in, out} (precio por millón de tokens)
    prices       jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- Consumo por mes, proveedor y modelo. `est` cuenta las respuestas estimadas (sin uso real del proveedor);
-- `aux` suma los tokens de las llamadas sin streaming (título automático, resúmenes internos).
CREATE TABLE ai_usage (
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    month       text NOT NULL CHECK (month ~ '^[0-9]{4}-[0-9]{2}$'),
    provider_id text NOT NULL,
    model       text NOT NULL,
    tokens_in   bigint NOT NULL DEFAULT 0,
    tokens_out  bigint NOT NULL DEFAULT 0,
    n           integer NOT NULL DEFAULT 0,
    est         integer NOT NULL DEFAULT 0,
    aux         bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, month, provider_id, model)
);
