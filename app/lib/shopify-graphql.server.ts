import { waitMsForCost, type QueryCost } from "./throttle";

// Minimal shape of the admin client from authenticate.admin() or
// unauthenticated.admin(); both expose graphql().
export interface AdminClient {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
}

interface GraphqlBody<T> {
  data?: T;
  errors?: unknown;
  extensions?: { cost?: QueryCost };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isThrottled(value: unknown): boolean {
  try {
    return JSON.stringify(value ?? "").includes("THROTTLED");
  } catch {
    return false;
  }
}

function costFrom(value: unknown): QueryCost | undefined {
  const v = value as {
    body?: GraphqlBody<unknown>;
    extensions?: { cost?: QueryCost };
  };
  return v?.body?.extensions?.cost ?? v?.extensions?.cost;
}

/**
 * Runs an Admin GraphQL query while respecting Shopify's per-store rate limit
 * (checklist item 17). On THROTTLED it waits exactly as long as the bucket
 * needs to refill, then retries. After every success, if the bucket is nearly
 * empty, it pauses briefly so the next call isn't throttled.
 */
export async function shopifyGraphql<T>(
  admin: AdminClient,
  query: string,
  variables?: Record<string, unknown>,
  { maxAttempts = 6 } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let body: GraphqlBody<T>;
    try {
      const response = await admin.graphql(query, { variables });
      body = (await response.json()) as GraphqlBody<T>;
    } catch (error) {
      if (isThrottled(error) && attempt < maxAttempts) {
        const cost = costFrom(error);
        await sleep(
          cost
            ? waitMsForCost(cost.throttleStatus, cost.requestedQueryCost)
            : 2000 * attempt,
        );
        continue;
      }
      throw error;
    }

    if (body.errors) {
      if (isThrottled(body.errors) && attempt < maxAttempts) {
        const cost = body.extensions?.cost;
        await sleep(
          cost
            ? waitMsForCost(cost.throttleStatus, cost.requestedQueryCost)
            : 2000 * attempt,
        );
        continue;
      }
      throw new Error(
        `Shopify GraphQL error: ${JSON.stringify(body.errors).slice(0, 500)}`,
      );
    }

    const cost = body.extensions?.cost;
    if (cost) {
      const pause = waitMsForCost(cost.throttleStatus, cost.requestedQueryCost);
      if (pause > 0) await sleep(pause);
    }
    return body.data as T;
  }
}
