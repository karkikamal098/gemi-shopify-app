// Brand Perception (all plans): one cheap AI call per store a week, on the
// AI drafts queue, written from answers Gemi has already collected.

import db from "../../db.server";
import { generateText, textProvider } from "../ai/text.server";
import { fixQueue } from "../fixes/fixes.server";
import { jobId } from "../queue.server";
import { ENGINES } from "./engines";
import {
  MAX_MENTIONS,
  MIN_MENTIONS,
  buildPerceptionPrompt,
  parsePerception,
  type Mention,
} from "./perception";

const WINDOW_MS = 30 * 86_400_000;
const REFRESH_MS = 6 * 86_400_000; // weekly, with a day of slack

async function recentMentions(shop: string): Promise<Mention[]> {
  const rows: { engine: string; excerpt: string | null }[] =
    await db.visibilityResult.findMany({
      where: {
        shop,
        mentioned: true,
        excerpt: { not: null },
        ranAt: { gte: new Date(Date.now() - WINDOW_MS) },
      },
      orderBy: { ranAt: "desc" },
      take: MAX_MENTIONS,
      select: { engine: true, excerpt: true },
    });
  return rows
    .filter((r) => r.excerpt)
    .map((r) => ({
      engine: ENGINES.find((e) => e.key === r.engine)?.label ?? r.engine,
      excerpt: r.excerpt as string,
    }));
}

/** The latest sentence each assistant said about the store (no AI needed). */
export async function latestMentions(shop: string): Promise<Mention[]> {
  const seen = new Set<string>();
  const latest: Mention[] = [];
  for (const m of await recentMentions(shop)) {
    if (seen.has(m.engine)) continue;
    seen.add(m.engine);
    latest.push(m);
  }
  return latest;
}

export async function perceptionFor(shop: string) {
  return db.brandPerception.findUnique({ where: { shop } });
}

/** Queues a new summary if it's due and there's enough to summarise. */
export async function requestPerception(shop: string, force = false) {
  if (!textProvider()) return false;
  const current = await perceptionFor(shop);
  if (
    !force &&
    current?.generatedAt &&
    Date.now() - current.generatedAt.getTime() < REFRESH_MS
  )
    return false;
  if (current?.status === "BUILDING" && !force) return false;
  const count: number = await db.visibilityResult.count({
    where: {
      shop,
      mentioned: true,
      excerpt: { not: null },
      ranAt: { gte: new Date(Date.now() - WINDOW_MS) },
    },
  });
  if (count < MIN_MENTIONS) return false;
  const day = new Date().toISOString().slice(0, 10);
  await fixQueue().add(
    "perception",
    { shop },
    { jobId: jobId("perception", shop, day) },
  );
  return true;
}

/** Worker job. */
export async function draftPerception(
  data: { shop: string },
  lastAttempt: boolean,
) {
  const { shop } = data;
  const mentions = await recentMentions(shop);
  if (mentions.length < MIN_MENTIONS) return;
  const storeName =
    (
      await db.shop.findUnique({
        where: { shop },
        select: { brandNames: true },
      })
    )?.brandNames?.[0] ?? shop;
  await db.brandPerception.upsert({
    where: { shop },
    create: { shop, status: "BUILDING", praises: [], concerns: [] },
    update: { status: "BUILDING" },
  });
  try {
    const reply = await generateText({
      ...buildPerceptionPrompt(storeName, mentions),
      maxTokens: 600,
    });
    const perception = parsePerception(reply.text);
    await db.brandPerception.update({
      where: { shop },
      data: {
        status: "READY",
        ...perception,
        basedOn: mentions.length,
        error: null,
        generatedAt: new Date(),
      },
    });
  } catch (error) {
    if (!lastAttempt) throw error; // retried with backoff
    await db.brandPerception.update({
      where: { shop },
      data: { status: "FAILED", error: String(error).slice(0, 300) },
    });
  }
}

/** Weekly, for every store with enough mentions. */
export async function requestAllPerceptions(shops: string[]) {
  let queued = 0;
  for (const shop of shops) if (await requestPerception(shop)) queued++;
  return { queued };
}
