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
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { PageHeader, SectionTitle } from "../components/page";
import { authenticate } from "../shopify.server";
import { cheapestPlanWith } from "../lib/plans";
import { FEED_ISSUES, type FeedIssueCode } from "../lib/feed/feed";
import {
  MANUAL_REBUILD_GAP_MS,
  enqueueFeedBuild,
  feedStatus,
  rotateFeedToken,
  shopHasFeed,
} from "../lib/feed/feed.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const allowed = await shopHasFeed(shop);
  if (!allowed)
    return {
      allowed,
      requiredPlan: cheapestPlanWith("feed"),
      feed: null,
      feedUrl: null,
      csvUrl: null,
    };

  const feed = await feedStatus(shop);
  // First visit: build straight away instead of waiting for tonight.
  if (feed.status === "NEVER") await enqueueFeedBuild(shop);
  const base = (process.env.SHOPIFY_APP_URL ?? "").replace(/\/+$/, "");
  return {
    allowed,
    requiredPlan: cheapestPlanWith("feed"),
    feed: {
      ...feed,
      status: feed.status === "NEVER" ? "BUILDING" : feed.status,
    },
    feedUrl: `${base}/feed/${feed.token}.jsonl`,
    csvUrl: `${base}/feed/${feed.token}.csv`,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  if (!(await shopHasFeed(shop)))
    return {
      ok: false,
      message: "Your plan doesn't include the ChatGPT feed.",
    };
  const intent = String((await request.formData()).get("intent"));

  if (intent === "rebuild") {
    const feed = await feedStatus(shop);
    const last = feed.startedAt?.getTime() ?? 0;
    if (feed.status === "BUILDING")
      return { ok: true, message: "The feed is already being built." };
    if (Date.now() - last < MANUAL_REBUILD_GAP_MS) {
      return {
        ok: false,
        message:
          "The feed was built less than an hour ago. Try again later; it also rebuilds every night.",
      };
    }
    await enqueueFeedBuild(shop);
    return {
      ok: true,
      message:
        "Rebuilding the feed. This takes a few minutes for large catalogs.",
    };
  }
  if (intent === "rotate") {
    await rotateFeedToken(shop);
    return {
      ok: true,
      message:
        "New feed address created. The old one no longer works; update it wherever you shared it.",
    };
  }
  return { ok: false, message: "Unknown action." };
};

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function Feed() {
  const { allowed, requiredPlan, feed, feedUrl, csvUrl } =
    useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";

  if (!allowed || !feed || !feedUrl) {
    return (
      <s-page heading="ChatGPT product feed">
        <PageHeader
          title="ChatGPT product feed"
          lead={
            "Your catalog in OpenAI's product feed format, rebuilt every night, with a report of what to fix."
          }
        />
        <s-section>
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Gemi turns your catalog into a product feed in OpenAI&apos;s
              format, so ChatGPT can show your products with the right prices
              and stock. It updates every night.
            </s-paragraph>
            <s-paragraph>
              The ChatGPT feed is part of the {requiredPlan} plan.
            </s-paragraph>
            <s-button variant="primary" href="/app/plans">
              See plans
            </s-button>
          </s-stack>
        </s-section>
      </s-page>
    );
  }

  return (
    <s-page heading="ChatGPT product feed">
      <PageHeader
        title="ChatGPT product feed"
        lead={
          "Your catalog in OpenAI's product feed format, rebuilt every night, with a report of what to fix."
        }
      />
      {result ? (
        <s-banner tone={result.ok ? "success" : "critical"} dismissible>
          {result.message}
        </s-banner>
      ) : null}

      <s-section>
        <SectionTitle>Your feed</SectionTitle>
        <s-stack direction="block" gap="base">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            {feed.status === "READY" ? (
              <s-badge tone="success">Ready</s-badge>
            ) : feed.status === "BUILDING" ? (
              <s-badge tone="info">Building…</s-badge>
            ) : (
              <s-badge tone="critical">Failed</s-badge>
            )}
            {feed.generatedAt ? (
              <s-text color="subdued">
                Updated {new Date(feed.generatedAt).toLocaleString()}
              </s-text>
            ) : null}
          </s-stack>

          {feed.error ? <s-text tone="critical">{feed.error}</s-text> : null}

          {feed.generatedAt ? (
            <s-text>
              {feed.rows.toLocaleString()} rows (one per variant) from{" "}
              {feed.products.toLocaleString()} products ·{" "}
              {formatBytes(feed.bytes)} compressed
              {feed.skipped
                ? ` · ${feed.skipped.toLocaleString()} products left out because they have no image, no price or aren't on your Online Store`
                : ""}
            </s-text>
          ) : (
            <s-text color="subdued">
              The first build takes a few minutes. Refresh this page to see when
              it&apos;s ready.
            </s-text>
          )}

          <s-text-field label="Feed address" value={feedUrl} readOnly />
          <s-stack direction="inline" gap="small-200">
            {feed.generatedAt ? (
              <>
                <s-button href={feedUrl} target="_blank">
                  Download
                </s-button>
                {csvUrl ? (
                  <s-button href={csvUrl} target="_blank">
                    Download CSV
                  </s-button>
                ) : null}
              </>
            ) : null}
            <Form method="post">
              <input type="hidden" name="intent" value="rebuild" />
              <s-button
                type="submit"
                disabled={busy || feed.status === "BUILDING"}
              >
                Rebuild now
              </s-button>
            </Form>
            <Form method="post">
              <input type="hidden" name="intent" value="rotate" />
              <s-button type="submit" variant="tertiary" disabled={busy}>
                Replace address
              </s-button>
            </Form>
          </s-stack>
        </s-stack>
      </s-section>

      {feed.issues && Object.keys(feed.issues.counts).length > 0 ? (
        <s-section>
          <SectionTitle>Feed issues</SectionTitle>
          <s-stack direction="block" gap="base">
            <s-text color="subdued">
              From the last build. Fixing these in Shopify helps ChatGPT match
              and show your products; the feed picks up the changes tonight.
            </s-text>
            <s-table>
              <s-table-header-row>
                <s-table-header>Issue</s-table-header>
                <s-table-header format="numeric">Products</s-table-header>
                <s-table-header>What to do</s-table-header>
                <s-table-header>Examples</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {(Object.keys(FEED_ISSUES) as FeedIssueCode[])
                  .filter((code) => feed.issues?.counts[code])
                  .map((code) => (
                    <s-table-row key={code}>
                      <s-table-cell>
                        <s-stack direction="block" gap="small-300">
                          <s-text>{FEED_ISSUES[code].label}</s-text>
                          {FEED_ISSUES[code].leftOut ? (
                            <s-badge tone="critical">Left out of feed</s-badge>
                          ) : (
                            <s-badge tone="caution">
                              In feed, incomplete
                            </s-badge>
                          )}
                        </s-stack>
                      </s-table-cell>
                      <s-table-cell>
                        {(feed.issues?.counts[code] ?? 0).toLocaleString()}
                      </s-table-cell>
                      <s-table-cell>{FEED_ISSUES[code].fix}</s-table-cell>
                      <s-table-cell>
                        <s-stack direction="block" gap="small-300">
                          {(feed.issues?.examples ?? [])
                            .filter((e) => e.code === code)
                            .slice(0, 3)
                            .map((e) => (
                              <s-link
                                key={e.productId}
                                href={`shopify://admin/products/${e.productId}`}
                              >
                                {e.title}
                              </s-link>
                            ))}
                        </s-stack>
                      </s-table-cell>
                    </s-table-row>
                  ))}
              </s-table-body>
            </s-table>
          </s-stack>
        </s-section>
      ) : null}

      <s-section>
        <SectionTitle>Getting it into ChatGPT</SectionTitle>
        <s-ordered-list>
          <s-list-item>
            Apply to OpenAI&apos;s merchant program at{" "}
            <s-link href="https://chatgpt.com/merchants" target="_blank">
              chatgpt.com/merchants
            </s-link>
            . OpenAI currently accepts feeds from approved merchants only.
          </s-list-item>
          <s-list-item>
            Once approved, give OpenAI the feed address above, or upload the
            downloaded file.
          </s-list-item>
          <s-list-item>
            Gemi rebuilds the feed every night, so prices and stock stay
            current.
          </s-list-item>
        </s-ordered-list>
        <s-paragraph>
          Each row follows OpenAI&apos;s product feed format: one row per
          variant with title, description, link, brand, images, price and sale
          price, availability, options, ratings and your return policy. Products
          need to be on your Online Store and have an image and a price.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
