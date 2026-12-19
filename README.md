# Gemi: ChatGPT & Claude SEO

Shopify app that helps stores get found in AI search (ChatGPT, Claude, Gemini, Perplexity).
Built on Shopify's official React Router app template.

## Status

**Step 1: Foundation** (this version)

- Embedded app with App Bridge and session-token auth (template)
- Install, reinstall and uninstall handling
- Shopify Billing: Starter $19, Growth $49, Pro $129, each with a 7-day free trial
- Trial ledger: reinstalling does not give a second free trial
- Billing gate: every page except Plans needs an active plan (trial included)
- Plan cache with `app_subscriptions/update` webhook (keeps pages fast)
- Mandatory privacy webhooks: `customers/data_request`, `customers/redact`, `shop/redact`
- Duplicate-webhook protection (`X-Shopify-Webhook-Id`)
- Postgres, Docker Compose and Caddy (HTTPS) for a single VPS
- `/healthz` health check

**Step 2: Catalog sync**

- First full sync with a Shopify bulk operation (handles 100k+ products; results streamed line by line)
- Bulk progress polling, with the `bulk_operations/finish` webhook as a shortcut and automatic retries
- Product webhooks answered instantly, queued in Redis (BullMQ) and merged: 50 saves of one product in a minute become one sync
- Change detection by field hash, so Shopify's background `updatedAt` bumps cause no work
- Rate-limit-aware GraphQL helper that waits exactly as long as the store's bucket needs
- Nightly reconciliation (03:17 UTC) that catches missed webhooks and deleted products
- Gemi tracks **active** products only: what shoppers and AI assistants can see
- Home page shows live scan progress

Next: Step 3, AI Readiness scan and score.

## Requirements

- Node.js 22.20+ (or 24.5+)
- PostgreSQL 14+ (local, Docker or Supabase)
- Redis 6.2+ for background jobs (Docker: `docker run -d -p 6379:6379 redis:7-alpine`)
- A Shopify Partner account and a development store
- Shopify CLI: `npm install -g @shopify/cli@latest`

## Local development

```bash
npm install
cp .env.example .env              # fill in DATABASE_URL and SHOP_HASH_SALT
npm run config:link               # connect to your app in the Partner Dashboard
npx prisma migrate deploy         # create the tables
npm run dev                       # starts a tunnel and opens the app on your dev store
npm run worker                    # in a second terminal: background jobs
```

`npm run dev` fills in `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` and `SHOPIFY_APP_URL` for you.
Billing always uses test charges in development.

Run the tests and checks:

```bash
npm test
npm run typecheck
npm run lint
```

## Deploying to a VPS (Hetzner)

1. Point a domain's DNS A record at the server (for example `gemi.yourdomain.com`).
2. On the server, install Docker, clone this repo, and create `.env` from `.env.example`
   with the production values. Set `BILLING_TEST=false` only when you are ready for real charges.
3. Put your domain in `Caddyfile`.
4. Start everything:
   ```bash
   docker compose up -d --build
   ```
   Migrations run automatically when the app container starts. The `worker`
   service runs background jobs.
5. Push the app config (URLs, scopes, webhooks) to Shopify:
   ```bash
   npm run deploy
   ```

## Shopify rules this code follows

| Rule | Where |
| --- | --- |
| Embedded app, App Bridge, session tokens | template, `app/routes/app.tsx` |
| All charges through Shopify Billing | `app/shopify.server.ts`, `app/routes/app.plans.tsx` |
| Merchants can switch plans | `app/routes/app.plans.tsx` |
| Mandatory privacy webhooks, 401 on bad HMAC, done within 30 days | `app/routes/webhooks.*.tsx`, `app/lib/compliance.server.ts` |
| Delete store data after uninstall | `shop/redact` handler |
| Minimum access scopes | `shopify.app.toml` |
| Unique app name, starts with our brand | `shopify.app.toml` |
| Built for Shopify speed: no Shopify API call on every page load | `app/lib/billing.server.ts` (plan cache) |

## Adding a new per-store table

Every table that stores data for a shop must also be cleared in
`handleShopRedact` (`app/lib/compliance.server.ts`). Shopify requires deleting
all store data after uninstall.
