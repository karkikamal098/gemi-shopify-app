import { useEffect } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import {
  Form,
  useLoaderData,
  useNavigate,
  useNavigation,
  useRevalidator,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { PageHeader, SectionTitle } from "../components/page";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { getActivePlan } from "../lib/billing.server";
import { ensureInitialSync, latestSync } from "../lib/catalog/sync.server";
import { enqueueStoreCheck } from "../lib/queue.server";
import { getReadiness } from "../lib/readiness/score.server";
import { trafficSummary } from "../lib/ai-traffic.server";
import { AI_SOURCES, isAiSource } from "../lib/ai-sources";
import { activateSchemaEmbedUrl } from "../lib/admin-links";
import { fieldForCheck } from "../lib/fixes/fixes";
import { aiDraftsAvailable } from "../lib/ai/text.server";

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
      select: {
        indexNowSubmitted: true,
        indexNowLastStatus: true,
        indexNowLastSubmitAt: true,
        setupDoneAt: true,
        setupSkippedAt: true,
      },
    }),
    db.storeCheck.findUnique({
      where: { shop },
      select: {
        schemaEmbedEnabled: true,
        themeProductSchema: true,
        indexNowKeyReachable: true,
        passwordProtected: true,
      },
    }),
    trafficSummary(shop, 30),
  ]);

  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    aiAvailable: aiDraftsAvailable(),
    setupOpen: Boolean(shopRow && !shopRow.setupDoneAt),
    // First visit after choosing a plan: the setup flow comes first. This is
    // a client-side navigation: a server redirect on the app's first load
    // inside Shopify admin doesn't keep the embedded app on its own page.
    startSetup: Boolean(
      shopRow && !shopRow.setupDoneAt && !shopRow.setupSkippedAt,
    ),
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

const ICONS: Record<
  StepStatus,
  "check-circle-filled" | "circle-dashed" | "clock" | "alert-circle"
> = {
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
      <s-icon
        type={ICONS[status]}
        tone={status === "failed" ? "critical" : undefined}
      />
      <s-stack direction="block" gap="small-300">
        <s-text type="strong">{title}</s-text>
        <s-text color="subdued">{description}</s-text>
      </s-stack>
    </s-stack>
  );
}

type LoaderData = Awaited<ReturnType<typeof loader>>;

function catalogStep(
  sync: LoaderData["sync"],
  productCount: number,
): { status: StepStatus; description: string } {
  if (!sync)
    return { status: "running", description: "Starting your catalog scan…" };
  if (sync.status === "RUNNING") {
    return {
      status: "running",
      description: sync.objectCount
        ? `Reading your catalog… ${sync.objectCount.toLocaleString()} items read so far.`
        : "Reading your catalog… This can take a few minutes for large stores.",
    };
  }
  if (sync.status === "PROCESSING")
    return { status: "running", description: "Saving your products…" };
  if (sync.status === "FAILED") {
    return {
      status: "failed",
      description:
        "The catalog scan didn't finish. Gemi will retry automatically.",
    };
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
  const navigate = useNavigate();
  useEffect(() => {
    if (data.startSetup) navigate("/app/setup", { replace: true });
  }, [data.startSetup, navigate]);
  const {
    apiKey,
    aiAvailable,
    plan,
    readiness,
    sync,
    indexNow,
    schemaEmbedEnabled,
    themeProductSchema,
    traffic,
  } = data;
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
      title:
        issue.key === "schema-embed" ? "Turn on structured data" : issue.title,
      detail: issue.howToFix,
      badge: issue.severity === "critical" ? "Critical" : "Store setup",
      tone:
        issue.severity === "critical"
          ? ("critical" as const)
          : ("warning" as const),
      href:
        issue.key === "schema-embed"
          ? activateSchemaEmbedUrl(apiKey)
          : undefined,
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
    embedDescription =
      "Off. Use the 'Turn on structured data' fix above, then click Save in the theme editor.";
  }

  let indexNowDescription =
    "Changed products are sent to Bing and other IndexNow engines within minutes.";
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

  const totals = traffic.reduce(
    (sum, t) => ({
      visits: sum.visits + t.visits,
      orders: sum.orders + t.orders,
      revenue: sum.revenue + t.revenue,
    }),
    { visits: 0, orders: 0, revenue: 0 },
  );
  const currency = traffic.find((t) => t.currency)?.currency ?? null;
  const money = (value: number) =>
    value.toLocaleString(
      undefined,
      currency ? { style: "currency", currency } : { maximumFractionDigits: 2 },
    );
  const openFixes =
    readiness.storeIssues.length + readiness.productIssues.length;

  const steps = [
    {
      title: "Plan",
      description: plan ? `${plan} plan is active.` : "No active plan.",
      status: (plan ? "done" : "pending") as StepStatus,
    },
    {
      title: "Catalog scan",
      description: catalog.description,
      status: catalog.status,
    },
    {
      title: "Structured data",
      description: embedDescription,
      status: embedStatus,
    },
    {
      title: "Instant indexing (IndexNow)",
      description: indexNowDescription,
      status: indexNowStatus,
    },
  ];
  const stepsDone = steps.filter((step) => step.status === "done").length;
  const setupComplete = stepsDone === steps.length;

  // On the way to setup: show nothing for that moment, so Home's own layout
  // doesn't flash before the setup page.
  if (data.startSetup) {
    return (
      <s-page heading="Gemi">
        <s-stack direction="inline" justifyContent="center" padding="large">
          <s-spinner accessibilityLabel="Opening setup" />
        </s-stack>
      </s-page>
    );
  }

  return (
    <s-page heading="Gemi">
      <PageHeader
        title="Home"
        lead={"How ready your store is for AI search, and what to fix first."}
      />
      <s-button slot="primary-action" href="/app/fixes">
        See all fixes
      </s-button>

      {data.setupOpen ? (
        <s-banner tone="info" heading="Finish setting up Gemi">
          Choose your market, review your store profile and pick the questions
          to track. It takes about two minutes.{" "}
          <s-link href="/app/setup">Continue setup</s-link>
        </s-banner>
      ) : null}

      {!setupComplete ? (
        <s-section
          heading={`Get set up (${stepsDone} of ${steps.length} done)`}
        >
          <s-stack direction="block" gap="base">
            <s-progress
              value={stepsDone}
              max={steps.length}
              accessibilityLabel="Setup progress"
            />
            {steps.map((step) => (
              <SetupStep
                key={step.title}
                title={step.title}
                description={step.description}
                status={step.status}
              />
            ))}
            <s-stack direction="inline" gap="base" alignItems="center">
              <Form method="post">
                <s-button type="submit" loading={checking}>
                  Check again
                </s-button>
              </Form>
              {readiness.storeCheckedAt ? (
                <s-text color="subdued">
                  Last checked{" "}
                  {new Date(readiness.storeCheckedAt).toLocaleString()}
                </s-text>
              ) : null}
            </s-stack>
          </s-stack>
        </s-section>
      ) : null}

      <s-query-container>
        <s-grid
          gridTemplateColumns="@container (inline-size > 760px) 2fr 1fr 1fr 1fr, 1fr 1fr"
          gap="base"
        >
          <s-box
            padding="base"
            background="base"
            border="base"
            borderRadius="large"
          >
            <s-stack direction="block" gap="small-200">
              <s-text color="subdued">AI Readiness</s-text>
              {readiness.score === null ? (
                <s-text color="subdued">
                  Appears after the first catalog scan
                </s-text>
              ) : (
                <>
                  <s-stack
                    direction="inline"
                    gap="small-200"
                    alignItems="center"
                  >
                    <s-text type="strong">
                      <span
                        style={{
                          fontSize: "1.75rem",
                          fontWeight: 650,
                          lineHeight: 1.15,
                        }}
                      >
                        {readiness.score}
                      </span>
                    </s-text>
                    <s-text color="subdued">/ 100</s-text>
                    <s-badge tone={scoreTone(readiness.score)}>
                      {readiness.score >= 80
                        ? "Good"
                        : readiness.score >= 50
                          ? "Needs work"
                          : "Poor"}
                    </s-badge>
                  </s-stack>
                  <s-progress
                    value={readiness.score}
                    max={100}
                    tone={scoreTone(readiness.score)}
                    accessibilityLabel="AI Readiness score"
                  />
                </>
              )}
            </s-stack>
          </s-box>
          <Stat
            label="Products scanned"
            value={readiness.productCount.toLocaleString()}
          />
          <Stat label="Open fixes" value={openFixes.toLocaleString()} />
          <Stat
            label="AI visits (30 days)"
            value={totals.visits.toLocaleString()}
          />
        </s-grid>
      </s-query-container>

      <s-section>
        <SectionTitle>Top fixes</SectionTitle>
        {topFixes.length === 0 ? (
          <s-stack direction="inline" gap="small-200" alignItems="center">
            {readiness.score === null ? null : (
              <s-icon type="check-circle-filled" tone="success" />
            )}
            <s-text color="subdued">
              {readiness.score === null
                ? "Fixes appear after the first scan."
                : "No issues found. Nice work."}
            </s-text>
          </s-stack>
        ) : (
          <s-stack direction="block" gap="none">
            {topFixes.map((fix, index) => (
              <s-box key={fix.key} paddingBlock="small-100">
                {index > 0 ? <s-divider /> : null}
                <s-box paddingBlockStart={index > 0 ? "base" : "none"}>
                  <s-stack
                    direction="inline"
                    gap="base"
                    alignItems="center"
                    justifyContent="space-between"
                  >
                    <s-stack direction="block" gap="small-300">
                      <s-stack
                        direction="inline"
                        gap="small-200"
                        alignItems="center"
                      >
                        <s-text type="strong">{fix.title}</s-text>
                        <s-badge tone={fix.tone}>{fix.badge}</s-badge>
                      </s-stack>
                      <s-text color="subdued">{fix.detail}</s-text>
                    </s-stack>
                    {fix.href ? (
                      <s-button
                        href={fix.href}
                        variant={
                          fix.badge === "Products" ? "secondary" : "primary"
                        }
                      >
                        {fix.key === "schema-embed"
                          ? "Turn on"
                          : aiAvailable && fieldForCheck(fix.key)
                            ? "Fix with AI"
                            : "View products"}
                      </s-button>
                    ) : null}
                  </s-stack>
                </s-box>
              </s-box>
            ))}
          </s-stack>
        )}
      </s-section>

      <s-section>
        <SectionTitle>Shoppers from AI assistants (last 30 days)</SectionTitle>
        {traffic.length === 0 ? (
          <s-stack direction="block" gap="small-200" alignItems="center">
            <s-icon type="chart-vertical" />
            <s-text type="strong">No AI visits yet</s-text>
            <s-text color="subdued">
              Gemi counts shoppers who arrive from ChatGPT, Perplexity, Gemini,
              Copilot, Claude and others, and the orders they place within 30
              days.
            </s-text>
          </s-stack>
        ) : (
          <s-stack direction="block" gap="base">
            <s-query-container>
              <s-grid
                gridTemplateColumns="@container (inline-size > 500px) 1fr 1fr 1fr, 1fr"
                gap="base"
              >
                <Stat label="Visits" value={totals.visits.toLocaleString()} />
                <Stat label="Orders" value={totals.orders.toLocaleString()} />
                <Stat label="Revenue" value={money(totals.revenue)} />
              </s-grid>
            </s-query-container>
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
                      {t.revenue.toLocaleString(undefined, {
                        style: t.currency ? "currency" : "decimal",
                        currency: t.currency ?? undefined,
                      })}
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          </s-stack>
        )}
      </s-section>

      {setupComplete ? (
        <s-section>
          <s-stack
            direction="inline"
            gap="base"
            alignItems="center"
            justifyContent="space-between"
          >
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-icon type="check-circle-filled" tone="success" />
              <s-text>
                Setup complete. Gemi keeps your catalog, structured data and
                indexing up to date.
              </s-text>
            </s-stack>
            <Form method="post">
              <s-button type="submit" variant="tertiary" loading={checking}>
                Check again
              </s-button>
            </Form>
          </s-stack>
        </s-section>
      ) : null}
    </s-page>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <s-box padding="base" background="base" border="base" borderRadius="large">
      <s-stack direction="block" gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-text type="strong">
          <span
            style={{ fontSize: "1.5rem", fontWeight: 650, lineHeight: 1.2 }}
          >
            {value}
          </span>
        </s-text>
      </s-stack>
    </s-box>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
