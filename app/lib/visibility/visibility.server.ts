import { Queue } from "bullmq";

import { checkAccuracy } from "../accuracy/accuracy.server";
import { hasMarket, type Market } from "../markets";
import db from "../../db.server";
import { redisConnection, jobId } from "../queue.server";
import {
  PLAN_LIMITS,
  TRIAL_PROMPT_LIMIT,
  isPlanName,
  planHasFeature,
  type PlanLimits,
} from "../plans";
import { analyzeAnswer, type Brand } from "./analyze";
import { ENGINES, type EngineKey } from "./engines";
import { EngineError, askEngine, configuredEngines } from "./engines.server";

// AI calls cost money and have per-account rate limits, so they run on their
// own queue with a global rate limit (checklist items 37-39).
export const VISIBILITY_QUEUE = "visibility";
const MIN_PROMPT_LENGTH = 8;
const MAX_PROMPT_LENGTH = 300;

let queue: Queue | undefined;
export function visibilityQueue(): Queue {
  if (!queue) {
    queue = new Queue(VISIBILITY_QUEUE, {
      connection: redisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 60_000 },
        removeOnComplete: { age: 24 * 3600, count: 2000 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    });
  }
  return queue;
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export interface ShopLimits extends PlanLimits {
  inTrial: boolean;
  markets: boolean; // may track other markets and languages (Pro)
}

export async function limitsFor(shop: string): Promise<ShopLimits | null> {
  const row = await db.shop.findUnique({
    where: { shop },
    select: { plan: true, trialEndsAt: true },
  });
  const plan: unknown = row?.plan;
  if (!row || !isPlanName(plan)) return null;
  const base = PLAN_LIMITS[plan];
  const inTrial = Boolean(
    row.trialEndsAt && row.trialEndsAt.getTime() > Date.now(),
  );
  return {
    ...base,
    prompts: inTrial
      ? Math.min(base.prompts, TRIAL_PROMPT_LIMIT)
      : base.prompts,
    inTrial,
    markets: planHasFeature(plan, "markets"),
  };
}

/** Engines this store's plan may use, among those with an API key set. */
export function enginesFor(limits: PlanLimits): EngineKey[] {
  return configuredEngines()
    .slice(0, limits.engines)
    .map((e) => e.key);
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

export type AddPromptResult = { ok: true } | { ok: false; error: string };

export async function addPrompt(
  shop: string,
  rawText: string,
  rawMarket: Market = { country: null, language: null },
): Promise<AddPromptResult> {
  const text = rawText.replace(/\s+/g, " ").trim();
  if (text.length < MIN_PROMPT_LENGTH)
    return { ok: false, error: "Write a full question a shopper might ask." };
  if (text.length > MAX_PROMPT_LENGTH)
    return {
      ok: false,
      error: `Keep it under ${MAX_PROMPT_LENGTH} characters.`,
    };

  const limits = await limitsFor(shop);
  if (!limits) return { ok: false, error: "Choose a plan to track prompts." };
  if (hasMarket(rawMarket) && !limits.markets) {
    return {
      ok: false,
      error: "Tracking other markets and languages is part of the Pro plan.",
    };
  }
  const market = limits.markets ? rawMarket : { country: null, language: null };
  const count = await db.trackedPrompt.count({ where: { shop, active: true } });
  if (count >= limits.prompts) {
    return {
      ok: false,
      error: limits.inTrial
        ? `Up to ${limits.prompts} prompts during the free trial.`
        : `Your plan tracks up to ${limits.prompts} prompts. Remove one or upgrade.`,
    };
  }
  const duplicate = await db.trackedPrompt.findFirst({
    where: {
      shop,
      active: true,
      text: { equals: text, mode: "insensitive" },
      country: market.country,
      language: market.language,
    },
  });
  if (duplicate)
    return {
      ok: false,
      error: "You're already tracking that prompt in this market.",
    };

  const prompt = await db.trackedPrompt.create({
    data: { shop, text, country: market.country, language: market.language },
  });
  // First result right away, so the merchant sees something today.
  await queueRuns(shop, [prompt.id], enginesFor(limits), 0);
  return { ok: true };
}

export async function removePrompt(shop: string, promptId: string) {
  await db.$transaction([
    db.visibilityResult.deleteMany({ where: { shop, promptId } }),
    db.trackedPrompt.deleteMany({ where: { shop, id: promptId } }),
  ]);
}

/** Starter prompts built from the store's own catalog (no AI needed). */
export async function suggestPrompts(shop: string): Promise<string[]> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT COALESCE("productType", "category") AS label, count(*)::int AS n
     FROM "Product" WHERE "shop" = $1 AND COALESCE("productType", "category") IS NOT NULL
     GROUP BY 1 ORDER BY n DESC LIMIT 4`,
    shop,
  )) as { label: string }[];
  const existing = new Set(
    (
      await db.trackedPrompt.findMany({
        where: { shop, active: true },
        select: { text: true },
      })
    ).map((p: { text: string }) => p.text.toLowerCase()),
  );
  const suggestions: string[] = [];
  for (const { label } of rows) {
    const thing = label.split(">").pop()!.trim().toLowerCase();
    suggestions.push(
      `What are the best ${thing} to buy online?`,
      `Where can I buy a good ${thing}?`,
    );
  }
  return suggestions.filter((s) => !existing.has(s.toLowerCase())).slice(0, 6);
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

async function queueRuns(
  shop: string,
  promptIds: string[],
  engines: EngineKey[],
  spreadMs: number,
) {
  const day = new Date().toISOString().slice(0, 10);
  const jobs = promptIds.flatMap((promptId) =>
    engines.map((engine) => ({
      name: "visibilityRun",
      data: { shop, promptId, engine },
      opts: {
        // One run per prompt, engine and day, however often it's queued.
        jobId: jobId("vis", shop, promptId, engine, day),
        delay: spreadMs ? Math.floor(Math.random() * spreadMs) : 0,
      },
    })),
  );
  if (jobs.length) await visibilityQueue().addBulk(jobs);
}

export async function brandFor(shop: string): Promise<Brand> {
  const [row, check] = await Promise.all([
    db.shop.findUnique({ where: { shop }, select: { brandNames: true } }),
    db.storeCheck.findUnique({ where: { shop }, select: { primaryUrl: true } }),
  ]);
  const domains = [shop];
  if (check?.primaryUrl) {
    try {
      domains.push(new URL(check.primaryUrl).hostname);
    } catch {
      // ignore
    }
  }
  return { names: row?.brandNames ?? [], domains: [...new Set(domains)] };
}

/** Worker job: ask one engine one prompt, and save what it said about the store. */
export async function runPrompt(
  shop: string,
  promptId: string,
  engine: EngineKey,
) {
  const prompt = await db.trackedPrompt.findFirst({
    where: { id: promptId, shop, active: true },
  });
  if (!prompt) return; // removed since it was queued

  try {
    // Markets are Pro only: after a downgrade, prompts run without one.
    const markets = (await limitsFor(shop))?.markets ?? false;
    const answer = await askEngine(
      engine,
      prompt.text,
      markets ? { country: prompt.country, language: prompt.language } : null,
    );
    const brand = await brandFor(shop);
    const analysis = analyzeAnswer(answer.text, answer.citations, brand);
    await db.visibilityResult.create({
      data: {
        shop,
        promptId,
        engine,
        mentioned: analysis.mentioned,
        position: analysis.position,
        cited: analysis.cited,
        competitors: analysis.competitors,
        citations: answer.citations.slice(0, 20),
        excerpt: analysis.excerpt,
      },
    });
    // Accuracy Guard (Growth and Pro). A failure here never fails the run.
    try {
      await checkAccuracy(shop, promptId, engine, answer.text, brand);
    } catch (error) {
      console.error("[accuracy] check failed:", error);
    }
  } catch (error) {
    // Rate limits and outages: let the queue retry with backoff. Never record
    // them as "not mentioned" (checklist item 38).
    if (
      error instanceof EngineError &&
      (error.status === 429 || error.status >= 500 || error.status === 0)
    ) {
      if (error.status === 0) return; // engine not connected any more: skip quietly
      throw error;
    }
    await db.visibilityResult.create({
      data: {
        shop,
        promptId,
        engine,
        error: String(error instanceof Error ? error.message : error).slice(
          0,
          300,
        ),
      },
    });
  }
}

/** Nightly: queue today's runs for every store that is due. */
export async function scheduleShop(shop: string) {
  const limits = await limitsFor(shop);
  if (!limits) return;
  const engines = enginesFor(limits);
  if (!engines.length) return;

  const last = await db.visibilityResult.findFirst({
    where: { shop, error: null },
    orderBy: { ranAt: "desc" },
    select: { ranAt: true },
  });
  const dueMs = limits.runEveryDays * 86_400_000 - 2 * 3600_000; // 2 h slack
  if (last && Date.now() - last.ranAt.getTime() < dueMs) return;

  // Over the limit after a downgrade: only the oldest prompts within it run.
  const prompts = await db.trackedPrompt.findMany({
    where: { shop, active: true },
    orderBy: { createdAt: "asc" },
    take: limits.prompts,
    select: { id: true },
  });
  // Spread over 6 hours to stay within the AI providers' rate limits.
  await queueRuns(
    shop,
    prompts.map((p: { id: string }) => p.id),
    engines,
    6 * 3600_000,
  );
}

// ---------------------------------------------------------------------------
// Reading results for the dashboard
// ---------------------------------------------------------------------------

export interface LatestResult {
  promptId: string;
  engine: string;
  ranAt: Date;
  mentioned: boolean;
  position: number | null;
  cited: boolean;
  error: string | null;
}

export async function latestResults(shop: string): Promise<LatestResult[]> {
  return (await db.$queryRawUnsafe(
    `SELECT DISTINCT ON ("promptId", "engine")
       "promptId", "engine", "ranAt", "mentioned", "position", "cited", "error"
     FROM "VisibilityResult" WHERE "shop" = $1
     ORDER BY "promptId", "engine", "ranAt" DESC`,
    shop,
  )) as LatestResult[];
}

export interface EngineSummary {
  engine: string;
  label: string;
  runs: number;
  mentions: number;
  mentionRate: number; // 0-100
}

/** Share of answers that mention the store, per engine, last 30 days. */
export async function engineSummaries(shop: string): Promise<EngineSummary[]> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT "engine", count(*)::int AS runs, count(*) FILTER (WHERE "mentioned")::int AS mentions
     FROM "VisibilityResult"
     WHERE "shop" = $1 AND "error" IS NULL AND "ranAt" >= now() - interval '30 days'
     GROUP BY "engine"`,
    shop,
  )) as { engine: string; runs: number; mentions: number }[];
  return rows.map((r) => ({
    engine: r.engine,
    label: ENGINES.find((e) => e.key === r.engine)?.label ?? r.engine,
    runs: Number(r.runs),
    mentions: Number(r.mentions),
    mentionRate: r.runs
      ? Math.round((100 * Number(r.mentions)) / Number(r.runs))
      : 0,
  }));
}

export interface MarketSummary {
  country: string | null;
  language: string | null;
  prompts: number;
  runs: number;
  mentions: number;
  mentionRate: number;
}

/** Mention rate per market (country and language), last 30 days. */
export async function marketSummaries(shop: string): Promise<MarketSummary[]> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT p."country", p."language",
            count(DISTINCT p."id")::int AS prompts,
            count(r."id")::int AS runs,
            count(r."id") FILTER (WHERE r."mentioned")::int AS mentions
       FROM "TrackedPrompt" p
       LEFT JOIN "VisibilityResult" r
         ON r."promptId" = p."id" AND r."error" IS NULL AND r."ranAt" >= now() - interval '30 days'
      WHERE p."shop" = $1 AND p."active"
      GROUP BY p."country", p."language"
      ORDER BY prompts DESC`,
    shop,
  )) as {
    country: string | null;
    language: string | null;
    prompts: number;
    runs: number;
    mentions: number;
  }[];
  return rows.map((r) => ({
    country: r.country,
    language: r.language,
    prompts: Number(r.prompts),
    runs: Number(r.runs),
    mentions: Number(r.mentions),
    mentionRate: r.runs
      ? Math.round((100 * Number(r.mentions)) / Number(r.runs))
      : 0,
  }));
}

/** Brands AI recommended instead of (or next to) the store, last 30 days. */
export async function topCompetitors(
  shop: string,
  promptId?: string,
  limit = 10,
) {
  return (await db.$queryRawUnsafe(
    `SELECT name, count(*)::int AS mentions FROM (
       SELECT unnest("competitors") AS name FROM "VisibilityResult"
       WHERE "shop" = $1 AND "ranAt" >= now() - interval '30 days'
       ${promptId ? `AND "promptId" = $3` : ""}
     ) t GROUP BY name ORDER BY mentions DESC LIMIT $2`,
    ...(promptId ? [shop, limit, promptId] : [shop, limit]),
  )) as { name: string; mentions: number }[];
}
