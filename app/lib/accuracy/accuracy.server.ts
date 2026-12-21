import db from "../../db.server";
import { isPlanName, planHasFeature } from "../plans";
import { brandPattern, type Brand } from "../visibility/analyze";
import {
  findClaims,
  fingerprint,
  type CatalogProduct,
  type PolicyFacts,
} from "./accuracy";

/** Whether the store's plan includes Accuracy Guard. */
export async function shopHasAccuracy(shop: string): Promise<boolean> {
  const row = await db.shop.findUnique({
    where: { shop },
    select: { plan: true },
  });
  const plan: unknown = row?.plan;
  return isPlanName(plan) && planHasFeature(plan, "accuracy");
}

async function policyFor(shop: string): Promise<PolicyFacts | null> {
  const check = await db.storeCheck.findUnique({
    where: { shop },
    select: {
      returnsAccepted: true,
      returnDays: true,
      freeReturns: true,
      freeShipping: true,
      freeShippingMin: true,
      hasRefundPolicy: true,
      hasShippingPolicy: true,
    },
  });
  if (!check) return null;
  return {
    returnsAccepted: check.returnsAccepted,
    returnDays: check.returnDays,
    freeReturns: check.freeReturns,
    freeShipping:
      check.freeShipping === "always" || check.freeShipping === "threshold"
        ? check.freeShipping
        : null,
    freeShippingMin:
      check.freeShippingMin === null ? null : Number(check.freeShippingMin),
    hasRefundPolicy: check.hasRefundPolicy,
    hasShippingPolicy: check.hasShippingPolicy,
  };
}

/** The store's products whose titles appear in the answer (searched in the database). */
async function productsNamedIn(
  shop: string,
  text: string,
): Promise<CatalogProduct[]> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT "productGid", "title", "priceMin", "priceMax", "currencyCode", "availableVariants", "variantCount"
       FROM "Product"
      WHERE "shop" = $1 AND length("title") >= 6 AND strpos(lower($2), lower("title")) > 0
      ORDER BY length("title") DESC
      LIMIT 20`,
    shop,
    text.slice(0, 20000),
  )) as {
    productGid: string;
    title: string;
    priceMin: unknown;
    priceMax: unknown;
    currencyCode: string | null;
    availableVariants: number;
    variantCount: number;
  }[];
  return rows.map((r) => ({
    ...r,
    priceMin: r.priceMin === null ? null : Number(r.priceMin),
    priceMax: r.priceMax === null ? null : Number(r.priceMax),
  }));
}

/**
 * Called after each AI visibility run. Records wrong or unsupported claims,
 * and closes earlier issues for this prompt and assistant that the new answer
 * no longer repeats.
 */
export async function checkAccuracy(
  shop: string,
  promptId: string,
  engine: string,
  answer: string,
  brand: Brand,
) {
  if (!(await shopHasAccuracy(shop))) return { checked: false };
  const [products, policy] = await Promise.all([
    productsNamedIn(shop, answer),
    policyFor(shop),
  ]);
  const findings = findClaims(answer, brandPattern(brand), products, policy);
  const now = new Date();
  const prints: string[] = [];

  for (const finding of findings) {
    const print = fingerprint(promptId, engine, finding);
    prints.push(print);
    const existing = await db.accuracyIssue.findUnique({
      where: { shop_fingerprint: { shop, fingerprint: print } },
    });
    if (!existing) {
      await db.accuracyIssue.create({
        data: {
          shop,
          fingerprint: print,
          promptId,
          engine,
          kind: finding.kind,
          severity: finding.severity,
          productGid: finding.productGid,
          productTitle: finding.productTitle,
          claim: finding.claim,
          expected: finding.expected,
          status: "OPEN",
        },
      });
    } else {
      await db.accuracyIssue.update({
        where: { id: existing.id },
        data: {
          claim: finding.claim,
          lastSeenAt: now,
          seenCount: { increment: 1 },
          // Seen again after it went away: open it again. Dismissed stays dismissed.
          ...(existing.status === "RESOLVED"
            ? { status: "OPEN", resolvedAt: null }
            : {}),
        },
      });
    }
  }

  // The new answer doesn't repeat these any more.
  await db.accuracyIssue.updateMany({
    where: {
      shop,
      promptId,
      engine,
      status: "OPEN",
      fingerprint: { notIn: prints },
    },
    data: { status: "RESOLVED", resolvedAt: now },
  });
  return { checked: true, findings: findings.length };
}

export interface IssueRow {
  id: string;
  engine: string;
  promptText: string;
  kind: string;
  severity: string;
  productGid: string | null;
  productTitle: string | null;
  claim: string;
  expected: string;
  status: string;
  seenCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export async function listIssues(
  shop: string,
  status: "OPEN" | "RESOLVED",
): Promise<IssueRow[]> {
  const issues: (Omit<IssueRow, "promptText"> & { promptId: string })[] =
    await db.accuracyIssue.findMany({
      where: { shop, status },
      orderBy: [{ severity: "desc" }, { lastSeenAt: "desc" }],
      take: 100,
      select: {
        id: true,
        promptId: true,
        engine: true,
        kind: true,
        severity: true,
        productGid: true,
        productTitle: true,
        claim: true,
        expected: true,
        status: true,
        seenCount: true,
        firstSeenAt: true,
        lastSeenAt: true,
      },
    });
  const prompts: { id: string; text: string }[] =
    await db.trackedPrompt.findMany({
      where: { shop, id: { in: [...new Set(issues.map((i) => i.promptId))] } },
      select: { id: true, text: true },
    });
  const textOf = new Map(prompts.map((p) => [p.id, p.text]));
  return issues.map(({ promptId, ...issue }) => ({
    ...issue,
    promptText: textOf.get(promptId) ?? "(removed prompt)",
  }));
}

export async function openIssueCount(shop: string): Promise<number> {
  return db.accuracyIssue.count({ where: { shop, status: "OPEN" } });
}

export async function dismissIssue(shop: string, id: string) {
  await db.accuracyIssue.updateMany({
    where: { shop, id, status: "OPEN" },
    data: { status: "DISMISSED" },
  });
}

export async function policySummary(shop: string) {
  return policyFor(shop);
}
