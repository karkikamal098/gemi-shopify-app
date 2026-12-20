import db from "../db.server";
import { authenticate, isBillingTest } from "../shopify.server";
import { PLAN_NAMES, isPlanName, type PlanName } from "./plans";
import { recordTrialStart } from "./trial.server";
import { billingBypassPlan } from "./billing-bypass";

type AdminContext = Awaited<ReturnType<typeof authenticate.admin>>;

// Checking billing with Shopify on every page load adds a network call to each
// navigation (bad for the Built for Shopify speed targets). The result is
// cached on the Shop row for a few minutes, and the app_subscriptions/update
// webhook clears the cache whenever the subscription changes.
const PLAN_CACHE_MS = 10 * 60 * 1000;

// Development stores (including the ones Shopify's App Store reviewers use)
// can't pay real charges, so they always get test charges, even in
// production. Remembered per store for a day.
const devStoreCache = new Map<string, { value: boolean; at: number }>();
const DEV_STORE_CACHE_MS = 24 * 3600 * 1000;

/** Whether this store's charges should be test charges. */
export async function chargesAreTest({
  admin,
  session,
}: AdminContext): Promise<boolean> {
  if (isBillingTest) return true;
  const cached = devStoreCache.get(session.shop);
  if (cached && Date.now() - cached.at < DEV_STORE_CACHE_MS)
    return cached.value;
  try {
    const response = await admin.graphql(`#graphql
      query GemiShopPlan { shop { plan { partnerDevelopment } } }`);
    const body = (await response.json()) as {
      data?: { shop?: { plan?: { partnerDevelopment?: boolean } } };
    };
    const value = Boolean(body.data?.shop?.plan?.partnerDevelopment);
    devStoreCache.set(session.shop, { value, at: Date.now() });
    return value;
  } catch (error) {
    console.error("Could not read the store plan; using real charges:", error);
    return false;
  }
}

/** The store's active Gemi plan, or null if it has none. */
export async function getActivePlan(
  context: AdminContext,
  { fresh = false } = {},
): Promise<PlanName | null> {
  const { billing, session } = context;
  const bypass = billingBypassPlan();
  if (bypass) {
    // Dev only (see billing-bypass.ts). Saved so the worker uses the same limits.
    await db.shop.upsert({
      where: { shop: session.shop },
      create: {
        shop: session.shop,
        plan: bypass,
        planCheckedAt: new Date(),
        trialEndsAt: null,
      },
      update: { plan: bypass, planCheckedAt: new Date(), trialEndsAt: null },
    });
    return bypass;
  }

  const shopRow = await db.shop.findUnique({ where: { shop: session.shop } });
  const cacheValid =
    !fresh &&
    shopRow?.planCheckedAt &&
    Date.now() - shopRow.planCheckedAt.getTime() < PLAN_CACHE_MS;
  if (cacheValid && isPlanName(shopRow?.plan)) return shopRow!.plan as PlanName;

  const { hasActivePayment, appSubscriptions } = await billing.check({
    plans: PLAN_NAMES,
    isTest: await chargesAreTest(context),
  });
  const subscription = hasActivePayment ? appSubscriptions[0] : undefined;
  const plan =
    subscription && isPlanName(subscription.name) ? subscription.name : null;

  if (subscription) {
    // First subscription marks the start of the store's one free trial.
    await recordTrialStart(session.shop, new Date(subscription.createdAt));
  }
  const trialEndsAt =
    subscription && subscription.trialDays > 0
      ? new Date(
          new Date(subscription.createdAt).getTime() +
            subscription.trialDays * 86_400_000,
        )
      : null;
  await db.shop.upsert({
    where: { shop: session.shop },
    create: {
      shop: session.shop,
      plan,
      planCheckedAt: new Date(),
      trialEndsAt,
    },
    update: { plan, planCheckedAt: new Date(), trialEndsAt },
  });
  return plan;
}

/** Called by the app_subscriptions/update webhook: force a fresh check next time. */
export async function clearPlanCache(shop: string) {
  await db.shop.updateMany({ where: { shop }, data: { planCheckedAt: null } });
}
