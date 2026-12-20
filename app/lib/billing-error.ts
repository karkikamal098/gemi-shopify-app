// Turns an error from billing.request() into a short message for the
// merchant, plus a hint for the developer when the cause is a setup problem.

interface BillingErrorLike {
  message?: string;
  errorData?: unknown;
}

function messagesFrom(data: unknown): string[] {
  if (!data) return [];
  if (typeof data === "string") return [data];
  if (Array.isArray(data)) return data.flatMap(messagesFrom);
  if (typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (typeof record.message === "string") return [record.message];
    return Object.values(record).flatMap(messagesFrom);
  }
  return [];
}

export interface BillingProblem {
  message: string;
  detail: string | null;
  setupHint: string | null;
}

export function describeBillingError(error: unknown): BillingProblem {
  const err = (error ?? {}) as BillingErrorLike;
  const details = [...new Set(messagesFrom(err.errorData))];
  const detail = details.join(" ") || null;
  const text = `${detail ?? ""} ${err.message ?? ""}`.toLowerCase();

  let setupHint: string | null = null;
  if (
    text.includes("public distribution") ||
    text.includes("custom apps cannot use the billing api")
  ) {
    setupHint =
      "The app's distribution is not set to public. In the Shopify Dev Dashboard (or Partner Dashboard), open the app, choose Distribution, and select Public distribution. You don't have to submit it to the App Store.";
  } else if (
    text.includes("owner") ||
    text.includes("permission") ||
    text.includes("access denied")
  ) {
    setupHint =
      "Only the store owner, or staff with permission to approve app charges, can choose a plan.";
  }

  return {
    message:
      "Shopify couldn't start the subscription. Please try again in a minute.",
    detail,
    setupHint,
  };
}
