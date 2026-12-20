import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  BillingInterval,
  DeliveryMethod,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";
import { ensureWebPixel } from "./lib/pixel.server";
import {
  PLAN_GROWTH,
  PLAN_PRO,
  PLAN_STARTER,
  PLANS,
  TRIAL_DAYS,
  type PlanName,
} from "./lib/plans";

// Billing plans for Shopify's Billing API. All charges go through Shopify
// (App Store requirement 1.2). Each plan offers a 7-day trial; the Plans page
// lowers it for stores that already used part of a trial.
function monthlyPlan(name: PlanName) {
  const plan = PLANS.find((p) => p.name === name)!;
  return {
    trialDays: TRIAL_DAYS,
    lineItems: [
      {
        amount: plan.priceUsd,
        currencyCode: "USD",
        interval: BillingInterval.Every30Days as const,
      },
    ],
  };
}

const billing = {
  [PLAN_STARTER]: monthlyPlan(PLAN_STARTER),
  [PLAN_GROWTH]: monthlyPlan(PLAN_GROWTH),
  [PLAN_PRO]: monthlyPlan(PLAN_PRO),
};

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  // Pinned API version. Shopify releases a new version every quarter; upgrade
  // before this one is retired (checklist item 47).
  apiVersion: ApiVersion.October26,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  billing,
  // Registered per store at install (not in shopify.app.toml, where the CLI
  // rejects a relative uri for this topic). Keeps the plan cache fresh when a
  // subscription changes; the 10-minute cache expiry is the fallback.
  webhooks: {
    APP_SUBSCRIPTIONS_UPDATE: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks/app_subscriptions/update",
    },
  },
  future: {
    expiringOfflineAccessTokens: true,
  },
  hooks: {
    // Runs after every successful install or reinstall (OAuth).
    afterAuth: async ({ session, admin }) => {
      try {
        await shopify.registerWebhooks({ session });
      } catch (error) {
        console.error("Could not register webhooks:", error);
      }
      await prisma.shop.upsert({
        where: { shop: session.shop },
        create: { shop: session.shop },
        update: { uninstalledAt: null, installedAt: new Date() },
      });
      // Turn on the AI traffic pixel. A failure here must not block install;
      // it is retried on the next sign-in.
      try {
        await ensureWebPixel(admin, session.shop);
      } catch (error) {
        console.error("Could not activate web pixel:", error);
      }
    },
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.October26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;

/** Test charges in development; real charges only when BILLING_TEST=false in production. */
export const isBillingTest =
  process.env.NODE_ENV !== "production" || process.env.BILLING_TEST !== "false";
