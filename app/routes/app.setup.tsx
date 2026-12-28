import { useEffect, type ReactNode } from "react";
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
  useRevalidator,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { textProvider } from "../lib/ai/text.server";
import { COUNTRIES, LANGUAGES } from "../lib/markets";
import {
  PROFILE_SECTIONS,
  SCAN_STEPS,
  cleanSections,
  initialScan,
  scanPercent,
  type ProfileSections,
  type ScanState,
  type StepState,
} from "../lib/setup/profile";
import { profileFor, startProfile } from "../lib/setup/profile.server";
import {
  addPrompt,
  addStarterPrompts,
  limitsFor,
} from "../lib/visibility/visibility.server";

// First-run setup in 4 steps: main market, store scan, store profile, and the
// questions to track. "Finish later" leaves it; Home offers to come back.

// Page heading and one-line lead for each step.
const HEADINGS = [
  {
    title: "Language and markets",
    lead: "Tell Gemi who your shoppers are, so it asks AI assistants what they would ask.",
  },
  {
    title: "Store scan",
    lead: "Gemi reads your store to understand what you sell and how you describe it.",
  },
  {
    title: "Your store profile",
    lead: "Five short answers about your business. Fix anything that's wrong.",
  },
  {
    title: "Questions to track",
    lead: "Gemi checks whether AI assistants name your store when shoppers ask these.",
  },
];

const STEPS = [
  { title: "Markets", detail: "Language and country" },
  { title: "Store scan", detail: "Gemi reads your store" },
  { title: "Your profile", detail: "Review 5 short sections" },
  { title: "Questions", detail: "Choose what to track" },
];

function stepFrom(value: string | null, fallback: number) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : fallback;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);

  const [shopRow, limits, profile, tracked] = await Promise.all([
    db.shop.findUnique({
      where: { shop },
      select: { language: true, country: true, brandNames: true },
    }),
    limitsFor(shop),
    profileFor(shop),
    db.trackedPrompt.count({ where: { shop, active: true } }),
  ]);
  const step = stepFrom(url.searchParams.get("step"), profile ? 2 : 1);
  if (step >= 2 && !profile) await startProfile(shop);

  return {
    step,
    storeName: shopRow?.brandNames?.[0] ?? shop.replace(".myshopify.com", ""),
    language: shopRow?.language ?? "en",
    country: shopRow?.country ?? "",
    countries: Object.entries(COUNTRIES).sort((a, b) =>
      a[1].localeCompare(b[1]),
    ),
    languages: Object.entries(LANGUAGES).sort((a, b) =>
      a[1].localeCompare(b[1]),
    ),
    profileStatus: profile?.status ?? "SCANNING",
    scan: ((profile?.scan as ScanState | null) ?? initialScan()) as ScanState,
    sections: (profile?.sections as ProfileSections | null) ?? null,
    questions: profile?.questions ?? [],
    aiAvailable: textProvider() !== null,
    slots: Math.max(0, (limits?.prompts ?? 0) - tracked),
    tracked,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const admin = await authenticate.admin(request);
  const shop = admin.session.shop;
  const form = await request.formData();
  const intent = String(form.get("intent"));

  if (intent === "markets") {
    const language = String(form.get("language") ?? "");
    const country = String(form.get("country") ?? "");
    await db.shop.update({
      where: { shop },
      data: {
        language: language in LANGUAGES ? language : "en",
        country: country in COUNTRIES ? country : null,
      },
    });
    await startProfile(shop);
    throw admin.redirect("/app/setup?step=2");
  }
  if (intent === "rescan") {
    await startProfile(shop);
    throw admin.redirect("/app/setup?step=2");
  }
  if (intent === "profile") {
    const sections = cleanSections(Object.fromEntries(form));
    await db.storeProfile.upsert({
      where: { shop },
      create: {
        shop,
        status: "READY",
        scan: initialScan() as unknown as object,
        sections: sections as unknown as object,
        questions: [],
      },
      update: { sections: sections as unknown as object },
    });
    throw admin.redirect("/app/setup?step=4");
  }
  if (intent === "track") {
    const picked = [
      ...form.getAll("question").map(String),
      String(form.get("own") ?? ""),
    ]
      .map((q) => q.trim())
      .filter(Boolean);
    const errors: string[] = [];
    for (const text of [...new Set(picked)]) {
      const result = await addPrompt(shop, text);
      if (!result.ok) errors.push(result.error);
    }
    await db.shop.update({
      where: { shop },
      data: { setupDoneAt: new Date() },
    });
    if (errors.length && errors.length === picked.length)
      return { error: errors[0] };
    throw admin.redirect("/app/visibility");
  }
  if (intent === "later") {
    await db.shop.update({
      where: { shop },
      data: { setupSkippedAt: new Date() },
    });
    // Track a few suggested questions anyway, so results still come in.
    await addStarterPrompts(shop);
    throw admin.redirect("/app");
  }
  return { error: "Unknown action." };
};

// ---------------------------------------------------------------------------

// Type scale (Polaris uses Inter): 13 / 14 / 16 / 20 / 28 px, two weights
// for text (450 body, 650 headings), 1.5 line height for reading, 1.2 for
// headings, and lines kept under ~70 characters.
const ink = "#1a1a1a";
const muted = "#616161";
const line = "#e3e3e3";
const accent = "#e8590c"; // Gemi orange: the current step only

// Shopify admin's own typeface (Inter, loaded in root.tsx), as Polaris and
// Built for Shopify expect.
const display =
  "Inter, -apple-system, BlinkMacSystemFont, 'San Francisco', 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif";

const T = {
  pageTitle: {
    fontFamily: display,
    fontSize: "1.75rem",
    lineHeight: 1.2,
    fontWeight: 650,
    letterSpacing: "-0.02em",
    color: ink,
    margin: 0,
  },
  sectionTitle: {
    fontFamily: display,
    fontSize: "1.25rem",
    lineHeight: 1.3,
    fontWeight: 650,
    letterSpacing: "-0.015em",
    color: ink,
    margin: 0,
  },
  lead: {
    fontSize: "1rem",
    lineHeight: 1.5,
    color: muted,
    maxWidth: "62ch",
    margin: 0,
  },
  body: { fontSize: "0.875rem", lineHeight: 1.5, color: ink },
  label: { fontSize: "0.875rem", lineHeight: 1.4, fontWeight: 650, color: ink },
  caption: { fontSize: "0.8125rem", lineHeight: 1.4, color: muted },
  figure: {
    fontFamily: display,
    fontSize: "1.75rem",
    lineHeight: 1,
    fontWeight: 650,
    fontVariantNumeric: "tabular-nums" as const,
    color: ink,
  },
};

function Stepper({ current }: { current: number }) {
  return (
    <s-box padding="base" background="base" border="base" borderRadius="large">
      <s-query-container>
        <s-grid
          gridTemplateColumns="@container (inline-size > 640px) 1fr 1fr 1fr 1fr, 1fr 1fr"
          gap="base"
        >
          {STEPS.map((s, index) => {
            const n = index + 1;
            const done = n < current;
            const active = n === current;
            return (
              <div key={s.title} aria-current={active ? "step" : undefined}>
                <div
                  style={{
                    height: 4,
                    borderRadius: 999,
                    marginBottom: 12,
                    background: done ? "#29845a" : active ? accent : line,
                  }}
                />
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <div
                    aria-hidden="true"
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: "50%",
                      display: "grid",
                      placeItems: "center",
                      flexShrink: 0,
                      fontSize: "0.8125rem",
                      fontWeight: 650,
                      background: done ? "#cdfee1" : active ? accent : "#fff",
                      color: done ? "#0c5132" : active ? "#fff" : muted,
                      border: done || active ? "none" : `1px solid ${line}`,
                    }}
                  >
                    {done ? "✓" : n}
                  </div>
                  <div>
                    <div
                      style={{
                        ...T.label,
                        color: done || active ? ink : muted,
                      }}
                    >
                      {s.title}
                    </div>
                    <div style={T.caption}>{s.detail}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </s-grid>
      </s-query-container>
    </s-box>
  );
}

function Card({
  title,
  intro,
  children,
}: {
  title: string;
  intro: string;
  children: ReactNode;
}) {
  return (
    <s-section>
      <div style={{ display: "grid", gap: 16 }}>
        <div style={{ display: "grid", gap: 6 }}>
          <h2 style={T.sectionTitle}>{title}</h2>
          <p style={{ ...T.body, color: muted, maxWidth: "70ch", margin: 0 }}>
            {intro}
          </p>
        </div>
        {children}
      </div>
    </s-section>
  );
}

const BADGE: Record<
  StepState,
  { label: string; tone?: "success" | "warning" | "info" }
> = {
  done: { label: "Done", tone: "success" },
  running: { label: "In progress", tone: "info" },
  pending: { label: "Waiting" },
  unavailable: { label: "Unavailable", tone: "warning" },
};

function ScanRow({
  label,
  detail,
  state,
  first,
}: {
  label: string;
  detail: string;
  state: StepState;
  first: boolean;
}) {
  const icon =
    state === "done"
      ? "✓"
      : state === "unavailable"
        ? "!"
        : state === "running"
          ? "…"
          : "";
  return (
    <div
      role="listitem"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        padding: "10px 12px",
        borderTop: first ? "none" : `1px solid ${line}`,
        background: state === "running" ? "#f7f7f7" : "#fff",
      }}
    >
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <div
          aria-hidden="true"
          style={{
            width: 22,
            height: 22,
            borderRadius: "50%",
            display: "grid",
            placeItems: "center",
            flexShrink: 0,
            fontSize: "0.75rem",
            fontWeight: 650,
            background:
              state === "done"
                ? "#cdfee1"
                : state === "unavailable"
                  ? "#fff1d6"
                  : "#f1f1f1",
            color: state === "unavailable" ? "#8a6116" : "#0c5132",
          }}
        >
          {icon}
        </div>
        <div>
          <div style={{ ...T.label, color: state === "pending" ? muted : ink }}>
            {label}
          </div>
          <div style={T.caption}>{detail}</div>
        </div>
      </div>
      <s-badge tone={BADGE[state].tone}>{BADGE[state].label}</s-badge>
    </div>
  );
}

export default function Setup() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const revalidator = useRevalidator();
  const { step } = data;
  const scanning = step === 2 && data.profileStatus === "SCANNING";

  // Step 2: refresh every 3 seconds while the scan runs.
  useEffect(() => {
    if (!scanning) return;
    const timer = setInterval(() => {
      if (revalidator.state === "idle") revalidator.revalidate();
    }, 3000);
    return () => clearInterval(timer);
  }, [scanning, revalidator]);

  const percent = scanPercent(data.scan);
  const preselect = Math.min(data.slots, 5);

  return (
    <s-page heading={STEPS[step - 1].title}>
      <s-stack direction="block" gap="base">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 16,
            margin: "4px 0 4px",
          }}
        >
          <div style={{ display: "grid", gap: 6 }}>
            <div style={{ ...T.caption, fontWeight: 650 }}>
              Step {step} of 4
            </div>
            <h1 style={T.pageTitle}>{HEADINGS[step - 1].title}</h1>
            <p style={T.lead}>{HEADINGS[step - 1].lead}</p>
          </div>
          <Form method="post">
            <input type="hidden" name="intent" value="later" />
            <button
              type="submit"
              disabled={busy}
              style={{
                ...T.body,
                fontFamily: "inherit",
                fontWeight: 550,
                color: "#005bd3",
                background: "none",
                border: "none",
                padding: "4px 0",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Finish later
            </button>
          </Form>
        </div>

        <Stepper current={step} />

        {actionData?.error ? (
          <s-banner tone="critical">{actionData.error}</s-banner>
        ) : null}

        {step === 1 ? (
          <Card
            title="Where do your shoppers buy?"
            intro="Gemi asks AI assistants questions the way a shopper in this country would, in this language."
          >
            <Form method="post">
              <input type="hidden" name="intent" value="markets" />
              <s-stack direction="block" gap="base">
                <s-box padding="base" background="subdued" borderRadius="large">
                  <s-query-container>
                    <s-grid
                      gridTemplateColumns="@container (inline-size > 560px) 1fr 1fr, 1fr"
                      gap="base"
                    >
                      <s-select
                        name="language"
                        label="Language"
                        value={data.language}
                      >
                        {data.languages.map(([code, name]) => (
                          <s-option key={code} value={code}>
                            {name}
                          </s-option>
                        ))}
                      </s-select>
                      <s-select
                        name="country"
                        label="Main selling country"
                        value={data.country}
                      >
                        <s-option value="">Worldwide</s-option>
                        {data.countries.map(([code, name]) => (
                          <s-option key={code} value={code}>
                            {name}
                          </s-option>
                        ))}
                      </s-select>
                    </s-grid>
                  </s-query-container>
                </s-box>
                <s-text color="subdued">
                  On Pro you can also track questions in other countries and
                  languages.
                </s-text>
                <s-stack direction="inline" justifyContent="end">
                  <s-button type="submit" variant="primary" loading={busy}>
                    Analyze my store
                  </s-button>
                </s-stack>
              </s-stack>
            </Form>
          </Card>
        ) : null}

        {step === 2 ? (
          <Card
            title="Reading your store"
            intro="Products, collections, pages and your homepage. Large catalogs take a few minutes; you can leave this page open."
          >
            <s-stack direction="block" gap="base">
              <s-stack
                direction="inline"
                justifyContent="space-between"
                alignItems="center"
              >
                <div>
                  <div style={T.label}>
                    {data.profileStatus === "READY"
                      ? `${data.storeName} is ready`
                      : `Analyzing ${data.storeName}`}
                  </div>
                  <div style={T.caption}>
                    Turning your products and content into a profile of your
                    business.
                  </div>
                </div>
                <span style={T.figure}>{percent}%</span>
              </s-stack>
              <s-progress
                value={percent}
                max={100}
                accessibilityLabel="Store scan progress"
              />
              <div
                role="list"
                style={{
                  border: `1px solid ${line}`,
                  borderRadius: 12,
                  overflow: "hidden",
                }}
              >
                {SCAN_STEPS.map((s, i) => (
                  <ScanRow
                    key={s.key}
                    label={s.label}
                    detail={s.detail}
                    state={data.scan[s.key] ?? "pending"}
                    first={i === 0}
                  />
                ))}
              </div>
              {data.profileStatus === "FAILED" ? (
                <s-banner tone="warning">
                  Gemi couldn&apos;t finish the profile draft. Try again, or
                  continue and write it yourself.
                </s-banner>
              ) : null}
              <s-stack direction="inline" gap="small-200" justifyContent="end">
                {data.profileStatus === "FAILED" ? (
                  <Form method="post">
                    <input type="hidden" name="intent" value="rescan" />
                    <s-button type="submit" disabled={busy}>
                      Try again
                    </s-button>
                  </Form>
                ) : null}
                <s-button
                  variant="primary"
                  href="/app/setup?step=3"
                  disabled={data.profileStatus === "SCANNING"}
                >
                  Continue
                </s-button>
              </s-stack>
            </s-stack>
          </Card>
        ) : null}

        {step === 3 ? (
          <Card
            title="Check what Gemi learned"
            intro={
              data.sections
                ? "Gemi drafted this from your store. Fix anything that's wrong: Content studio uses it, and it shapes the questions in the next step."
                : "Describe your store in a sentence or two for each part. Content studio uses it when it writes for you."
            }
          >
            <Form method="post">
              <input type="hidden" name="intent" value="profile" />
              <s-stack direction="block" gap="base">
                {PROFILE_SECTIONS.map((s) => (
                  <s-text-area
                    key={s.key}
                    name={s.key}
                    label={s.label}
                    placeholder={s.hint}
                    rows={2}
                    maxLength={400}
                    defaultValue={data.sections?.[s.key] ?? ""}
                  />
                ))}
                <s-stack
                  direction="inline"
                  gap="small-200"
                  justifyContent="end"
                >
                  <s-button href="/app/setup?step=2">Back</s-button>
                  <s-button type="submit" variant="primary" loading={busy}>
                    Save and continue
                  </s-button>
                </s-stack>
              </s-stack>
            </Form>
          </Card>
        ) : null}

        {step === 4 ? (
          <Card
            title="Pick the questions to track"
            intro={`Questions shoppers might ask an AI assistant. Gemi checks whether your store comes up in the answers. You can track ${data.slots} more on your plan.`}
          >
            <Form method="post">
              <input type="hidden" name="intent" value="track" />
              <s-stack direction="block" gap="base">
                {data.questions.length === 0 ? (
                  <s-text color="subdued">
                    No suggestions yet. Add your own question below.
                  </s-text>
                ) : (
                  <s-box padding="base" border="base" borderRadius="large">
                    <s-stack direction="block" gap="small-200">
                      {data.questions.map((q: string, i: number) => (
                        <s-checkbox
                          key={q}
                          name="question"
                          value={q}
                          label={q}
                          defaultChecked={i < preselect}
                          disabled={data.slots === 0}
                        />
                      ))}
                    </s-stack>
                  </s-box>
                )}
                <s-text-field
                  name="own"
                  label="Add your own question (optional)"
                  placeholder="e.g. Where can I buy handmade ceramic mugs?"
                  disabled={data.slots === 0}
                />
                {!data.aiAvailable ? (
                  <s-text color="subdued">
                    Results appear once AI checks are switched on.
                  </s-text>
                ) : null}
                <s-stack
                  direction="inline"
                  gap="small-200"
                  justifyContent="end"
                >
                  <s-button href="/app/setup?step=3">Back</s-button>
                  <s-button type="submit" variant="primary" loading={busy}>
                    Start tracking
                  </s-button>
                </s-stack>
              </s-stack>
            </Form>
          </Card>
        ) : null}
      </s-stack>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
