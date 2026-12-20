import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { checkByKey } from "../lib/readiness/checks";
import { productsFailing } from "../lib/readiness/score.server";
import { productAdminUrl } from "../lib/admin-links";

const PAGE_SIZE = 50;

// One issue: why it matters, how to fix it, and the products that have it.
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const check = checkByKey(params.key ?? "");
  if (!check) throw new Response("Not found", { status: 404 });

  const page = Math.max(1, Number(new URL(request.url).searchParams.get("page")) || 1);
  // Fetch one extra row to know whether there's a next page.
  const rows = await productsFailing(session.shop, check.key, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE);
  return {
    check,
    page,
    hasNext: rows.length > PAGE_SIZE,
    products: rows.slice(0, PAGE_SIZE),
  };
};

export default function FixDetail() {
  const { check, products, page, hasNext } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const pageHref = (n: number) => {
    const next = new URLSearchParams(params);
    next.set("page", String(n));
    return `?${next.toString()}`;
  };

  return (
    <s-page heading={check.title}>
      <s-link slot="breadcrumb-actions" href="/app/fixes">
        Fixes
      </s-link>
      <s-section>
        <s-stack direction="block" gap="base">
          <s-paragraph>{check.why}</s-paragraph>
          <s-paragraph>
            <s-text type="strong">How to fix: </s-text>
            {check.howToFix}
          </s-paragraph>
          <s-text color="subdued">Fixed products drop off this list within a minute of saving.</s-text>
        </s-stack>
      </s-section>
      <s-section heading="Products">
        {products.length === 0 ? (
          <s-paragraph>No products have this issue.</s-paragraph>
        ) : (
          <s-stack direction="block" gap="small-200">
            {products.map((product) => (
              <s-link key={product.productGid} href={productAdminUrl(product.productGid)}>
                {product.title}
              </s-link>
            ))}
          </s-stack>
        )}
        {page > 1 || hasNext ? (
          <s-stack direction="inline" gap="base">
            {page > 1 ? <s-link href={pageHref(page - 1)}>Previous</s-link> : null}
            {hasNext ? <s-link href={pageHref(page + 1)}>Next</s-link> : null}
          </s-stack>
        ) : null}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
