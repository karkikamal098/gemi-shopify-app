import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { onBulkOperationFinished } from "../lib/catalog/sync.server";

// Shopify sends this when a bulk operation completes, fails or is cancelled.
// Delivery isn't guaranteed, so the worker also polls; this just speeds it up.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const gid = (payload as { admin_graphql_api_id?: string })
    .admin_graphql_api_id;
  if (gid) await onBulkOperationFinished(shop, gid);
  return new Response();
};
