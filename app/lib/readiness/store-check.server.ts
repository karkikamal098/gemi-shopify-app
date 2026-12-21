import { policyFacts } from "../accuracy/accuracy";
import db from "../../db.server";
import { unauthenticated } from "../../shopify.server";
import { shopifyGraphql } from "../shopify-graphql.server";
import { indexNowKeyUrl } from "../indexnow";
import { blockedAiCrawlers } from "./robots";
import { embedEnabledIn, themeHasProductSchema } from "./storefront";

const FETCH_TIMEOUT_MS = 10_000;
const USER_AGENT =
  "GemiBot/1.0 (+https://apps.shopify.com) store readiness check";

async function fetchText(
  url: string,
): Promise<{ status: number; text: string } | null> {
  try {
    const response = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": USER_AGENT, Accept: "text/plain,text/html,*/*" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const text = await response.text();
    return { status: response.status, text: text.slice(0, 2_000_000) };
  } catch {
    return null; // network error or timeout: "unknown", not "failed"
  }
}

/** Strips the /* comment *\/ header Shopify puts at the top of settings_data.json. */
function parseThemeJson(content: string): unknown {
  const withoutComment = content.replace(/^\s*\/\*[\s\S]*?\*\/\s*/, "");
  return JSON.parse(withoutComment);
}

/**
 * Checks everything about the store (not individual products) that decides
 * whether AI can see it, and saves the result. Runs in the worker.
 */
export async function runStoreCheck(shop: string) {
  const { admin } = await unauthenticated.admin(shop);
  const data = await shopifyGraphql<{
    shop: {
      name: string;
      primaryDomain: { url: string };
      shopPolicies: { type: string; body: string }[];
    };
    onlineStore: { passwordProtection: { enabled: boolean } };
    themes: {
      nodes: {
        files: { nodes: { body: { content?: string } }[] } | null;
      }[];
    } | null;
  }>(
    admin,
    `#graphql
      query GemiStoreCheck {
        shop { name primaryDomain { url } shopPolicies { type body } }
        onlineStore { passwordProtection { enabled } }
        themes(first: 1, roles: [MAIN]) {
          nodes {
            files(filenames: ["config/settings_data.json"], first: 1) {
              nodes { body { ... on OnlineStoreThemeFileBodyText { content } } }
            }
          }
        }
      }`,
  );

  const primaryUrl = data.shop.primaryDomain.url.replace(/\/$/, "");
  const passwordProtected = data.onlineStore.passwordProtection.enabled;

  let schemaEmbedEnabled: boolean | null = null;
  const settingsContent = data.themes?.nodes[0]?.files?.nodes[0]?.body?.content;
  if (settingsContent) {
    try {
      schemaEmbedEnabled = embedEnabledIn(parseThemeJson(settingsContent));
    } catch {
      schemaEmbedEnabled = null;
    }
  }

  // Public storefront checks. A password-protected store shows its password
  // page for every URL, so these would be meaningless.
  let blockedAiBots: string[] = [];
  let robotsReachable: boolean | null = null;
  let llmsTxtReachable: boolean | null = null;
  let agentsMdReachable: boolean | null = null;
  let themeProductSchema: boolean | null = null;
  let indexNowKeyReachable: boolean | null = null;

  if (!passwordProtected) {
    const [robots, llms, agents] = await Promise.all([
      fetchText(`${primaryUrl}/robots.txt`),
      fetchText(`${primaryUrl}/llms.txt`),
      fetchText(`${primaryUrl}/agents.md`),
    ]);
    if (robots) {
      robotsReachable = robots.status === 200;
      if (robotsReachable) blockedAiBots = blockedAiCrawlers(robots.text);
    }
    if (llms)
      llmsTxtReachable = llms.status === 200 && llms.text.trim().length > 0;
    if (agents)
      agentsMdReachable =
        agents.status === 200 && agents.text.trim().length > 0;

    const sample = await db.product.findFirst({
      where: { shop, onlineStoreUrl: { not: null } },
      select: { onlineStoreUrl: true },
    });
    if (sample?.onlineStoreUrl) {
      const page = await fetchText(sample.onlineStoreUrl);
      if (page && page.status === 200)
        themeProductSchema = themeHasProductSchema(page.text);
    }

    const shopRow = await db.shop.findUnique({
      where: { shop },
      select: { indexNowKey: true },
    });
    if (shopRow?.indexNowKey) {
      const keyFile = await fetchText(
        indexNowKeyUrl(new URL(primaryUrl).host, shopRow.indexNowKey),
      );
      if (keyFile) {
        indexNowKeyReachable =
          keyFile.status === 200 && keyFile.text.trim() === shopRow.indexNowKey;
      }
    }
  }

  // Refund and shipping policy facts, for Accuracy Guard.
  const policyBody = (type: string) =>
    data.shop.shopPolicies.find((p) => p.type === type)?.body ?? null;
  const policy = policyFacts(
    policyBody("REFUND_POLICY"),
    policyBody("SHIPPING_POLICY"),
  );

  const result = {
    checkedAt: new Date(),
    returnsAccepted: policy.returnsAccepted,
    returnDays: policy.returnDays,
    freeReturns: policy.freeReturns,
    freeShipping: policy.freeShipping,
    freeShippingMin: policy.freeShippingMin,
    hasRefundPolicy: policy.hasRefundPolicy,
    hasShippingPolicy: policy.hasShippingPolicy,
    primaryUrl,
    passwordProtected,
    blockedAiBots,
    robotsReachable,
    llmsTxtReachable,
    agentsMdReachable,
    schemaEmbedEnabled,
    themeProductSchema,
    indexNowKeyReachable,
    error: null,
  };
  // The store's name is what AI answers mention; used by visibility tracking.
  await db.shop.updateMany({
    where: { shop },
    data: { brandNames: [data.shop.name] },
  });
  await db.storeCheck.upsert({
    where: { shop },
    create: { shop, ...result },
    update: result,
  });
  return result;
}
