// Gemi background worker. Runs separately from the web app:
//   npm run worker            (development)
//   docker compose: "worker" service (production)
import { Worker, type Job } from "bullmq";

import {
  CATALOG_QUEUE,
  addCatalogJob,
  catalogQueue,
  jobId,
  redisConnection,
} from "../app/lib/queue.server";
import {
  activeShops,
  deleteOneProduct,
  isShopActive,
  pollBulkOperation,
  reconcileShop,
  startFullSync,
  syncOneProduct,
} from "../app/lib/catalog/sync.server";
import { runStoreCheck } from "../app/lib/readiness/store-check.server";
import { flushIndexNow } from "../app/lib/indexnow.server";

// Jobs from many stores share this pool. Shopify's rate limit is per store, so
// running several stores in parallel is safe; one store's big job only ever
// holds one slot (checklist item 32).
const CONCURRENCY = Number(process.env.WORKER_CONCURRENCY || 5);

async function handle(job: Job) {
  switch (job.name) {
    case "fullSync":
      return startFullSync(job.data.shop, job.data.attempt ?? 1);
    case "pollBulk":
      return pollBulkOperation(job.data.shop, job.data.syncId);
    case "productChanged":
      return syncOneProduct(job.data.shop, job.data.productGid);
    case "productDeleted":
      return deleteOneProduct(job.data.shop, job.data.productGid);
    case "reconcileShop":
      return reconcileShop(job.data.shop);
    case "storeCheck":
      return (await isShopActive(job.data.shop)) ? runStoreCheck(job.data.shop) : null;
    case "indexNowFlush":
      return (await isShopActive(job.data.shop)) ? flushIndexNow(job.data.shop) : null;
    case "reconcileAll": {
      // Spread stores over 2 hours so they don't all hit Shopify and the
      // database at the same moment.
      const shops = await activeShops();
      const spreadMs = 2 * 3600_000;
      await Promise.all(
        shops.map((shop) =>
          addCatalogJob(
            "reconcileShop",
            { shop },
            {
              jobId: jobId("rec", shop, new Date().toISOString().slice(0, 10)),
              delay: Math.floor(Math.random() * spreadMs),
            },
          ),
        ),
      );
      return { queued: shops.length };
    }
    default:
      throw new Error(`Unknown job: ${job.name}`);
  }
}

async function main() {
  // Nightly reconciliation at 03:17 UTC (off the hour to avoid busy minutes).
  await catalogQueue().upsertJobScheduler(
    "reconcile-nightly",
    { pattern: "17 3 * * *" },
    { name: "reconcileAll", data: {} },
  );

  const worker = new Worker(CATALOG_QUEUE, handle, {
    connection: redisConnection(),
    concurrency: CONCURRENCY,
  });
  worker.on("failed", (job, error) => {
    console.error(`[worker] ${job?.name} failed (attempt ${job?.attemptsMade}):`, error.message);
  });
  worker.on("error", (error) => console.error("[worker] error:", error.message));
  console.log(`[worker] started, concurrency ${CONCURRENCY}`);

  const shutdown = async () => {
    console.log("[worker] shutting down");
    await worker.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  console.error("[worker] failed to start:", error);
  process.exit(1);
});
