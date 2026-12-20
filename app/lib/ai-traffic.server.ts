import { createHash, randomUUID } from "node:crypto";

import db from "../db.server";
import { redisConnection } from "./queue.server";
import type { PixelEvent } from "./ai-traffic";

// The collect endpoint is public (the pixel runs in shoppers' browsers), so
// it accepts only known stores, caps requests per store, and counts each
// order once.
const MAX_EVENTS_PER_SHOP_PER_MINUTE = 600;

async function shopIsActive(shop: string): Promise<boolean> {
  const redis = redisConnection();
  const cacheKey = `gemi:active:${shop}`;
  const cached = await redis.get(cacheKey);
  if (cached !== null) return cached === "1";
  const row = await db.shop.findUnique({
    where: { shop },
    select: { uninstalledAt: true },
  });
  const active = Boolean(row && !row.uninstalledAt);
  await redis.set(cacheKey, active ? "1" : "0", "EX", 600);
  return active;
}

async function underRateLimit(shop: string): Promise<boolean> {
  const redis = redisConnection();
  const key = `gemi:pixel:rate:${shop}:${Math.floor(Date.now() / 60_000)}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 120);
  return count <= MAX_EVENTS_PER_SHOP_PER_MINUTE;
}

/** True the first time an order is seen (kept 7 days; hashed, not stored raw). */
async function firstTimeOrder(
  shop: string,
  orderRef: string,
): Promise<boolean> {
  const hash = createHash("sha256")
    .update(`${shop}:${orderRef}`)
    .digest("hex")
    .slice(0, 32);
  const result = await redisConnection().set(
    `gemi:pixel:order:${hash}`,
    "1",
    "EX",
    7 * 86400,
    "NX",
  );
  return result === "OK";
}

export type RecordResult = "recorded" | "ignored";

export async function recordPixelEvent(
  event: PixelEvent,
): Promise<RecordResult> {
  if (!(await shopIsActive(event.shop))) return "ignored";
  if (!(await underRateLimit(event.shop))) return "ignored";
  if (
    event.type === "order" &&
    !(await firstTimeOrder(event.shop, event.orderRef))
  )
    return "ignored";

  const day = new Date().toISOString().slice(0, 10); // UTC day
  const visits = event.type === "visit" ? 1 : 0;
  const orders = event.type === "order" ? 1 : 0;
  const revenue = event.type === "order" ? event.amount : 0;
  const currency = event.type === "order" ? event.currency : null;

  // One row per store, day and source; counters are added atomically.
  await db.$executeRawUnsafe(
    `INSERT INTO "AiTraffic" ("id","shop","day","source","visits","orders","revenue","currency")
     VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8)
     ON CONFLICT ("shop","day","source") DO UPDATE SET
       "visits" = "AiTraffic"."visits" + EXCLUDED."visits",
       "orders" = "AiTraffic"."orders" + EXCLUDED."orders",
       "revenue" = "AiTraffic"."revenue" + EXCLUDED."revenue",
       "currency" = COALESCE(EXCLUDED."currency", "AiTraffic"."currency")`,
    randomUUID(),
    event.shop,
    day,
    event.source,
    visits,
    orders,
    revenue,
    currency,
  );
  return "recorded";
}

export interface TrafficSummaryRow {
  source: string;
  visits: number;
  orders: number;
  revenue: number;
  currency: string | null;
}

/** Totals per AI assistant for the last `days` days, busiest first. */
export async function trafficSummary(
  shop: string,
  days = 30,
): Promise<TrafficSummaryRow[]> {
  const since = new Date(Date.now() - days * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const rows = (await db.$queryRawUnsafe(
    `SELECT "source", SUM("visits")::int AS visits, SUM("orders")::int AS orders,
            SUM("revenue")::float AS revenue, MAX("currency") AS currency
     FROM "AiTraffic" WHERE "shop" = $1 AND "day" >= $2::date
     GROUP BY "source" ORDER BY visits DESC`,
    shop,
    since,
  )) as TrafficSummaryRow[];
  return rows.map((r) => ({
    ...r,
    visits: Number(r.visits),
    orders: Number(r.orders),
    revenue: Number(r.revenue),
  }));
}
