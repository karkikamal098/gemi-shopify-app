import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import {
  Form,
  useLoaderData,
  useNavigation,
  useSearchParams,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { PageHeader, SectionTitle } from "../components/page";
import { authenticate } from "../shopify.server";
import { cheapestPlanWith } from "../lib/plans";
import { ENGINES } from "../lib/visibility/engines";
import { productAdminUrl } from "../lib/admin-links";
import {
  dismissIssue,
  listIssues,
  policySummary,
  shopHasAccuracy,
} from "../lib/accuracy/accuracy.server";

const KIND_LABEL: Record<string, string> = {
  PRICE: "Price",
  STOCK: "Stock",
  RETURNS: "Returns",
  SHIPPING: "Shipping",
};

const HOW_TO_FIX: Record<string, string> = {
  PRICE:
    "Make sure the product page shows the current price and Gemi's structured data is on, so AI assistants read the price from your page. Changed products are sent to search engines through IndexNow automatically.",
  STOCK:
    "Keep stock levels up to date in Shopify. Gemi's structured data tells AI assistants whether each variant is in stock.",
  RETURNS:
    "Check that your refund policy (Settings › Policies) states your return window and who pays return shipping in plain words.",
  SHIPPING:
    "State your free shipping rules in your shipping policy (Settings › Policies), e.g. “Free shipping on orders over $50”.",
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  if (!(await shopHasAccuracy(shop))) {
    return {
      allowed: false as const,
      requiredPlan: cheapestPlanWith("accuracy"),
    };
  }
  const view =
    new URL(request.url).searchParams.get("view") === "resolved"
      ? "RESOLVED"
      : "OPEN";
  const [issues, policy] = await Promise.all([
    listIssues(shop, view),
    policySummary(shop),
  ]);
  return { allowed: true as const, view, issues, policy };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  if (form.get("intent") === "dismiss")
    await dismissIssue(session.shop, String(form.get("id")));
  return null;
};

function engineLabel(engine: string) {
  return ENGINES.find((e) => e.key === engine)?.label ?? engine;
}

export default function Accuracy() {
  const data = useLoaderData<typeof loader>();
  const busy = useNavigation().state !== "idle";
  const [params, setParams] = useSearchParams();

  if (!data.allowed) {
    return (
      <s-page heading="Accuracy Guard">
        <PageHeader
          title="Accuracy Guard"
          lead={
            "Wrong prices, stock or policies that AI assistants tell shoppers about your store."
          }
        />
        <s-section>
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Accuracy Guard reads what AI assistants say about your store and
              flags wrong prices, stock, return windows and shipping promises,
              so you can fix the source before shoppers are misled.
            </s-paragraph>
            <s-paragraph>
              It&apos;s part of the {data.requiredPlan} plan.
            </s-paragraph>
            <s-button variant="primary" href="/app/plans">
              See plans
            </s-button>
          </s-stack>
        </s-section>
      </s-page>
    );
  }

  const { view, issues, policy } = data;
  const wrong = issues.filter((i) => i.severity === "WRONG").length;

  return (
    <s-page heading="Accuracy Guard">
      <PageHeader
        title="Accuracy Guard"
        lead={
          "Wrong prices, stock or policies that AI assistants tell shoppers about your store."
        }
      />
      <s-section>
        <s-stack direction="block" gap="base">
          <s-text color="subdued">
            Gemi compares what AI assistants say in answers to your tracked
            prompts with your real prices, stock and policies.{" "}
            <s-text type="strong">Wrong</s-text> means the answer contradicts
            your store; <s-text type="strong">Check</s-text> means it promises
            something your policy doesn&apos;t say. Issues close by themselves
            when the assistant stops repeating them.
          </s-text>
          <s-stack direction="inline" gap="small-200">
            <s-button
              variant={view === "OPEN" ? "primary" : "secondary"}
              onClick={() => setParams({}, { replace: true })}
            >
              Open
            </s-button>
            <s-button
              variant={view === "RESOLVED" ? "primary" : "secondary"}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set("view", "resolved");
                setParams(next, { replace: true });
              }}
            >
              Fixed
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>

      {policy && !policy.hasRefundPolicy && !policy.hasShippingPolicy ? (
        <s-banner tone="warning" heading="Add your store policies">
          Your store has no refund or shipping policy, so Gemi can only check
          prices and stock. AI assistants also quote policies to shoppers: add
          them in Settings › Policies.
        </s-banner>
      ) : null}

      <s-section
        heading={
          view === "OPEN" ? `Open issues (${issues.length})` : "Fixed recently"
        }
      >
        {issues.length === 0 ? (
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-icon type="check-circle-filled" tone="success" />
            <s-text color="subdued">
              {view === "OPEN"
                ? "No wrong claims found in the latest AI answers. Gemi checks every answer to your tracked prompts."
                : "Nothing here yet."}
            </s-text>
          </s-stack>
        ) : (
          <s-stack direction="block" gap="base">
            {view === "OPEN" && wrong ? (
              <s-text>
                {wrong}{" "}
                {wrong === 1 ? "answer contradicts" : "answers contradict"} your
                store.
              </s-text>
            ) : null}
            {issues.map((issue, index) => (
              <s-stack key={issue.id} direction="block" gap="small-200">
                {index > 0 ? <s-divider /> : null}
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-badge
                    tone={issue.severity === "WRONG" ? "critical" : "warning"}
                  >
                    {issue.severity === "WRONG" ? "Wrong" : "Check"}
                  </s-badge>
                  <s-badge>{KIND_LABEL[issue.kind] ?? issue.kind}</s-badge>
                  <s-text type="strong">{engineLabel(issue.engine)}</s-text>
                  <s-text color="subdued">on “{issue.promptText}”</s-text>
                </s-stack>
                <s-text>
                  <s-text color="subdued">It said: </s-text>“{issue.claim}”
                </s-text>
                <s-text>
                  <s-text color="subdued">Your store: </s-text>
                  {issue.expected}
                </s-text>
                <s-text color="subdued">
                  {HOW_TO_FIX[issue.kind]}
                  {issue.seenCount > 1
                    ? ` Seen ${issue.seenCount} times since ${new Date(issue.firstSeenAt).toLocaleDateString()}.`
                    : ""}
                </s-text>
                <s-stack direction="inline" gap="small-200">
                  {issue.productGid ? (
                    <s-button
                      href={productAdminUrl(issue.productGid)}
                      target="_blank"
                    >
                      Open {issue.productTitle ?? "product"}
                    </s-button>
                  ) : null}
                  {view === "OPEN" ? (
                    <Form method="post">
                      <input type="hidden" name="intent" value="dismiss" />
                      <input type="hidden" name="id" value={issue.id} />
                      <s-button
                        type="submit"
                        variant="tertiary"
                        disabled={busy}
                      >
                        Dismiss
                      </s-button>
                    </Form>
                  ) : null}
                </s-stack>
              </s-stack>
            ))}
          </s-stack>
        )}
      </s-section>

      {policy ? (
        <s-section>
          <SectionTitle>What Gemi read in your policies</SectionTitle>
          <s-unordered-list>
            <s-list-item>
              Returns:{" "}
              {!policy.hasRefundPolicy
                ? "no refund policy"
                : policy.returnsAccepted === false
                  ? "not accepted"
                  : policy.returnDays
                    ? `within ${policy.returnDays} days`
                    : "accepted (no time limit found)"}
              {policy.freeReturns === true
                ? ", free"
                : policy.freeReturns === false
                  ? ", customer pays return shipping"
                  : ""}
            </s-list-item>
            <s-list-item>
              Free shipping:{" "}
              {!policy.hasShippingPolicy
                ? "no shipping policy"
                : policy.freeShipping === "always"
                  ? "on all orders"
                  : policy.freeShipping === "threshold"
                    ? `on orders over ${policy.freeShippingMin}`
                    : "not mentioned"}
            </s-list-item>
          </s-unordered-list>
          <s-text color="subdued">
            Updated with each store check. If this looks wrong, reword your
            policy in Settings › Policies.
          </s-text>
        </s-section>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
