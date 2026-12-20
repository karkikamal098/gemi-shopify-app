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
}

export const PLAN_LIMITS: Record<PlanName, PlanLimits> = {
  Starter: { prompts: 15, engines: 3, runEveryDays: 7, aiDrafts: 100 },
  Growth: { prompts: 50, engines: 4, runEveryDays: 1, aiDrafts: 500 },
  Pro: { prompts: 150, engines: 4, runEveryDays: 1, aiDrafts: 2000 },
};

// During the free trial every plan tracks up to this many prompts, so a trial
// can't run up large AI costs before the first charge.
export const TRIAL_PROMPT_LIMIT = 5;
export const TRIAL_DRAFT_LIMIT = 20;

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
      { text: "Content studio", comingSoon: true },
      { text: "Accuracy Guard for prices and policies", comingSoon: true },
    ],
  },
  {
    name: PLAN_PRO,
    priceUsd: 129,
    summary: "For larger catalogs and multiple markets",
    features: [
      { text: "Everything in Growth" },
      { text: "150 tracked prompts, daily" },
      { text: "2,000 AI product drafts a month" },
      { text: "Priority support" },
      { text: "Multiple markets and languages", comingSoon: true },
      { text: "ChatGPT product feeds", comingSoon: true },
    ],
  },
];

export function isPlanName(value: unknown): value is PlanName {
  return typeof value === "string" && (PLAN_NAMES as string[]).includes(value);
}
