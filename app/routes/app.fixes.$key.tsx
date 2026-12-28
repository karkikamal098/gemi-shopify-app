import { useEffect } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSearchParams,
  useSubmit,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { PageHeader, SectionTitle } from "../components/page";
import { authenticate } from "../shopify.server";
import { checkByKey } from "../lib/readiness/checks";
import { productsFailing } from "../lib/readiness/score.server";
import { productAdminUrl } from "../lib/admin-links";
import { aiDraftsAvailable } from "../lib/ai/text.server";
import {
  FIELD_LABELS,
  fieldForCheck,
  htmlToEditable,
  htmlToText,
  type FixField,
} from "../lib/fixes/fixes";
import {
  MAX_DRAFTS_PER_REQUEST,
  applyAllFixes,
  applyFix,
  dismissFix,
  draftAllowance,
  listApplied,
  listFixes,
  requestDrafts,
  undoBatch,
  undoFix,
} from "../lib/fixes/fixes.server";

const PAGE_SIZE = MAX_DRAFTS_PER_REQUEST;

// One issue: why it matters, how to fix it, the products that have it and,
// for issues AI can help with, drafts to review and apply.
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const check = checkByKey(params.key ?? "");
  if (!check) throw new Response("Not found", { status: 404 });

  const page = Math.max(
    1,
    Number(new URL(request.url).searchParams.get("page")) || 1,
  );
  const field = fieldForCheck(check.key);
  // Fetch one extra row to know whether there's a next page.
  const [rows, fixes, allowance, applied] = await Promise.all([
    productsFailing(shop, check.key, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE),
    field ? listFixes(shop, check.key) : Promise.resolve([]),
    field ? draftAllowance(shop) : Promise.resolve(null),
    field ? listApplied(shop, check.key) : Promise.resolve([]),
  ]);

  return {
    check,
    field,
    aiAvailable: field ? aiDraftsAvailable() : false,
    allowance,
    page,
    hasNext: rows.length > PAGE_SIZE,
    products: rows
      .slice(0, PAGE_SIZE)
      .map((p: { productGid: string; title: string }) => ({
        productGid: p.productGid,
        title: p.title,
      })),
    fixes: fixes.map((f) => ({
      ...f,
      // Descriptions are edited as plain text, not HTML.
      editable:
        f.field === "DESCRIPTION" ? htmlToEditable(f.suggestion) : f.suggestion,
      currentText: f.currentValue
        ? htmlToText(f.currentValue).slice(0, 300)
        : null,
    })),
    applied: applied.map((a) => ({
      ...a,
      text: htmlToText(a.suggestion).slice(0, 160),
    })),
  };
};

type ActionResult = { ok: boolean; message: string };

export const action = async ({
  request,
  params,
}: ActionFunctionArgs): Promise<ActionResult> => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const checkKey = params.key ?? "";
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  switch (intent) {
    case "draft": {
      const ids = form.getAll("productGid").map(String);
      const result = await requestDrafts(shop, checkKey, ids);
      if (!result.ok) return { ok: false, message: result.error };
      if (result.queued === 0)
        return {
          ok: true,
          message: "Drafts for these products are already waiting below.",
        };
      return {
        ok: true,
        message: `Writing ${result.queued} ${result.queued === 1 ? "draft" : "drafts"}. They appear below in a minute or two.${
          result.skipped
            ? ` ${result.skipped} skipped (already drafted or over your allowance).`
            : ""
        }`,
      };
    }
    case "apply": {
      const edited = form.get("value");
      const result = await applyFix(
        admin,
        shop,
        String(form.get("fixId")),
        edited === null ? undefined : String(edited),
      );
      return result.ok
        ? { ok: true, message: "Saved to your store." }
        : { ok: false, message: result.error };
    }
    case "applyAll": {
      const result = await applyAllFixes(admin, shop, checkKey);
      if (result.failed && !result.applied)
        return {
          ok: false,
          message: result.firstError ?? "Nothing could be applied.",
        };
      return {
        ok: result.failed === 0,
        message: `${result.applied} ${result.applied === 1 ? "change" : "changes"} saved to your store.${
          result.failed ? ` ${result.failed} failed: ${result.firstError}` : ""
        }`,
      };
    }
    case "dismiss":
      await dismissFix(shop, String(form.get("fixId")));
      return { ok: true, message: "Draft removed." };
    case "undo": {
      const result = await undoFix(admin, shop, String(form.get("fixId")));
      return result.ok
        ? {
            ok: true,
            message: "Undone. The previous value is back in your store.",
          }
        : { ok: false, message: result.error };
    }
    case "undoBatch": {
      const result = await undoBatch(admin, shop, String(form.get("batchId")));
      if (result.failed && !result.undone) {
        return {
          ok: false,
          message: result.firstError ?? "Nothing could be undone.",
        };
      }
      return {
        ok: result.failed === 0,
        message: `${result.undone} ${result.undone === 1 ? "change" : "changes"} undone.${
          result.failed
            ? ` ${result.failed} not undone: ${result.firstError}`
            : ""
        }`,
      };
    }
    default:
      return { ok: false, message: "Unknown action." };
  }
};

function FixCard({
  fix,
  busy,
}: {
  fix: ReturnType<typeof useLoaderData<typeof loader>>["fixes"][number];
  busy: boolean;
}) {
  const field = fix.field as FixField;
  const submit = useSubmit();
  if (fix.status === "DRAFTING") {
    return (
      <s-stack direction="inline" gap="small-200" alignItems="center">
        <s-spinner size="base" accessibilityLabel="Writing draft" />
        <s-text>{fix.productTitle}</s-text>
        <s-text color="subdued">Writing a draft…</s-text>
      </s-stack>
    );
  }
  if (fix.status === "FAILED") {
    return (
      <s-stack
        direction="inline"
        gap="base"
        alignItems="center"
        justifyContent="space-between"
      >
        <s-stack direction="block" gap="small-300">
          <s-text type="strong">{fix.productTitle}</s-text>
          <s-text color="subdued">{fix.error ?? "The draft failed."}</s-text>
        </s-stack>
        <s-stack direction="inline" gap="small-200">
          <Form method="post">
            <input type="hidden" name="intent" value="draft" />
            <input type="hidden" name="productGid" value={fix.productGid} />
            <s-button type="submit" disabled={busy}>
              Try again
            </s-button>
          </Form>
          <Form method="post">
            <input type="hidden" name="intent" value="dismiss" />
            <input type="hidden" name="fixId" value={fix.id} />
            <s-button type="submit" variant="tertiary" disabled={busy}>
              Remove
            </s-button>
          </Form>
        </s-stack>
      </s-stack>
    );
  }

  return (
    <Form method="post">
      <input type="hidden" name="intent" value="apply" />
      <input type="hidden" name="fixId" value={fix.id} />
      <s-stack direction="block" gap="small-200">
        <s-stack direction="inline" gap="small-200" alignItems="center">
          {fix.imageUrl ? (
            <s-thumbnail src={fix.imageUrl} alt="" size="small" />
          ) : null}
          <s-link href={productAdminUrl(fix.productGid)} target="_blank">
            {fix.productTitle}
          </s-link>
          <s-badge>{FIELD_LABELS[field]}</s-badge>
        </s-stack>
        {fix.currentText ? (
          <s-text color="subdued">Now: {fix.currentText}</s-text>
        ) : null}
        <s-text-area
          name="value"
          label={`Suggested ${FIELD_LABELS[field].toLowerCase()}`}
          defaultValue={fix.editable}
          rows={field === "DESCRIPTION" ? 8 : 2}
          details={
            field === "DESCRIPTION"
              ? "Edit freely. Leave a blank line between paragraphs; start a line with “- ” for a bullet point."
              : undefined
          }
        />
        <s-stack direction="inline" gap="small-200">
          <s-button type="submit" variant="primary" disabled={busy}>
            Apply
          </s-button>
          <s-button
            variant="tertiary"
            disabled={busy}
            onClick={() =>
              submit({ intent: "dismiss", fixId: fix.id }, { method: "post" })
            }
          >
            Dismiss
          </s-button>
        </s-stack>
      </s-stack>
    </Form>
  );
}

export default function FixDetail() {
  const {
    check,
    field,
    aiAvailable,
    allowance,
    products,
    fixes,
    applied,
    page,
    hasNext,
  } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const [params] = useSearchParams();
  const busy = navigation.state !== "idle";
  const pageHref = (n: number) => {
    const next = new URLSearchParams(params);
    next.set("page", String(n));
    return `?${next.toString()}`;
  };

  const drafting = fixes.some((f) => f.status === "DRAFTING");
  const pending = fixes.filter((f) => f.status === "PENDING");
  const draftedIds = new Set(fixes.map((f) => f.productGid));
  const canDraft = Boolean(
    field && aiAvailable && allowance && allowance.remaining > 0,
  );
  const undrafted = products.filter((p) => !draftedIds.has(p.productGid));

  // While drafts are being written, refresh every 5 seconds.
  useEffect(() => {
    if (!drafting) return;
    const timer = setInterval(() => {
      if (revalidator.state === "idle") revalidator.revalidate();
    }, 5000);
    return () => clearInterval(timer);
  }, [drafting, revalidator]);

  return (
    <s-page heading={check.title}>
      <PageHeader title={check.title} />
      <s-link slot="breadcrumb-actions" href="/app/fixes">
        Fixes
      </s-link>

      {result ? (
        <s-banner tone={result.ok ? "success" : "critical"} dismissible>
          {result.message}
        </s-banner>
      ) : null}

      <s-section>
        <s-stack direction="block" gap="small-200">
          <s-text color="subdued">{check.why}</s-text>
          <s-text>
            <s-text type="strong">How to fix: </s-text>
            {check.howToFix}
          </s-text>
        </s-stack>
      </s-section>

      {field ? (
        <s-section>
          <SectionTitle>AI drafts</SectionTitle>
          <s-stack direction="block" gap="base">
            {!aiAvailable ? (
              <s-text color="subdued">
                AI drafts for this issue aren&apos;t available yet. You can
                still fix products in Shopify.
              </s-text>
            ) : (
              <s-stack
                direction="inline"
                gap="base"
                alignItems="center"
                justifyContent="space-between"
              >
                <s-text color="subdued">
                  Gemi writes a {FIELD_LABELS[field].toLowerCase()} from each
                  product&apos;s own details. Review and edit every draft;
                  nothing changes in your store until you click Apply.
                  {allowance
                    ? ` ${allowance.remaining.toLocaleString()} of ${allowance.limit.toLocaleString()} drafts left${allowance.inTrial ? " in your free trial" : " this month"}.`
                    : ""}
                </s-text>
                {pending.length > 1 ? (
                  <Form method="post">
                    <input type="hidden" name="intent" value="applyAll" />
                    <s-button type="submit" variant="primary" disabled={busy}>
                      Apply all {pending.length}
                    </s-button>
                  </Form>
                ) : null}
              </s-stack>
            )}

            {fixes.length === 0 && aiAvailable ? (
              <s-text color="subdued">
                No drafts yet. Use “Draft with AI” below.
              </s-text>
            ) : null}

            {fixes.map((fix, index) => (
              <s-stack key={fix.id} direction="block" gap="base">
                {index > 0 ? <s-divider /> : null}
                <FixCard fix={fix} busy={busy} />
              </s-stack>
            ))}
          </s-stack>
        </s-section>
      ) : null}

      {applied.length > 0 ? (
        <s-section>
          <SectionTitle>Applied with Gemi (last 30 days)</SectionTitle>
          <s-stack direction="block" gap="base">
            <s-text color="subdued">
              Every change can be undone: Gemi saved what each field said
              before. Undo stops if the field was changed again since, so later
              edits are never overwritten.
            </s-text>
            {[
              ...new Set(
                applied
                  .map((a) => a.batchId)
                  .filter((b): b is string => Boolean(b)),
              ),
            ]
              .filter(
                (batchId) =>
                  applied.filter((a) => a.batchId === batchId).length > 1,
              )
              .map((batchId) => {
                const items = applied.filter((a) => a.batchId === batchId);
                return (
                  <Form method="post" key={batchId}>
                    <input type="hidden" name="intent" value="undoBatch" />
                    <input type="hidden" name="batchId" value={batchId} />
                    <s-stack direction="inline" gap="base" alignItems="center">
                      <s-text>
                        “Apply all” on{" "}
                        {items[0].appliedAt
                          ? new Date(items[0].appliedAt).toLocaleString()
                          : "an earlier date"}
                        : {items.length} changes
                      </s-text>
                      <s-button type="submit" disabled={busy}>
                        Undo all {items.length}
                      </s-button>
                    </s-stack>
                  </Form>
                );
              })}
            <s-table>
              <s-table-header-row>
                <s-table-header>Product</s-table-header>
                <s-table-header>
                  New {field ? FIELD_LABELS[field].toLowerCase() : "value"}
                </s-table-header>
                <s-table-header />
              </s-table-header-row>
              <s-table-body>
                {applied.map((a) => (
                  <s-table-row key={a.id}>
                    <s-table-cell>
                      <s-link
                        href={productAdminUrl(a.productGid)}
                        target="_blank"
                      >
                        {a.productTitle}
                      </s-link>
                    </s-table-cell>
                    <s-table-cell>
                      <s-text color="subdued">{a.text}</s-text>
                    </s-table-cell>
                    <s-table-cell>
                      {a.canUndo ? (
                        <Form method="post">
                          <input type="hidden" name="intent" value="undo" />
                          <input type="hidden" name="fixId" value={a.id} />
                          <s-button
                            type="submit"
                            variant="tertiary"
                            disabled={busy}
                          >
                            Undo
                          </s-button>
                        </Form>
                      ) : null}
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          </s-stack>
        </s-section>
      ) : null}

      <s-section>
        <SectionTitle>Products with this issue</SectionTitle>
        <s-stack direction="block" gap="base">
          {products.length === 0 ? (
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-icon type="check-circle-filled" tone="success" />
              <s-text color="subdued">No products have this issue.</s-text>
            </s-stack>
          ) : (
            <>
              {canDraft && undrafted.length > 1 ? (
                <Form method="post">
                  <input type="hidden" name="intent" value="draft" />
                  {undrafted.map((p) => (
                    <input
                      key={p.productGid}
                      type="hidden"
                      name="productGid"
                      value={p.productGid}
                    />
                  ))}
                  <s-button type="submit" icon="wand" disabled={busy}>
                    Draft with AI for {undrafted.length} products on this page
                  </s-button>
                </Form>
              ) : null}
              <s-table>
                <s-table-header-row>
                  <s-table-header>Product</s-table-header>
                  <s-table-header />
                </s-table-header-row>
                <s-table-body>
                  {products.map((product) => (
                    <s-table-row key={product.productGid}>
                      <s-table-cell>
                        <s-link
                          href={productAdminUrl(product.productGid)}
                          target="_blank"
                        >
                          {product.title}
                        </s-link>
                      </s-table-cell>
                      <s-table-cell>
                        {canDraft && !draftedIds.has(product.productGid) ? (
                          <Form method="post">
                            <input type="hidden" name="intent" value="draft" />
                            <input
                              type="hidden"
                              name="productGid"
                              value={product.productGid}
                            />
                            <s-button
                              type="submit"
                              variant="tertiary"
                              icon="wand"
                              disabled={busy}
                            >
                              Draft with AI
                            </s-button>
                          </Form>
                        ) : draftedIds.has(product.productGid) ? (
                          <s-text color="subdued">Draft above</s-text>
                        ) : null}
                      </s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
              <s-text color="subdued">
                Fixed products drop off this list within a minute of saving.
              </s-text>
            </>
          )}
          {page > 1 || hasNext ? (
            <s-stack direction="inline" gap="base">
              {page > 1 ? (
                <s-link href={pageHref(page - 1)}>Previous</s-link>
              ) : null}
              {hasNext ? <s-link href={pageHref(page + 1)}>Next</s-link> : null}
            </s-stack>
          ) : null}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
