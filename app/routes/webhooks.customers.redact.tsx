import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { claimWebhook, releaseWebhook } from "../lib/webhooks.server";
import { handleCustomerRedact } from "../lib/compliance.server";

// Mandatory privacy webhook: delete a customer's data on the store owner's request.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, webhookId } = await authenticate.webhook(request);
  if (!(await claimWebhook(webhookId, shop, topic))) return new Response();
  try {
    await handleCustomerRedact(shop, webhookId);
  } catch (error) {
    await releaseWebhook(webhookId);
    throw error;
  }
  return new Response();
};
