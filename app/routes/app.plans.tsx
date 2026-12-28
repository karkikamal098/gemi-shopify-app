import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate, isBillingTest } from "../shopify.server";
import { getActivePlan, chargesAreTest } from "../lib/billing.server";
import { describeBillingError } from "../lib/billing-error";
import { getRemainingTrialDays } from "../lib/trial.server";
import {
  PLANS,
  PLAN_LIMITS,
  PLAN_NAMES,
  TRIAL_DAYS,
  isPlanName,
  planHasFeature,
  type PlanName,
} from "../lib/plans";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const admin = await authenticate.admin(request);
  // Always ask Shopify here: this page is where plans change.
  const currentPlan = await getActivePlan(admin, { fresh: true });
  const trialDaysLeft = currentPlan
    ? null
    : await getRemainingTrialDays(admin.session.shop);
  return { plans: PLANS, currentPlan, trialDaysLeft };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const context = await authenticate.admin(request);
  const { billing, session } = context;
  const formData = await request.formData();
  const plan = formData.get("plan");
  if (!isPlanName(plan)) {
    return {
      message: "Choose one of the plans.",
      detail: null,
      setupHint: null,
    };
  }

  // A store that already used part of its trial (for example, it uninstalled
  // and reinstalled) only gets the days that are left.
  const trialDays = await getRemainingTrialDays(session.shop);

  try {
    // Sends the merchant to Shopify's own approval page. Shopify handles
    // upgrades and downgrades by replacing the current subscription.
    await billing.request({
      plan,
      isTest: await chargesAreTest(context),
      trialDays,
    });
  } catch (error) {
    // The redirect to Shopify's approval page is thrown as a Response.
    if (error instanceof Response) throw error;
    console.error("Billing request failed:", error);
    const problem = describeBillingError(error);
    // The setup hint is for the developer; merchants never hit it once the
    // app is published, so only show it on test billing.
    return { ...problem, setupHint: isBillingTest ? problem.setupHint : null };
  }
  return null;
};

type CompareRow =
  | { group: string }
  | { label: string; value: (plan: PlanName) => string | boolean };

const n = (value: number) => value.toLocaleString("en-US");
const all = () => true;

// Every value comes from plans.ts, so this table can't drift from billing.
const COMPARE_ROWS: CompareRow[] = [
  { label: "Products covered", value: () => "All" },
  { label: "Tracked prompts", value: (p) => n(PLAN_LIMITS[p].prompts) },
  { label: "AI assistants", value: (p) => n(PLAN_LIMITS[p].engines) },
  {
    label: "Model-only questions a month",
    value: (p) => n(PLAN_LIMITS[p].modelChecks),
  },
  {
    label: "Live web-search questions a month",
    value: (p) => n(PLAN_LIMITS[p].liveChecks),
  },
  {
    label: "AI product drafts a month",
    value: (p) => n(PLAN_LIMITS[p].aiDrafts),
  },
  {
    label: "Content drafts a month",
    value: (p) =>
      PLAN_LIMITS[p].contentDrafts ? n(PLAN_LIMITS[p].contentDrafts) : false,
  },
  { group: "AI visibility" },
  { label: "Visibility reporting", value: all },
  { label: "Brand Perception", value: all },
  { label: "Competitors and sources", value: all },
  { label: "Check now", value: all },
  {
    label: "Accuracy Guard (wrong prices and policies)",
    value: (p) => planHasFeature(p, "accuracy"),
  },
  {
    label: "Other markets and languages",
    value: (p) => planHasFeature(p, "markets"),
  },
  { group: "AI readiness" },
  { label: "AI Readiness score and fix list", value: all },
  { label: "Structured data (JSON-LD)", value: all },
  { label: "llms.txt, agents.md and robots.txt checks", value: all },
  { label: "IndexNow (Bing, Yandex and others)", value: all },
  { label: "AI product fixes with undo", value: all },
  { group: "Content and feeds" },
  { label: "Content studio", value: (p) => planHasFeature(p, "content") },
  {
    label: "ChatGPT product feed, CSV and issue report",
    value: (p) => planHasFeature(p, "feed"),
  },
  { group: "Traffic" },
  { label: "AI traffic and revenue by assistant", value: all },
];

const FAQ = [
  {
    q: "How does billing work?",
    a: "Shopify bills you for Gemi on your regular Shopify invoice. Gemi never sees your card details.",
  },
  {
    q: "What happens after the free trial?",
    a: `Your plan starts after ${TRIAL_DAYS} days. If you uninstall Gemi before then, you pay nothing.`,
  },
  {
    q: "What counts as a question?",
    a: "One tracked prompt asked of each AI assistant on your plan. Model-only questions use what the assistant already knows and run on a regular schedule. Live questions search the web, as shoppers see it today, and run when you add a prompt or press Check now: ChatGPT, Gemini and Perplexity search live, while Claude, Grok and Meta AI answer from what they know. Both reset on the 1st of each month.",
  },
  {
    q: "Can I change plans later?",
    a: "Yes, at any time. Shopify adjusts the charge for the rest of your billing cycle.",
  },
];

export default function Plans() {
  const { plans, currentPlan, trialDaysLeft } = useLoaderData<typeof loader>();
  const problem = useActionData<typeof action>();
  const navigation = useNavigation();
  const submittingPlan =
    navigation.state === "submitting" ? navigation.formData?.get("plan") : null;

  let intro: string;
  if (currentPlan) {
    intro = `You're on the ${currentPlan} plan. You can switch plans at any time.`;
  } else if (trialDaysLeft === TRIAL_DAYS) {
    intro = `Every plan starts with a ${TRIAL_DAYS}-day free trial. You won't be charged until it ends.`;
  } else if (trialDaysLeft && trialDaysLeft > 0) {
    intro = `You have ${trialDaysLeft} free trial ${trialDaysLeft === 1 ? "day" : "days"} left from your earlier trial.`;
  } else {
    intro = "Your free trial has been used. Choose a plan to keep using Gemi.";
  }

  const trialNote =
    trialDaysLeft && trialDaysLeft > 0
      ? `${trialDaysLeft}-day free trial · Cancel anytime`
      : "Billed every 30 days · Cancel anytime";

  return (
    <s-page heading="Plans" inlineSize="large">
      <div style={{ padding: "8px 0 4px" }}>
        <h1
          style={{
            margin: "0 0 6px",
            fontSize: 30,
            lineHeight: 1.2,
            fontWeight: 700,
            letterSpacing: "-0.02em",
          }}
        >
          Choose your plan
        </h1>
        <p
          style={{ margin: 0, fontSize: 16, lineHeight: 1.5, color: "#616161" }}
        >
          {intro}
        </p>
      </div>
      {problem ? (
        <s-banner tone="critical" heading={problem.message}>
          <s-stack direction="block" gap="small-200">
            {problem.detail ? (
              <s-paragraph>Shopify said: {problem.detail}</s-paragraph>
            ) : null}
            {problem.setupHint ? (
              <s-paragraph>{problem.setupHint}</s-paragraph>
            ) : null}
          </s-stack>
        </s-banner>
      ) : null}

      <s-query-container>
        <s-grid
          gridTemplateColumns="@container (inline-size > 760px) 1fr 1fr 1fr, 1fr"
          gap="base"
        >
          {plans.map((plan) => {
            const isCurrent = plan.name === currentPlan;
            return (
              <s-box
                key={plan.name}
                padding="large"
                background="base"
                border={isCurrent || plan.popular ? "large-100 base" : "base"}
                borderColor={isCurrent ? "strong" : "base"}
                borderRadius="large"
              >
                <s-stack direction="block" gap="base">
                  <s-stack
                    direction="inline"
                    gap="small-200"
                    alignItems="center"
                    justifyContent="space-between"
                  >
                    <span style={{ fontSize: 18, fontWeight: 650 }}>
                      {plan.name}
                    </span>
                    {isCurrent ? (
                      <s-badge tone="success">Current plan</s-badge>
                    ) : plan.popular ? (
                      <s-badge tone="info">Most popular</s-badge>
                    ) : null}
                  </s-stack>

                  <div>
                    <span
                      style={{
                        fontSize: 36,
                        fontWeight: 700,
                        lineHeight: 1.1,
                        letterSpacing: "-0.02em",
                      }}
                    >
                      ${plan.priceUsd}
                    </span>
                    <span style={{ fontSize: 14, color: "#616161" }}>
                      {" "}
                      USD / month
                    </span>
                  </div>

                  <div
                    style={{ fontSize: 14, color: "#616161", minHeight: 42 }}
                  >
                    {plan.summary}
                  </div>

                  <Form method="post">
                    <input type="hidden" name="plan" value={plan.name} />
                    <s-stack direction="block" gap="small-200">
                      <s-button
                        type="submit"
                        inlineSize="fill"
                        variant={isCurrent ? "secondary" : "primary"}
                        disabled={isCurrent}
                        loading={submittingPlan === plan.name}
                      >
                        {isCurrent
                          ? "Your current plan"
                          : `Choose ${plan.name}`}
                      </s-button>
                      {!isCurrent ? (
                        <s-text color="subdued">{trialNote}</s-text>
                      ) : null}
                    </s-stack>
                  </Form>

                  <s-divider />

                  <ul
                    style={{
                      listStyle: "none",
                      margin: 0,
                      padding: 0,
                      display: "grid",
                      gap: 10,
                    }}
                  >
                    {plan.features.map((feature) => (
                      <li
                        key={feature.text}
                        style={{
                          display: "grid",
                          gridTemplateColumns: "20px 1fr",
                          gap: 8,
                          alignItems: "start",
                          fontSize: 14,
                          lineHeight: 1.45,
                          color: feature.comingSoon ? "#616161" : "#303030",
                        }}
                      >
                        <s-icon
                          type={feature.comingSoon ? "clock" : "check"}
                          tone={feature.comingSoon ? undefined : "success"}
                        />
                        <span>
                          {feature.text}
                          {feature.comingSoon ? " (coming soon)" : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </s-stack>
              </s-box>
            );
          })}
        </s-grid>
      </s-query-container>

      <s-section heading="Compare plans">
        <s-table>
          <s-table-header-row>
            <s-table-header>Feature</s-table-header>
            {PLAN_NAMES.map((name) => (
              <s-table-header key={name}>{name}</s-table-header>
            ))}
          </s-table-header-row>
          <s-table-body>
            {COMPARE_ROWS.map((row) =>
              "group" in row ? (
                <s-table-row key={row.group}>
                  <s-table-cell>
                    <s-text type="strong">{row.group}</s-text>
                  </s-table-cell>
                  {PLAN_NAMES.map((name) => (
                    <s-table-cell key={name} />
                  ))}
                </s-table-row>
              ) : (
                <s-table-row key={row.label}>
                  <s-table-cell>{row.label}</s-table-cell>
                  {PLAN_NAMES.map((name) => {
                    const value = row.value(name);
                    return (
                      <s-table-cell key={name}>
                        {value === true ? (
                          <s-icon type="check" tone="success" />
                        ) : value === false ? (
                          <s-text color="subdued">—</s-text>
                        ) : (
                          value
                        )}
                      </s-table-cell>
                    );
                  })}
                </s-table-row>
              ),
            )}
          </s-table-body>
        </s-table>
        <s-text color="subdued">
          Monthly limits reset on the 1st of each month. All charges are billed
          in USD through Shopify.
        </s-text>
      </s-section>

      <s-section heading="Questions">
        <s-stack direction="block" gap="base">
          {FAQ.map((item) => (
            <s-stack key={item.q} direction="block" gap="small-300">
              <s-text type="strong">{item.q}</s-text>
              <s-text color="subdued">{item.a}</s-text>
            </s-stack>
          ))}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
