#!/usr/bin/env bash
#
# One-time setup of Gemi on the Hetzner server (which already runs DrapX).
# Run as root:  bash /opt/gemi/scripts/server-setup.sh
#
# It only checks things and creates Gemi's folders. It does not change DrapX,
# the firewall or the host web server.

set -Eeuo pipefail
cd "$(dirname "$0")/.."

log() { printf '[setup] %s\n' "$*"; }

command -v docker >/dev/null || { log "Docker is missing. DrapX uses it, so this is unexpected: install Docker first."; exit 1; }
docker compose version >/dev/null || { log "The docker compose plugin is missing."; exit 1; }

log "creating data folders"
mkdir -p /opt/gemi-postgres /opt/gemi-redis /opt/gemi-backups
chmod 700 /opt/gemi-backups

if [ ! -f .env ]; then
  cp .env.production.example .env
  chmod 600 .env
  sed -i "s/^POSTGRES_PASSWORD=$/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env
  sed -i "s/^SHOP_HASH_SALT=$/SHOP_HASH_SALT=$(openssl rand -hex 32)/" .env
  log "created .env with a database password and SHOP_HASH_SALT."
  log "Now fill in SHOPIFY_API_KEY, SHOPIFY_API_SECRET and SHOPIFY_APP_URL:  nano /opt/gemi/.env"
else
  log ".env already exists; left as it is."
fi

log "port check (Gemi uses 127.0.0.1:3100):"
if ss -ltn | grep -q ':3100 '; then log "  port 3100 is already in use. Change it in docker-compose.yml."; else log "  3100 is free"; fi

log "which web server holds port 443 (add the Gemi site to that one):"
ss -ltnp 2>/dev/null | grep ':443 ' || log "  nothing on 443?"

log "memory now:"
free -m

log "Next: fill in .env, add the web server site from deploy/, then run ./scripts/deploy.sh"
