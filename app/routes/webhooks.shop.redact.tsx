import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleShopRedact } from "../lib/compliance.server";

// Mandatory privacy webhook, sent 48 hours after uninstall: delete all store data.
// Not de-duplicated: deleting twice is harmless, and the receipts table for
// this shop is itself wiped by the handler.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, webhookId } = await authenticate.webhook(request);
  await handleShopRedact(shop, webhookId);
  return new Response();
};
