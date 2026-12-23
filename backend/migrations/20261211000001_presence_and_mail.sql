-- Latido de actividad (presence.json en PHP): permite al cron saber si Launchpad está abierto
-- antes de enviar avisos del planificador por correo. `acks` = avisos ya mostrados en el navegador
-- ({"pl:2026-12-11:bloque:10": epoch}), con vigencia de 3 días.
CREATE TABLE user_presence (
    user_id   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_seen timestamptz NOT NULL DEFAULT now(),
    acks      jsonb NOT NULL DEFAULT '{}'::jsonb
);
