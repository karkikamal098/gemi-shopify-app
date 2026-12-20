import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { getReadiness } from "../lib/readiness/score.server";
import { activateSchemaEmbedUrl } from "../lib/admin-links";
import { fieldForCheck } from "../lib/fixes/fixes";
import { pendingFixCounts } from "../lib/fixes/fixes.server";
import { aiDraftsAvailable } from "../lib/ai/text.server";

// All fixes, worst first: store setup issues, then product data issues.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const [readiness, pendingDrafts] = await Promise.all([
    getReadiness(session.shop),
    pendingFixCounts(session.shop),
  ]);
  return {
    ...readiness,
    pendingDrafts,
    aiAvailable: aiDraftsAvailable(),
    apiKey: process.env.SHOPIFY_API_KEY || "",
  };
};

export default function Fixes() {
  const {
    storeIssues,
    productIssues,
    productCount,
    apiKey,
    pendingDrafts,
    aiAvailable,
  } = useLoaderData<typeof loader>();

  const openFixes = storeIssues.length + productIssues.length;

  return (
    <s-page heading="Fixes">
      <s-section>
        <s-stack direction="inline" gap="small-200" alignItems="center">
          {openFixes === 0 && productCount ? (
            <s-icon type="check-circle-filled" tone="success" />
          ) : null}
          <s-text color="subdued">
            {openFixes === 0
              ? productCount
                ? "Everything passes. Gemi rechecks your store every night and after product changes."
                : "Fixes appear after the first catalog scan."
              : `${openFixes} ${openFixes === 1 ? "fix" : "fixes"} found, worst first. Fixing these raises your AI Readiness score.`}
          </s-text>
        </s-stack>
      </s-section>

      {storeIssues.length > 0 ? (
        <s-section heading="Store setup">
          <s-stack direction="block" gap="base">
            {storeIssues.map((issue, index) => (
              <s-stack key={issue.key} direction="block" gap="base">
                {index > 0 ? <s-divider /> : null}
                <s-stack
                  direction="inline"
                  gap="base"
                  alignItems="start"
                  justifyContent="space-between"
                >
                  <s-stack direction="block" gap="small-200">
                    <s-stack
                      direction="inline"
                      gap="small-200"
                      alignItems="center"
                    >
                      <s-text type="strong">{issue.title}</s-text>
                      <s-badge
                        tone={
                          issue.severity === "critical" ? "critical" : "warning"
                        }
                      >
                        {issue.severity === "critical"
                          ? "Critical"
                          : "Recommended"}
                      </s-badge>
                    </s-stack>
                    <s-text color="subdued">{issue.why}</s-text>
                    <s-text>
                      <s-text type="strong">How to fix: </s-text>
                      {issue.howToFix}
                    </s-text>
                  </s-stack>
                  {issue.key === "schema-embed" ? (
                    <s-button
                      variant="primary"
                      href={activateSchemaEmbedUrl(apiKey)}
                    >
                      Turn on
                    </s-button>
                  ) : null}
                </s-stack>
              </s-stack>
            ))}
          </s-stack>
        </s-section>
      ) : null}

      <s-section heading="Product data">
        {productIssues.length === 0 ? (
          <s-text color="subdued">
            {productCount
              ? "All products pass every check."
              : "No products scanned yet."}
          </s-text>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Issue</s-table-header>
              <s-table-header>Products passing</s-table-header>
              <s-table-header format="numeric">Score impact</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {productIssues.map((issue) => {
                const passing = Math.max(0, productCount - issue.count);
                return (
                  <s-table-row key={issue.key}>
                    <s-table-cell>
                      <s-stack
                        direction="inline"
                        gap="small-200"
                        alignItems="center"
                      >
                        <s-link href={`/app/fixes/${issue.key}`}>
                          {issue.title}
                        </s-link>
                        {pendingDrafts[issue.key] ? (
                          <s-badge tone="caution">
                            {pendingDrafts[issue.key]}{" "}
                            {pendingDrafts[issue.key] === 1
                              ? "draft"
                              : "drafts"}{" "}
                            to review
                          </s-badge>
                        ) : aiAvailable && fieldForCheck(issue.key) ? (
                          <s-badge tone="info" icon="wand">
                            AI can help
                          </s-badge>
                        ) : null}
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>
                      <s-stack direction="block" gap="small-300">
                        <s-progress
                          value={passing}
                          max={productCount || 1}
                          tone={
                            passing / (productCount || 1) >= 0.8
                              ? "success"
                              : "warning"
                          }
                          accessibilityLabel={`${issue.title}: products passing`}
                        />
                        <s-text color="subdued">
                          {passing.toLocaleString()} of{" "}
                          {productCount.toLocaleString()} ·{" "}
                          {issue.count.toLocaleString()} to fix
                        </s-text>
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>
                      −{Math.max(1, Math.round(issue.impact))} pts
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
