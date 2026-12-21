import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import { getActivePlan } from "../lib/billing.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const admin = await authenticate.admin(request);
  const { pathname } = new URL(request.url);
  const onPlansPage = pathname.startsWith("/app/plans");

  // Gemi has no free plan: every page except Plans needs an active
  // subscription (which includes the 7-day free trial).
  const plan = await getActivePlan(admin);
  if (!plan && !onPlansPage) {
    // admin.redirect keeps the embedded-app parameters (host, shop).
    throw admin.redirect("/app/plans");
  }

  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "", plan };
};

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();

  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app">Home</s-link>
        <s-link href="/app/fixes">Fixes</s-link>
        <s-link href="/app/visibility">AI visibility</s-link>
        <s-link href="/app/accuracy">Accuracy Guard</s-link>
        <s-link href="/app/content">Content studio</s-link>
        <s-link href="/app/feed">ChatGPT feed</s-link>
        <s-link href="/app/plans">Plans</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their
// headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
