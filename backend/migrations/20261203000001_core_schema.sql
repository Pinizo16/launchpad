-- Launchpad: esquema relacional del núcleo (migración desde los JSON de data/users/).
--
-- Cubre: usuarios, sesiones, tokens de Google, configuración, secciones, enlaces, fijadas, grupos,
-- uso, historial, búsquedas, notas, tareas, cuentas atrás, planificador, alarmas y modos.
-- NO cubre todavía (migraciones posteriores): IA, Noticias, presencia/correos, trabajos de ZIP y conversión.
--
-- Importante: solo CREA tablas nuevas. No toca la tabla `tasks` del proyecto de prueba
-- (las tareas de Launchpad son `user_tasks`) ni `_sqlx_migrations`.
-- Requiere PostgreSQL 13+ (gen_random_uuid()).
-- Convenciones: `pos` = orden dentro del array original; `*_ms` = milisegundos Unix tal como los guarda la app.

CREATE TABLE users (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    google_sub    text NOT NULL UNIQUE CHECK (google_sub ~ '^[0-9A-Za-z_-]{1,64}$'),
    email         text NOT NULL DEFAULT '',
    name          text NOT NULL DEFAULT '',
    picture       text NOT NULL DEFAULT '',
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_login_at timestamptz
);

-- Sesiones propias (las de PHP son ficheros y no se migran). Se guarda el SHA-256 de la cookie, no la cookie.
CREATE TABLE sessions (
    token_hash       bytea PRIMARY KEY,
    user_id          uuid REFERENCES users(id) ON DELETE CASCADE,
    oauth_state      text,
    oauth_verifier   text,
    oauth_started_at timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    last_seen_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_last_seen_idx ON sessions (last_seen_at);

-- Mismo sobre cifrado que data/users/<sub>/tokens.json: {"enc":"v1","data":base64(iv|tag|ciphertext)}.
CREATE TABLE google_tokens (
    user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    payload_enc text NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- config.json: columnas anulables (NULL = clave no guardada; el cliente aplica su valor por defecto).
CREATE TABLE user_settings (
    user_id                     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme                       text CHECK (theme IN ('dark', 'light', 'system')),
    language                    text CHECK (language IN ('es', 'en', 'auto')),
    density                     text CHECK (density IN ('comfortable', 'compact')),
    open_links_in               text CHECK (open_links_in IN ('new', 'same')),
    auto_backup                 boolean,
    tutorial_done               boolean,
    show_recent                 boolean,
    reduce_motion               boolean,
    ai_recommendations          boolean,
    hide_pinned                 boolean,
    hide_most_used              boolean,
    max_history                 integer CHECK (max_history BETWEEN 1 AND 500),
    defaults_version            integer,
    default_section             text,
    ai_recommendations_last_run bigint CHECK (ai_recommendations_last_run >= 0),
    active_mode_id              text,
    sidebar_tabs                jsonb,
    panel                       jsonb,
    news_prefs                  jsonb,
    clock_prefs                 jsonb,
    calc                        jsonb,
    shortcuts                   jsonb,
    updated_at                  timestamptz NOT NULL DEFAULT now()
);

-- config.modes.list. sections/groups/pinned NULL = "todo" (sin filtro), igual que en PHP.
CREATE TABLE work_modes (
    id          bigserial PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id   text NOT NULL,
    pos         integer NOT NULL,
    name        text NOT NULL,
    sections    text[],
    groups      text[],
    pinned      text[],
    search_kind text NOT NULL DEFAULT '' CHECK (search_kind IN ('', 'web', 'imagenes', 'video')),
    schedule    jsonb,
    UNIQUE (user_id, client_id)
);

-- config.folderIcons: { idCarpetaDrive: icono }
CREATE TABLE folder_icons (
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    drive_folder_id text NOT NULL,
    icon            text NOT NULL,
    PRIMARY KEY (user_id, drive_folder_id)
);

-- config.alarms (máx. 50 por usuario en la app).
CREATE TABLE alarms (
    id                 bigserial PRIMARY KEY,
    user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id          text NOT NULL,
    pos                integer NOT NULL,
    alarm_time         text NOT NULL CHECK (alarm_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    label              text NOT NULL DEFAULT '',
    days               smallint[] NOT NULL DEFAULT '{}',
    alarm_date         date,
    kind               text NOT NULL DEFAULT 'alarm' CHECK (kind IN ('alarm', 'reminder')),
    enabled            boolean NOT NULL DEFAULT true,
    armed_at_ms        bigint NOT NULL DEFAULT 0,
    sound              text NOT NULL DEFAULT '',
    email_remind       boolean NOT NULL DEFAULT false,
    email_hours_before integer NOT NULL DEFAULT 0 CHECK (email_hours_before BETWEEN 0 AND 168),
    email_sent_at_ms   bigint NOT NULL DEFAULT 0,
    tz                 text NOT NULL DEFAULT '',
    UNIQUE (user_id, client_id)
);

-- sections.json. Las claves de links.json sin sección se crean como secciones al importar para no perder enlaces.
CREATE TABLE sections (
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id         text NOT NULL,
    name       text NOT NULL,
    pos        integer NOT NULL,
    sort_order integer NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
);

-- links.json: { idSección: [enlace] }
CREATE TABLE links (
    id         bigserial PRIMARY KEY,
    user_id    uuid NOT NULL,
    section_id text NOT NULL,
    client_id  text NOT NULL,
    pos        integer NOT NULL,
    name       text NOT NULL,
    url        text NOT NULL,
    img        text NOT NULL DEFAULT '',
    added_ms   bigint,
    FOREIGN KEY (user_id, section_id) REFERENCES sections (user_id, id) ON DELETE CASCADE
);
CREATE INDEX links_user_section_idx ON links (user_id, section_id, pos);

-- pinned.json
CREATE TABLE pinned_links (
    id        bigserial PRIMARY KEY,
    user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL,
    pos       integer NOT NULL,
    name      text NOT NULL,
    url       text NOT NULL,
    img       text NOT NULL DEFAULT '',
    added_ms  bigint
);
CREATE INDEX pinned_links_user_idx ON pinned_links (user_id, pos);

-- groups.json
CREATE TABLE link_groups (
    id             bigserial PRIMARY KEY,
    user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id      text NOT NULL,
    pos            integer NOT NULL,
    name           text NOT NULL DEFAULT '',
    description    text NOT NULL DEFAULT '',
    icon           text NOT NULL DEFAULT 'tab_group',
    created_ms     bigint NOT NULL DEFAULT 0,
    opens          integer NOT NULL DEFAULT 0 CHECK (opens >= 0),
    last_opened_ms bigint NOT NULL DEFAULT 0 CHECK (last_opened_ms >= 0),
    open_log       bigint[] NOT NULL DEFAULT '{}'
);
CREATE INDEX link_groups_user_idx ON link_groups (user_id, pos);

CREATE TABLE group_links (
    id        bigserial PRIMARY KEY,
    group_id  bigint NOT NULL REFERENCES link_groups(id) ON DELETE CASCADE,
    client_id text NOT NULL,
    pos       integer NOT NULL,
    name      text NOT NULL,
    url       text NOT NULL,
    img       text NOT NULL DEFAULT '',
    added_ms  bigint
);
CREATE INDEX group_links_group_idx ON group_links (group_id, pos);

-- usage.json: { url: {name,url,img,count,lastUsed} }
CREATE TABLE link_usage (
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url          text NOT NULL,
    name         text NOT NULL DEFAULT '',
    img          text NOT NULL DEFAULT '',
    use_count    integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
    last_used_ms bigint NOT NULL DEFAULT 0 CHECK (last_used_ms >= 0),
    PRIMARY KEY (user_id, url)
);

-- history.json (el orden es el del array: más reciente primero)
CREATE TABLE link_history (
    id        bigserial PRIMARY KEY,
    user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL,
    pos       integer NOT NULL,
    name      text NOT NULL DEFAULT '',
    url       text NOT NULL,
    img       text NOT NULL DEFAULT '',
    ts_ms     bigint NOT NULL DEFAULT 0
);
CREATE INDEX link_history_user_idx ON link_history (user_id, pos);

-- searches.json
CREATE TABLE search_history (
    id      bigserial PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pos     integer NOT NULL,
    q       text NOT NULL,
    ts_ms   bigint NOT NULL DEFAULT 0 CHECK (ts_ms >= 0)
);
CREATE INDEX search_history_user_idx ON search_history (user_id, pos);

-- notes.json (una sola nota destacada por usuario)
CREATE TABLE notes (
    id            bigserial PRIMARY KEY,
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id     text NOT NULL,
    pos           integer NOT NULL,
    title         text NOT NULL DEFAULT '',
    body          text NOT NULL DEFAULT '',
    pinned        boolean NOT NULL DEFAULT false,
    updated_at_ms bigint NOT NULL DEFAULT 0 CHECK (updated_at_ms >= 0),
    UNIQUE (user_id, client_id)
);
CREATE UNIQUE INDEX notes_one_pinned_idx ON notes (user_id) WHERE pinned;

-- tasks.json (se llama user_tasks para no chocar con la tabla `tasks` del proyecto de prueba)
CREATE TABLE user_tasks (
    id         bigserial PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id  text NOT NULL,
    pos        integer NOT NULL,
    title      text NOT NULL,
    done       boolean NOT NULL DEFAULT false,
    due        date,
    priority   text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high')),
    sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 1000000),
    done_at_ms bigint NOT NULL DEFAULT 0 CHECK (done_at_ms >= 0),
    UNIQUE (user_id, client_id)
);

-- countdowns.json
CREATE TABLE countdowns (
    id        bigserial PRIMARY KEY,
    user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL,
    pos       integer NOT NULL,
    title     text NOT NULL,
    at_ms     bigint NOT NULL CHECK (at_ms BETWEEN 946684800000 AND 4102444800000),
    emoji     text NOT NULL DEFAULT '',
    archived  boolean NOT NULL DEFAULT false,
    UNIQUE (user_id, client_id)
);

-- planner.json
CREATE TABLE planner_settings (
    user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    version        integer NOT NULL DEFAULT 1,
    anchor         date NOT NULL,
    base_mode      text NOT NULL DEFAULT 'week' CHECK (base_mode IN ('week', 'fortnight')),
    notify_browser boolean NOT NULL DEFAULT true,
    notify_email   boolean NOT NULL DEFAULT false
);

CREATE TABLE planner_exceptions (
    id        bigserial PRIMARY KEY,
    user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL,
    pos       integer NOT NULL,
    scope     text NOT NULL CHECK (scope IN ('day', 'week', 'fortnight')),
    key_date  date NOT NULL,
    label     text NOT NULL DEFAULT '',
    is_off    boolean NOT NULL DEFAULT false,
    weekdays  smallint[] NOT NULL DEFAULT '{}',
    UNIQUE (user_id, scope, key_date)
);

-- Bloques del patrón base (semana 1..7, quincena 0..13) o de una excepción.
CREATE TABLE planner_blocks (
    id           bigserial PRIMARY KEY,
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exception_id bigint REFERENCES planner_exceptions(id) ON DELETE CASCADE,
    base_scope   text CHECK (base_scope IN ('week', 'fortnight')),
    day_index    smallint,
    pos          integer NOT NULL,
    client_id    text NOT NULL,
    block_type   text NOT NULL CHECK (block_type IN ('action', 'break')),
    start_time   text NOT NULL CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    end_time     text CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    minutes      integer CHECK (minutes BETWEEN 1 AND 600),
    title        text NOT NULL DEFAULT '',
    remind       smallint[] NOT NULL DEFAULT '{}',
    CHECK (
        (exception_id IS NOT NULL AND base_scope IS NULL AND day_index IS NULL)
        OR (exception_id IS NULL AND base_scope IS NOT NULL AND day_index IS NOT NULL)
    )
);
CREATE INDEX planner_blocks_user_idx ON planner_blocks (user_id, base_scope, day_index, pos);
CREATE INDEX planner_blocks_exception_idx ON planner_blocks (exception_id, pos);

-- foldersize.json: caché de 10 min del tamaño de carpetas de Drive.
CREATE TABLE folder_size_cache (
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id     text NOT NULL,
    size_bytes    bigint NOT NULL DEFAULT 0,
    file_count    integer NOT NULL DEFAULT 0,
    unknown_count integer NOT NULL DEFAULT 0,
    cached_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, folder_id)
);

-- Registro de importaciones desde JSON: idempotencia (hash del fichero) y verificación.
CREATE TABLE legacy_imports (
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    resource      text NOT NULL,
    source_sha256 text NOT NULL,
    row_count     integer NOT NULL DEFAULT 0,
    imported_at   timestamptz NOT NULL DEFAULT now(),
    verified_at   timestamptz,
    PRIMARY KEY (user_id, resource)
);
