// Shared handler for products/create, products/update and products/delete.
// Used by webhooks.products.update.tsx, which receives all three topics.
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { claimWebhook, releaseWebhook } from "./webhooks.server";
import { enqueueProductChanged, enqueueProductDeleted } from "./queue.server";

export async function handleProductWebhook({ request }: ActionFunctionArgs) {
  const { shop, topic, webhookId, payload } =
    await authenticate.webhook(request);
  if (!(await claimWebhook(webhookId, shop, topic))) return new Response();

  const productGid =
    (payload as { admin_graphql_api_id?: string }).admin_graphql_api_id ??
    `gid://shopify/Product/${(payload as { id?: number | string }).id}`;

  try {
    // Only queue work here; the worker does it. Shopify needs an answer
    // within 5 seconds, and bursts of thousands of updates are normal.
    if (topic === "PRODUCTS_DELETE" || topic === "products/delete") {
      await enqueueProductDeleted(shop, productGid);
    } else {
      await enqueueProductChanged(shop, productGid);
    }
  } catch (error) {
    // Queue unavailable: let Shopify retry later instead of losing the event.
    await releaseWebhook(webhookId);
    throw error;
  }
  return new Response();
}
