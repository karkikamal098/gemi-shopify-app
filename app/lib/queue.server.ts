import { Queue, type JobsOptions } from "bullmq";
import IORedis from "ioredis";

// Background jobs run in a separate worker process (worker/index.ts), so
// webhook handlers and pages only add jobs and return immediately
// (checklist item 25: answer webhooks within 5 seconds).

export const CATALOG_QUEUE = "catalog";

export type CatalogJob =
  | { name: "fullSync"; data: { shop: string; attempt?: number } }
  | { name: "pollBulk"; data: { shop: string; syncId: string } }
  | { name: "productChanged"; data: { shop: string; productGid: string } }
  | { name: "productDeleted"; data: { shop: string; productGid: string } }
  | { name: "reconcileShop"; data: { shop: string } }
  | { name: "reconcileAll"; data: Record<string, never> }
  | { name: "storeCheck"; data: { shop: string } }
  | { name: "indexNowFlush"; data: { shop: string } }
  | { name: "visibilityAll"; data: Record<string, never> }
  | { name: "opsCheck"; data: Record<string, never> }
  | { name: "opsDaily"; data: Record<string, never> }
  | { name: "feedBuild"; data: { shop: string } }
  | { name: "feedAll"; data: Record<string, never> };

let connection: IORedis | undefined;
let queue: Queue | undefined;

export function redisConnection(): IORedis {
  if (!connection) {
    connection = new IORedis(
      process.env.REDIS_URL || "redis://localhost:6379",
      {
        maxRetriesPerRequest: null, // required by BullMQ
      },
    );
  }
  return connection;
}

export function catalogQueue(): Queue {
  if (!queue) {
    queue = new Queue(CATALOG_QUEUE, {
      connection: redisConnection(),
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: "exponential", delay: 10_000 },
        removeOnComplete: { age: 24 * 3600, count: 1000 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    });
  }
  return queue;
}

/** BullMQ job ids may not contain ":"; build a safe, stable id. */
export function jobId(...parts: string[]): string {
  return parts.join("__").replace(/[^A-Za-z0-9_.-]/g, "_");
}

export async function addCatalogJob<J extends CatalogJob>(
  name: J["name"],
  data: J["data"],
  opts?: JobsOptions,
) {
  return catalogQueue().add(name, data, opts);
}

// How long to wait after a product webhook before syncing it. Merchants and
// other apps often save a product several times in a row; waiting lets all of
// those saves collapse into one job (checklist item 27).
export const PRODUCT_CHANGE_DELAY_MS = 60_000;

/** Queue one sync for this product; repeats within the delay are ignored. */
export async function enqueueProductChanged(shop: string, productGid: string) {
  await addCatalogJob(
    "productChanged",
    { shop, productGid },
    {
      jobId: jobId("pc", shop, productGid),
      delay: PRODUCT_CHANGE_DELAY_MS,
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}

export async function enqueueProductDeleted(shop: string, productGid: string) {
  await addCatalogJob(
    "productDeleted",
    { shop, productGid },
    { jobId: jobId("pd", shop, productGid), removeOnComplete: true },
  );
}

export async function enqueueFullSync(shop: string, attempt = 1) {
  await addCatalogJob(
    "fullSync",
    { shop, attempt },
    // removeOnFail: a kept failed job has the same id and would block new scans.
    {
      jobId: jobId("full", shop, String(attempt)),
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}

export async function enqueuePollBulk(
  shop: string,
  syncId: string,
  delayMs: number,
) {
  await addCatalogJob(
    "pollBulk",
    { shop, syncId },
    // A new id per poll so a delayed re-poll can be queued while this one runs.
    {
      jobId: jobId("poll", syncId, String(Date.now())),
      delay: delayMs,
      removeOnComplete: true,
    },
  );
}

/** Queue a store readiness check; repeats while one is waiting are ignored. */
export async function enqueueStoreCheck(shop: string, delayMs = 0) {
  await addCatalogJob(
    "storeCheck",
    { shop },
    {
      jobId: jobId("chk", shop),
      delay: delayMs,
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}
