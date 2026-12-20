#!/usr/bin/env bash
#
# Deploy the latest Gemi code on the server. Run from /opt/gemi:
#   ./scripts/deploy.sh
#
# Pulls main, rebuilds the image, restarts app + worker (migrations run when
# the app starts), then waits for the health check. DrapX is not touched.

set -Eeuo pipefail
cd "$(dirname "$0")/.."

log() { printf '[deploy] %s %s\n' "$(date -u +%FT%TZ)" "$*"; }

if [ ! -f .env ]; then
  log "No .env here. Copy .env.production.example to .env and fill it in first."
  exit 1
fi

log "pulling latest code"
git pull --ff-only

log "building image (this takes a few minutes)"
docker compose build app

log "starting database and redis"
docker compose up -d postgres redis

log "restarting app and worker"
docker compose up -d app worker

log "waiting for the app to become healthy"
for i in $(seq 1 40); do
  status="$(docker inspect --format '{{.State.Health.Status}}' gemi-app 2>/dev/null || echo starting)"
  if [ "$status" = "healthy" ]; then
    log "app is healthy"
    curl -fsS http://127.0.0.1:3100/healthz && echo
    docker image prune -f >/dev/null
    log "done"
    exit 0
  fi
  sleep 5
done

log "app did not become healthy. Last log lines:"
docker compose logs --tail=60 app
exit 1
