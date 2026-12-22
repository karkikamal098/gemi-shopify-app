// Health snapshot and alert rules for running Gemi. Pure (unit tested); the
// numbers are gathered in health.server.ts.

export interface QueueHealth {
  name: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  recentFailures: { name: string; reason: string; at: string | null }[];
}

export interface EngineHealth {
  engine: string;
  runs: number;
  errors: number;
  rateLimited: number;
}

export interface Health {
  checkedAt: string;
  stores: { active: number; trialing: number; byPlan: Record<string, number> };
  queues: QueueHealth[];
  last24h: {
    webhooks: number;
    catalogSyncsFailed: number;
    feedBuildsFailed: number;
    aiFixDrafts: number;
    contentDrafts: number;
    accuracyIssuesFound: number;
  };
  engines: EngineHealth[];
  stuckSyncs: number; // catalog or feed exports running for over 6 hours
  aiCallsToday: number; // visibility runs + fix drafts + content drafts since 00:00 UTC
}

export interface AlertLimits {
  queueWaiting: number;
  failedJobs: number;
  engineErrorRate: number; // 0–1
  engineMinRuns: number;
  aiCallsPerDay: number;
}

export function alertLimits(env: NodeJS.ProcessEnv = process.env): AlertLimits {
  const num = (key: string, fallback: number) => {
    const value = Number(env[key]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    queueWaiting: num("ALERT_QUEUE_WAITING", 5000),
    failedJobs: num("ALERT_FAILED_JOBS", 50),
    engineErrorRate: num("ALERT_ENGINE_ERROR_PERCENT", 20) / 100,
    engineMinRuns: num("ALERT_ENGINE_MIN_RUNS", 10),
    aiCallsPerDay: num("ALERT_AI_CALLS_PER_DAY", 5000),
  };
}

export interface Alert {
  key: string; // stable, for not repeating the same alert too often
  message: string;
}

export function evaluateAlerts(health: Health, limits: AlertLimits): Alert[] {
  const alerts: Alert[] = [];
  for (const q of health.queues) {
    if (q.waiting >= limits.queueWaiting) {
      alerts.push({
        key: `queue-waiting:${q.name}`,
        message: `Queue "${q.name}" has ${q.waiting} jobs waiting. The worker may be down or too slow.`,
      });
    }
    if (q.failed >= limits.failedJobs) {
      const reason = q.recentFailures[0]?.reason;
      alerts.push({
        key: `queue-failed:${q.name}`,
        message: `Queue "${q.name}" has ${q.failed} failed jobs kept.${reason ? ` Latest: ${reason}` : ""}`,
      });
    }
  }
  for (const e of health.engines) {
    if (
      e.runs >= limits.engineMinRuns &&
      e.errors / e.runs >= limits.engineErrorRate
    ) {
      alerts.push({
        key: `engine:${e.engine}`,
        message: `${e.engine}: ${e.errors} of ${e.runs} AI checks failed in 24 hours${
          e.rateLimited
            ? ` (${e.rateLimited} rate-limited: raise the provider's limit or lower VISIBILITY_RATE_PER_MINUTE)`
            : ""
        }.`,
      });
    }
  }
  if (health.stuckSyncs > 0) {
    alerts.push({
      key: "stuck-syncs",
      message: `${health.stuckSyncs} catalog or feed export(s) have been running for over 6 hours.`,
    });
  }
  if (health.aiCallsToday >= limits.aiCallsPerDay) {
    alerts.push({
      key: "ai-calls",
      message: `${health.aiCallsToday} AI calls today (limit ${limits.aiCallsPerDay}). Check spending in your AI provider consoles.`,
    });
  }
  if (health.last24h.feedBuildsFailed >= 3) {
    alerts.push({
      key: "feeds",
      message: `${health.last24h.feedBuildsFailed} ChatGPT feed builds failed in 24 hours.`,
    });
  }
  if (health.last24h.catalogSyncsFailed >= 5) {
    alerts.push({
      key: "syncs",
      message: `${health.last24h.catalogSyncsFailed} catalog syncs failed in 24 hours.`,
    });
  }
  return alerts;
}

/** A short plain-text summary, for the daily message. */
export function summaryText(health: Health, alerts: Alert[]): string {
  const plans = Object.entries(health.stores.byPlan)
    .map(([plan, n]) => `${plan} ${n}`)
    .join(", ");
  const queues = health.queues
    .map(
      (q) =>
        `${q.name}: ${q.waiting} waiting, ${q.active} active, ${q.failed} failed`,
    )
    .join("; ");
  const engines = health.engines
    .map((e) => `${e.engine} ${e.runs - e.errors}/${e.runs} ok`)
    .join(", ");
  return [
    `Gemi daily summary (${health.checkedAt.slice(0, 10)})`,
    `Stores: ${health.stores.active} active (${health.stores.trialing} on trial)${plans ? `; ${plans}` : ""}`,
    `Last 24 h: ${health.last24h.webhooks} webhooks, ${health.last24h.aiFixDrafts} AI fix drafts, ${health.last24h.contentDrafts} content drafts, ${health.last24h.accuracyIssuesFound} accuracy issues found`,
    `AI checks: ${engines || "none"}`,
    `Queues: ${queues}`,
    alerts.length
      ? `Alerts: ${alerts.map((a) => a.message).join(" | ")}`
      : "No alerts.",
  ].join("\n");
}
