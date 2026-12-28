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
- Postgres and Docker Compose for a single VPS shared with DrapX (see DEPLOY.md)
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

**Step 3: AI Readiness score and fixes**

- Score out of 100: 60% product data (12 weighted checks per product), 40% store setup
- Product checks: description length, Shopify category, images, alt text, meta description, brand, product type, page title, SKUs, price, stock, title length. Counted in one SQL pass, fast for 100k products
- Store checks (background job after each scan and nightly): password protection, robots.txt blocking 10 AI crawlers, Shopify's /llms.txt and /agents.md, Gemi's app embed on/off, theme's own Product schema, IndexNow key reachable
- Home page: score, top 5 fixes, setup status, "Check again"; Fixes page lists every issue; each issue lists its products with links to edit them

**Step 4: Structured data (theme app extension `extensions/gemi-schema`)**

- App embed, server-rendered Liquid only (no JavaScript): Product with all variants as offers, GTIN from valid barcodes, brand, category, up to 10 images, ratings from Shopify's standard review metafields; BreadcrumbList; Organization and WebSite with search on the home page
- Merchant can switch each part off in the theme editor
- One-click "Turn on structured data" link (theme editor deep link with activateAppId)
- Never edits theme files (Built for Shopify rule)

**Step 5: IndexNow**

- Per-store key served at `/apps/gemi/indexnow/<key>.txt` through the app proxy
- Only products whose content changed (or were deleted) are submitted, batched every 5 minutes per store, up to 10,000 URLs per request
- Paused for password-protected stores; 429 retried; 403 (key not reachable, e.g. app proxy path renamed) shown on the Home page

**Setup flow** (`app/routes/app.setup.tsx`, shown on first open; "Finish later" goes to Home, which offers to continue)

1. Markets: the store's language and main selling country. Every plan has one main market; Pro can give prompts their own
2. Store scan: products (waits for the catalog sync), collections, pages, policies and homepage, shown live with Done / In progress / Unavailable
3. Your profile: 5 short sections drafted by AI from the scan (one call per store), edited by the merchant; Content studio uses it
4. Questions: 10 suggested shopper questions in the store's language; ticked ones are tracked and checked live right away

**Step 6: AI visibility tracking** (switched on per assistant by API keys in `.env`)

- Merchants track shopper questions; Gemi asks ChatGPT (OpenAI Responses API with web search), Gemini (Google Search grounding), Perplexity (Agent API, `perplexity/sonar`), and model-only Claude, Grok (xAI Responses API) and Meta AI (Meta Model API, contributor tier). Default models: `gpt-5.4-mini`, `gemini-2.5-flash`, `perplexity/sonar`, `claude-haiku-5-5`, `grok-4.3`, `muse-spark-1.3-contributor` (override with `*_MODEL`) and records: mentioned or not, list position, own site cited, competitors named, source URLs
- Two kinds of check: **model-only** (no web search, a fraction of the cost) for the regular runs, and **live** (web search) when a prompt is added or the merchant presses Check now
- Monthly budgets, reset on the 1st (UTC), counted in `CheckUsage` when a check is queued (retries never count twice). A question = one prompt asked of the plan's assistants
  - Starter: 10 prompts, 3 assistants, 100 model-only + 10 live questions, 50 AI product drafts
  - Growth: 25 prompts, 5 assistants (adds Claude and Grok), 250 + 25, 200 drafts, 20 content drafts
  - Pro: 100 prompts, 6 assistants (adds Meta AI) and markets, 1,000 + 75, 1,000 drafts, 80 content drafts
  - Free trial (7 days): 5 prompts, 50 model-only, 5 live, 10 drafts, 3 content drafts
- The scheduler spreads the model-only budget over the month: every `ceil(30 × prompts / budget)` days, prompts checked longest ago first
- After the first catalog scan, 3 suggested prompts are added and checked live (once per store)
- Cost controls:
  - Live web search only on ChatGPT, Gemini and Perplexity (`LIVE_ENGINES`); the others answer model-only even in a live check
  - Answers capped at 900 output tokens; Gemini thinking off; Meta reasoning set to minimal
  - Regular ChatGPT and Claude checks go through the OpenAI and Anthropic Batch APIs (half price, within 24 h): submitted hourly, collected every 15 minutes; anything a batch can't answer falls back to a normal check. `AI_BATCH=off` runs them right away
  - Gemini's Google Search grounding has a free daily allowance before it is billed
- A warning banner appears at 80% of a monthly budget, with the reset date
- Brand Perception (all plans): a weekly AI summary of how assistants describe the store (tone, what they praise, doubts they raise), written from the sentences in answers that mention it, plus the latest mention from each assistant
- Separate queue with a global rate limit; failed or rate-limited calls are retried and never counted as "not mentioned"
- Prompt ideas generated from the store's own catalog (no AI needed)
- With no keys set, the page explains tracking starts soon and merchants can already add prompts

**AI traffic and revenue** (web pixel `extensions/gemi-pixel`)

- Counts visits arriving from ChatGPT, Perplexity, Gemini, Copilot, Claude, DeepSeek, Grok and Meta AI (referrer or utm_source), and orders those visitors place within 30 days
- Daily totals only: no customer data, IPs or order details stored; each order counted once
- Runs only with the shopper's analytics consent; activated automatically on install

**AI product fixes**

- On the Fixes page for short descriptions, missing page titles, missing meta descriptions and missing image alt text: "Draft with AI" per product or for a whole page of products
- Drafts are written in the worker from each product's own details (no invented facts) through a rate-limited queue, using whichever AI key is set (`AI_FIX_PROVIDER` picks one)
- Merchant reviews and edits every draft (descriptions as plain text), then Apply, Apply all or Dismiss; nothing changes in the store before that
- Descriptions are cleaned to simple formatting tags only; the product is re-synced after applying so the score updates at once
- Monthly allowance per plan (resets on the 1st): trial 10, Starter 50, Growth 200, Pro 1,000 products
- Needs `write_products` and `write_files` (alt text through `fileUpdate`)

**ChatGPT product feed (Pro)**

- Feed issues report from each build: products left out (not on the Online Store, no image, no price) and products missing a category, description or SKU, or out of stock, with example products linked to Shopify admin
- One row per variant in OpenAI's product feed format (JSONL): title, plain-text description, link, brand, seller, images, price and sale price, availability, options, ratings and return policy
- Built from its own bulk export, streamed and gzipped; rebuilt nightly at 05:23 UTC and on demand (once an hour)
- Served at `/feed/<secret token>.jsonl`, and as CSV at `/feed/<secret token>.csv`; the merchant can replace the address; stops when the store leaves Pro or uninstalls

**Accuracy Guard (Growth and Pro)**

- After each AI visibility run, finds sentences that name the store or its products and checks prices, stock, return windows, free returns and free shipping against the catalog and the store's own policies
- "Wrong" when the answer contradicts the store, "Check" when it promises something the policy doesn't say; silent when Gemi can't tell (another currency, no policy)
- Issues close by themselves when the next answer stops repeating them

**Content studio (Growth and Pro)**

- AI drafts FAQ pages and buying guides from the store's products and policies (never invents prices or promises); 20 a month on Growth, 80 on Pro, 3 in the trial
- Merchant edits (simple text with ## headings and - bullets), then Publish or Save hidden; FAQ becomes a page, a guide becomes a blog post (a "Guides" blog is created if there is none)

**Markets and languages (Pro)**

- Each tracked prompt can have a country and a language; ChatGPT, Claude and Perplexity get the country as their web search location, and every assistant is told the language
- AI visibility shows mention rates by market

**Plans page** marks features that aren't built yet as "Coming soon" (keep the App Store listing in line with it).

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
npm run worker                    # in a second terminal: background jobs and AI checks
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

See [DEPLOY.md](DEPLOY.md). Gemi shares the server with DrapX: its own
containers, data folders and port (`127.0.0.1:3100`), behind the web server
that already serves DrapX.

## Shopify rules this code follows

| Rule                                                             | Where                                                       |
| ---------------------------------------------------------------- | ----------------------------------------------------------- |
| Embedded app, App Bridge, session tokens                         | template, `app/routes/app.tsx`                              |
| All charges through Shopify Billing                              | `app/shopify.server.ts`, `app/routes/app.plans.tsx`         |
| Merchants can switch plans                                       | `app/routes/app.plans.tsx`                                  |
| Mandatory privacy webhooks, 401 on bad HMAC, done within 30 days | `app/routes/webhooks.*.tsx`, `app/lib/compliance.server.ts` |
| Delete store data after uninstall                                | `shop/redact` handler                                       |
| Minimum access scopes                                            | `shopify.app.toml`                                          |
| Unique app name, starts with our brand                           | `shopify.app.toml`                                          |
| Built for Shopify speed: no Shopify API call on every page load  | `app/lib/billing.server.ts` (plan cache)                    |

## Adding a new per-store table

Every table that stores data for a shop must also be cleared in
`handleShopRedact` (`app/lib/compliance.server.ts`). Shopify requires deleting
all store data after uninstall.
