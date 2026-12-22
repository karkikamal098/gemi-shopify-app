# Load test

Two scripts to check Gemi with a large catalog and a webhook flood before real
merchants do. Use a **development store** and a **staging deployment**
(a second copy of Gemi on its own domain, linked to the dev app), never the
production app.

## 1. A large catalog

```bash
SHOP=my-test-store.myshopify.com ADMIN_TOKEN=shpat_... COUNT=10000 VARIANTS=3 \
  node scripts/load-test/seed-products.mjs
```

- `ADMIN_TOKEN`: in the dev store's admin, Settings › Apps › Develop apps ›
  create an app with `write_products`, install it, and copy the Admin API token.
- Creates `COUNT` products with `VARIANTS` sizes each in one bulk import. One in
  three has weak data (short description, no brand, no SEO), so Gemi finds fixes.
- It refuses to run on a store that isn't a development store.
- Shopify allows only 1,000 new variants a day once a store has 50,000, so keep
  `COUNT × VARIANTS` under 50,000.
- Remove them afterwards by filtering products by the tag `gemi-load-test`.

Then open Gemi on that store and watch:

- the worker log and `/ops/status` (queue "catalog") while the sync runs;
- that the Home page shows the score and the Fixes pages load quickly;
- the ChatGPT feed build on a Pro plan (`BILLING_BYPASS=Pro` on staging).

## 2. A webhook flood

```bash
APP_URL=https://gemi-staging.example.com SHOPIFY_API_SECRET=... \
SHOP=my-test-store.myshopify.com COUNT=5000 CONCURRENCY=50 \
  node scripts/load-test/webhook-burst.mjs
```

Sends `COUNT` signed `products/update` webhooks, `CONCURRENCY` at a time, and
reports how many got 200 and how fast. Shopify counts a delivery as failed after
5 seconds. `PRODUCT_IDS=123,456` makes it hit real products; otherwise it uses
200 made-up ids, which Gemi treats as deleted products. Gemi merges repeated
updates to one product into one job, so the queue should stay small.

Watch `docker stats` on the server during the run: DrapX shares it.
