import db from "../db.server";

/**
 * Returns true the first time a webhook delivery id is seen, false for repeats.
 * Shopify may deliver the same webhook more than once (X-Shopify-Webhook-Id is
 * the same each time), so every handler calls this before doing any work.
 */
export async function claimWebhook(
  webhookId: string | undefined,
  shop: string,
  topic: string,
): Promise<boolean> {
  if (!webhookId) return true; // no id to de-duplicate on; process it
  try {
    await db.webhookReceipt.create({ data: { webhookId, shop, topic } });
    return true;
  } catch (error) {
    // Prisma error P2002 = unique constraint: this delivery was already received.
    if ((error as { code?: string } | null)?.code === "P2002") {
      return false;
    }
    throw error;
  }
}

/**
 * Lets a failed delivery be retried: if processing throws after claimWebhook,
 * release the claim so Shopify's retry is not skipped as a duplicate.
 */
export async function releaseWebhook(webhookId: string | undefined) {
  if (!webhookId) return;
  await db.webhookReceipt.deleteMany({ where: { webhookId } });
}
