import { describe, expect, it } from "vitest";
import {
  alertLimits,
  evaluateAlerts,
  summaryText,
  type Health,
} from "./alerts";

function health(overrides: Partial<Health> = {}): Health {
  return {
    checkedAt: "2026-12-22T10:00:00.000Z",
    stores: {
      active: 12,
      trialing: 3,
      byPlan: { Starter: 5, Growth: 6, Pro: 1 },
    },
    queues: [
      {
        name: "catalog",
        waiting: 3,
        active: 1,
        delayed: 0,
        failed: 2,
        recentFailures: [],
      },
    ],
    last24h: {
      webhooks: 800,
      catalogSyncsFailed: 0,
      feedBuildsFailed: 0,
      aiFixDrafts: 40,
      contentDrafts: 2,
      accuracyIssuesFound: 1,
    },
    engines: [{ engine: "chatgpt", runs: 100, errors: 2, rateLimited: 0 }],
    stuckSyncs: 0,
    aiCallsToday: 300,
    ...overrides,
  };
}

const limits = alertLimits({});

describe("evaluateAlerts", () => {
  it("is quiet when things are normal", () => {
    expect(evaluateAlerts(health(), limits)).toEqual([]);
  });

  it("flags a backed-up queue, many failures, failing engines, stuck exports and AI spend", () => {
    const alerts = evaluateAlerts(
      health({
        queues: [
          {
            name: "visibility",
            waiting: 6000,
            active: 0,
            delayed: 0,
            failed: 80,
            recentFailures: [{ name: "run", reason: "HTTP 429", at: null }],
          },
        ],
        engines: [{ engine: "gemini", runs: 50, errors: 20, rateLimited: 18 }],
        stuckSyncs: 1,
        aiCallsToday: 9000,
      }),
      limits,
    );
    expect(alerts.map((a) => a.key)).toEqual([
      "queue-waiting:visibility",
      "queue-failed:visibility",
      "engine:gemini",
      "stuck-syncs",
      "ai-calls",
    ]);
    expect(alerts[2].message).toContain("18 rate-limited");
  });

  it("ignores engines with too few runs to judge", () => {
    expect(
      evaluateAlerts(
        health({
          engines: [{ engine: "claude", runs: 3, errors: 3, rateLimited: 0 }],
        }),
        limits,
      ),
    ).toEqual([]);
  });

  it("reads limits from the environment", () => {
    expect(
      alertLimits({
        ALERT_AI_CALLS_PER_DAY: "100",
        ALERT_ENGINE_ERROR_PERCENT: "50",
      }),
    ).toMatchObject({
      aiCallsPerDay: 100,
      engineErrorRate: 0.5,
    });
  });
});

describe("summaryText", () => {
  it("covers stores, usage, engines and queues", () => {
    const text = summaryText(health(), []);
    expect(text).toContain("12 active (3 on trial)");
    expect(text).toContain("chatgpt 98/100 ok");
    expect(text).toContain("No alerts.");
  });
});
