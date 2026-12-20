import { isPlanName, type PlanName } from "./plans";

// Local development only: BILLING_BYPASS=Growth treats every store as being on
// that plan, so the app can be tested without going through Shopify billing.
// Always off when NODE_ENV is "production", whatever the variable says.
export function billingBypassPlan(
  env: NodeJS.ProcessEnv = process.env,
): PlanName | null {
  if (env.NODE_ENV === "production") return null;
  const value = env.BILLING_BYPASS?.trim();
  return isPlanName(value) ? value : null;
}
