import { profileText, type ProfileSections } from "../setup/profile";
import { formatResetDate, nextReset, periodStart } from "../visibility/budget";
import db from "../../db.server";
import { unauthenticated } from "../../shopify.server";
import { shopifyGraphql, type AdminClient } from "../shopify-graphql.server";
import { jobId } from "../queue.server";
import {
  PLAN_LIMITS,
  TRIAL_CONTENT_LIMIT,
  isPlanName,
  planHasFeature,
} from "../plans";
import { aiDraftsAvailable, generateText } from "../ai/text.server";
import { EngineError } from "../visibility/engines.server";
import { parseJsonReply } from "../fixes/fixes";
import { fixQueue } from "../fixes/fixes.server";
import {
  STORE_TOPIC,
  buildContentPrompt,
  contentDraftValue,
  editableToContent,
  handleFrom,
  plainText,
  sanitizeContentHtml,
  type ContentKind,
} from "./content";

const DRAFTING_TIMEOUT_MS = 60 * 60 * 1000;

export { STORE_TOPIC };

export interface ContentAllowance {
  limit: number;
  used: number;
  remaining: number;
  inTrial: boolean;
}

/** Null when the store's plan doesn't include Content studio. */
export async function contentAllowance(
  shop: string,
): Promise<ContentAllowance | null> {
  const row = await db.shop.findUnique({
    where: { shop },
    select: { plan: true, trialEndsAt: true },
  });
  const plan: unknown = row?.plan;
  if (!row || !isPlanName(plan) || !planHasFeature(plan, "content"))
    return null;
  const inTrial = Boolean(
    row.trialEndsAt && row.trialEndsAt.getTime() > Date.now(),
  );
  const limit = inTrial
    ? Math.min(TRIAL_CONTENT_LIMIT, PLAN_LIMITS[plan].contentDrafts)
    : PLAN_LIMITS[plan].contentDrafts;
  const used = await db.contentDraft.count({
    where: {
      shop,
      createdAt: { gte: periodStart() },
      status: { not: "FAILED" },
    },
  });
  return { limit, used, remaining: Math.max(0, limit - used), inTrial };
}

/** Topics to offer: the store itself, then product types and categories by size. */
export async function contentTopics(
  shop: string,
): Promise<{ value: string; label: string; products: number }[]> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT COALESCE(NULLIF("productType", ''), "category") AS label, count(*)::int AS n
       FROM "Product" WHERE "shop" = $1 AND COALESCE(NULLIF("productType", ''), "category") IS NOT NULL
      GROUP BY 1 ORDER BY n DESC LIMIT 30`,
    shop,
  )) as { label: string; n: number }[];
  const store = await db.storeCheck.findUnique({
    where: { shop },
    select: { primaryUrl: true },
  });
  const shopRow = await db.shop.findUnique({
    where: { shop },
    select: { brandNames: true },
  });
  const name =
    shopRow?.brandNames?.[0] ??
    store?.primaryUrl?.replace(/^https?:\/\//, "") ??
    "your store";
  return [
    {
      value: STORE_TOPIC,
      label: `Shopping at ${name} (store FAQ)`,
      products: 0,
    },
    ...rows.map((r) => ({
      value: r.label,
      label: r.label.split(" > ").pop() ?? r.label,
      products: r.n,
    })),
  ];
}

export type RequestContentResult = { ok: true } | { ok: false; error: string };

export async function requestContentDraft(
  shop: string,
  kind: ContentKind,
  topic: string,
  notes: string,
): Promise<RequestContentResult> {
  if (!aiDraftsAvailable())
    return { ok: false, error: "AI drafts aren't available yet." };
  const allowance = await contentAllowance(shop);
  if (!allowance)
    return { ok: false, error: "Your plan doesn't include Content studio." };
  if (allowance.remaining === 0) {
    return {
      ok: false,
      error: allowance.inTrial
        ? `The free trial includes ${allowance.limit} content drafts. They've all been used.`
        : `You've used this month's ${allowance.limit} content drafts. They reset on ${formatResetDate(nextReset())}.`,
    };
  }
  if (kind === "GUIDE" && topic === STORE_TOPIC)
    return { ok: false, error: "Pick a product type for a buying guide." };
  const cleanTopic = topic.trim().slice(0, 120);
  if (!cleanTopic) return { ok: false, error: "Pick a topic." };

  const draft = await db.contentDraft.create({
    data: {
      shop,
      kind,
      topic: cleanTopic,
      notes: notes.trim().slice(0, 1000),
      status: "DRAFTING",
    },
  });
  await fixQueue().add(
    "content",
    { shop, draftId: draft.id },
    {
      jobId: jobId("content", shop, draft.id),
      attempts: 4,
      backoff: { type: "exponential", delay: 30_000 },
    },
  );
  return { ok: true };
}

const CONTENT_SHOP_QUERY = `#graphql
  query GemiContentShop {
    shop { name currencyCode primaryDomain { url } shopPolicies { type body } }
  }`;

const PRODUCT_DETAILS = `#graphql
  query GemiContentProducts($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product { id title description onlineStoreUrl }
    }
  }`;

function short(text: string, max: number) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

async function adminFor(shop: string): Promise<AdminClient> {
  const { admin } = await unauthenticated.admin(shop);
  return admin;
}

/** Worker: writes one content draft. */
export async function draftContent(
  { shop, draftId }: { shop: string; draftId: string },
  isLastAttempt: boolean,
) {
  const draft = await db.contentDraft.findFirst({
    where: { id: draftId, shop, status: "DRAFTING" },
  });
  if (!draft) return { skipped: true };
  const kind = draft.kind as ContentKind;

  try {
    const admin = await adminFor(shop);
    const { shop: info } = await shopifyGraphql<{
      shop: {
        name: string;
        currencyCode: string;
        primaryDomain: { url: string };
        shopPolicies: { type: string; body: string }[];
      };
    }>(admin, CONTENT_SHOP_QUERY);

    // Up to 15 products for the topic, in stock first.
    const isStore = draft.topic === STORE_TOPIC;
    const picks: {
      productGid: string;
      priceMin: unknown;
      priceMax: unknown;
    }[] = await db.product.findMany({
      where: isStore
        ? { shop }
        : {
            shop,
            OR: [{ productType: draft.topic }, { category: draft.topic }],
          },
      orderBy: [{ availableVariants: "desc" }, { updatedAt: "desc" }],
      take: 15,
      select: { productGid: true, priceMin: true, priceMax: true },
    });
    const details = picks.length
      ? (
          await shopifyGraphql<{
            nodes: ({
              id: string;
              title: string;
              description: string;
              onlineStoreUrl: string | null;
            } | null)[];
          }>(admin, PRODUCT_DETAILS, { ids: picks.map((p) => p.productGid) })
        ).nodes
      : [];
    const priceOf = new Map(picks.map((p) => [p.productGid, p]));
    const policy = (type: string) =>
      short(
        plainText(info.shopPolicies.find((p) => p.type === type)?.body ?? ""),
        1500,
      );

    const prompt = buildContentPrompt(kind, {
      shopName: info.name,
      shopUrl: info.primaryDomain.url,
      currencyCode: info.currencyCode,
      topic: isStore
        ? `Shopping at ${info.name}`
        : (draft.topic.split(" > ").pop() ?? draft.topic),
      notes: draft.notes,
      profile: profileText(
        ((await db.storeProfile.findUnique({ where: { shop } }))?.sections ??
          null) as Partial<ProfileSections> | null,
      ),
      products: details
        .filter((d): d is NonNullable<typeof d> => Boolean(d))
        .map((d) => {
          const price = priceOf.get(d.id);
          return {
            title: d.title,
            priceMin: price?.priceMin == null ? null : String(price.priceMin),
            priceMax: price?.priceMax == null ? null : String(price.priceMax),
            description: short(d.description ?? "", 300),
            url: d.onlineStoreUrl,
          };
        }),
      policies: {
        refund: policy("REFUND_POLICY"),
        shipping: policy("SHIPPING_POLICY"),
      },
    });

    const reply = await generateText({ ...prompt, maxTokens: 3500 });
    const value = contentDraftValue(kind, parseJsonReply(reply.text));
    await db.contentDraft.update({
      where: { id: draft.id },
      data: { status: "READY", ...value, model: reply.model, error: null },
    });
    return { ok: true };
  } catch (error) {
    const retryable =
      (error instanceof EngineError &&
        (error.status === 429 || error.status >= 500)) ||
      ["TimeoutError", "AbortError"].includes(
        (error as { name?: string })?.name ?? "",
      );
    if (retryable && !isLastAttempt) throw error;
    console.error("[content] draft failed:", error);
    await db.contentDraft.update({
      where: { id: draft.id },
      data: {
        status: "FAILED",
        error: "The AI couldn't write this draft. Try again later.",
      },
    });
    return { failed: true };
  }
}

export interface ContentRow {
  id: string;
  kind: string;
  topic: string;
  status: string;
  title: string;
  bodyHtml: string;
  metaDescription: string;
  error: string | null;
  resourceGid: string | null;
  visible: boolean;
  createdAt: Date;
}

export async function listContent(shop: string): Promise<ContentRow[]> {
  const rows: ContentRow[] = await db.contentDraft.findMany({
    where: {
      shop,
      status: { in: ["DRAFTING", "READY", "FAILED", "PUBLISHED"] },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      kind: true,
      topic: true,
      status: true,
      title: true,
      bodyHtml: true,
      metaDescription: true,
      error: true,
      resourceGid: true,
      visible: true,
      createdAt: true,
    },
  });
  const cutoff = Date.now() - DRAFTING_TIMEOUT_MS;
  return rows.map((r) =>
    r.status === "DRAFTING" && r.createdAt.getTime() < cutoff
      ? { ...r, status: "FAILED", error: "The draft took too long. Try again." }
      : r,
  );
}

const PAGE_CREATE = `#graphql
  mutation GemiPageCreate($page: PageCreateInput!) {
    pageCreate(page: $page) {
      page { id }
      userErrors { field message }
    }
  }`;

const BLOGS = `#graphql
  query GemiBlogs { blogs(first: 10) { nodes { id title } } }`;

const ARTICLE_CREATE = `#graphql
  mutation GemiArticleCreate($article: ArticleCreateInput!, $blog: ArticleBlogInput) {
    articleCreate(article: $article, blog: $blog) {
      article { id }
      userErrors { field message }
    }
  }`;

export type PublishResult =
  { ok: true; resourceGid: string } | { ok: false; error: string };

/**
 * Creates the page (FAQ) or blog post (guide) in Shopify, after the merchant
 * reviewed it. `visible` false saves it hidden so they can check it in Shopify.
 */
export async function publishContent(
  admin: AdminClient,
  shop: string,
  id: string,
  edits: { title: string; body: string; metaDescription: string },
  visible: boolean,
): Promise<PublishResult> {
  const draft = await db.contentDraft.findFirst({
    where: { id, shop, status: "READY" },
  });
  if (!draft)
    return { ok: false, error: "This draft was already published or removed." };

  const title = edits.title.trim().slice(0, 255);
  const bodyHtml = sanitizeContentHtml(editableToContent(edits.body));
  const metaDescription = edits.metaDescription.trim().slice(0, 320);
  if (title.length < 3) return { ok: false, error: "Add a title." };
  if (plainText(bodyHtml).length < 50)
    return { ok: false, error: "The text is too short." };

  const metafields = metaDescription
    ? [
        {
          namespace: "global",
          key: "description_tag",
          type: "single_line_text_field",
          value: metaDescription,
        },
      ]
    : [];

  let resourceGid: string | undefined;
  let errors: { message: string }[] = [];
  if (draft.kind === "FAQ") {
    const result = await shopifyGraphql<{
      pageCreate: {
        page: { id: string } | null;
        userErrors: { message: string }[];
      };
    }>(admin, PAGE_CREATE, {
      page: {
        title,
        body: bodyHtml,
        handle: handleFrom(title),
        isPublished: visible,
        metafields,
      },
    });
    resourceGid = result.pageCreate.page?.id;
    errors = result.pageCreate.userErrors;
  } else {
    const { blogs } = await shopifyGraphql<{
      blogs: { nodes: { id: string; title: string }[] };
    }>(admin, BLOGS);
    const blog =
      blogs.nodes.find((b) => /guide/i.test(b.title)) ?? blogs.nodes[0];
    const shopName = (
      await db.shop.findUnique({
        where: { shop },
        select: { brandNames: true },
      })
    )?.brandNames?.[0];
    const result = await shopifyGraphql<{
      articleCreate: {
        article: { id: string } | null;
        userErrors: { message: string }[];
      };
    }>(admin, ARTICLE_CREATE, {
      article: {
        title,
        body: bodyHtml,
        handle: handleFrom(title),
        isPublished: visible,
        author: { name: shopName ?? "Store team" },
        summary: metaDescription
          ? `<p>${metaDescription.replace(/</g, "&lt;")}</p>`
          : undefined,
        metafields,
        ...(blog ? { blogId: blog.id } : {}),
      },
      // No blog yet: Shopify creates one called "Guides".
      blog: blog ? null : { title: "Guides" },
    });
    resourceGid = result.articleCreate.article?.id;
    errors = result.articleCreate.userErrors;
  }

  if (errors.length || !resourceGid) {
    return {
      ok: false,
      error: `Shopify didn't accept it: ${errors.map((e) => e.message).join(" ") || "unknown error"}`,
    };
  }
  await db.contentDraft.update({
    where: { id: draft.id },
    data: {
      status: "PUBLISHED",
      title,
      bodyHtml,
      metaDescription,
      resourceGid,
      visible,
      publishedAt: new Date(),
    },
  });
  return { ok: true, resourceGid };
}

export async function dismissContent(shop: string, id: string) {
  await db.contentDraft.updateMany({
    where: { shop, id, status: { in: ["READY", "FAILED"] } },
    data: { status: "DISMISSED" },
  });
}
