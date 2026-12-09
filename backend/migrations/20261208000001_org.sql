-- Organización (bloque B de main): Pomodoro con registro de sesiones y zonas horarias del reloj.
-- Equivale a focus.json y zones.json de PHP.

CREATE TABLE focus_prefs (
    user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    focus_min   integer NOT NULL DEFAULT 25 CHECK (focus_min BETWEEN 1 AND 180),
    short_min   integer NOT NULL DEFAULT 5 CHECK (short_min BETWEEN 1 AND 60),
    long_min    integer NOT NULL DEFAULT 15 CHECK (long_min BETWEEN 1 AND 90),
    cycles      integer NOT NULL DEFAULT 4 CHECK (cycles BETWEEN 2 AND 8),
    auto_next   boolean NOT NULL DEFAULT false,
    sound       boolean NOT NULL DEFAULT true
);

-- Sesiones recientes (hasta 2 000 y 90 días); lo anterior se agrega por día en focus_daily.
CREATE TABLE focus_sessions (
    id          bigserial PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    at_ms       bigint NOT NULL CHECK (at_ms >= 946684800000),
    planned_min integer NOT NULL CHECK (planned_min BETWEEN 1 AND 180),
    actual_sec  integer NOT NULL CHECK (actual_sec BETWEEN 0 AND 36000),
    completed   boolean NOT NULL DEFAULT false,
    label       text NOT NULL DEFAULT '',
    UNIQUE (user_id, at_ms)
);

CREATE TABLE focus_daily (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day     date NOT NULL,
    secs    integer NOT NULL DEFAULT 0 CHECK (secs BETWEEN 0 AND 432000),
    n       integer NOT NULL DEFAULT 0 CHECK (n BETWEEN 0 AND 1000),
    ok      integer NOT NULL DEFAULT 0 CHECK (ok BETWEEN 0 AND 1000),
    PRIMARY KEY (user_id, day)
);

CREATE TABLE user_zones (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pos     smallint NOT NULL,
    tz      text NOT NULL,
    label   text NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, pos),
    UNIQUE (user_id, tz)
);
