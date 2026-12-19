import { useEffect } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { getActivePlan } from "../lib/billing.server";
import { ensureInitialSync, latestSync } from "../lib/catalog/sync.server";

// Home page. Built for Shopify asks the home page to show whether the app is
// set up and working. All data here comes from Gemi's own database, never a
// live Shopify call, so the page stays fast (checklist item 12).
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const admin = await authenticate.admin(request);
  const shop = admin.session.shop;
  const plan = await getActivePlan(admin); // cached; the parent route already checked it

  try {
    await ensureInitialSync(shop); // first visit after subscribing starts the scan
  } catch (error) {
    // The queue being down must not break the page; the nightly job retries.
    console.error("Could not queue initial catalog sync:", error);
  }

  const [sync, productCount] = await Promise.all([
    latestSync(shop),
    db.product.count({ where: { shop } }),
  ]);

  return {
    plan,
    productCount,
    sync: sync
      ? {
          status: sync.status,
          objectCount: sync.objectCount,
          finishedAt: sync.finishedAt?.toISOString() ?? null,
          error: sync.error,
        }
      : null,
  };
};

type StepStatus = "done" | "pending" | "running" | "failed";

const ICONS: Record<StepStatus, "check-circle-filled" | "circle-dashed" | "clock" | "alert-circle"> = {
  done: "check-circle-filled",
  pending: "circle-dashed",
  running: "clock",
  failed: "alert-circle",
};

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
      <s-icon type={ICONS[status]} tone={status === "failed" ? "critical" : undefined} />
      <s-stack direction="block" gap="small-300">
        <s-text type="strong">{title}</s-text>
        <s-text color="subdued">{description}</s-text>
      </s-stack>
    </s-stack>
  );
}

function catalogStep(
  sync: Awaited<ReturnType<typeof loader>>["sync"],
  productCount: number,
): { status: StepStatus; description: string } {
  if (!sync) {
    return { status: "running", description: "Starting your catalog scan…" };
  }
  if (sync.status === "RUNNING") {
    return {
      status: "running",
      description: sync.objectCount
        ? `Reading your catalog… ${sync.objectCount.toLocaleString()} items read so far.`
        : "Reading your catalog… This can take a few minutes for large stores.",
    };
  }
  if (sync.status === "PROCESSING") {
    return { status: "running", description: "Saving your products…" };
  }
  if (sync.status === "FAILED") {
    return {
      status: "failed",
      description: "The catalog scan didn't finish. Gemi will retry automatically.",
    };
  }
  const when = sync.finishedAt ? new Date(sync.finishedAt).toLocaleString() : "";
  return {
    status: "done",
    description: `${productCount.toLocaleString()} active ${productCount === 1 ? "product" : "products"} scanned${when ? `, last full scan ${when}` : ""}. Changes sync automatically.`,
  };
}

export default function Index() {
  const { plan, sync, productCount } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const catalog = catalogStep(sync, productCount);

  // While the scan runs, refresh the page data every 5 seconds.
  useEffect(() => {
    if (catalog.status !== "running") return;
    const timer = setInterval(() => {
      if (revalidator.state === "idle") revalidator.revalidate();
    }, 5000);
    return () => clearInterval(timer);
  }, [catalog.status, revalidator]);

  return (
    <s-page heading="Gemi">
      <s-section heading="Setup">
        <s-stack direction="block" gap="base">
          <SetupStep
            title="Plan"
            description={plan ? `${plan} plan is active.` : "No active plan."}
            status={plan ? "done" : "pending"}
          />
          <SetupStep title="Catalog scan" description={catalog.description} status={catalog.status} />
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
