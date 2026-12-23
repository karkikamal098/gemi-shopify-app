import { formatResetDate, nextReset, periodStart } from "../visibility/budget";
import { randomUUID } from "node:crypto";

import { Queue } from "bullmq";

import db from "../../db.server";
import { unauthenticated } from "../../shopify.server";
import { shopifyGraphql, type AdminClient } from "../shopify-graphql.server";
import { jobId, redisConnection } from "../queue.server";
import { PLAN_LIMITS, TRIAL_DRAFT_LIMIT, isPlanName } from "../plans";
import { EngineError } from "../visibility/engines.server";
import { aiDraftsAvailable, generateText } from "../ai/text.server";
import { syncOneProduct } from "../catalog/sync.server";
import {
  MAX_ALT_IMAGES,
  MAX_LENGTH,
  cleanLine,
  editableToHtml,
  sameFieldValue,
  sanitizeDescriptionHtml,
  buildDraftPrompt,
  draftValues,
  fieldForCheck,
  htmlToText,
  parseJsonReply,
  type FixField,
  type ImageToDescribe,
  type ProductFacts,
} from "./fixes";

// ---------------------------------------------------------------------------
// Queue: AI calls run in the worker, rate limited across all stores.
// ---------------------------------------------------------------------------

export const FIX_QUEUE = "ai-fixes";

export interface FixJobData {
  shop: string;
  productGid: string;
  checkKey: string;
}

let queue: Queue | undefined;
export function fixQueue(): Queue {
  if (!queue) {
    queue = new Queue(FIX_QUEUE, {
      connection: redisConnection(),
      defaultJobOptions: {
        attempts: 4,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    });
  }
  return queue;
}

// A draft still "drafting" after this long is shown as failed.
const DRAFTING_TIMEOUT_MS = 60 * 60 * 1000;
// Most products one click can queue (one page of the Fixes list).
export const MAX_DRAFTS_PER_REQUEST = 50;

// ---------------------------------------------------------------------------
// Allowance
// ---------------------------------------------------------------------------

export interface DraftAllowance {
  limit: number;
  used: number;
  remaining: number;
  inTrial: boolean;
}

export async function draftAllowance(
  shop: string,
): Promise<DraftAllowance | null> {
  const row = await db.shop.findUnique({
    where: { shop },
    select: { plan: true, trialEndsAt: true },
  });
  const plan: unknown = row?.plan;
  if (!row || !isPlanName(plan)) return null;
  const inTrial = Boolean(
    row.trialEndsAt && row.trialEndsAt.getTime() > Date.now(),
  );
  const limit = inTrial
    ? Math.min(TRIAL_DRAFT_LIMIT, PLAN_LIMITS[plan].aiDrafts)
    : PLAN_LIMITS[plan].aiDrafts;
  const used = await db.fixDraftUsage.count({
    where: {
      shop,
      createdAt: { gte: periodStart() },
    },
  });
  return { limit, used, remaining: Math.max(0, limit - used), inTrial };
}

// ---------------------------------------------------------------------------
// Requesting drafts (from the Fixes page)
// ---------------------------------------------------------------------------

export type RequestDraftsResult =
  { ok: true; queued: number; skipped: number } | { ok: false; error: string };

export async function requestDrafts(
  shop: string,
  checkKey: string,
  productGids: string[],
): Promise<RequestDraftsResult> {
  const field = fieldForCheck(checkKey);
  if (!field)
    return { ok: false, error: "AI can't draft a fix for this issue." };
  if (!aiDraftsAvailable())
    return { ok: false, error: "AI drafts aren't available yet." };
  const allowance = await draftAllowance(shop);
  if (!allowance)
    return { ok: false, error: "Choose a plan to use AI drafts." };

  const unique = [...new Set(productGids)].slice(0, MAX_DRAFTS_PER_REQUEST);
  // Only products Gemi knows about for this store.
  const known: { productGid: string; title: string }[] =
    await db.product.findMany({
      where: { shop, productGid: { in: unique } },
      select: { productGid: true, title: true },
    });
  // Skip products that already have a draft waiting for review or being written.
  const busy: { productGid: string }[] = await db.productFix.findMany({
    where: {
      shop,
      checkKey,
      productGid: { in: known.map((k) => k.productGid) },
      OR: [
        { status: "PENDING" },
        {
          status: "DRAFTING",
          createdAt: { gte: new Date(Date.now() - DRAFTING_TIMEOUT_MS) },
        },
      ],
    },
    select: { productGid: true },
  });
  const busyIds = new Set(busy.map((b) => b.productGid));
  const todo = known.filter((k) => !busyIds.has(k.productGid));

  if (todo.length === 0) return { ok: true, queued: 0, skipped: unique.length };
  if (allowance.remaining === 0) {
    return {
      ok: false,
      error: allowance.inTrial
        ? `The free trial includes ${allowance.limit} AI drafts. They've all been used.`
        : `You've used this month's ${allowance.limit} AI drafts. They reset on ${formatResetDate(nextReset())}, or upgrade your plan for more.`,
    };
  }
  const batch = todo.slice(0, allowance.remaining);

  await db.$transaction([
    db.fixDraftUsage.createMany({
      data: batch.map((p) => ({ shop, productGid: p.productGid, checkKey })),
    }),
    // Placeholder rows so the page can show "Drafting…" right away.
    db.productFix.createMany({
      data: batch.map((p) => ({
        shop,
        productGid: p.productGid,
        productTitle: p.title,
        checkKey,
        field,
        suggestion: "",
        status: "DRAFTING",
      })),
    }),
  ]);
  await fixQueue().addBulk(
    batch.map((p) => ({
      name: "draft",
      data: { shop, productGid: p.productGid, checkKey } satisfies FixJobData,
      opts: {
        jobId: jobId("fix", shop, p.productGid, checkKey, String(Date.now())),
      },
    })),
  );
  return {
    ok: true,
    queued: batch.length,
    skipped: unique.length - batch.length,
  };
}

// ---------------------------------------------------------------------------
// Writing a draft (worker)
// ---------------------------------------------------------------------------

const FIX_PRODUCT_QUERY = `#graphql
  query GemiFixProduct($id: ID!) {
    shop { name }
    product(id: $id) {
      id
      title
      descriptionHtml
      vendor
      productType
      tags
      category { fullName }
      seo { title description }
      options { name optionValues { name } }
      priceRangeV2 {
        minVariantPrice { amount currencyCode }
        maxVariantPrice { amount currencyCode }
      }
      media(first: 50) {
        nodes { mediaContentType ... on MediaImage { id alt status image { url } } }
      }
    }
  }`;

interface FixProductData {
  shop: { name: string };
  product: {
    id: string;
    title: string;
    descriptionHtml: string;
    vendor: string | null;
    productType: string | null;
    tags: string[];
    category: { fullName: string } | null;
    seo: { title: string | null; description: string | null };
    options: { name: string; optionValues: { name: string }[] }[];
    priceRangeV2: {
      minVariantPrice: { amount: string; currencyCode: string };
      maxVariantPrice: { amount: string; currencyCode: string };
    } | null;
    media: {
      nodes: {
        mediaContentType: string;
        id?: string;
        alt?: string | null;
        status?: string;
        image?: { url: string } | null;
      }[];
    };
  } | null;
}

function currentValueFor(
  field: FixField,
  product: NonNullable<FixProductData["product"]>,
): string | null {
  switch (field) {
    case "DESCRIPTION":
      return product.descriptionHtml || null;
    case "SEO_TITLE":
      return product.seo.title;
    case "SEO_DESCRIPTION":
      return product.seo.description;
    case "ALT_TEXT":
      return null;
  }
}

async function adminFor(shop: string): Promise<AdminClient> {
  const { admin } = await unauthenticated.admin(shop);
  return admin;
}

/** Errors worth retrying: rate limits, AI provider outages, timeouts. */
function isRetryable(error: unknown): boolean {
  if (error instanceof EngineError)
    return error.status === 429 || error.status >= 500;
  const name = (error as { name?: string })?.name;
  return name === "TimeoutError" || name === "AbortError";
}

async function failPlaceholder(
  shop: string,
  productGid: string,
  checkKey: string,
  message: string,
) {
  await db.productFix.updateMany({
    where: { shop, productGid, checkKey, status: "DRAFTING" },
    data: { status: "FAILED", error: message.slice(0, 300) },
  });
}

/** Worker job: ask the AI for a draft and save it for the merchant to review. */
export async function draftFix(
  { shop, productGid, checkKey }: FixJobData,
  isLastAttempt: boolean,
) {
  const field = fieldForCheck(checkKey);
  if (!field) return { skipped: "not fixable" };

  try {
    const admin = await adminFor(shop);
    const data = await shopifyGraphql<FixProductData>(
      admin,
      FIX_PRODUCT_QUERY,
      { id: productGid },
    );
    const product = data.product;
    if (!product) {
      await db.productFix.deleteMany({
        where: { shop, productGid, checkKey, status: "DRAFTING" },
      });
      return { skipped: "product deleted" };
    }

    const images: ImageToDescribe[] = product.media.nodes
      .filter(
        (m) =>
          m.mediaContentType === "IMAGE" &&
          m.id &&
          m.image?.url &&
          !m.alt?.trim() &&
          m.status === "READY",
      )
      .slice(0, MAX_ALT_IMAGES)
      .map((m, index) => ({
        mediaGid: m.id as string,
        url: m.image!.url,
        position: index + 1,
      }));
    if (field === "ALT_TEXT" && images.length === 0) {
      await failPlaceholder(
        shop,
        productGid,
        checkKey,
        "Every image already has alt text.",
      );
      return { skipped: "nothing to fix" };
    }

    const facts: ProductFacts = {
      title: product.title,
      descriptionText: htmlToText(product.descriptionHtml ?? ""),
      vendor: product.vendor || null,
      productType: product.productType || null,
      category: product.category?.fullName ?? null,
      tags: product.tags,
      options: product.options.map((o) => ({
        name: o.name,
        values: o.optionValues.map((v) => v.name),
      })),
      priceMin: product.priceRangeV2?.minVariantPrice.amount ?? null,
      priceMax: product.priceRangeV2?.maxVariantPrice.amount ?? null,
      currencyCode: product.priceRangeV2?.minVariantPrice.currencyCode ?? null,
      seoTitle: product.seo.title,
      seoDescription: product.seo.description,
      shopName: data.shop.name,
    };

    const prompt = buildDraftPrompt(field, facts, images);
    const reply = await generateText(prompt);
    const values = draftValues(field, parseJsonReply(reply.text), images);

    await db.$transaction([
      // Replaces older drafts for the same thing that were never applied.
      db.productFix.deleteMany({
        where: {
          shop,
          productGid,
          checkKey,
          status: { in: ["DRAFTING", "PENDING", "FAILED"] },
        },
      }),
      db.productFix.createMany({
        data: values.map((v) => ({
          shop,
          productGid,
          productTitle: product.title,
          checkKey,
          field,
          mediaGid: v.mediaGid ?? null,
          imageUrl: v.mediaGid
            ? (images.find((i) => i.mediaGid === v.mediaGid)?.url ?? null)
            : null,
          currentValue: currentValueFor(field, product),
          suggestion: v.value,
          status: "PENDING",
          model: reply.model,
        })),
      }),
    ]);
    return { drafts: values.length };
  } catch (error) {
    if (isRetryable(error) && !isLastAttempt) throw error;
    console.error(`[fixes] draft failed for ${productGid}:`, error);
    await failPlaceholder(
      shop,
      productGid,
      checkKey,
      "The AI couldn't write a draft. Try again later.",
    );
    return { failed: true };
  }
}

// ---------------------------------------------------------------------------
// Reviewing drafts (from the Fixes page)
// ---------------------------------------------------------------------------

export interface FixRow {
  id: string;
  productGid: string;
  productTitle: string;
  field: string;
  imageUrl: string | null;
  currentValue: string | null;
  suggestion: string;
  status: string;
  error: string | null;
}

/** Drafts for one issue: being written, waiting for review, or failed. */
export async function listFixes(
  shop: string,
  checkKey: string,
): Promise<FixRow[]> {
  const rows: (FixRow & { createdAt: Date })[] = await db.productFix.findMany({
    where: {
      shop,
      checkKey,
      status: { in: ["DRAFTING", "PENDING", "FAILED"] },
    },
    orderBy: [{ createdAt: "desc" }],
    take: 200,
    select: {
      id: true,
      productGid: true,
      productTitle: true,
      field: true,
      imageUrl: true,
      currentValue: true,
      suggestion: true,
      status: true,
      error: true,
      createdAt: true,
    },
  });
  const cutoff = Date.now() - DRAFTING_TIMEOUT_MS;
  return rows.map(({ createdAt, ...row }) =>
    row.status === "DRAFTING" && createdAt.getTime() < cutoff
      ? {
          ...row,
          status: "FAILED",
          error: "The draft took too long. Try again.",
        }
      : row,
  );
}

const PRODUCT_UPDATE = `#graphql
  mutation GemiApplyProductFix($product: ProductUpdateInput!) {
    productUpdate(product: $product) {
      product { id }
      userErrors { field message }
    }
  }`;

const FILE_UPDATE = `#graphql
  mutation GemiApplyAltText($files: [FileUpdateInput!]!) {
    fileUpdate(files: $files) {
      files { id }
      userErrors { field message }
    }
  }`;

export type ApplyResult = { ok: true } | { ok: false; error: string };

/**
 * Writes one draft to the store, after the merchant clicked Apply. The
 * merchant may have edited the text first.
 */
interface FixTarget {
  field: string;
  productGid: string;
  mediaGid: string | null;
}

const LIVE_PRODUCT = `#graphql
  query GemiFixLiveProduct($id: ID!) {
    product(id: $id) { descriptionHtml seo { title description } }
  }`;

const LIVE_IMAGE = `#graphql
  query GemiFixLiveImage($id: ID!) {
    node(id: $id) { ... on MediaImage { alt } }
  }`;

/** The field's value in Shopify right now, or null if the product or image is gone. */
async function readLiveValue(
  admin: AdminClient,
  fix: FixTarget,
): Promise<string | null> {
  if (fix.field === "ALT_TEXT") {
    if (!fix.mediaGid) return null;
    const { node } = await shopifyGraphql<{
      node: { alt?: string | null } | null;
    }>(admin, LIVE_IMAGE, {
      id: fix.mediaGid,
    });
    return node ? (node.alt ?? "") : null;
  }
  const { product } = await shopifyGraphql<{
    product: {
      descriptionHtml: string;
      seo: { title: string | null; description: string | null };
    } | null;
  }>(admin, LIVE_PRODUCT, { id: fix.productGid });
  if (!product) return null;
  if (fix.field === "DESCRIPTION") return product.descriptionHtml ?? "";
  if (fix.field === "SEO_TITLE") return product.seo.title ?? "";
  return product.seo.description ?? "";
}

/** Writes one field; returns Shopify's error messages (empty when it worked). */
async function writeValue(
  admin: AdminClient,
  fix: FixTarget,
  value: string,
): Promise<string[]> {
  if (fix.field === "ALT_TEXT") {
    if (!fix.mediaGid) return ["This draft has no image."];
    const result = await shopifyGraphql<{
      fileUpdate: { userErrors: { message: string }[] };
    }>(admin, FILE_UPDATE, {
      files: [{ id: fix.mediaGid, alt: value }],
    });
    return result.fileUpdate.userErrors.map((e) => e.message);
  }
  const product: Record<string, unknown> = { id: fix.productGid };
  if (fix.field === "DESCRIPTION") product.descriptionHtml = value;
  if (fix.field === "SEO_TITLE") product.seo = { title: value };
  if (fix.field === "SEO_DESCRIPTION") product.seo = { description: value };
  const result = await shopifyGraphql<{
    productUpdate: { userErrors: { message: string }[] };
  }>(admin, PRODUCT_UPDATE, {
    product,
  });
  return result.productUpdate.userErrors.map((e) => e.message);
}

async function resync(shop: string, productGid: string) {
  try {
    await syncOneProduct(shop, productGid);
  } catch (error) {
    console.error("[fixes] resync failed:", error);
  }
}

/**
 * Writes one draft to the store, after the merchant clicked Apply. The
 * merchant may have edited the text first. The field's current value is saved
 * first so the change can be undone; if it can't be read, nothing is applied.
 */
export async function applyFix(
  admin: AdminClient,
  shop: string,
  fixId: string,
  editedValue?: string,
  batchId?: string,
): Promise<ApplyResult> {
  const fix = await db.productFix.findFirst({
    where: { id: fixId, shop, status: "PENDING" },
  });
  if (!fix)
    return { ok: false, error: "This draft was already applied or removed." };

  const field = fix.field as FixField;
  let value = (editedValue ?? fix.suggestion).trim();
  if (!value) return { ok: false, error: "The text can't be empty." };
  if (field === "DESCRIPTION") {
    // Edited text comes back as plain paragraphs; the saved draft is HTML.
    value = sanitizeDescriptionHtml(
      editedValue !== undefined ? editableToHtml(value) : value,
    );
    if (htmlToText(value).length < 20)
      return { ok: false, error: "The description is too short." };
  } else {
    value = cleanLine(value, MAX_LENGTH[field]);
  }

  const previousValue = await readLiveValue(admin, fix);
  if (previousValue === null) {
    return {
      ok: false,
      error: "This product or image no longer exists in Shopify.",
    };
  }

  const errors = await writeValue(admin, fix, value);
  if (errors.length > 0)
    return {
      ok: false,
      error: `Shopify didn't accept the change: ${errors.join(" ")}`,
    };

  await db.productFix.update({
    where: { id: fix.id },
    data: {
      status: "APPLIED",
      suggestion: value,
      previousValue,
      batchId: batchId ?? null,
      appliedAt: new Date(),
      error: null,
    },
  });
  // Refresh this product now so the score and the list update straight away.
  await resync(shop, fix.productGid);
  return { ok: true };
}

/** Applies every draft waiting for review for one issue (up to 50 at a time), as one undoable batch. */
export async function applyAllFixes(
  admin: AdminClient,
  shop: string,
  checkKey: string,
) {
  const pending: { id: string }[] = await db.productFix.findMany({
    where: { shop, checkKey, status: "PENDING" },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  const batchId = randomUUID();
  let applied = 0;
  const errors: string[] = [];
  for (const fix of pending) {
    // One at a time: shopifyGraphql waits whenever Shopify's rate limit is near.
    const result = await applyFix(admin, shop, fix.id, undefined, batchId);
    if (result.ok) applied++;
    else errors.push(result.error);
  }
  return { applied, failed: errors.length, firstError: errors[0] ?? null };
}

export type UndoResult = { ok: true } | { ok: false; error: string };

/**
 * Puts back the value the field had before Gemi applied the draft. Refuses if
 * the field has changed since, so a later edit is never overwritten.
 */
export async function undoFix(
  admin: AdminClient,
  shop: string,
  fixId: string,
): Promise<UndoResult> {
  const fix = await db.productFix.findFirst({
    where: { id: fixId, shop, status: "APPLIED" },
  });
  if (!fix)
    return {
      ok: false,
      error: "This change was already undone or isn't from Gemi.",
    };
  if (fix.previousValue === null) {
    return {
      ok: false,
      error:
        "Gemi has no saved value for this older change, so it can't be undone here.",
    };
  }

  const live = await readLiveValue(admin, fix);
  if (live === null)
    return {
      ok: false,
      error: `${fix.productTitle}: the product or image no longer exists.`,
    };
  if (!sameFieldValue(fix.field, live, fix.suggestion)) {
    return {
      ok: false,
      error: `${fix.productTitle}: this field was changed after Gemi applied it, so undo would overwrite that change. Edit it in Shopify instead.`,
    };
  }

  const errors = await writeValue(admin, fix, fix.previousValue);
  if (errors.length > 0)
    return {
      ok: false,
      error: `${fix.productTitle}: Shopify didn't accept it: ${errors.join(" ")}`,
    };

  await db.productFix.update({
    where: { id: fix.id },
    data: { status: "UNDONE", undoneAt: new Date() },
  });
  await resync(shop, fix.productGid);
  return { ok: true };
}

/** Undoes every change of one "Apply all" batch that can still be undone. */
export async function undoBatch(
  admin: AdminClient,
  shop: string,
  batchId: string,
) {
  const fixes: { id: string }[] = await db.productFix.findMany({
    where: { shop, batchId, status: "APPLIED" },
    select: { id: true },
  });
  let undone = 0;
  const errors: string[] = [];
  for (const fix of fixes) {
    const result = await undoFix(admin, shop, fix.id);
    if (result.ok) undone++;
    else errors.push(result.error);
  }
  return { undone, failed: errors.length, firstError: errors[0] ?? null };
}

export interface AppliedRow {
  id: string;
  productGid: string;
  productTitle: string;
  field: string;
  imageUrl: string | null;
  suggestion: string;
  batchId: string | null;
  appliedAt: Date | null;
  canUndo: boolean;
}

/** Changes Gemi applied for one issue in the last 30 days, newest first. */
export async function listApplied(
  shop: string,
  checkKey: string,
): Promise<AppliedRow[]> {
  const rows: (Omit<AppliedRow, "canUndo"> & {
    previousValue: string | null;
  })[] = await db.productFix.findMany({
    where: {
      shop,
      checkKey,
      status: "APPLIED",
      appliedAt: { gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) },
    },
    orderBy: { appliedAt: "desc" },
    take: 100,
    select: {
      id: true,
      productGid: true,
      productTitle: true,
      field: true,
      imageUrl: true,
      suggestion: true,
      batchId: true,
      appliedAt: true,
      previousValue: true,
    },
  });
  return rows.map(({ previousValue, ...row }) => ({
    ...row,
    canUndo: previousValue !== null,
  }));
}

export async function dismissFix(shop: string, fixId: string) {
  await db.productFix.updateMany({
    where: { id: fixId, shop, status: { in: ["PENDING", "FAILED"] } },
    data: { status: "DISMISSED" },
  });
}

/** Drafts waiting for review, by issue (for the Fixes overview). */
export async function pendingFixCounts(
  shop: string,
): Promise<Record<string, number>> {
  const rows: { checkKey: string; _count: { _all: number } }[] =
    await db.productFix.groupBy({
      by: ["checkKey"],
      where: { shop, status: "PENDING" },
      _count: { _all: true },
    });
  return Object.fromEntries(rows.map((r) => [r.checkKey, r._count._all]));
}
