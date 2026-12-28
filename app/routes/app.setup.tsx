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
              <s-stack key={s.title} direction="block" gap="small-200">
                <div
                  style={{
                    height: 4,
                    borderRadius: 2,
                    background: done
                      ? "var(--s-color-bg-fill-success, #29845a)"
                      : active
                        ? "var(--s-color-bg-fill-inverse, #303030)"
                        : "var(--s-color-border, #e3e3e3)",
                  }}
                />
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <div
                    aria-hidden="true"
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: "50%",
                      display: "grid",
                      placeItems: "center",
                      fontWeight: 600,
                      flexShrink: 0,
                      background: done
                        ? "#cdfee1"
                        : active
                          ? "#303030"
                          : "transparent",
                      color: done ? "#0c5132" : active ? "#fff" : "#616161",
                      border: active || done ? "none" : "1px solid #e3e3e3",
                    }}
                  >
                    {done ? "✓" : n}
                  </div>
                  <s-stack direction="block" gap="none">
                    <s-text type="strong">{s.title}</s-text>
                    <s-text color="subdued">{s.detail}</s-text>
                  </s-stack>
                </s-stack>
              </s-stack>
            );
          })}
        </s-grid>
      </s-query-container>
    </s-box>
  );
}

function Card({
  eyebrow,
  title,
  intro,
  children,
}: {
  eyebrow: string;
  title: string;
  intro: string;
  children: ReactNode;
}) {
  return (
    <s-section>
      <s-stack direction="block" gap="base">
        <s-stack direction="block" gap="small-200">
          <s-text color="subdued">{eyebrow.toUpperCase()}</s-text>
          <s-heading>{title}</s-heading>
          <s-paragraph color="subdued">{intro}</s-paragraph>
        </s-stack>
        <s-divider />
        {children}
      </s-stack>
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
}: {
  label: string;
  detail: string;
  state: StepState;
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
    <s-box padding="base" border="base" borderRadius="large">
      <s-stack
        direction="inline"
        gap="base"
        alignItems="center"
        justifyContent="space-between"
      >
        <s-stack direction="inline" gap="base" alignItems="center">
          <div
            aria-hidden="true"
            style={{
              width: 32,
              height: 32,
              borderRadius: "50%",
              display: "grid",
              placeItems: "center",
              flexShrink: 0,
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
          <s-stack direction="block" gap="none">
            <s-text>{label}</s-text>
            <s-text color="subdued">{detail}</s-text>
          </s-stack>
        </s-stack>
        <s-badge tone={BADGE[state].tone}>{BADGE[state].label}</s-badge>
      </s-stack>
    </s-box>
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
        <s-stack
          direction="inline"
          justifyContent="space-between"
          alignItems="center"
        >
          <s-text color="subdued">Step {step} of 4</s-text>
          <Form method="post">
            <input type="hidden" name="intent" value="later" />
            <s-button type="submit" variant="tertiary" disabled={busy}>
              Finish later
            </s-button>
          </Form>
        </s-stack>

        <Stepper current={step} />

        {actionData?.error ? (
          <s-banner tone="critical">{actionData.error}</s-banner>
        ) : null}

        {step === 1 ? (
          <Card
            eyebrow="Get started"
            title="Language and market"
            intro="Choose the language your shoppers use and the country you sell to most. Gemi asks AI assistants questions as a shopper there would."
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
            eyebrow="Get started"
            title="Store scan"
            intro="Gemi reads your products, collections, pages and homepage to understand your business."
          >
            <s-stack direction="block" gap="base">
              <s-stack
                direction="inline"
                justifyContent="space-between"
                alignItems="center"
              >
                <s-stack direction="block" gap="none">
                  <s-text type="strong">
                    {data.profileStatus === "READY"
                      ? `${data.storeName} is ready`
                      : `Analyzing ${data.storeName}`}
                  </s-text>
                  <s-text color="subdued">
                    Turning your products and content into a profile of your
                    business.
                  </s-text>
                </s-stack>
                <span style={{ fontSize: "2rem", fontWeight: 650 }}>
                  {percent}%
                </span>
              </s-stack>
              <s-progress
                value={percent}
                max={100}
                accessibilityLabel="Store scan progress"
              />
              {SCAN_STEPS.map((s) => (
                <ScanRow
                  key={s.key}
                  label={s.label}
                  detail={s.detail}
                  state={data.scan[s.key] ?? "pending"}
                />
              ))}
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
            eyebrow="Your business"
            title="Your profile"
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
            eyebrow="AI visibility"
            title="Questions to track"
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
