// Gemi background worker. Runs separately from the web app:
//   npm run worker            (development)
//   docker compose: "worker" service (production)
import "./env";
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
import {
  VISIBILITY_QUEUE,
  addStarterPrompts,
  runPrompt,
  scheduleShop,
} from "../app/lib/visibility/visibility.server";
import { FIX_QUEUE, draftFix } from "../app/lib/fixes/fixes.server";
import { pollBatches, submitBatches } from "../app/lib/visibility/batch.server";
import { draftProfile } from "../app/lib/setup/profile.server";
import {
  draftPerception,
  requestAllPerceptions,
} from "../app/lib/visibility/perception.server";
import { draftContent } from "../app/lib/content/content.server";
import { feedShops, startFeedBuild } from "../app/lib/feed/feed.server";
import { runAlertCheck, sendDailySummary } from "../app/lib/ops/health.server";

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
      if (!(await isShopActive(job.data.shop))) return null;
      await runStoreCheck(job.data.shop);
      // First scan done: track 3 suggested prompts (once per store).
      await addStarterPrompts(job.data.shop);
      return null;
    case "indexNowFlush":
      return (await isShopActive(job.data.shop))
        ? flushIndexNow(job.data.shop)
        : null;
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
    case "opsCheck":
      return { alerts: (await runAlertCheck()).length };
    case "opsDaily":
      return sendDailySummary();
    case "feedBuild":
      return startFeedBuild(job.data.shop);
    case "feedAll": {
      // Rebuild every Pro store's ChatGPT feed, spread over 2 hours.
      const shops = await feedShops();
      const spreadMs = 2 * 3600_000;
      await Promise.all(
        shops.map((shop) =>
          addCatalogJob(
            "feedBuild",
            { shop },
            {
              jobId: jobId("feed", shop, new Date().toISOString().slice(0, 10)),
              delay: Math.floor(Math.random() * spreadMs),
              removeOnComplete: true,
              removeOnFail: true,
            },
          ),
        ),
      );
      return { queued: shops.length };
    }
    case "perceptionAll":
      return requestAllPerceptions(await activeShops());
    case "batchSubmit":
      return submitBatches();
    case "batchPoll":
      return pollBatches();
    case "visibilityAll": {
      const shops = await activeShops();
      for (const shop of shops) await scheduleShop(shop);
      return { shops: shops.length };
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

  // Health checks: alerts hourly (each alert at most every 6 hours), and a
  // daily summary at 03:47 UTC so silence means something is wrong.
  await catalogQueue().upsertJobScheduler(
    "ops-hourly",
    { pattern: "13 * * * *" },
    { name: "opsCheck", data: {} },
  );
  await catalogQueue().upsertJobScheduler(
    "ops-daily",
    { pattern: "47 3 * * *" },
    { name: "opsDaily", data: {} },
  );

  // ChatGPT feeds are rebuilt nightly at 05:23 UTC, after reconciliation.
  await catalogQueue().upsertJobScheduler(
    "feed-nightly",
    { pattern: "23 5 * * *" },
    { name: "feedAll", data: {} },
  );

  // AI visibility runs once a day at 04:41 UTC (spread over 6 hours per store).
  await catalogQueue().upsertJobScheduler(
    "visibility-daily",
    { pattern: "41 4 * * *" },
    { name: "visibilityAll", data: {} },
  );

  // Brand Perception summaries, weekly on Mondays at 06:29 UTC.
  await catalogQueue().upsertJobScheduler(
    "perception-weekly",
    { pattern: "29 6 * * 1" },
    { name: "perceptionAll", data: {} },
  );

  // Regular checks for ChatGPT and Claude go out as batches hourly, and
  // finished batches are collected every 15 minutes.
  await catalogQueue().upsertJobScheduler(
    "batch-submit",
    { pattern: "35 * * * *" },
    { name: "batchSubmit", data: {} },
  );
  await catalogQueue().upsertJobScheduler(
    "batch-poll",
    { pattern: "*/15 * * * *" },
    { name: "batchPoll", data: {} },
  );

  const worker = new Worker(CATALOG_QUEUE, handle, {
    connection: redisConnection(),
    concurrency: CONCURRENCY,
  });

  // AI calls: separate queue, rate limited across all stores so Gemi stays
  // inside the AI providers' per-minute limits (checklist item 37).
  const visibilityWorker = new Worker(
    VISIBILITY_QUEUE,
    async (job: Job) =>
      runPrompt(
        job.data.shop,
        job.data.promptId,
        job.data.engine,
        job.data.mode === "model" ? "model" : "live",
      ),
    {
      connection: redisConnection(),
      concurrency: Number(process.env.VISIBILITY_CONCURRENCY || 3),
      limiter: {
        max: Number(process.env.VISIBILITY_RATE_PER_MINUTE || 30),
        duration: 60_000,
      },
    },
  );
  // AI product fix drafts: also rate limited, separately from visibility.
  const fixWorker = new Worker(
    FIX_QUEUE,
    async (job: Job) => {
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      // Content studio drafts share this queue and its rate limit.
      if (job.name === "content") return draftContent(job.data, lastAttempt);
      if (job.name === "profile") return draftProfile(job.data, lastAttempt);
      if (job.name === "perception")
        return draftPerception(job.data, lastAttempt);
      return draftFix(job.data, lastAttempt);
    },
    {
      connection: redisConnection(),
      concurrency: Number(process.env.AI_FIX_CONCURRENCY || 3),
      limiter: {
        max: Number(process.env.AI_FIX_RATE_PER_MINUTE || 30),
        duration: 60_000,
      },
    },
  );
  fixWorker.on("failed", (job, error) => {
    console.error(
      `[worker] AI fix draft failed (attempt ${job?.attemptsMade}):`,
      error.message,
    );
  });
  visibilityWorker.on("failed", (job, error) => {
    console.error(
      `[worker] visibility ${job?.data?.engine} failed (attempt ${job?.attemptsMade}):`,
      error.message,
    );
  });
  worker.on("failed", (job, error) => {
    console.error(
      `[worker] ${job?.name} failed (attempt ${job?.attemptsMade}):`,
      error.message,
    );
  });
  worker.on("error", (error) =>
    console.error("[worker] error:", error.message),
  );
  console.log(`[worker] started, concurrency ${CONCURRENCY}`);

  const shutdown = async () => {
    console.log("[worker] shutting down");
    await Promise.all([
      worker.close(),
      visibilityWorker.close(),
      fixWorker.close(),
    ]);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  console.error("[worker] failed to start:", error);
  process.exit(1);
});
