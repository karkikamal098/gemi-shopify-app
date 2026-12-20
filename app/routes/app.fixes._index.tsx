import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { getReadiness } from "../lib/readiness/score.server";
import { activateSchemaEmbedUrl } from "../lib/admin-links";

// All fixes, worst first: store setup issues, then product data issues.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  return { ...(await getReadiness(session.shop)), apiKey: process.env.SHOPIFY_API_KEY || "" };
};

export default function Fixes() {
  const { storeIssues, productIssues, productCount, apiKey } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Fixes">
      {storeIssues.length > 0 ? (
        <s-section heading="Store setup">
          <s-stack direction="block" gap="large">
            {storeIssues.map((issue) => (
              <s-stack key={issue.key} direction="block" gap="small-200">
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-badge tone={issue.severity === "critical" ? "critical" : "warning"}>
                    {issue.severity === "critical" ? "Critical" : "Recommended"}
                  </s-badge>
                  <s-text type="strong">{issue.title}</s-text>
                </s-stack>
                <s-paragraph>{issue.why}</s-paragraph>
                <s-paragraph>
                  <s-text type="strong">How to fix: </s-text>
                  {issue.howToFix}
                </s-paragraph>
                {issue.key === "schema-embed" ? (
                  <s-link href={activateSchemaEmbedUrl(apiKey)}>Turn on structured data</s-link>
                ) : null}
              </s-stack>
            ))}
          </s-stack>
        </s-section>
      ) : null}

      <s-section heading="Product data">
        {productIssues.length === 0 ? (
          <s-paragraph>
            {productCount ? "All products pass every check." : "No products scanned yet."}
          </s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Issue</s-table-header>
              <s-table-header format="numeric">Products</s-table-header>
              <s-table-header format="numeric">Score impact</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {productIssues.map((issue) => (
                <s-table-row key={issue.key}>
                  <s-table-cell>
                    <s-link href={`/app/fixes/${issue.key}`}>{issue.title}</s-link>
                  </s-table-cell>
                  <s-table-cell>
                    {issue.count.toLocaleString()} of {productCount.toLocaleString()}
                  </s-table-cell>
                  <s-table-cell>−{Math.max(1, Math.round(issue.impact))}</s-table-cell>
                </s-table-row>
              ))}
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
