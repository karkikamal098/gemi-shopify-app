import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { claimWebhook, releaseWebhook } from "../lib/webhooks.server";
import { handleCustomerDataRequest } from "../lib/compliance.server";

// Mandatory privacy webhook. authenticate.webhook verifies the HMAC signature
// and answers 401 if it is invalid, as Shopify requires.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, webhookId } = await authenticate.webhook(request);
  if (!(await claimWebhook(webhookId, shop, topic))) return new Response();
  try {
    await handleCustomerDataRequest(shop, webhookId);
  } catch (error) {
    await releaseWebhook(webhookId);
    throw error;
  }
  return new Response();
};
