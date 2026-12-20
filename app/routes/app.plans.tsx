import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate, isBillingTest } from "../shopify.server";
import { getActivePlan } from "../lib/billing.server";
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
  const { billing, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const plan = formData.get("plan");
  if (!isPlanName(plan)) {
    return { error: "Choose one of the plans." };
  }

  // A store that already used part of its trial (for example, it uninstalled
  // and reinstalled) only gets the days that are left.
  const trialDays = await getRemainingTrialDays(session.shop);

  // Sends the merchant to Shopify's own approval page. Shopify handles
  // upgrades and downgrades by replacing the current subscription.
  await billing.request({ plan, isTest: isBillingTest, trialDays });
  return null;
};

export default function Plans() {
  const { plans, currentPlan, trialDaysLeft } = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const submittingPlan =
    navigation.state === "submitting" ? navigation.formData?.get("plan") : null;

  let intro: string;
  if (currentPlan) {
    intro = `You're on the ${currentPlan} plan. You can switch plans at any time; Shopify adjusts the charge.`;
  } else if (trialDaysLeft === TRIAL_DAYS) {
    intro = `Every plan starts with a ${TRIAL_DAYS}-day free trial. You won't be charged until it ends, and you can cancel any time by uninstalling the app.`;
  } else if (trialDaysLeft && trialDaysLeft > 0) {
    intro = `You have ${trialDaysLeft} free trial ${trialDaysLeft === 1 ? "day" : "days"} left from your earlier trial.`;
  } else {
    intro = "Your free trial has been used. Choose a plan to keep using Gemi.";
  }

  return (
    <s-page heading="Plans">
      <s-section>
        <s-paragraph>{intro}</s-paragraph>
      </s-section>

      <s-grid gridTemplateColumns="@container (inline-size > 700px) 1fr 1fr 1fr, 1fr" gap="base">
        {plans.map((plan) => {
          const isCurrent = plan.name === currentPlan;
          return (
            <s-section key={plan.name} heading={plan.name}>
              <s-stack direction="block" gap="base">
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-heading>${plan.priceUsd} / month</s-heading>
                  {isCurrent ? <s-badge tone="success">Current plan</s-badge> : null}
                </s-stack>
                <s-paragraph>{plan.summary}</s-paragraph>
                <s-unordered-list>
                  {plan.features.map((feature) => (
                    <s-list-item key={feature.text}>
                      {feature.text}
                      {feature.comingSoon ? (
                        <>
                          {" "}
                          <s-badge>Coming soon</s-badge>
                        </>
                      ) : null}
                    </s-list-item>
                  ))}
                </s-unordered-list>
                <Form method="post">
                  <input type="hidden" name="plan" value={plan.name} />
                  <s-button
                    type="submit"
                    variant={isCurrent ? "secondary" : "primary"}
                    disabled={isCurrent}
                    loading={submittingPlan === plan.name}
                  >
                    {isCurrent ? "Current plan" : `Choose ${plan.name}`}
                  </s-button>
                </Form>
              </s-stack>
            </s-section>
          );
        })}
      </s-grid>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
