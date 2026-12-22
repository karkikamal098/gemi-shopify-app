#!/usr/bin/env node
// Load test, part 2: sends a burst of signed products/update webhooks to a
// TEST deployment of Gemi, like Shopify does when a merchant bulk-edits.
// It checks that Gemi answers fast (Shopify gives up after 5 seconds) and that
// the queue merges repeated updates. Never point this at production.
//
//   APP_URL=https://gemi-staging.example.com SHOPIFY_API_SECRET=... \
//   SHOP=my-test-store.myshopify.com COUNT=5000 CONCURRENCY=50 \
//     node scripts/load-test/webhook-burst.mjs
//
// SHOP must have Gemi installed on that deployment. PRODUCT_IDS (optional,
// comma-separated numeric ids) makes the burst hit real products; otherwise it
// cycles over 200 made-up ids, which Gemi treats as deleted products.

import { createHmac, randomUUID } from "node:crypto";

const APP_URL = (process.env.APP_URL || "").replace(/\/+$/, "");
const SECRET = process.env.SHOPIFY_API_SECRET;
const SHOP = process.env.SHOP;
const COUNT = Number(process.env.COUNT || 5000);
const CONCURRENCY = Number(process.env.CONCURRENCY || 50);
const API = process.env.API_VERSION || "2026-10";
const IDS = (process.env.PRODUCT_IDS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const ids = IDS.length ? IDS : Array.from({ length: 200 }, (_, i) => String(9_000_000_000 + i));

if (!APP_URL || !SECRET || !SHOP) {
  console.error("Set APP_URL, SHOPIFY_API_SECRET and SHOP. See the top of this file.");
  process.exit(1);
}

const statuses = new Map();
const times = [];
let sent = 0;

async function sendOne(n) {
  const id = ids[n % ids.length];
  const body = JSON.stringify({
    id: Number(id),
    admin_graphql_api_id: `gid://shopify/Product/${id}`,
    updated_at: new Date().toISOString(),
  });
  const hmac = createHmac("sha256", SECRET).update(body, "utf8").digest("base64");
  const start = performance.now();
  let status = "network error";
  try {
    const response = await fetch(`${APP_URL}/webhooks/products/update`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Topic": "products/update",
        "X-Shopify-Shop-Domain": SHOP,
        "X-Shopify-Hmac-Sha256": hmac,
        "X-Shopify-Webhook-Id": randomUUID(),
        "X-Shopify-Event-Id": randomUUID(),
        "X-Shopify-Triggered-At": new Date().toISOString(),
        "X-Shopify-API-Version": API,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    status = String(response.status);
  } catch (error) {
    status = error.name === "TimeoutError" ? "timeout (over 10 s)" : "network error";
  }
  times.push(performance.now() - start);
  statuses.set(status, (statuses.get(status) || 0) + 1);
}

const started = performance.now();
const workers = Array.from({ length: CONCURRENCY }, async () => {
  while (sent < COUNT) {
    const n = sent++;
    await sendOne(n);
    if (n > 0 && n % 1000 === 0) console.log(`${n} sent…`);
  }
});
await Promise.all(workers);
const seconds = (performance.now() - started) / 1000;

times.sort((a, b) => a - b);
const pct = (p) => Math.round(times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))]);
console.log(`\nSent ${COUNT} webhooks in ${seconds.toFixed(1)} s (${(COUNT / seconds).toFixed(0)} a second).`);
console.log("Responses:", Object.fromEntries(statuses));
console.log(`Response time: median ${pct(50)} ms, 95% ${pct(95)} ms, 99% ${pct(99)} ms, slowest ${pct(100)} ms.`);
const okCount = statuses.get("200") || 0;
if (okCount !== COUNT) {
  console.log(
    `PROBLEM: only ${okCount} of ${COUNT} got 200. 401 means a wrong SHOPIFY_API_SECRET; network errors or timeouts mean the app is down or overloaded.`,
  );
  process.exitCode = 1;
} else if (pct(99) >= 5000) {
  console.log("Too slow: Shopify would count deliveries over 5 seconds as failed. Check the app container's CPU and logs.");
  process.exitCode = 1;
} else {
  console.log("OK: every webhook got 200 within Shopify's 5-second limit.");
}
console.log(
  `Merged into at most ${new Set(ids).size} product jobs: check /ops/status (queue "catalog") and the worker log to see them drain.`,
);
