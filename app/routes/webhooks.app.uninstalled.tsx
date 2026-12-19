import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

// Runs when a merchant uninstalls Gemi. Shopify can send it more than once and
// after the session is already gone, so every step here is safe to repeat.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await authenticate.webhook(request);

  // The access token is now invalid: remove it so no background job keeps
  // calling Shopify with it.
  await db.session.deleteMany({ where: { shop } });
  await db.shop.updateMany({
    where: { shop },
    data: { uninstalledAt: new Date(), plan: null },
  });
  // Shopify cancels the app subscription itself on uninstall.
  // Full data deletion happens on shop/redact, 48 hours later.
  // Later steps: cancel this shop's queued jobs here as well.

  return new Response();
};
