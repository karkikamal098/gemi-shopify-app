// Setup step 2: reads the store (products, collections, pages, policies,
// homepage), then drafts the store profile and suggested questions with one
// AI call. Runs on the AI drafts queue; the setup page polls its progress.

import db from "../../db.server";
import { unauthenticated } from "../../shopify.server";
import { generateText, textProvider } from "../ai/text.server";
import { ensureInitialSync, latestSync } from "../catalog/sync.server";
import { fixQueue } from "../fixes/fixes.server";
import { jobId } from "../queue.server";
import { shopifyGraphql, type AdminClient } from "../shopify-graphql.server";
import { suggestPrompts } from "../visibility/visibility.server";
import {
  buildProfilePrompt,
  initialScan,
  parseProfile,
  readHomepage,
  type ProfileEvidence,
  type ProfileSections,
  type ScanKey,
  type ScanState,
  type StepState,
} from "./profile";

const PRODUCTS_WAIT_MS = 30 * 60_000; // big catalogs: go on with what's there
const RECHECK_MS = 20_000;
const FETCH_TIMEOUT_MS = 10_000;

export async function profileFor(shop: string) {
  return db.storeProfile.findUnique({ where: { shop } });
}

/** Starts (or restarts) the scan. */
export async function startProfile(shop: string) {
  await ensureInitialSync(shop);
  await db.storeProfile.upsert({
    where: { shop },
    create: {
      shop,
      status: "SCANNING",
      scan: initialScan() as unknown as object,
      questions: [],
    },
    update: {
      status: "SCANNING",
      scan: initialScan() as unknown as object,
      error: null,
      startedAt: new Date(),
    },
  });
  await fixQueue().add(
    "profile",
    { shop },
    { jobId: jobId("profile", shop, String(Date.now())) },
  );
}

async function setStep(shop: string, key: ScanKey, state: StepState) {
  const row = await profileFor(shop);
  const scan = { ...((row?.scan as ScanState | null) ?? initialScan()) };
  scan[key] = state;
  await db.storeProfile.update({
    where: { shop },
    data: { scan: scan as unknown as object },
  });
}

/** Worker job. */
export async function draftProfile(
  data: { shop: string },
  lastAttempt: boolean,
) {
  const { shop } = data;
  const row = await profileFor(shop);
  if (!row || row.status !== "SCANNING") return;

  // 1. Products: wait for the catalog sync, checking back without holding
  // a worker. After 30 minutes, go on with what's synced so far.
  const sync = await latestSync(shop);
  const waited = Date.now() - row.startedAt.getTime();
  if (sync?.status !== "COMPLETED" && waited < PRODUCTS_WAIT_MS) {
    await fixQueue().add(
      "profile",
      { shop },
      {
        jobId: jobId("profile", shop, String(Date.now())),
        delay: RECHECK_MS,
      },
    );
    return;
  }
  await setStep(shop, "products", "done");

  try {
    const { admin } = await unauthenticated.admin(shop);
    const shopRow = await db.shop.findUnique({
      where: { shop },
      select: { language: true, country: true },
    });

    const info = await readShop(admin);
    await setStep(shop, "collections", "running");
    const collections = await readCollections(admin);
    await setStep(shop, "collections", collections ? "done" : "unavailable");

    await setStep(shop, "pages", "running");
    const pages = await readPages(admin);
    await setStep(shop, "pages", pages ? "done" : "unavailable");

    await setStep(shop, "homepage", "running");
    const homepage = info?.url ? await readHomepageAt(info.url) : null;
    await setStep(shop, "homepage", homepage ? "done" : "unavailable");

    await setStep(shop, "profile", "running");
    const evidence: ProfileEvidence = {
      storeName: info?.name ?? shop,
      description: info?.description ?? "",
      language: shopRow?.language ?? null,
      country: shopRow?.country ?? null,
      ...(await catalogFacts(shop)),
      collections: collections ?? [],
      pages: pages ?? [],
      policies: info?.policies ?? [],
      homepage,
    };

    let sections: ProfileSections | null = null;
    let questions: string[] = [];
    if (textProvider()) {
      const reply = await generateText({
        ...buildProfilePrompt(evidence),
        maxTokens: 1200,
      });
      ({ sections, questions } = parseProfile(reply.text));
    }
    if (!questions.length) questions = await suggestPrompts(shop); // no AI key: catalog-based ideas

    await db.storeProfile.update({
      where: { shop },
      data: {
        status: "READY",
        sections: sections as unknown as object,
        questions,
        generatedAt: new Date(),
      },
    });
    await setStep(shop, "profile", "done");
  } catch (error) {
    if (!lastAttempt) throw error; // retried with backoff
    await db.storeProfile.update({
      where: { shop },
      data: { status: "FAILED", error: String(error).slice(0, 300) },
    });
    await setStep(shop, "profile", "unavailable");
  }
}

async function readShop(admin: AdminClient) {
  try {
    const data = await shopifyGraphql<{
      shop: {
        name: string;
        description: string | null;
        primaryDomain: { url: string };
        shopPolicies: { type: string; body: string }[];
      };
    }>(
      admin,
      `#graphql
      query GemiProfileShop {
        shop { name description primaryDomain { url } shopPolicies { type body } }
      }`,
    );
    return {
      name: data.shop.name,
      description: data.shop.description ?? "",
      url: data.shop.primaryDomain.url,
      policies: data.shop.shopPolicies
        .filter((p) => p.body)
        .map((p) => ({
          type: p.type.toLowerCase().replace(/_/g, " "),
          text: p.body.replace(/<[^>]*>/g, " "),
        })),
    };
  } catch (error) {
    console.error("[profile] shop:", error);
    return null;
  }
}

async function readCollections(admin: AdminClient) {
  try {
    const data = await shopifyGraphql<{
      collections: { nodes: { title: string }[] };
    }>(
      admin,
      `#graphql
      query GemiProfileCollections {
        collections(first: 30, sortKey: UPDATED_AT, reverse: true) { nodes { title } }
      }`,
    );
    return data.collections.nodes.map((c) => c.title);
  } catch (error) {
    console.error("[profile] collections:", error);
    return null;
  }
}

async function readPages(admin: AdminClient) {
  try {
    const data = await shopifyGraphql<{
      pages: { nodes: { title: string; bodySummary: string }[] };
    }>(
      admin,
      `#graphql
      query GemiProfilePages {
        pages(first: 20, sortKey: UPDATED_AT, reverse: true) { nodes { title bodySummary } }
      }`,
    );
    return data.pages.nodes.map((p) => ({
      title: p.title,
      summary: p.bodySummary,
    }));
  } catch (error) {
    console.error("[profile] pages:", error);
    return null;
  }
}

/** Null when the homepage can't be read (password page, error, timeout). */
async function readHomepageAt(url: string) {
  try {
    const response = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": "GemiBot/1.0 (+store profile)" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok || /\/password(\?|$)/.test(response.url)) return null;
    const page = readHomepage((await response.text()).slice(0, 500_000));
    return page.title || page.description || page.headings.length ? page : null;
  } catch {
    return null;
  }
}

async function catalogFacts(shop: string) {
  const [count, types, titles, prices] = await Promise.all([
    db.product.count({ where: { shop, status: "ACTIVE" } }),
    db.$queryRawUnsafe(
      `SELECT COALESCE("productType", "category") AS label, count(*)::int AS n
       FROM "Product" WHERE "shop" = $1 AND "status" = 'ACTIVE'
         AND COALESCE("productType", "category") IS NOT NULL
       GROUP BY 1 ORDER BY n DESC LIMIT 10`,
      shop,
    ) as Promise<{ label: string; n: number }[]>,
    db.product.findMany({
      where: { shop, status: "ACTIVE" },
      orderBy: { shopifyUpdatedAt: "desc" },
      take: 20,
      select: { title: true },
    }) as Promise<{ title: string }[]>,
    db.$queryRawUnsafe(
      `SELECT min("priceMin")::float AS min,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY "priceMin")::float AS median,
              max("priceMax")::float AS max,
              max("currencyCode") AS currency
       FROM "Product" WHERE "shop" = $1 AND "status" = 'ACTIVE' AND "priceMin" > 0`,
      shop,
    ) as Promise<
      {
        min: number | null;
        median: number | null;
        max: number | null;
        currency: string | null;
      }[]
    >,
  ]);
  const p = prices[0];
  return {
    productCount: count,
    productTypes: types.map((t) => ({
      label: t.label.split(">").pop()!.trim(),
      count: t.n,
    })),
    sampleTitles: titles.map((t) => t.title),
    prices:
      p && p.min !== null && p.max !== null && p.median !== null
        ? {
            min: Math.round(p.min * 100) / 100,
            median: Math.round(p.median * 100) / 100,
            max: Math.round(p.max * 100) / 100,
            currency: p.currency ?? "",
          }
        : null,
  };
}
