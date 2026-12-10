-- Pestaña de IAs (núcleo): ajustes, proveedores, claves cifradas y conversaciones.
-- Equivale a ai_settings.json, ai_keys.json y ai_chats/*.json de PHP.
-- Biblioteca de Drive, herramientas (web, archivos, memoria), sugerencias y proveedores "custom"
-- se migran en fases posteriores.

CREATE TABLE ai_settings (
    user_id             uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    active_provider     text NOT NULL DEFAULT '',
    active_model        text NOT NULL DEFAULT '',
    temperature         double precision CHECK (temperature BETWEEN 0 AND 2),
    max_tokens          integer CHECK (max_tokens BETWEEN 1 AND 200000),
    context_messages    integer CHECK (context_messages BETWEEN 2 AND 400),
    active_persona      text NOT NULL DEFAULT '',
    auto_title          boolean NOT NULL DEFAULT true,
    show_reasoning      boolean NOT NULL DEFAULT true,
    streaming           boolean NOT NULL DEFAULT true,
    enter_to_send       boolean NOT NULL DEFAULT true,
    tools_confirm_js    boolean NOT NULL DEFAULT false,
    tools_memory_recall boolean NOT NULL DEFAULT true,
    tools_progress      boolean NOT NULL DEFAULT true,
    tools_max_rounds    integer NOT NULL DEFAULT 30 CHECK (tools_max_rounds BETWEEN 2 AND 60),
    tools_max_calls     integer NOT NULL DEFAULT 40 CHECK (tools_max_calls BETWEEN 1 AND 100),
    tools_turn_seconds  integer NOT NULL DEFAULT 600 CHECK (tools_turn_seconds BETWEEN 30 AND 1800),
    search_provider     text NOT NULL DEFAULT 'auto' CHECK (search_provider IN ('auto', 'brave', 'tavily', 'searxng')),
    searx_url           text NOT NULL DEFAULT '',
    library_folder_id   text NOT NULL DEFAULT '',
    library_legacy_id   text NOT NULL DEFAULT '',
    insights            jsonb NOT NULL DEFAULT '{"items": [], "ts": 0}'::jsonb,
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_providers (
    id                 bigserial PRIMARY KEY,
    user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id          text NOT NULL,
    pos                integer NOT NULL,
    name               text NOT NULL,
    kind               text NOT NULL CHECK (kind IN ('openai', 'anthropic', 'gemini', 'custom')),
    preset             text NOT NULL DEFAULT '',
    base_url           text NOT NULL,
    models             text[] NOT NULL DEFAULT '{}',
    default_model      text NOT NULL DEFAULT '',
    openrouter_catalog text NOT NULL DEFAULT '' CHECK (openrouter_catalog IN ('', 'free', 'all')),
    custom             jsonb,
    UNIQUE (user_id, client_id)
);

CREATE TABLE ai_personas (
    id        bigserial PRIMARY KEY,
    user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL,
    pos       integer NOT NULL,
    name      text NOT NULL,
    prompt    text NOT NULL DEFAULT '',
    UNIQUE (user_id, client_id)
);

-- API keys de proveedores (key_id = id del proveedor) y de búsqueda web ('web:brave', 'web:tavily').
-- payload_enc es el mismo sobre AES-256-GCM que google_tokens; el hint son los 4 últimos caracteres.
CREATE TABLE ai_keys (
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_id      text NOT NULL,
    payload_enc text NOT NULL,
    hint        text NOT NULL DEFAULT '',
    saved_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key_id)
);

CREATE TABLE ai_chats (
    id          bigserial PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id     text NOT NULL,
    title       text NOT NULL DEFAULT '',
    created_ms  bigint NOT NULL,
    updated_ms  bigint NOT NULL,
    pinned      boolean NOT NULL DEFAULT false,
    provider_id text NOT NULL DEFAULT '',
    model       text NOT NULL DEFAULT '',
    persona_id  text NOT NULL DEFAULT '',
    system      text NOT NULL DEFAULT '',
    msg_count   integer NOT NULL DEFAULT 0,
    snippet     text NOT NULL DEFAULT '',
    UNIQUE (user_id, chat_id)
);
CREATE INDEX ai_chats_user_updated_idx ON ai_chats (user_id, updated_ms DESC);

CREATE TABLE ai_messages (
    id          bigserial PRIMARY KEY,
    chat_pk     bigint NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    pos         integer NOT NULL,
    msg_id      text NOT NULL,
    role        text NOT NULL CHECK (role IN ('user', 'assistant')),
    content     text NOT NULL DEFAULT '',
    ts_ms       bigint NOT NULL DEFAULT 0,
    model       text,
    provider    text,
    thinking    text,
    steps       jsonb,
    ms          bigint,
    v           smallint,
    complex     boolean NOT NULL DEFAULT false,
    limit_kind  text,
    usage_in    bigint,
    usage_out   bigint,
    usage_est   boolean NOT NULL DEFAULT false,
    stopped     boolean NOT NULL DEFAULT false,
    stop        text,
    attachments jsonb,
    use_tools   text[]
);
CREATE INDEX ai_messages_chat_idx ON ai_messages (chat_pk, pos);
