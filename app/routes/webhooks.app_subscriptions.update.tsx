import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { clearPlanCache } from "../lib/billing.server";

// Fires when a subscription is approved, cancelled, frozen or changes plan.
// Clearing the cached plan makes the next page load ask Shopify again.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await authenticate.webhook(request);
  await clearPlanCache(shop);
  return new Response();
};
