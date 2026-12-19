import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { getActivePlan } from "../lib/billing.server";

// Home page. Built for Shopify asks the home page to show whether the app is
// set up and working. Later steps add the AI Readiness score, AI traffic and
// the top fixes here.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const admin = await authenticate.admin(request);
  const plan = await getActivePlan(admin); // cached; the parent route already checked it
  return { plan, shop: admin.session.shop };
};

type StepStatus = "done" | "pending";

function SetupStep({
  title,
  description,
  status,
}: {
  title: string;
  description: string;
  status: StepStatus;
}) {
  return (
    <s-stack direction="inline" gap="base" alignItems="center">
      <s-icon type={status === "done" ? "check-circle-filled" : "circle-dashed"} />
      <s-stack direction="block" gap="small-300">
        <s-text type="strong">{title}</s-text>
        <s-text color="subdued">{description}</s-text>
      </s-stack>
    </s-stack>
  );
}

export default function Index() {
  const { plan } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Gemi">
      <s-section heading="Setup">
        <s-stack direction="block" gap="base">
          <SetupStep
            title="Plan"
            description={plan ? `${plan} plan is active.` : "No active plan."}
            status={plan ? "done" : "pending"}
          />
          <SetupStep
            title="Catalog scan"
            description="Gemi will read your products to build your AI Readiness score."
            status="pending"
          />
          <SetupStep
            title="Structured data"
            description="Turn on the Gemi app embed in your theme to add product schema."
            status="pending"
          />
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
