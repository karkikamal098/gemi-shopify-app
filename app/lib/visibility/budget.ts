// Monthly budgets for AI checks and drafts. Pure: dates and arithmetic only.
// Every budget resets on the 1st of the month (UTC), so the app can show one
// clear reset date.

/** Start of the current budget month (UTC). */
export function periodStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** When budgets next reset: the 1st of next month (UTC). */
export function nextReset(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/**
 * Days between the regular model-only checks, so the month's budget lasts the
 * whole month: 10 prompts on 100 questions = every 3 days; 5 prompts = daily.
 */
export function modelIntervalDays(prompts: number, monthlyBudget: number) {
  if (prompts <= 0 || monthlyBudget <= 0) return Infinity;
  return Math.max(1, Math.ceil((30 * prompts) / monthlyBudget));
}

/** True once 80% of a monthly limit is used (the point to warn). */
export function nearLimit(used: number, limit: number): boolean {
  return limit > 0 && used >= Math.ceil(limit * 0.8);
}

export interface Budget {
  used: number;
  limit: number;
  remaining: number;
}

export function budget(used: number, limit: number): Budget {
  return { used, limit, remaining: Math.max(0, limit - used) };
}

export function formatResetDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}
