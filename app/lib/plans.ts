// Gemi pricing. Shared by the billing config (server) and the Plans page (UI).
// Every plan has a 7-day free trial. There is no free plan.

export const TRIAL_DAYS = 7;

export const PLAN_STARTER = "Starter";
export const PLAN_GROWTH = "Growth";
export const PLAN_PRO = "Pro";

export type PlanName =
  typeof PLAN_STARTER | typeof PLAN_GROWTH | typeof PLAN_PRO;

export const PLAN_NAMES: PlanName[] = [PLAN_STARTER, PLAN_GROWTH, PLAN_PRO];

export interface PlanFeature {
  text: string;
  comingSoon?: boolean; // shown as "Coming soon"; not counted as a feature yet
}

export interface PlanInfo {
  name: PlanName;
  priceUsd: number;
  summary: string;
  popular?: boolean; // shows a "Most popular" badge on the Plans page
  features: PlanFeature[];
}

export interface PlanLimits {
  prompts: number; // tracked prompts
  engines: number; // AI engines checked per prompt
  runEveryDays: number; // 7 = weekly, 1 = daily
  aiDrafts: number; // AI product fix drafts (products) per 30 days
  contentDrafts: number; // Content studio drafts per 30 days (0 = not included)
}

export const PLAN_LIMITS: Record<PlanName, PlanLimits> = {
  Starter: {
    prompts: 15,
    engines: 3,
    runEveryDays: 7,
    aiDrafts: 100,
    contentDrafts: 0,
  },
  Growth: {
    prompts: 50,
    engines: 4,
    runEveryDays: 1,
    aiDrafts: 500,
    contentDrafts: 20,
  },
  Pro: {
    prompts: 150,
    engines: 4,
    runEveryDays: 1,
    aiDrafts: 2000,
    contentDrafts: 60,
  },
};

// Features that only some plans include. The app checks these on the server;
// the Plans page text below must say the same.
export type GatedFeature = "accuracy" | "content" | "feed" | "markets";

export const PLAN_FEATURES: Record<PlanName, GatedFeature[]> = {
  Starter: [],
  Growth: ["accuracy", "content"],
  Pro: ["accuracy", "content", "feed", "markets"],
};

export function planHasFeature(plan: PlanName, feature: GatedFeature): boolean {
  return PLAN_FEATURES[plan].includes(feature);
}

/** The cheapest plan that includes a feature, for "Upgrade to …" messages. */
export function cheapestPlanWith(feature: GatedFeature): PlanName {
  return PLAN_NAMES.find((plan) => planHasFeature(plan, feature)) ?? PLAN_PRO;
}

// During the free trial every plan tracks up to this many prompts, so a trial
// can't run up large AI costs before the first charge.
export const TRIAL_PROMPT_LIMIT = 5;
export const TRIAL_DRAFT_LIMIT = 20;
export const TRIAL_CONTENT_LIMIT = 3;

// Keep this text in sync with the App Store listing: a mismatch is a common
// reason for review failure. Only list a feature without comingSoon once it
// actually works in the app.
export const PLANS: PlanInfo[] = [
  {
    name: PLAN_STARTER,
    priceUsd: 19,
    summary: "For new stores getting ready for AI search",
    features: [
      { text: "AI Readiness score and fix list" },
      { text: "Structured data (JSON-LD) for products" },
      { text: "llms.txt, agents.md and robots.txt checks" },
      { text: "IndexNow submissions for changed products" },
      { text: "AI traffic and revenue by assistant" },
      { text: "15 tracked prompts on 3 AI assistants, weekly" },
      { text: "AI product fixes: 100 product drafts a month" },
    ],
  },
  {
    name: PLAN_GROWTH,
    priceUsd: 49,
    popular: true,
    summary: "For stores that want daily AI visibility tracking",
    features: [
      { text: "Everything in Starter" },
      { text: "50 tracked prompts on all AI assistants, daily" },
      { text: "500 AI product drafts a month" },
      { text: "Competitors and sources in AI answers" },
      {
        text: "Content studio: 20 AI-drafted FAQ pages and buying guides a month",
      },
      { text: "Accuracy Guard: flags wrong prices and policies in AI answers" },
    ],
  },
  {
    name: PLAN_PRO,
    priceUsd: 129,
    summary: "For larger catalogs and multiple markets",
    features: [
      { text: "Everything in Growth" },
      { text: "150 tracked prompts, daily" },
      { text: "2,000 AI product drafts and 60 content drafts a month" },
      { text: "Priority support" },
      { text: "Track AI answers in multiple markets and languages" },
      { text: "ChatGPT product feed (OpenAI format)" },
    ],
  },
];

export function isPlanName(value: unknown): value is PlanName {
  return typeof value === "string" && (PLAN_NAMES as string[]).includes(value);
}
