import { randomUUID } from "node:crypto";

import { Queue } from "bullmq";

import { checkAccuracy } from "../accuracy/accuracy.server";
import { hasMarket, type Market } from "../markets";
import db from "../../db.server";
import { redisConnection, jobId } from "../queue.server";
import {
  PLAN_LIMITS,
  TRIAL_LIVE_CHECK_LIMIT,
  TRIAL_MODEL_CHECK_LIMIT,
  TRIAL_PROMPT_LIMIT,
  isPlanName,
  planHasFeature,
  type PlanLimits,
} from "../plans";
import { analyzeAnswer, type Brand } from "./analyze";
import { BATCH_ENGINES, batchingEnabled } from "./batch";
import {
  budget,
  modelIntervalDays,
  nextReset,
  periodStart,
  type Budget,
} from "./budget";
import {
  ENGINES,
  effectiveMode,
  type CheckMode,
  type EngineAnswer,
  type EngineKey,
} from "./engines";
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
    modelChecks: inTrial
      ? Math.min(base.modelChecks, TRIAL_MODEL_CHECK_LIMIT)
      : base.modelChecks,
    liveChecks: inTrial
      ? Math.min(base.liveChecks, TRIAL_LIVE_CHECK_LIMIT)
      : base.liveChecks,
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
// Monthly check budgets
// ---------------------------------------------------------------------------

export interface CheckBudgets {
  model: Budget;
  live: Budget;
  resetsOn: Date;
}

export async function checkBudgets(
  shop: string,
  limits: ShopLimits,
): Promise<CheckBudgets> {
  const since = periodStart();
  const [model, live] = await Promise.all([
    db.checkUsage.count({
      where: { shop, mode: "model", createdAt: { gte: since } },
    }),
    db.checkUsage.count({
      where: { shop, mode: "live", createdAt: { gte: since } },
    }),
  ]);
  return {
    model: budget(model, limits.modelChecks),
    live: budget(live, limits.liveChecks),
    resetsOn: nextReset(),
  };
}

/**
 * Counts questions against the budget before they are queued. A key that was
 * already used is skipped, so a scheduled run is never counted (or run) twice.
 * Returns the keys that were new.
 */
async function reserveChecks(
  shop: string,
  mode: CheckMode,
  items: { promptId: string; key: string }[],
): Promise<{ promptId: string; key: string }[]> {
  if (!items.length) return [];
  const values: string[] = [];
  const params: string[] = [];
  for (const item of items) {
    const n = params.length;
    values.push(`($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, $${n + 5})`);
    params.push(randomUUID(), shop, item.promptId, mode, item.key);
  }
  return (await db.$queryRawUnsafe(
    `INSERT INTO "CheckUsage" ("id", "shop", "promptId", "mode", "key")
     VALUES ${values.join(", ")}
     ON CONFLICT ("key") DO NOTHING
     RETURNING "promptId", "key"`,
    ...params,
  )) as { promptId: string; key: string }[];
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
  // First result right away, so the merchant sees something today: a live
  // check while the live budget lasts, otherwise a model-only one.
  await firstCheck(shop, prompt.id, limits);
  return { ok: true };
}

export async function removePrompt(shop: string, promptId: string) {
  await db.$transaction([
    db.visibilityResult.deleteMany({ where: { shop, promptId } }),
    // Usage rows stay: a removed prompt's checks still count this month.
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
  checks: { promptId: string; key: string }[],
  engines: EngineKey[],
  mode: CheckMode,
  spreadMs: number,
) {
  const jobs = checks.flatMap(({ promptId, key }) =>
    engines.map((engine) => ({
      name: "visibilityRun",
      data: { shop, promptId, engine, mode },
      opts: {
        // One job per counted question and engine, however often it's queued.
        jobId: jobId("vis", key, engine),
        delay: spreadMs ? Math.floor(Math.random() * spreadMs) : 0,
      },
    })),
  );
  if (jobs.length) await visibilityQueue().addBulk(jobs);
}

async function firstCheck(shop: string, promptId: string, limits: ShopLimits) {
  const engines = enginesFor(limits);
  if (!engines.length) return;
  const budgets = await checkBudgets(shop, limits);
  const mode: CheckMode | null =
    budgets.live.remaining > 0
      ? "live"
      : budgets.model.remaining > 0
        ? "model"
        : null;
  if (!mode) return; // both budgets used up: the next month's runs cover it
  const checks = await reserveChecks(shop, mode, [
    { promptId, key: `${mode}:${promptId}:first` },
  ]);
  await queueRuns(shop, checks, engines, mode, 0);
}

export type CheckNowResult = { ok: true } | { ok: false; error: string };

const CHECK_NOW_COOLDOWN_MS = 10 * 60_000;

/** "Check now": one live web-search check of a prompt, from the live budget. */
export async function checkNow(
  shop: string,
  promptId: string,
): Promise<CheckNowResult> {
  const limits = await limitsFor(shop);
  if (!limits) return { ok: false, error: "Choose a plan to run checks." };
  const engines = enginesFor(limits);
  if (!engines.length)
    return { ok: false, error: "Checks start once tracking is switched on." };
  const prompt = await db.trackedPrompt.findFirst({
    where: { id: promptId, shop, active: true },
    select: { id: true },
  });
  if (!prompt) return { ok: false, error: "That prompt was removed." };

  const budgets = await checkBudgets(shop, limits);
  if (budgets.live.remaining === 0) {
    return {
      ok: false,
      error: `You've used this month's ${budgets.live.limit} live checks. They reset on ${budgets.resetsOn.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })}.`,
    };
  }
  const recent = await db.checkUsage.findFirst({
    where: {
      shop,
      promptId,
      mode: "live",
      createdAt: { gte: new Date(Date.now() - CHECK_NOW_COOLDOWN_MS) },
    },
    select: { id: true },
  });
  if (recent)
    return {
      ok: false,
      error: "This prompt was just checked. Results appear in a few minutes.",
    };

  const checks = await reserveChecks(shop, "live", [
    { promptId, key: `live:${promptId}:${Date.now()}` },
  ]);
  await queueRuns(shop, checks, engines, "live", 0);
  return { ok: true };
}

const STARTER_PROMPTS = 3;

/**
 * After the first catalog scan: track 3 suggested prompts and check them live,
 * so a new store sees results without typing anything. Runs once per store.
 */
export async function addStarterPrompts(shop: string) {
  // While setup is open, the merchant picks questions there (step 4).
  const setup = await db.shop.findUnique({
    where: { shop },
    select: { setupDoneAt: true, setupSkippedAt: true },
  });
  if (!setup?.setupDoneAt && !setup?.setupSkippedAt) return;
  const claimed = await db.shop.updateMany({
    where: { shop, starterPromptsAdded: false },
    data: { starterPromptsAdded: true },
  });
  if (claimed.count === 0) return; // already done
  const existing = await db.trackedPrompt.count({
    where: { shop, active: true },
  });
  if (existing > 0) return; // the merchant already chose their own
  for (const text of (await suggestPrompts(shop)).slice(0, STARTER_PROMPTS)) {
    const result = await addPrompt(shop, text);
    if (!result.ok) break; // no plan yet, or the trial's prompt limit
  }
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
  requested: CheckMode = "live",
) {
  const prompt = await db.trackedPrompt.findFirst({
    where: { id: promptId, shop, active: true },
  });
  if (!prompt) return; // removed since it was queued
  const mode = effectiveMode(engine, requested);

  try {
    const answer = await askEngine(
      engine,
      prompt.text,
      await marketFor(shop, prompt),
      mode,
    );
    await recordAnswer(shop, promptId, engine, mode, answer);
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
    await recordFailure(shop, promptId, engine, mode, error);
  }
}

/**
 * Every plan has one main market (set in setup). Pro can give a prompt its own
 * market; after a downgrade, prompts fall back to the main one.
 */
export async function marketFor(
  shop: string,
  prompt: { country: string | null; language: string | null },
): Promise<Market | null> {
  const markets = (await limitsFor(shop))?.markets ?? false;
  if (markets && (prompt.country || prompt.language))
    return { country: prompt.country, language: prompt.language };
  const main = await db.shop.findUnique({
    where: { shop },
    select: { country: true, language: true },
  });
  // English is the default language, so it needs no instruction.
  const language =
    main?.language && main.language !== "en" ? main.language : null;
  return main?.country || language
    ? { country: main?.country ?? null, language }
    : null;
}

/** Saves what one assistant said about the store (also used for batch results). */
export async function recordAnswer(
  shop: string,
  promptId: string,
  engine: EngineKey,
  mode: CheckMode,
  answer: EngineAnswer,
) {
  const brand = await brandFor(shop);
  const analysis = analyzeAnswer(answer.text, answer.citations, brand);
  await db.visibilityResult.create({
    data: {
      shop,
      promptId,
      engine,
      mode,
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
}

export async function recordFailure(
  shop: string,
  promptId: string,
  engine: EngineKey,
  mode: CheckMode,
  error: unknown,
) {
  await db.visibilityResult.create({
    data: {
      shop,
      promptId,
      engine,
      mode,
      error: String(error instanceof Error ? error.message : error).slice(
        0,
        300,
      ),
    },
  });
}

/**
 * Daily: queue the store's regular model-only checks when they are due. The
 * interval spreads the monthly budget over the month (e.g. 10 prompts on 100
 * questions = every 3 days), and nothing runs once the budget is used.
 */
export async function scheduleShop(shop: string) {
  const limits = await limitsFor(shop);
  if (!limits) return;
  const engines = enginesFor(limits);
  if (!engines.length) return;

  // Over the limit after a downgrade: only the oldest prompts within it run.
  const prompts: { id: string }[] = await db.trackedPrompt.findMany({
    where: { shop, active: true },
    orderBy: { createdAt: "asc" },
    take: limits.prompts,
    select: { id: true },
  });
  if (!prompts.length) return;

  const budgets = await checkBudgets(shop, limits);
  if (budgets.model.remaining === 0) return;

  const last = await db.checkUsage.findFirst({
    where: { shop, mode: "model" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const days = modelIntervalDays(prompts.length, limits.modelChecks);
  const dueMs = days * 86_400_000 - 2 * 3600_000; // 2 h slack
  if (last && Date.now() - last.createdAt.getTime() < dueMs) return;

  // Prompts checked longest ago go first, in case the budget runs short.
  const lastChecked = new Map<string, number>();
  const rows: { promptId: string; _max: { createdAt: Date | null } }[] =
    await db.checkUsage.groupBy({
      by: ["promptId"],
      where: { shop, promptId: { in: prompts.map((p) => p.id) } },
      _max: { createdAt: true },
    });
  for (const r of rows)
    lastChecked.set(r.promptId, r._max.createdAt?.getTime() ?? 0);
  const ordered = [...prompts].sort(
    (a, b) => (lastChecked.get(a.id) ?? 0) - (lastChecked.get(b.id) ?? 0),
  );

  const day = new Date().toISOString().slice(0, 10);
  const checks = await reserveChecks(
    shop,
    "model",
    ordered
      .slice(0, budgets.model.remaining)
      .map((p) => ({ promptId: p.id, key: `model:${p.id}:${day}` })),
  );
  // ChatGPT and Claude answer through their Batch APIs (half price, within
  // 24 hours). The rest run on the queue, spread over 6 hours to stay within
  // the AI providers' rate limits.
  const batched = batchingEnabled(process.env)
    ? engines.filter((e) => BATCH_ENGINES.includes(e))
    : [];
  await queueRuns(
    shop,
    checks,
    engines.filter((e) => !batched.includes(e)),
    "model",
    6 * 3600_000,
  );
  if (batched.length && checks.length) {
    await db.aiBatchItem.createMany({
      data: checks.flatMap((c) =>
        batched.map((engine) => ({
          shop,
          promptId: c.promptId,
          engine,
          key: `${c.key}:${engine}`,
        })),
      ),
      skipDuplicates: true,
    });
  }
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
