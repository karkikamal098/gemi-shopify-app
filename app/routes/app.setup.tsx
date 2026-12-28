import { useEffect } from "react";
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
  useSubmit,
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

// Built only from Polaris web components, so the page matches Shopify admin
// (fonts, spacing, cards, badges) as Built for Shopify expects.

type IconType =
  "check-circle-filled" | "circle-dashed" | "clock" | "alert-circle";

const STATE: Record<
  StepState,
  {
    label: string;
    tone?: "success" | "warning" | "info";
    icon: IconType;
    iconTone?: "success" | "warning" | "info" | "neutral";
  }
> = {
  done: {
    label: "Done",
    tone: "success",
    icon: "check-circle-filled",
    iconTone: "success",
  },
  running: {
    label: "In progress",
    tone: "info",
    icon: "clock",
    iconTone: "info",
  },
  pending: { label: "Waiting", icon: "circle-dashed", iconTone: "neutral" },
  unavailable: {
    label: "Unavailable",
    tone: "warning",
    icon: "alert-circle",
    iconTone: "warning",
  },
};

function Steps({ current }: { current: number }) {
  return (
    <s-section>
      <s-stack direction="block" gap="base">
        <s-progress
          value={(current - 1) * 25 + 12}
          max={100}
          accessibilityLabel={`Step ${current} of 4`}
        />
        <s-query-container>
          <s-grid
            gridTemplateColumns="@container (inline-size > 640px) 1fr 1fr 1fr 1fr, 1fr 1fr"
            gap="base"
          >
            {STEPS.map((s, index) => {
              const n = index + 1;
              const state: StepState =
                n < current ? "done" : n === current ? "running" : "pending";
              return (
                <s-stack key={s.title} direction="inline" gap="small-200">
                  <s-icon
                    type={STATE[state].icon}
                    tone={STATE[state].iconTone}
                  />
                  <div style={{ lineHeight: 1.4 }}>
                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: 600,
                        color: n <= current ? "#303030" : "#616161",
                      }}
                    >
                      {s.title}
                    </div>
                    <div style={{ fontSize: 13, color: "#616161" }}>
                      {s.detail}
                    </div>
                  </div>
                </s-stack>
              );
            })}
          </s-grid>
        </s-query-container>
      </s-stack>
    </s-section>
  );
}

/** Section title, larger than Polaris's default card heading for readability. */
function SectionTitle({ children }: { children: string }) {
  return (
    <h2
      style={{
        margin: "0 0 4px",
        fontSize: 20,
        lineHeight: 1.3,
        fontWeight: 650,
        letterSpacing: "-0.01em",
      }}
    >
      {children}
    </h2>
  );
}

function ScanRow({
  label,
  detail,
  state,
}: {
  label: string;
  detail: string;
  state: StepState;
}) {
  return (
    <s-stack
      direction="inline"
      justifyContent="space-between"
      alignItems="center"
      gap="base"
    >
      <s-stack direction="inline" gap="small-200" alignItems="center">
        {state === "running" ? (
          <s-spinner size="base" accessibilityLabel="In progress" />
        ) : (
          <s-icon type={STATE[state].icon} tone={STATE[state].iconTone} />
        )}
        <div style={{ lineHeight: 1.4 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{label}</div>
          <div style={{ fontSize: 14, color: "#616161" }}>{detail}</div>
        </div>
      </s-stack>
      <s-badge tone={STATE[state].tone}>{STATE[state].label}</s-badge>
    </s-stack>
  );
}

export default function Setup() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const submit = useSubmit();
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
  const heading = HEADINGS[step - 1];

  return (
    <s-page heading={heading.title} inlineSize="large">
      <s-button
        slot="secondary-actions"
        disabled={busy}
        onClick={() => submit({ intent: "later" }, { method: "post" })}
      >
        Finish later
      </s-button>

      <div style={{ padding: "8px 0 4px" }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "#616161" }}>
          Step {step} of 4
        </div>
        <h1
          style={{
            margin: "6px 0 6px",
            fontSize: 30,
            lineHeight: 1.2,
            fontWeight: 700,
            letterSpacing: "-0.02em",
          }}
        >
          {heading.title}
        </h1>
        <p
          style={{ margin: 0, fontSize: 16, lineHeight: 1.5, color: "#616161" }}
        >
          {heading.lead}
        </p>
      </div>

      <Steps current={step} />

      {actionData?.error ? (
        <s-banner tone="critical">{actionData.error}</s-banner>
      ) : null}

      {step === 1 ? (
        <s-section>
          <SectionTitle>Where do your shoppers buy?</SectionTitle>
          <Form method="post">
            <input type="hidden" name="intent" value="markets" />
            <s-stack direction="block" gap="base">
              <s-paragraph color="subdued">
                Gemi asks AI assistants questions the way a shopper in this
                country would, in this language.
              </s-paragraph>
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
                    details="On Pro you can also track questions in other countries."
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
              <s-stack direction="inline" justifyContent="end">
                <s-button type="submit" variant="primary" loading={busy}>
                  Analyze my store
                </s-button>
              </s-stack>
            </s-stack>
          </Form>
        </s-section>
      ) : null}

      {step === 2 ? (
        <s-section>
          <SectionTitle>Reading your store</SectionTitle>
          <s-stack direction="block" gap="base">
            <s-paragraph color="subdued">
              Products, collections, pages and your homepage. Large catalogs
              take a few minutes; you can leave this page open.
            </s-paragraph>
            <s-stack direction="block" gap="small-200">
              <s-stack
                direction="inline"
                justifyContent="space-between"
                alignItems="center"
              >
                <s-text type="strong">
                  {data.profileStatus === "READY"
                    ? `${data.storeName} is ready`
                    : `Analyzing ${data.storeName}`}
                </s-text>
                <s-text type="strong">{percent}%</s-text>
              </s-stack>
              <s-progress
                value={percent}
                max={100}
                accessibilityLabel="Store scan progress"
              />
            </s-stack>
            <s-box border="base" borderRadius="base" padding="base">
              <s-stack direction="block" gap="base">
                {SCAN_STEPS.map((s, i) => (
                  <s-stack key={s.key} direction="block" gap="base">
                    {i > 0 ? <s-divider /> : null}
                    <ScanRow
                      label={s.label}
                      detail={s.detail}
                      state={data.scan[s.key] ?? "pending"}
                    />
                  </s-stack>
                ))}
              </s-stack>
            </s-box>
            {data.profileStatus === "FAILED" ? (
              <s-banner tone="warning">
                Gemi couldn&apos;t finish the profile draft. Try again, or
                continue and write it yourself.
              </s-banner>
            ) : null}
            <s-stack direction="inline" gap="small-200" justifyContent="end">
              {data.profileStatus === "FAILED" ? (
                <s-button
                  disabled={busy}
                  onClick={() =>
                    submit({ intent: "rescan" }, { method: "post" })
                  }
                >
                  Try again
                </s-button>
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
        </s-section>
      ) : null}

      {step === 3 ? (
        <s-section>
          <SectionTitle>Check what Gemi learned</SectionTitle>
          <Form method="post">
            <input type="hidden" name="intent" value="profile" />
            <s-stack direction="block" gap="base">
              <s-paragraph color="subdued">
                {data.sections
                  ? "Gemi drafted this from your store. Fix anything that's wrong: Content studio uses it, and it shapes the questions in the next step."
                  : "Describe your store in a sentence or two for each part. Content studio uses it when it writes for you."}
              </s-paragraph>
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
              <s-stack direction="inline" gap="small-200" justifyContent="end">
                <s-button href="/app/setup?step=2">Back</s-button>
                <s-button type="submit" variant="primary" loading={busy}>
                  Save and continue
                </s-button>
              </s-stack>
            </s-stack>
          </Form>
        </s-section>
      ) : null}

      {step === 4 ? (
        <s-section>
          <SectionTitle>Pick the questions to track</SectionTitle>
          <Form method="post">
            <input type="hidden" name="intent" value="track" />
            <s-stack direction="block" gap="base">
              <s-paragraph color="subdued">
                Questions shoppers might ask an AI assistant. You can track{" "}
                {data.slots} more on your plan.
              </s-paragraph>
              {data.questions.length === 0 ? (
                <s-text color="subdued">
                  No suggestions yet. Add your own question below.
                </s-text>
              ) : (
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
              <s-stack direction="inline" gap="small-200" justifyContent="end">
                <s-button href="/app/setup?step=3">Back</s-button>
                <s-button type="submit" variant="primary" loading={busy}>
                  Start tracking
                </s-button>
              </s-stack>
            </s-stack>
          </Form>
        </s-section>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
