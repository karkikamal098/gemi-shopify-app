import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { createGzip } from "node:zlib";

import db from "../../db.server";
import { unauthenticated } from "../../shopify.server";
import { shopifyGraphql, type AdminClient } from "../shopify-graphql.server";
import { addCatalogJob, enqueuePollBulk, jobId } from "../queue.server";
import { isPlanName, planHasFeature } from "../plans";
import {
  FEED_BULK_QUERY,
  addFeedIssues,
  emptyIssueReport,
  feedIssues,
  feedRows,
  groupFeedLines,
  type FeedIssueReport,
  type FeedShop,
} from "./feed";

// A build still marked BUILDING after this long has stalled.
const BUILD_TIMEOUT_MS = 6 * 3600 * 1000;
// Manual rebuilds: at most one an hour per store.
export const MANUAL_REBUILD_GAP_MS = 3600 * 1000;

async function adminFor(shop: string): Promise<AdminClient> {
  const { admin } = await unauthenticated.admin(shop);
  return admin;
}

/** Whether the store's plan includes the ChatGPT feed. */
export async function shopHasFeed(shop: string): Promise<boolean> {
  const row = await db.shop.findUnique({
    where: { shop },
    select: { plan: true, uninstalledAt: true },
  });
  const plan: unknown = row?.plan;
  return Boolean(
    row &&
    !row.uninstalledAt &&
    isPlanName(plan) &&
    planHasFeature(plan, "feed"),
  );
}

/** The store's feed row, created (with its secret token) on first use. */
export async function ensureFeed(shop: string) {
  const existing = await db.productFeed.findUnique({ where: { shop } });
  if (existing) return existing;
  return db.productFeed.upsert({
    where: { shop },
    create: {
      shop,
      token: randomBytes(24).toString("base64url"),
      status: "NEVER",
    },
    update: {},
  });
}

export interface FeedStatus {
  token: string;
  status: string;
  rows: number;
  products: number;
  skipped: number;
  bytes: number;
  error: string | null;
  generatedAt: Date | null;
  startedAt: Date | null;
  issues: FeedIssueReport | null;
}

export async function feedStatus(shop: string): Promise<FeedStatus> {
  const feed = await ensureFeed(shop);
  const stalled =
    feed.status === "BUILDING" &&
    feed.startedAt &&
    Date.now() - feed.startedAt.getTime() > BUILD_TIMEOUT_MS;
  return {
    token: feed.token,
    status: stalled ? "FAILED" : feed.status,
    rows: feed.rows,
    products: feed.products,
    skipped: feed.skipped,
    bytes: feed.bytes,
    error: stalled
      ? "The last build stalled. Rebuild to try again."
      : feed.error,
    generatedAt: feed.generatedAt,
    startedAt: feed.startedAt,
    issues: (feed.issues as FeedIssueReport | null) ?? null,
  };
}

/** Queues a rebuild (from the Feed page or the nightly schedule). */
export async function enqueueFeedBuild(shop: string) {
  await addCatalogJob(
    "feedBuild",
    { shop },
    { jobId: jobId("feed", shop), removeOnComplete: true, removeOnFail: true },
  );
}

/** Worker: starts a bulk export of the catalog for the feed. */
export async function startFeedBuild(shop: string) {
  if (!(await shopHasFeed(shop))) return;
  const feed = await ensureFeed(shop);
  if (
    feed.status === "BUILDING" &&
    feed.startedAt &&
    Date.now() - feed.startedAt.getTime() < BUILD_TIMEOUT_MS
  ) {
    return; // one build at a time
  }

  const sync = await db.catalogSync.create({
    data: { shop, kind: "FEED", status: "RUNNING" },
  });
  try {
    await db.productFeed.update({
      where: { shop },
      data: { status: "BUILDING", startedAt: new Date(), error: null },
    });

    const admin = await adminFor(shop);
    const result = await shopifyGraphql<{
      bulkOperationRunQuery: {
        bulkOperation: { id: string } | null;
        userErrors: { message: string }[];
      };
    }>(
      admin,
      `#graphql
      mutation GemiBulkFeed($query: String!) {
        bulkOperationRunQuery(query: $query, groupObjects: false) {
          bulkOperation { id }
          userErrors { field message }
        }
      }`,
      { query: FEED_BULK_QUERY },
    );
    const { bulkOperation, userErrors } = result.bulkOperationRunQuery;
    if (!bulkOperation || userErrors.length) {
      const message =
        userErrors.map((e) => e.message).join("; ") ||
        "Shopify didn't start the export";
      await db.catalogSync.update({
        where: { id: sync.id },
        data: { status: "FAILED", error: message, finishedAt: new Date() },
      });
      await failFeed(
        shop,
        `Shopify didn't start the export: ${message}. It will try again tonight.`,
      );
      return;
    }
    await db.catalogSync.update({
      where: { id: sync.id },
      data: { bulkOperationId: bulkOperation.id },
    });
    await enqueuePollBulk(shop, sync.id, 10_000);
  } catch (error) {
    // Don't leave the build "in progress": that would block the retries.
    try {
      await db.catalogSync.update({
        where: { id: sync.id },
        data: {
          status: "FAILED",
          error: String(error).slice(0, 500),
          finishedAt: new Date(),
        },
      });
      await failFeed(
        shop,
        "Shopify didn't start the export. It will try again tonight.",
      );
    } catch (saveError) {
      console.error("Could not mark the feed build as failed:", saveError);
    }
    throw error; // the queue retries the job
  }
}

export async function failFeed(shop: string, message: string) {
  await db.productFeed.updateMany({
    where: { shop },
    data: { status: "FAILED", error: message.slice(0, 500) },
  });
}

const SHOP_QUERY = `#graphql
  query GemiFeedShop {
    shop {
      name
      currencyCode
      primaryDomain { url }
      billingAddress { countryCodeV2 }
      shopPolicies { type url }
    }
  }`;

async function feedShop(admin: AdminClient): Promise<FeedShop> {
  const { shop } = await shopifyGraphql<{
    shop: {
      name: string;
      currencyCode: string;
      primaryDomain: { url: string };
      billingAddress: { countryCodeV2: string | null } | null;
      shopPolicies: { type: string; url: string }[];
    };
  }>(admin, SHOP_QUERY);
  return {
    name: shop.name,
    url: shop.primaryDomain.url,
    currencyCode: shop.currencyCode,
    countryCode: shop.billingAddress?.countryCodeV2 ?? null,
    refundPolicyUrl:
      shop.shopPolicies.find((p) => p.type === "REFUND_POLICY")?.url ?? null,
  };
}

/**
 * Worker, when the feed's bulk export is done: streams Shopify's file line by
 * line and writes the gzipped feed, without holding the whole catalog in memory.
 */
export async function buildFeedFromBulk(shop: string, url: string | null) {
  const admin = await adminFor(shop);
  const shopInfo = await feedShop(admin);

  const gzip = createGzip({ level: 9 });
  const chunks: Buffer[] = [];
  gzip.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<void>((resolve, reject) => {
    gzip.on("end", resolve);
    gzip.on("error", reject);
  });

  let rows = 0;
  let products = 0;
  let skipped = 0;
  const issues = emptyIssueReport();
  if (url) {
    const response = await fetch(url);
    if (!response.ok || !response.body)
      throw new Error(`Could not download the export: HTTP ${response.status}`);
    const lines = createInterface({
      input: Readable.fromWeb(response.body as unknown as WebReadableStream),
      crlfDelay: Infinity,
    });
    for await (const group of groupFeedLines(lines)) {
      const result = feedRows(group, shopInfo);
      addFeedIssues(issues, group, feedIssues(group, result));
      if (result.skipped) {
        skipped++;
        continue;
      }
      products++;
      for (const row of result.rows) {
        rows++;
        if (!gzip.write(`${JSON.stringify(row)}\n`)) {
          await new Promise((resolve) => gzip.once("drain", resolve));
        }
      }
    }
  }
  gzip.end();
  await finished;
  const data = Buffer.concat(chunks);

  await db.productFeed.update({
    where: { shop },
    data: {
      status: "READY",
      data,
      bytes: data.length,
      rows,
      products,
      skipped,
      issues: issues as unknown as object,
      error: null,
      generatedAt: new Date(),
    },
  });
  return { rows, products, skipped };
}

/** The built feed for a public token, or null. */
export async function feedByToken(token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const feed = await db.productFeed.findUnique({
    where: { token },
    select: { shop: true, data: true, generatedAt: true, status: true },
  });
  if (!feed?.data || !feed.generatedAt) return null;
  // The feed stops being served when the store leaves the plan or uninstalls.
  if (!(await shopHasFeed(feed.shop))) return null;
  return { data: Buffer.from(feed.data), generatedAt: feed.generatedAt };
}

/** Shops whose plan includes the feed, for the nightly rebuild. */
export async function feedShops(): Promise<string[]> {
  const rows: { shop: string; plan: string | null }[] = await db.shop.findMany({
    where: { uninstalledAt: null, plan: { not: null } },
    select: { shop: true, plan: true },
  });
  return rows
    .filter((r) => isPlanName(r.plan) && planHasFeature(r.plan, "feed"))
    .map((r) => r.shop);
}

/** A new secret URL (the old one stops working at once). */
export async function rotateFeedToken(shop: string) {
  await ensureFeed(shop);
  await db.productFeed.update({
    where: { shop },
    data: { token: randomBytes(24).toString("base64url") },
  });
}
