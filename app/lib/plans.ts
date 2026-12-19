// Gemi pricing. Shared by the billing config (server) and the Plans page (UI).
// Every plan has a 7-day free trial. There is no free plan.

export const TRIAL_DAYS = 7;

export const PLAN_STARTER = "Starter";
export const PLAN_GROWTH = "Growth";
export const PLAN_PRO = "Pro";

export type PlanName = typeof PLAN_STARTER | typeof PLAN_GROWTH | typeof PLAN_PRO;

export const PLAN_NAMES: PlanName[] = [PLAN_STARTER, PLAN_GROWTH, PLAN_PRO];

export interface PlanInfo {
  name: PlanName;
  priceUsd: number;
  summary: string;
  features: string[];
}

// Keep this text in sync with the pricing entered on the App Store listing:
// a mismatch is a common reason for review failure.
export const PLANS: PlanInfo[] = [
  {
    name: PLAN_STARTER,
    priceUsd: 19,
    summary: "For new stores getting ready for AI search",
    features: [
      "AI Readiness score and fix list",
      "Structured data (JSON-LD) for products",
      "llms.txt and agents.md audit",
      "IndexNow submissions for changed products",
      "AI traffic and revenue reports",
      "15 tracked prompts on 3 AI engines, weekly",
      "30 AI product fixes per month",
    ],
  },
  {
    name: PLAN_GROWTH,
    priceUsd: 49,
    summary: "For stores that want daily AI visibility tracking",
    features: [
      "Everything in Starter",
      "50 tracked prompts on all AI engines, daily",
      "Content studio",
      "Accuracy Guard for prices and policies",
    ],
  },
  {
    name: PLAN_PRO,
    priceUsd: 129,
    summary: "For larger catalogs and multiple markets",
    features: [
      "Everything in Growth",
      "150 tracked prompts",
      "Multiple markets and languages",
      "ChatGPT product feeds",
      "Priority support",
    ],
  },
];

export function isPlanName(value: unknown): value is PlanName {
  return typeof value === "string" && (PLAN_NAMES as string[]).includes(value);
}
