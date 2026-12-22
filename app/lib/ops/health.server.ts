import type { Queue } from "bullmq";

import db from "../../db.server";
import { catalogQueue, redisConnection } from "../queue.server";
import { visibilityQueue } from "../visibility/visibility.server";
import { fixQueue } from "../fixes/fixes.server";
import {
  alertLimits,
  evaluateAlerts,
  summaryText,
  type Alert,
  type Health,
  type QueueHealth,
} from "./alerts";

async function queueHealth(queue: Queue): Promise<QueueHealth> {
  const counts = await queue.getJobCounts(
    "waiting",
    "active",
    "delayed",
    "failed",
    "prioritized",
  );
  const failed = await queue.getFailed(0, 4);
  return {
    name: queue.name,
    waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
    active: counts.active ?? 0,
    delayed: counts.delayed ?? 0,
    failed: counts.failed ?? 0,
    recentFailures: failed.map((job) => ({
      name: job.name,
      reason: String(job.failedReason ?? "").slice(0, 200),
      at: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
    })),
  };
}

const count = async (sql: string, ...params: unknown[]): Promise<number> => {
  const rows = (await db.$queryRawUnsafe(sql, ...params)) as {
    n: number | bigint;
  }[];
  return Number(rows[0]?.n ?? 0);
};

/** Everything the status page and the alert checks look at. */
export async function collectHealth(): Promise<Health> {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);

  const [
    queues,
    planRows,
    trialing,
    webhooks,
    syncsFailed,
    feedsFailed,
    fixDrafts,
    contentDrafts,
    accuracy,
    stuck,
    engines,
    visToday,
    fixToday,
    contentToday,
  ] = await Promise.all([
    Promise.all(
      [catalogQueue(), visibilityQueue(), fixQueue()].map(queueHealth),
    ),
    db.$queryRawUnsafe(
      `SELECT COALESCE("plan", 'none') AS plan, count(*)::int AS n FROM "Shop" WHERE "uninstalledAt" IS NULL GROUP BY 1`,
    ) as Promise<{ plan: string; n: number }[]>,
    count(
      `SELECT count(*)::int AS n FROM "Shop" WHERE "uninstalledAt" IS NULL AND "trialEndsAt" > now()`,
    ),
    count(
      `SELECT count(*)::int AS n FROM "WebhookReceipt" WHERE "receivedAt" >= $1`,
      since,
    ),
    count(
      `SELECT count(*)::int AS n FROM "CatalogSync" WHERE "kind" <> 'FEED' AND "status" = 'FAILED' AND "startedAt" >= $1`,
      since,
    ),
    count(
      `SELECT count(*)::int AS n FROM "CatalogSync" WHERE "kind" = 'FEED' AND "status" = 'FAILED' AND "startedAt" >= $1`,
      since,
    ),
    count(
      `SELECT count(*)::int AS n FROM "FixDraftUsage" WHERE "createdAt" >= $1`,
      since,
    ),
    count(
      `SELECT count(*)::int AS n FROM "ContentDraft" WHERE "createdAt" >= $1`,
      since,
    ),
    count(
      `SELECT count(*)::int AS n FROM "AccuracyIssue" WHERE "firstSeenAt" >= $1`,
      since,
    ),
    count(
      `SELECT count(*)::int AS n FROM "CatalogSync" WHERE "status" IN ('RUNNING', 'PROCESSING') AND "startedAt" < now() - interval '6 hours'`,
    ),
    db.$queryRawUnsafe(
      `SELECT "engine", count(*)::int AS runs,
                count(*) FILTER (WHERE "error" IS NOT NULL)::int AS errors,
                count(*) FILTER (WHERE "error" LIKE 'HTTP 429%')::int AS "rateLimited"
           FROM "VisibilityResult" WHERE "ranAt" >= $1 GROUP BY 1 ORDER BY 1`,
      since,
    ) as Promise<
      { engine: string; runs: number; errors: number; rateLimited: number }[]
    >,
    count(
      `SELECT count(*)::int AS n FROM "VisibilityResult" WHERE "ranAt" >= $1`,
      midnight,
    ),
    count(
      `SELECT count(*)::int AS n FROM "FixDraftUsage" WHERE "createdAt" >= $1`,
      midnight,
    ),
    count(
      `SELECT count(*)::int AS n FROM "ContentDraft" WHERE "createdAt" >= $1`,
      midnight,
    ),
  ]);

  const byPlan = Object.fromEntries(planRows.map((r) => [r.plan, Number(r.n)]));
  return {
    checkedAt: new Date().toISOString(),
    stores: {
      active: Object.values(byPlan).reduce((a, b) => a + b, 0),
      trialing,
      byPlan,
    },
    queues,
    last24h: {
      webhooks,
      catalogSyncsFailed: syncsFailed,
      feedBuildsFailed: feedsFailed,
      aiFixDrafts: fixDrafts,
      contentDrafts,
      accuracyIssuesFound: accuracy,
    },
    engines: engines.map((e) => ({
      engine: e.engine,
      runs: Number(e.runs),
      errors: Number(e.errors),
      rateLimited: Number(e.rateLimited),
    })),
    stuckSyncs: stuck,
    aiCallsToday: visToday + fixToday + contentToday,
  };
}

const ALERT_REPEAT_SECONDS = 6 * 3600;

/** Posts to ALERT_WEBHOOK_URL (Slack, Discord or any service taking JSON). Always logs. */
async function notify(text: string) {
  console.error(`[ALERT] ${text}`);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Slack reads "text", Discord reads "content".
      body: JSON.stringify({ text, content: text.slice(0, 1900) }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error("[ops] could not post the alert:", error);
  }
}

/** Worker, hourly: sends new alerts, at most once every 6 hours per alert. */
export async function runAlertCheck(): Promise<Alert[]> {
  const health = await collectHealth();
  const alerts = evaluateAlerts(health, alertLimits());
  const redis = redisConnection();
  const fresh: Alert[] = [];
  for (const alert of alerts) {
    // SET NX: only the first check in 6 hours sends this alert.
    const first = await redis.set(
      `gemi:alert:${alert.key}`,
      "1",
      "EX",
      ALERT_REPEAT_SECONDS,
      "NX",
    );
    if (first) fresh.push(alert);
  }
  if (fresh.length) await notify(fresh.map((a) => `• ${a.message}`).join("\n"));
  return fresh;
}

/** Worker, daily: a summary even when all is well, so silence means something is wrong. */
export async function sendDailySummary() {
  const health = await collectHealth();
  const text = summaryText(health, evaluateAlerts(health, alertLimits()));
  console.log(text);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (url) {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text.slice(0, 1900) }),
      signal: AbortSignal.timeout(10_000),
    }).catch((error) =>
      console.error("[ops] could not post the summary:", error),
    );
  }
}
