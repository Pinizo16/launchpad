#!/usr/bin/env bash
# Simula en local el cron de producción (una llamada por minuto a cron/admin).
# Uso: LP_CRON_SECRET=xxxx ./scripts/cron-local.sh [URL_BASE] [SEGUNDOS]
#   URL_BASE  por defecto http://127.0.0.1:8080   (LP_BIND_ADDR del backend)
#   SEGUNDOS  intervalo entre llamadas, por defecto 60
# Una sola ejecución con detalle: añade &debug=1&force=1 a la URL y llama con curl una vez.
set -u
BASE="${1:-http://127.0.0.1:8080}"
EVERY="${2:-60}"
: "${LP_CRON_SECRET:?Define LP_CRON_SECRET (el mismo valor que en backend/.env)}"
echo "Cron local → $BASE cada ${EVERY}s (Ctrl+C para parar)"
while true; do
  printf '[%s] ' "$(date '+%F %T')"
  curl -fsS --max-time 120 "$BASE/app/api/index.php?path=cron/admin&secret=$LP_CRON_SECRET" || echo "ERROR (¿backend parado o secreto incorrecto?)"
  echo
  sleep "$EVERY"
done
