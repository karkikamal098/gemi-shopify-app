import db from "../db.server";
import { hashShop } from "./hash.server";
import { TRIAL_DAYS } from "./plans";
import { remainingTrialDays } from "./trial";

/** Trial days this store can still get when it picks a plan. */
export async function getRemainingTrialDays(shop: string, now = new Date()) {
  const entry = await db.trialLedger.findUnique({
    where: { shopHash: hashShop(shop) },
  });
  return remainingTrialDays(entry?.trialStartedAt, now, TRIAL_DAYS);
}

/**
 * Record the first time this store's trial started. Later calls keep the
 * original date, so reinstalling never resets the trial.
 */
export async function recordTrialStart(shop: string, startedAt: Date) {
  await db.trialLedger.upsert({
    where: { shopHash: hashShop(shop) },
    create: { shopHash: hashShop(shop), trialStartedAt: startedAt },
    update: {},
  });
}
