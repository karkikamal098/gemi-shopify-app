import db from "../db.server";
import { hashShop } from "./hash.server";
import { clearIndexNowQueue } from "./indexnow.server";

// Shopify's mandatory privacy webhooks (required for every App Store app):
//   customers/data_request, customers/redact, shop/redact.
// Each request must be completed within 30 days. Gemi completes them right
// away and writes an audit row (no personal data) as proof.

export type ComplianceTopic =
  "customers/data_request" | "customers/redact" | "shop/redact";

async function logCompleted(
  topic: ComplianceTopic,
  shop: string,
  webhookId: string | undefined,
  note: string,
) {
  await db.complianceLog.upsert({
    where: { webhookId: webhookId ?? `none-${topic}-${Date.now()}` },
    create: {
      topic,
      shopHash: hashShop(shop),
      webhookId,
      completedAt: new Date(),
      note,
    },
    update: { completedAt: new Date(), note },
  });
}

/**
 * customers/data_request: send the store owner any personal data Gemi holds
 * about this customer. Step 1 of Gemi stores no customer personal data, so
 * there is nothing to send. When order-based revenue attribution is added,
 * this must export those rows and email them to the store owner (never in the
 * webhook response).
 */
export async function handleCustomerDataRequest(
  shop: string,
  webhookId: string | undefined,
) {
  await logCompleted(
    "customers/data_request",
    shop,
    webhookId,
    "Gemi holds no customer personal data for this store.",
  );
}

/**
 * customers/redact: delete this customer's data. Shopify sends it 5 days after
 * the store owner's request. Step 1 stores no customer data. When order
 * attribution is added, delete rows matching payload.orders_to_redact here.
 */
export async function handleCustomerRedact(
  shop: string,
  webhookId: string | undefined,
) {
  await logCompleted(
    "customers/redact",
    shop,
    webhookId,
    "No customer data stored; nothing to redact.",
  );
}

/**
 * shop/redact: Shopify sends this 48 hours after uninstall. Delete all of the
 * store's data (Shopify's API terms require it within 30 days of uninstall).
 * The TrialLedger row is kept on purpose: it holds only a salted hash and a
 * date, and stops a reinstall from getting a second free trial.
 */
export async function handleShopRedact(
  shop: string,
  webhookId: string | undefined,
) {
  await db.$transaction([
    db.session.deleteMany({ where: { shop } }),
    db.webhookReceipt.deleteMany({ where: { shop } }),
    db.product.deleteMany({ where: { shop } }),
    db.catalogSync.deleteMany({ where: { shop } }),
    db.storeCheck.deleteMany({ where: { shop } }),
    db.aiTraffic.deleteMany({ where: { shop } }),
    db.visibilityResult.deleteMany({ where: { shop } }),
    db.trackedPrompt.deleteMany({ where: { shop } }),
    db.checkUsage.deleteMany({ where: { shop } }),
    db.aiBatchItem.deleteMany({ where: { shop } }),
    db.brandPerception.deleteMany({ where: { shop } }),
    db.storeProfile.deleteMany({ where: { shop } }),
    db.productFix.deleteMany({ where: { shop } }),
    db.accuracyIssue.deleteMany({ where: { shop } }),
    db.contentDraft.deleteMany({ where: { shop } }),
    db.productFeed.deleteMany({ where: { shop } }),
    db.fixDraftUsage.deleteMany({ where: { shop } }),
    db.shop.deleteMany({ where: { shop } }),
    // Add every new per-shop table here as Gemi grows.
  ]);
  await clearIndexNowQueue(shop);
  await logCompleted("shop/redact", shop, webhookId, "All store data deleted.");
}
