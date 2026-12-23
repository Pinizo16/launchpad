-- Estado del cron (antes ficheros JSON en data/).

-- cron_health.json: cuándo corrió cada módulo del cron y si falló (lo lee GET /health).
CREATE TABLE cron_health (
    module   text PRIMARY KEY,
    last_run timestamptz NOT NULL DEFAULT now(),
    ok       boolean NOT NULL DEFAULT true,
    error    text,
    ms       integer NOT NULL DEFAULT 0
);

-- planner_mail.json: avisos del planificador ya gestionados (clave pl:AAAA-MM-DD:<bloque>:<min>).
-- status: sent | skipped_ack | failed. Se purgan a los 3 días.
CREATE TABLE planner_mail_state (
    user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key      text NOT NULL,
    status   text NOT NULL CHECK (status IN ('sent', 'skipped_ack', 'failed')),
    attempts integer NOT NULL DEFAULT 0,
    t        bigint NOT NULL,
    error    text,
    PRIMARY KEY (user_id, key)
);
