// Pure maths for Shopify's GraphQL rate limit (a leaky bucket per app per store:
// 100 points/s on Standard, 200 Advanced, 1,000 Plus, 2,000 Enterprise).

export interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

export interface QueryCost {
  requestedQueryCost: number;
  actualQueryCost?: number | null;
  throttleStatus: ThrottleStatus;
}

/**
 * How long to wait before a query of `nextCost` points can run, given the
 * bucket state Shopify reported. 0 means run now.
 */
export function waitMsForCost(
  status: ThrottleStatus,
  nextCost: number,
): number {
  const missing = nextCost - status.currentlyAvailable;
  if (missing <= 0) return 0;
  const rate = status.restoreRate > 0 ? status.restoreRate : 50;
  return Math.ceil((missing / rate) * 1000) + 100; // +100 ms safety margin
}
