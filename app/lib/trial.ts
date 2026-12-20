// Pure trial-day maths, kept free of database code so it can be unit tested.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many free-trial days a store still has.
 * - Never trialled before: the full trial.
 * - Trialled before (for example, then uninstalled and reinstalled): only the
 *   days left from the first trial, never a fresh one.
 */
export function remainingTrialDays(
  trialStartedAt: Date | null | undefined,
  now: Date,
  trialDays: number,
): number {
  if (!trialStartedAt) return trialDays;
  const usedDays = Math.floor(
    (now.getTime() - trialStartedAt.getTime()) / DAY_MS,
  );
  if (usedDays < 0) return trialDays; // clock skew: be generous, not punitive
  return Math.max(0, trialDays - usedDays);
}
