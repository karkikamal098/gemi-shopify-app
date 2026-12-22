# Deploying Gemi to the Hetzner server

Gemi runs on the same server as DrapX. The two never share containers,
databases, volumes or ports:

| | DrapX | Gemi |
|---|---|---|
| Folder | `/opt/drapx` | `/opt/gemi` |
| Containers | `drapx-*` | `gemi-*` |
| App port | `3000` | `127.0.0.1:3100` (server only) |
| Data | `/opt/drapx-postgres`, `/opt/drapx-redis` | `/opt/gemi-postgres`, `/opt/gemi-redis` |
| Backups | R2, 03:15 | `/opt/gemi-backups`, 04:25 |

Ports 80 and 443 stay with the web server that already serves DrapX. You
add one site to it for Gemi's domain.

## 0. Before you start

- **A production app.** Keep the app you use with `npm run dev` for
  development only. `npm run dev` rewrites that app's URLs to a temporary
  tunnel each time, so it would break real stores if they used it. In the
  [Dev Dashboard](https://dev.shopify.com/dashboard), create a second app named
  **Gemi: ChatGPT Claude SEO AEO**, set its distribution to **Public**, and copy
  its client ID and client secret.
- **A domain** for Gemi, e.g. `gemi.yourdomain.com`. Add a DNS **A record**
  pointing at the server's IP (the same IP as `app.drapx.com`).
- **Memory.** The server has 4 GB. Gemi's containers are capped at about
  1.5 GB together. Check `free -m` after the first deploy.

## 1. Get the code onto the server (once)

```bash
ssh root@<server-ip>
cd /opt
git clone https://github.com/karkikamal098/gemi-shopify-app.git gemi
cd /opt/gemi
bash scripts/server-setup.sh
```

The setup script creates Gemi's folders, writes `/opt/gemi/.env` with a fresh
database password and `SHOP_HASH_SALT`, checks that port 3100 is free, and
shows which web server holds port 443.

If the repo is private, `git clone` asks for a login. Use a GitHub
[fine-grained token](https://github.com/settings/personal-access-tokens) with
read access to this one repo, or add a deploy key.

## 2. Fill in `.env`

```bash
nano /opt/gemi/.env
```

Set `SHOPIFY_API_KEY` (client ID), `SHOPIFY_API_SECRET` (client secret) and
`SHOPIFY_APP_URL=https://gemi.yourdomain.com`. Add the AI keys whenever you
have them; each feature switches on when its key is set. Restart with
`./scripts/deploy.sh` after changing `.env`.

## 3. Add the Gemi site to the web server

`server-setup.sh` printed which program listens on 443.

**nginx:** edit the domain in `deploy/nginx-gemi.conf`, then

```bash
cp deploy/nginx-gemi.conf /etc/nginx/sites-available/gemi
ln -s /etc/nginx/sites-available/gemi /etc/nginx/sites-enabled/gemi
nginx -t && systemctl reload nginx
certbot --nginx -d gemi.yourdomain.com
```

**Caddy:** add the block from `deploy/Caddyfile-gemi` to `/etc/caddy/Caddyfile`
with your domain, then `caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy`.

`nginx -t` or `caddy validate` checks the whole config before reloading, so a
typo can't take DrapX down.

## 4. Start Gemi

```bash
cd /opt/gemi
./scripts/deploy.sh
```

The first build takes a few minutes. Database migrations run when the app
starts. Check it from your own computer: `https://gemi.yourdomain.com/healthz`
should show `{"ok":true}`.

## 5. Point Shopify at the server

On your PC, in the project folder:

```bash
node scripts/make-production-config.mjs <production client ID> gemi.yourdomain.com
npx shopify app deploy --config production
```

This uploads the production app's URLs, permissions, webhooks, app proxy, the
structured data theme extension and the AI traffic pixel. Commit
`shopify.app.production.toml` so the server and PC agree.

## 6. Nightly backups

```bash
crontab -e
# add:
25 4 * * * /opt/gemi/scripts/backup-db.sh >> /var/log/gemi-backup.log 2>&1
```

Run `/opt/gemi/scripts/backup-db.sh` once by hand to check that it works.
Backups on the server's own disk don't survive losing the server, so copy them
somewhere else now and then.

## 7. Monitoring

Set these in `/opt/gemi/.env`, then run `./scripts/deploy.sh`:

- `OPS_TOKEN`: a long random value (`openssl rand -hex 24`). The status page is
  then at `https://gemi.yourdomain.com/ops/status?token=<OPS_TOKEN>`: queues,
  failed jobs, AI errors and usage, stores. Add `&format=json` for an uptime
  monitor. Without `OPS_TOKEN` the page doesn't exist.
- `ALERT_WEBHOOK_URL`: a Slack or Discord incoming webhook. The worker checks
  every hour and posts alerts (each one at most every 6 hours), plus a daily
  summary at 03:47 UTC. If the summary stops arriving, the worker is down.

Shopify shows webhook delivery failures in the Dev Dashboard under the app's
monitoring page; keep the failure rate under 0.5%.

## 8. Privacy policy and business details

Set `LEGAL_NAME`, `LEGAL_ADDRESS`, `SUPPORT_EMAIL` and `HOSTING_LOCATION` in
`.env`. The policy is then at `https://gemi.yourdomain.com/privacy`: use that
address in the App Store listing. If you use Gemini, use a paid API key: the
policy says AI providers don't train on Gemi's data, which isn't true of
Google's free tier.

## 9. Load test (before launch)

See `scripts/load-test/README.md`. Run it against a staging deployment and a
development store, never against production.

## Updating later

```bash
ssh root@<server-ip>
cd /opt/gemi && ./scripts/deploy.sh
```

If you changed `shopify.app.toml` (permissions, webhooks) or the extensions,
also run step 5 again on your PC.

## Useful commands

```bash
docker compose ps                       # status of Gemi's containers
docker compose logs -f app              # web app logs
docker compose logs -f worker           # background jobs
docker stats --no-stream                # memory of every container (DrapX too)
docker exec -it gemi-db psql -U gemi    # database shell
```

## Billing in production

`BILLING_TEST=false` means real charges. Development stores, including the
ones Shopify's App Store reviewers use, still get test charges automatically,
because they can't pay real ones.
