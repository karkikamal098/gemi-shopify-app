import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { getActivePlan } from "../lib/billing.server";
import { ensureInitialSync, latestSync } from "../lib/catalog/sync.server";
import { enqueueStoreCheck } from "../lib/queue.server";
import { getReadiness } from "../lib/readiness/score.server";
import { trafficSummary } from "../lib/ai-traffic.server";
import { AI_SOURCES, isAiSource } from "../lib/ai-sources";
import { activateSchemaEmbedUrl } from "../lib/admin-links";

// Home page: AI Readiness score, setup status and the top fixes.
// Everything comes from Gemi's own database (no live Shopify calls), so the
// page stays fast for the Built for Shopify speed targets.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const admin = await authenticate.admin(request);
  const shop = admin.session.shop;
  const plan = await getActivePlan(admin);

  try {
    await ensureInitialSync(shop);
  } catch (error) {
    console.error("Could not queue initial catalog sync:", error);
  }

  const [sync, readiness, shopRow, storeCheck, traffic] = await Promise.all([
    latestSync(shop),
    getReadiness(shop),
    db.shop.findUnique({
      where: { shop },
      select: { indexNowSubmitted: true, indexNowLastStatus: true, indexNowLastSubmitAt: true },
    }),
    db.storeCheck.findUnique({
      where: { shop },
      select: { schemaEmbedEnabled: true, themeProductSchema: true, indexNowKeyReachable: true, passwordProtected: true },
    }),
    trafficSummary(shop, 30),
  ]);

  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    plan,
    readiness,
    sync: sync
      ? {
          status: sync.status,
          objectCount: sync.objectCount,
          finishedAt: sync.finishedAt?.toISOString() ?? null,
        }
      : null,
    indexNow: {
      submitted: shopRow?.indexNowSubmitted ?? 0,
      lastStatus: shopRow?.indexNowLastStatus ?? null,
      lastSubmitAt: shopRow?.indexNowLastSubmitAt?.toISOString() ?? null,
      keyReachable: storeCheck?.indexNowKeyReachable ?? null,
    },
    schemaEmbedEnabled: storeCheck?.schemaEmbedEnabled ?? null,
    themeProductSchema: storeCheck?.themeProductSchema ?? null,
    passwordProtected: storeCheck?.passwordProtected ?? null,
    traffic: traffic.map((t) => ({
      ...t,
      label: isAiSource(t.source) ? AI_SOURCES[t.source] : t.source,
    })),
  };
};

// "Check again" button: re-run the store checks now.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  await enqueueStoreCheck(session.shop);
  return { queued: true };
};

type StepStatus = "done" | "pending" | "running" | "failed";

const ICONS: Record<StepStatus, "check-circle-filled" | "circle-dashed" | "clock" | "alert-circle"> = {
  done: "check-circle-filled",
  pending: "circle-dashed",
  running: "clock",
  failed: "alert-circle",
};

function SetupStep({ title, description, status }: { title: string; description: string; status: StepStatus }) {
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

type LoaderData = Awaited<ReturnType<typeof loader>>;

function catalogStep(sync: LoaderData["sync"], productCount: number): { status: StepStatus; description: string } {
  if (!sync) return { status: "running", description: "Starting your catalog scan…" };
  if (sync.status === "RUNNING") {
    return {
      status: "running",
      description: sync.objectCount
        ? `Reading your catalog… ${sync.objectCount.toLocaleString()} items read so far.`
        : "Reading your catalog… This can take a few minutes for large stores.",
    };
  }
  if (sync.status === "PROCESSING") return { status: "running", description: "Saving your products…" };
  if (sync.status === "FAILED") {
    return { status: "failed", description: "The catalog scan didn't finish. Gemi will retry automatically." };
  }
  return {
    status: "done",
    description: `${productCount.toLocaleString()} active ${productCount === 1 ? "product" : "products"} scanned. Changes sync automatically.`,
  };
}

function scoreTone(score: number): "success" | "warning" | "critical" {
  if (score >= 80) return "success";
  if (score >= 50) return "warning";
  return "critical";
}

export default function Index() {
  const data = useLoaderData<typeof loader>();
  const { apiKey, plan, readiness, sync, indexNow, schemaEmbedEnabled, themeProductSchema, traffic } = data;
  const revalidator = useRevalidator();
  const navigation = useNavigation();
  const catalog = catalogStep(sync, readiness.productCount);
  const checking = navigation.state === "submitting";

  // While the scan runs, refresh every 5 seconds.
  useEffect(() => {
    if (catalog.status !== "running") return;
    const timer = setInterval(() => {
      if (revalidator.state === "idle") revalidator.revalidate();
    }, 5000);
    return () => clearInterval(timer);
  }, [catalog.status, revalidator]);

  const topFixes = [
    ...readiness.storeIssues.map((issue) => ({
      key: issue.key,
      title: issue.key === "schema-embed" ? "Turn on structured data" : issue.title,
      detail: issue.howToFix,
      badge: issue.severity === "critical" ? "Critical" : "Store setup",
      tone: issue.severity === "critical" ? ("critical" as const) : ("warning" as const),
      href: issue.key === "schema-embed" ? activateSchemaEmbedUrl(apiKey) : undefined,
    })),
    ...readiness.productIssues.map((issue) => ({
      key: issue.key,
      title: issue.title,
      detail: `${issue.count.toLocaleString()} ${issue.count === 1 ? "product" : "products"} · costs about ${Math.max(1, Math.round(issue.impact))} points`,
      badge: "Products",
      tone: "info" as const,
      href: `/app/fixes/${issue.key}`,
    })),
  ].slice(0, 5);

  let embedDescription = "Checking…";
  let embedStatus: StepStatus = "pending";
  if (schemaEmbedEnabled === true) {
    embedStatus = "done";
    embedDescription = themeProductSchema
      ? "On. Your theme also adds its own product schema; Gemi's is more complete, so you can leave both on or turn off Product schema in the embed settings."
      : "On. Products, your brand and breadcrumbs have structured data.";
  } else if (schemaEmbedEnabled === false) {
    embedDescription = "Off. Use the 'Turn on structured data' fix above, then click Save in the theme editor.";
  }

  let indexNowDescription = "Changed products are sent to Bing and other IndexNow engines within minutes.";
  let indexNowStatus: StepStatus = indexNow.submitted > 0 ? "done" : "pending";
  if (data.passwordProtected) {
    indexNowDescription = "Paused while your store is password protected.";
  } else if (indexNow.keyReachable === false || indexNow.lastStatus === 403) {
    indexNowStatus = "failed";
    indexNowDescription =
      "Search engines can't verify Gemi's key. If you changed Gemi's app proxy URL in Settings › Apps, change it back to /apps/gemi.";
  } else if (indexNow.submitted > 0) {
    indexNowDescription = `${indexNow.submitted.toLocaleString()} page updates sent so far.`;
  }

  return (
    <s-page heading="Gemi">
      <s-section heading="AI Readiness">
        {readiness.score === null ? (
          <s-paragraph>Your score appears after the first catalog scan.</s-paragraph>
        ) : (
          <s-stack direction="block" gap="base">
            <s-stack direction="inline" gap="base" alignItems="center">
              <s-heading>{readiness.score} / 100</s-heading>
              <s-badge tone={scoreTone(readiness.score)}>
                {readiness.score >= 80 ? "Good" : readiness.score >= 50 ? "Needs work" : "Poor"}
              </s-badge>
            </s-stack>
            <s-progress value={readiness.score} max={100} tone={scoreTone(readiness.score)} accessibilityLabel="AI Readiness score" />
            <s-text color="subdued">
              How ready your store is to be understood and recommended by AI assistants. 60% product
              data, 40% store setup.
            </s-text>
          </s-stack>
        )}
      </s-section>

      <s-section heading="Top fixes">
        {topFixes.length === 0 ? (
          <s-paragraph>
            {readiness.score === null ? "Fixes appear after the first scan." : "No issues found. Nice work."}
          </s-paragraph>
        ) : (
          <s-stack direction="block" gap="base">
            {topFixes.map((fix) => (
              <s-stack key={fix.key} direction="inline" gap="base" alignItems="center">
                <s-badge tone={fix.tone}>{fix.badge}</s-badge>
                <s-stack direction="block" gap="small-300">
                  {fix.href ? <s-link href={fix.href}>{fix.title}</s-link> : <s-text type="strong">{fix.title}</s-text>}
                  <s-text color="subdued">{fix.detail}</s-text>
                </s-stack>
              </s-stack>
            ))}
            <s-link href="/app/fixes">See all fixes</s-link>
          </s-stack>
        )}
      </s-section>

      <s-section heading="Visitors from AI assistants (last 30 days)">
        {traffic.length === 0 ? (
          <s-paragraph>
            No visits from AI assistants yet. Gemi counts shoppers who arrive from ChatGPT, Perplexity, Gemini,
            Copilot, Claude and others, and the orders they place within 30 days.
          </s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Assistant</s-table-header>
              <s-table-header format="numeric">Visits</s-table-header>
              <s-table-header format="numeric">Orders</s-table-header>
              <s-table-header format="numeric">Revenue</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {traffic.map((t) => (
                <s-table-row key={t.source}>
                  <s-table-cell>{t.label}</s-table-cell>
                  <s-table-cell>{t.visits.toLocaleString()}</s-table-cell>
                  <s-table-cell>{t.orders.toLocaleString()}</s-table-cell>
                  <s-table-cell>
                    {t.revenue.toLocaleString(undefined, { style: t.currency ? "currency" : "decimal", currency: t.currency ?? undefined })}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading="Setup">
        <s-stack direction="block" gap="base">
          <SetupStep title="Plan" description={plan ? `${plan} plan is active.` : "No active plan."} status={plan ? "done" : "pending"} />
          <SetupStep title="Catalog scan" description={catalog.description} status={catalog.status} />
          <SetupStep title="Structured data" description={embedDescription} status={embedStatus} />
          <SetupStep title="Instant indexing (IndexNow)" description={indexNowDescription} status={indexNowStatus} />
          <Form method="post">
            <s-button type="submit" loading={checking}>
              Check again
            </s-button>
          </Form>
          {readiness.storeCheckedAt ? (
            <s-text color="subdued">Store last checked {new Date(readiness.storeCheckedAt).toLocaleString()}.</s-text>
          ) : null}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
