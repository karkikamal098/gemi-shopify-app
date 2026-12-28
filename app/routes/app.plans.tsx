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
import { PLANS, TRIAL_DAYS, isPlanName } from "../lib/plans";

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
    <s-page heading="Plans">
      <s-paragraph>{intro}</s-paragraph>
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
                    <s-heading>{plan.name}</s-heading>
                    {isCurrent ? (
                      <s-badge tone="success">Current plan</s-badge>
                    ) : plan.popular ? (
                      <s-badge tone="info">Most popular</s-badge>
                    ) : null}
                  </s-stack>

                  <s-stack direction="inline" gap="small-300" alignItems="end">
                    <s-text type="strong">
                      <span
                        style={{
                          fontSize: "1.75rem",
                          fontWeight: 650,
                          lineHeight: 1.15,
                        }}
                      >
                        ${plan.priceUsd}
                      </span>
                    </s-text>
                    <s-text color="subdued">USD / month</s-text>
                  </s-stack>

                  <s-text color="subdued">{plan.summary}</s-text>

                  <Form method="post">
                    <input type="hidden" name="plan" value={plan.name} />
                    <s-stack direction="block" gap="small-200">
                      <s-button
                        type="submit"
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

                  <s-stack direction="block" gap="small-200">
                    {plan.features.map((feature) => (
                      <s-stack
                        key={feature.text}
                        direction="inline"
                        gap="small-200"
                        alignItems="start"
                      >
                        <s-icon
                          type={feature.comingSoon ? "clock" : "check"}
                          tone={feature.comingSoon ? undefined : "success"}
                          size="small"
                        />
                        <s-text
                          color={feature.comingSoon ? "subdued" : undefined}
                        >
                          {feature.text}
                          {feature.comingSoon ? " (coming soon)" : ""}
                        </s-text>
                      </s-stack>
                    ))}
                  </s-stack>
                </s-stack>
              </s-box>
            );
          })}
        </s-grid>
      </s-query-container>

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
