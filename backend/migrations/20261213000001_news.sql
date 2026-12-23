-- Módulo de Noticias (`_news.php`): estado compartido de feeds, pool y perfil/ranking por usuario.

CREATE TABLE news_feeds (
    feed_id    text PRIMARY KEY,
    etag       text NOT NULL DEFAULT '',
    lm         text NOT NULL DEFAULT '',
    fetched_at bigint NOT NULL DEFAULT 0,
    next_at    bigint NOT NULL DEFAULT 0,
    fails      integer NOT NULL DEFAULT 0,
    ok         boolean,
    status     integer NOT NULL DEFAULT 0,
    err        text NOT NULL DEFAULT '',
    ms         integer NOT NULL DEFAULT 0,
    items      jsonb NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE news_pool (
    id       smallint PRIMARY KEY CHECK (id = 1),
    built_at bigint NOT NULL DEFAULT 0,
    items    jsonb NOT NULL DEFAULT '[]'::jsonb
);

-- Reemplaza news.json, news_feed.json, .news_seen y el índice global data/news_users.json.
CREATE TABLE news_user_state (
    user_id   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    state     jsonb NOT NULL DEFAULT '{"liked":[],"disliked":[],"banned":[],"seen":[],"src":{},"topics":{},"shown":[]}'::jsonb,
    feed_rank jsonb,
    tz        text NOT NULL DEFAULT 'Europe/Madrid',
    pers      boolean NOT NULL DEFAULT true,
    enabled   boolean NOT NULL DEFAULT false,
    last_seen bigint NOT NULL DEFAULT 0,
    done_day  text NOT NULL DEFAULT ''
);

CREATE INDEX news_user_state_cron_idx ON news_user_state (enabled, pers, last_seen);
