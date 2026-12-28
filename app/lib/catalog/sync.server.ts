import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

import db from "../../db.server";
import { buildFeedFromBulk, failFeed } from "../feed/feed.server";
import { unauthenticated } from "../../shopify.server";
import { shopifyGraphql, type AdminClient } from "../shopify-graphql.server";
import {
  enqueueFullSync,
  enqueuePollBulk,
  enqueueStoreCheck,
} from "../queue.server";
import { queueIndexNowUrl } from "../indexnow.server";
import {
  ACTIVE_FILTER,
  BULK_PRODUCTS_QUERY,
  CHANGED_PRODUCTS_QUERY,
  SINGLE_PRODUCT_QUERY,
  groupBulkLines,
  groupFromNode,
  toProductRecord,
  type ProductRecord,
  type RawProduct,
} from "./products";

const MAX_FULL_SYNC_ATTEMPTS = 3;
// A first scan that failed is tried again on a later Home page visit, once the
// job's own retries (about 3 minutes) are over.
const INITIAL_SYNC_RETRY_MS = 10 * 60_000;
const UPSERT_BATCH = 200;
// Reconciliation pages through changed products; above this many it is
// cheaper and safer to run a fresh bulk sync.
const RECONCILE_MAX_CHANGES = 2_500;

/** Gemi works only for stores that still have it installed. */
export async function isShopActive(shop: string): Promise<boolean> {
  const [shopRow, session] = await Promise.all([
    db.shop.findUnique({ where: { shop } }),
    db.session.findFirst({ where: { shop, isOnline: false } }),
  ]);
  return Boolean(shopRow && !shopRow.uninstalledAt && session);
}

async function adminFor(shop: string): Promise<AdminClient> {
  const { admin } = await unauthenticated.admin(shop);
  return admin;
}

/** The newest sync run for a store, for the Home page. */
export async function latestSync(shop: string) {
  return db.catalogSync.findFirst({
    where: { shop, kind: "FULL" },
    orderBy: { startedAt: "desc" },
  });
}

/**
 * Queue the first full sync if the store has never had one, or if it failed a
 * while ago. Safe to call on every page load.
 */
export async function ensureInitialSync(shop: string) {
  const existing = await db.catalogSync.findFirst({
    where: {
      shop,
      kind: "FULL",
      OR: [
        { status: { not: "FAILED" } },
        { startedAt: { gte: new Date(Date.now() - INITIAL_SYNC_RETRY_MS) } },
      ],
    },
  });
  if (!existing) await enqueueFullSync(shop);
}

// ---------------------------------------------------------------------------
// Full sync with a bulk operation (checklist items 19-21)
// ---------------------------------------------------------------------------

export async function startFullSync(shop: string, attempt = 1) {
  if (!(await isShopActive(shop))) return;

  // One full sync per store at a time (checklist item 33).
  const running = await db.catalogSync.findFirst({
    where: { shop, kind: "FULL", status: { in: ["RUNNING", "PROCESSING"] } },
  });
  if (running && Date.now() - running.startedAt.getTime() < 24 * 3600 * 1000)
    return;
  if (running) {
    await db.catalogSync.update({
      where: { id: running.id },
      data: {
        status: "FAILED",
        error: "Stalled for over 24 hours",
        finishedAt: new Date(),
      },
    });
  }

  const sync = await db.catalogSync.create({
    data: { shop, kind: "FULL", status: "RUNNING" },
  });

  try {
    const admin = await adminFor(shop);
    const result = await shopifyGraphql<{
      bulkOperationRunQuery: {
        bulkOperation: { id: string; status: string } | null;
        userErrors: { field: string[] | null; message: string }[];
      };
    }>(
      admin,
      `#graphql
      mutation GemiBulkProducts($query: String!) {
        bulkOperationRunQuery(query: $query, groupObjects: false) {
          bulkOperation { id status }
          userErrors { field message }
        }
      }`,
      { query: BULK_PRODUCTS_QUERY },
    );

    const { bulkOperation, userErrors } = result.bulkOperationRunQuery;
    if (!bulkOperation || userErrors.length) {
      const message =
        userErrors.map((e) => e.message).join("; ") ||
        "No bulk operation returned";
      await db.catalogSync.update({
        where: { id: sync.id },
        data: { status: "FAILED", error: message, finishedAt: new Date() },
      });
      // Usually "a bulk operation is already running": try again later.
      if (attempt < MAX_FULL_SYNC_ATTEMPTS)
        await enqueueFullSync(shop, attempt + 1);
      return;
    }

    await db.catalogSync.update({
      where: { id: sync.id },
      data: { bulkOperationId: bulkOperation.id },
    });
    await enqueuePollBulk(shop, sync.id, 10_000);
  } catch (error) {
    // Without this the row stays RUNNING and blocks new scans for 24 hours.
    await markSyncFailed(sync.id, error);
    throw error; // the queue retries the job
  }
}

/** Records a failure without hiding the original error if the save fails too. */
async function markSyncFailed(syncId: string, error: unknown) {
  try {
    await db.catalogSync.update({
      where: { id: syncId },
      data: {
        status: "FAILED",
        error: String(error).slice(0, 500),
        finishedAt: new Date(),
      },
    });
  } catch (saveError) {
    console.error("Could not mark the sync as failed:", saveError);
  }
}

const RETRYABLE_BULK_ERRORS = new Set(["TIMEOUT", "INTERNAL_SERVER_ERROR"]);

/**
 * Checks a running bulk operation. Called on a timer and when Shopify's
 * bulk_operations/finish webhook arrives; the webhook isn't guaranteed, so the
 * timer is the safety net.
 */
export async function pollBulkOperation(shop: string, syncId: string) {
  const sync = await db.catalogSync.findUnique({ where: { id: syncId } });
  if (!sync || sync.status !== "RUNNING" || !sync.bulkOperationId) return;
  if (!(await isShopActive(shop))) {
    await db.catalogSync.update({
      where: { id: syncId },
      data: {
        status: "FAILED",
        error: "App uninstalled",
        finishedAt: new Date(),
      },
    });
    return;
  }

  const admin = await adminFor(shop);
  const { bulkOperation: op } = await shopifyGraphql<{
    bulkOperation: {
      status: string;
      errorCode: string | null;
      objectCount: string;
      url: string | null;
      partialDataUrl: string | null;
    } | null;
  }>(
    admin,
    `#graphql
      query GemiBulkStatus($id: ID!) {
        bulkOperation(id: $id) { status errorCode objectCount url partialDataUrl }
      }`,
    { id: sync.bulkOperationId },
  );

  if (!op) throw new Error(`Bulk operation ${sync.bulkOperationId} not found`);
  const objectCount = Number(op.objectCount) || 0;

  if (op.status === "CREATED" || op.status === "RUNNING") {
    await db.catalogSync.update({
      where: { id: syncId },
      data: { objectCount },
    });
    // Poll quickly at first, then less often for big catalogs.
    const ageMs = Date.now() - sync.startedAt.getTime();
    await enqueuePollBulk(shop, syncId, ageMs < 5 * 60_000 ? 10_000 : 60_000);
    return;
  }

  if (op.status === "COMPLETED" && sync.kind === "FEED") {
    // The ChatGPT feed's export, not a catalog sync.
    const claimed = await db.catalogSync.updateMany({
      where: { id: syncId, status: "RUNNING" },
      data: { status: "PROCESSING", objectCount },
    });
    if (claimed.count === 0) return;
    try {
      const built = await buildFeedFromBulk(shop, op.url);
      await db.catalogSync.update({
        where: { id: syncId },
        data: {
          status: "COMPLETED",
          productsSynced: built.products,
          finishedAt: new Date(),
        },
      });
    } catch (error) {
      await db.catalogSync.update({
        where: { id: syncId },
        data: {
          status: "FAILED",
          error: String(error).slice(0, 500),
          finishedAt: new Date(),
        },
      });
      await failFeed(
        shop,
        "Building the feed failed. It will try again tonight.",
      );
      throw error;
    }
    return;
  }

  if (op.status === "COMPLETED") {
    // Only one caller (timer or webhook) gets to process the file.
    const claimed = await db.catalogSync.updateMany({
      where: { id: syncId, status: "RUNNING" },
      data: { status: "PROCESSING", objectCount },
    });
    if (claimed.count === 0) return;
    try {
      const synced = await importBulkFile(shop, syncId, op.url);
      await db.catalogSync.update({
        where: { id: syncId },
        data: {
          status: "COMPLETED",
          productsSynced: synced,
          finishedAt: new Date(),
        },
      });
      // Products are in: run the store-level readiness checks next.
      await enqueueStoreCheck(shop);
    } catch (error) {
      await db.catalogSync.update({
        where: { id: syncId },
        data: {
          status: "FAILED",
          error: String(error).slice(0, 500),
          finishedAt: new Date(),
        },
      });
      throw error;
    }
    return;
  }

  // FAILED, CANCELED, CANCELING or EXPIRED.
  await db.catalogSync.update({
    where: { id: syncId },
    data: {
      status: "FAILED",
      error: `${op.status}${op.errorCode ? `: ${op.errorCode}` : ""}`,
      finishedAt: new Date(),
    },
  });
  if (sync.kind === "FEED") {
    await failFeed(
      shop,
      `Shopify's export ${op.status.toLowerCase()}. It will try again tonight.`,
    );
    return;
  }
  const retryable =
    op.status === "CANCELED" ||
    (op.errorCode && RETRYABLE_BULK_ERRORS.has(op.errorCode));
  const attempts = await db.catalogSync.count({
    where: {
      shop,
      kind: "FULL",
      startedAt: { gte: new Date(Date.now() - 24 * 3600_000) },
    },
  });
  if (retryable && attempts < MAX_FULL_SYNC_ATTEMPTS)
    await enqueueFullSync(shop, attempts + 1);
}

/** Called by the bulk_operations/finish webhook. */
export async function onBulkOperationFinished(
  shop: string,
  bulkOperationGid: string,
) {
  const sync = await db.catalogSync.findUnique({
    where: { bulkOperationId: bulkOperationGid },
  });
  if (sync && sync.status === "RUNNING")
    await enqueuePollBulk(shop, sync.id, 0);
}

/**
 * Streams the JSONL result file line by line (never fully in memory), saves
 * products in batches, then removes products that no longer exist in Shopify.
 */
async function importBulkFile(
  shop: string,
  syncId: string,
  url: string | null,
) {
  let count = 0;
  if (url) {
    const response = await fetch(url);
    if (!response.ok || !response.body) {
      throw new Error(
        `Could not download bulk results: HTTP ${response.status}`,
      );
    }
    const lines = createInterface({
      input: Readable.fromWeb(response.body as unknown as WebReadableStream),
      crlfDelay: Infinity,
    });
    let batch: ProductRecord[] = [];
    for await (const group of groupBulkLines(lines)) {
      batch.push(toProductRecord(group));
      if (batch.length >= UPSERT_BATCH) {
        await saveProducts(shop, batch, syncId);
        count += batch.length;
        batch = [];
      }
    }
    if (batch.length) {
      await saveProducts(shop, batch, syncId);
      count += batch.length;
    }
  }
  // Products not seen in this full sync were deleted in Shopify.
  await db.product.deleteMany({
    where: {
      shop,
      OR: [{ lastSyncRunId: { not: syncId } }, { lastSyncRunId: null }],
    },
  });
  return count;
}

function productData(record: ProductRecord) {
  return {
    handle: record.handle,
    title: record.title,
    status: record.status,
    vendor: record.vendor,
    productType: record.productType,
    category: record.category,
    tags: record.tags,
    descriptionLength: record.descriptionLength,
    seoTitle: record.seoTitle,
    seoDescription: record.seoDescription,
    onlineStoreUrl: record.onlineStoreUrl,
    priceMin: record.priceMin,
    priceMax: record.priceMax,
    currencyCode: record.currencyCode,
    variantCount: record.variantCount,
    variantsWithSku: record.variantsWithSku,
    availableVariants: record.availableVariants,
    imageCount: record.imageCount,
    imagesMissingAlt: record.imagesMissingAlt,
    shopifyUpdatedAt: record.shopifyUpdatedAt,
    fieldsHash: record.fieldsHash,
  };
}

async function saveProducts(
  shop: string,
  records: ProductRecord[],
  syncId: string | null,
) {
  await db.$transaction(
    records.map((record) =>
      db.product.upsert({
        where: { shop_productGid: { shop, productGid: record.productGid } },
        create: {
          shop,
          productGid: record.productGid,
          ...productData(record),
          lastSyncRunId: syncId,
        },
        update: {
          ...productData(record),
          ...(syncId ? { lastSyncRunId: syncId } : {}),
        },
      }),
    ),
  );
}

// ---------------------------------------------------------------------------
// Single product changes from webhooks (checklist items 25-29)
// ---------------------------------------------------------------------------

export type SingleSyncResult = "changed" | "unchanged" | "deleted" | "skipped";

export async function syncOneProduct(
  shop: string,
  productGid: string,
): Promise<SingleSyncResult> {
  if (!(await isShopActive(shop))) return "skipped";
  const admin = await adminFor(shop);
  const { product } = await shopifyGraphql<{ product: RawProduct | null }>(
    admin,
    SINGLE_PRODUCT_QUERY,
    { id: productGid },
  );
  if (!product || product.status !== "ACTIVE") {
    await deleteOneProduct(shop, productGid);
    return "deleted";
  }
  const record = toProductRecord(groupFromNode(product));
  const existing = await db.product.findUnique({
    where: { shop_productGid: { shop, productGid } },
    select: { fieldsHash: true },
  });
  // Nothing Gemi cares about changed (e.g. Shopify only bumped updatedAt).
  if (existing?.fieldsHash === record.fieldsHash) return "unchanged";
  await saveProducts(shop, [record], null);
  await queueIndexNowUrl(shop, record.onlineStoreUrl);
  return "changed";
}

export async function deleteOneProduct(shop: string, productGid: string) {
  const existing = await db.product.findUnique({
    where: { shop_productGid: { shop, productGid } },
    select: { onlineStoreUrl: true },
  });
  await db.product.deleteMany({ where: { shop, productGid } });
  // Drafts for a product that's gone (or no longer active) can't be applied.
  await db.productFix.deleteMany({
    where: {
      shop,
      productGid,
      status: { in: ["DRAFTING", "PENDING", "FAILED"] },
    },
  });
  // Tell search engines the page is gone so they drop it sooner.
  await queueIndexNowUrl(shop, existing?.onlineStoreUrl);
}

// ---------------------------------------------------------------------------
// Nightly reconciliation: webhooks are not guaranteed (checklist item 30)
// ---------------------------------------------------------------------------

export async function reconcileShop(shop: string) {
  if (!(await isShopActive(shop))) return;
  const lastFull = await db.catalogSync.findFirst({
    where: { shop, kind: "FULL", status: "COMPLETED" },
    orderBy: { startedAt: "desc" },
  });
  if (!lastFull) {
    await ensureInitialSync(shop);
    return;
  }
  const lastReconcile = await db.catalogSync.findFirst({
    where: { shop, kind: "RECONCILE", status: "COMPLETED" },
    orderBy: { startedAt: "desc" },
  });
  const since = [lastFull.startedAt, lastReconcile?.startedAt]
    .filter((d): d is Date => Boolean(d))
    .reduce((a, b) => (a > b ? a : b));

  const run = await db.catalogSync.create({
    data: { shop, kind: "RECONCILE", status: "RUNNING" },
  });
  const admin = await adminFor(shop);

  try {
    // Overlap by an hour so edits made during the last run aren't missed.
    const sinceIso = new Date(since.getTime() - 3600_000).toISOString();
    let after: string | null = null;
    let changed = 0;
    let seen = 0;
    do {
      const page: {
        products: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: RawProduct[];
        };
      } = await shopifyGraphql(admin, CHANGED_PRODUCTS_QUERY, {
        query: `${ACTIVE_FILTER} updated_at:>'${sinceIso}'`,
        after,
      });
      const records = page.products.nodes.map((n) =>
        toProductRecord(groupFromNode(n)),
      );
      seen += records.length;
      if (seen > RECONCILE_MAX_CHANGES) break;
      const existing = await db.product.findMany({
        where: { shop, productGid: { in: records.map((r) => r.productGid) } },
        select: { productGid: true, fieldsHash: true },
      });
      const known = new Map(
        existing.map((e: { productGid: string; fieldsHash: string }) => [
          e.productGid,
          e.fieldsHash,
        ]),
      );
      const toSave = records.filter(
        (r) => known.get(r.productGid) !== r.fieldsHash,
      );
      if (toSave.length) {
        await saveProducts(shop, toSave, null);
        for (const record of toSave)
          await queueIndexNowUrl(shop, record.onlineStoreUrl);
      }
      changed += toSave.length;
      after = page.products.pageInfo.hasNextPage
        ? page.products.pageInfo.endCursor
        : null;
    } while (after);

    // Deleted or unpublished products never show up as "updated", so compare
    // totals too. Any drift, or a very large change set, means a fresh bulk
    // sync is the reliable fix.
    const { productsCount } = await shopifyGraphql<{
      productsCount: { count: number } | null;
    }>(
      admin,
      `#graphql
        query GemiActiveProductsCount($query: String!) {
          productsCount(query: $query, limit: null) { count }
        }`,
      { query: ACTIVE_FILTER },
    );
    const localCount = await db.product.count({ where: { shop } });
    if (
      seen > RECONCILE_MAX_CHANGES ||
      (productsCount && productsCount.count !== localCount)
    ) {
      await enqueueFullSync(shop);
    }

    await db.catalogSync.update({
      where: { id: run.id },
      data: {
        status: "COMPLETED",
        productsSynced: changed,
        finishedAt: new Date(),
      },
    });
    await enqueueStoreCheck(shop); // nightly re-check of robots.txt, embed, etc.
  } catch (error) {
    await db.catalogSync.update({
      where: { id: run.id },
      data: {
        status: "FAILED",
        error: String(error).slice(0, 500),
        finishedAt: new Date(),
      },
    });
    throw error;
  }
}

/** Shops to reconcile tonight: installed, with a working session. */
export async function activeShops(): Promise<string[]> {
  const shops = await db.shop.findMany({
    where: { uninstalledAt: null },
    select: { shop: true },
  });
  const withSession = await db.session.findMany({
    where: {
      shop: { in: shops.map((s: { shop: string }) => s.shop) },
      isOnline: false,
    },
    select: { shop: true },
    distinct: ["shop"],
  });
  return withSession.map((s: { shop: string }) => s.shop);
}
