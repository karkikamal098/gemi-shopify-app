import db from "../../db.server";
import {
  FAILING_SQL,
  PRODUCT_CHECKS,
  catalogScore,
  overallScore,
  storeIssues,
  type StoreIssue,
} from "./checks";

export interface ProductIssue {
  key: string;
  title: string;
  why: string;
  howToFix: string;
  weight: number;
  count: number;
  /** Points of the overall score this issue costs. */
  impact: number;
}

export interface Readiness {
  score: number | null;
  catalogScore: number | null;
  productCount: number;
  storeIssues: StoreIssue[];
  productIssues: ProductIssue[];
  storeCheckedAt: string | null;
}

/**
 * Counts failures for every product check in ONE pass over the store's
 * products (fast even for 100k products), then builds the score and the
 * ranked fix list.
 */
export async function getReadiness(shop: string): Promise<Readiness> {
  const columns = PRODUCT_CHECKS.map(
    (check, i) =>
      `count(*) FILTER (WHERE ${FAILING_SQL[check.key]})::int AS c${i}`,
  ).join(",\n  ");
  const rows = (await db.$queryRawUnsafe(
    `SELECT count(*)::int AS total,\n  ${columns}\nFROM "Product" WHERE "shop" = $1`,
    shop,
  )) as Record<string, number>[];
  const row = rows[0] ?? { total: 0 };
  const productCount = Number(row.total) || 0;

  const failures: Record<string, number> = {};
  PRODUCT_CHECKS.forEach((check, i) => {
    failures[check.key] = Number(row[`c${i}`]) || 0;
  });

  const check = await db.storeCheck.findUnique({ where: { shop } });
  const sIssues = check
    ? storeIssues({
        passwordProtected: check.passwordProtected,
        blockedAiBots: check.blockedAiBots,
        robotsReachable: check.robotsReachable,
        llmsTxtReachable: check.llmsTxtReachable,
        agentsMdReachable: check.agentsMdReachable,
        schemaEmbedEnabled: check.schemaEmbedEnabled,
        themeProductSchema: check.themeProductSchema,
      })
    : [];
  const storeLost = sIssues.reduce((sum, issue) => sum + issue.weight, 0);
  const catScore = catalogScore(failures, productCount);

  const productIssues: ProductIssue[] = PRODUCT_CHECKS.filter(
    (c) => failures[c.key] > 0,
  )
    .map((c) => ({
      key: c.key,
      title: c.title,
      why: c.why,
      howToFix: c.howToFix,
      weight: c.weight,
      count: failures[c.key],
      // Catalog is 60% of the overall score.
      impact: productCount
        ? (0.6 * c.weight * failures[c.key]) / productCount
        : 0,
    }))
    .sort((a, b) => b.impact - a.impact);

  return {
    score: check || productCount ? overallScore(catScore, storeLost) : null,
    catalogScore: catScore,
    productCount,
    storeIssues: sIssues,
    productIssues,
    storeCheckedAt: check?.checkedAt.toISOString() ?? null,
  };
}

export interface IssueProduct {
  productGid: string;
  title: string;
  handle: string;
}

/** Products behind one issue, for the fix detail page. */
export async function productsFailing(
  shop: string,
  key: string,
  limit = 50,
  offset = 0,
): Promise<IssueProduct[]> {
  const condition = FAILING_SQL[key];
  if (!condition) return [];
  return (await db.$queryRawUnsafe(
    `SELECT "productGid", "title", "handle" FROM "Product"
     WHERE "shop" = $1 AND ${condition}
     ORDER BY "title" ASC LIMIT $2 OFFSET $3`,
    shop,
    limit,
    offset,
  )) as IssueProduct[];
}
