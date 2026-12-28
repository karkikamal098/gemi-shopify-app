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

import db from "../db.server";
import { COUNTRIES, LANGUAGES, cleanMarket, marketLabel } from "../lib/markets";
import { authenticate } from "../shopify.server";
import { ENGINES } from "../lib/visibility/engines";
import {
  latestMentions,
  perceptionFor,
  requestPerception,
} from "../lib/visibility/perception.server";
import {
  formatResetDate,
  modelIntervalDays,
  nearLimit,
} from "../lib/visibility/budget";
import {
  addPrompt,
  checkBudgets,
  checkNow,
  engineSummaries,
  marketSummaries,
  enginesFor,
  latestResults,
  limitsFor,
  removePrompt,
  suggestPrompts,
  topCompetitors,
} from "../lib/visibility/visibility.server";

// AI visibility: does ChatGPT / Gemini / Perplexity / Claude mention the store
// when a shopper asks these questions? Data comes from Gemi's database only.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const limits = await limitsFor(shop);
  const engineKeys = limits ? enginesFor(limits) : [];

  const [prompts, latest, summaries, competitors, suggestions, markets] =
    await Promise.all([
      db.trackedPrompt.findMany({
        where: { shop, active: true },
        orderBy: { createdAt: "asc" },
      }),
      latestResults(shop),
      engineSummaries(shop),
      topCompetitors(shop),
      suggestPrompts(shop),
      marketSummaries(shop),
    ]);
  const budgets = limits ? await checkBudgets(shop, limits) : null;
  // First summary as soon as there's enough to go on; then weekly.
  if (limits) await requestPerception(shop);
  const [perception, mentions] = await Promise.all([
    perceptionFor(shop),
    latestMentions(shop),
  ]);

  return {
    limits,
    perception:
      perception?.status === "READY" && perception.summary
        ? {
            summary: perception.summary,
            tone: perception.tone ?? "neutral",
            praises: perception.praises as string[],
            concerns: perception.concerns as string[],
            basedOn: perception.basedOn,
            generatedAt: perception.generatedAt?.toISOString() ?? null,
          }
        : null,
    perceptionPending: perception?.status === "BUILDING",
    mentions,
    budgets: budgets
      ? {
          model: budgets.model,
          live: budgets.live,
          resetsOn: formatResetDate(budgets.resetsOn),
          everyDays:
            limits && prompts.length
              ? modelIntervalDays(
                  Math.min(prompts.length, limits.prompts),
                  limits.modelChecks,
                )
              : null,
        }
      : null,
    engines: ENGINES.filter((e) => engineKeys.includes(e.key)).map((e) => ({
      key: e.key,
      label: e.label,
    })),
    prompts: prompts.map(
      (p: {
        id: string;
        text: string;
        country: string | null;
        language: string | null;
      }) => ({
        id: p.id,
        text: p.text,
        market: marketLabel({ country: p.country, language: p.language }),
      }),
    ),
    markets: markets.map((m) => ({ ...m, label: marketLabel(m) })),
    countries: Object.entries(COUNTRIES).sort((a, b) =>
      a[1].localeCompare(b[1]),
    ),
    languages: Object.entries(LANGUAGES).sort((a, b) =>
      a[1].localeCompare(b[1]),
    ),
    latest: latest.map((r) => ({
      ...r,
      ranAt: new Date(r.ranAt).toISOString(),
    })),
    summaries,
    competitors: competitors.map((c) => ({
      name: c.name,
      mentions: Number(c.mentions),
    })),
    suggestions,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "add") {
    const result = await addPrompt(
      session.shop,
      String(form.get("text") ?? ""),
      cleanMarket(form.get("country"), form.get("language")),
    );
    return result.ok
      ? { ok: true as const }
      : { ok: false as const, error: result.error };
  }
  if (intent === "check") {
    const result = await checkNow(
      session.shop,
      String(form.get("promptId") ?? ""),
    );
    return result.ok
      ? {
          ok: true as const,
          message: "Checking live now. Results appear here in a few minutes.",
        }
      : { ok: false as const, error: result.error };
  }
  if (intent === "remove") {
    await removePrompt(session.shop, String(form.get("promptId") ?? ""));
    return { ok: true as const };
  }
  return { ok: false as const, error: "Unknown action." };
};

function ResultBadge({
  result,
}: {
  result?: {
    mentioned: boolean;
    position: number | null;
    error: string | null;
  };
}) {
  if (!result) return <s-badge>Pending</s-badge>;
  if (result.error)
    return <s-badge tone="warning">Couldn&apos;t check</s-badge>;
  if (!result.mentioned)
    return <s-badge tone="critical">Not mentioned</s-badge>;
  return (
    <s-badge tone="success">
      {result.position ? `Mentioned #${result.position}` : "Mentioned"}
    </s-badge>
  );
}

export default function Visibility() {
  const {
    limits,
    perception,
    perceptionPending,
    mentions,
    budgets,
    engines,
    prompts,
    latest,
    summaries,
    competitors,
    suggestions,
    markets,
    countries,
    languages,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";
  const atLimit = limits ? prompts.length >= limits.prompts : true;
  const liveLeft = budgets ? budgets.live.remaining > 0 : false;
  const warnings = budgets
    ? [
        nearLimit(budgets.live.used, budgets.live.limit)
          ? `${Math.min(budgets.live.used, budgets.live.limit)} of ${budgets.live.limit} live checks`
          : null,
        nearLimit(budgets.model.used, budgets.model.limit)
          ? `${Math.min(budgets.model.used, budgets.model.limit)} of ${budgets.model.limit} model-only checks`
          : null,
      ].filter((w): w is string => Boolean(w))
    : [];

  const resultFor = (promptId: string, engine: string) =>
    latest.find((r) => r.promptId === promptId && r.engine === engine);

  return (
    <s-page heading="AI visibility">
      <s-paragraph color="subdued">
        Whether AI assistants name your store when shoppers ask about products
        like yours, which brands they name instead, and how they describe you.
      </s-paragraph>
      {engines.length === 0 ? (
        <s-banner tone="info" heading="Tracking starts soon">
          You can add prompts now. Gemi will start asking AI assistants about
          them as soon as tracking is switched on, and results will appear here.
        </s-banner>
      ) : null}

      {budgets && warnings.length > 0 ? (
        <s-banner tone="warning" heading="Most of this month's checks are used">
          You&apos;ve used {warnings.join(" and ")}. They reset on{" "}
          {budgets.resetsOn}, or <s-link href="/app/plans">upgrade</s-link> for
          more.
        </s-banner>
      ) : null}

      {summaries.length > 0 ? (
        <s-section heading="How often AI mentions your store (last 30 days)">
          <s-query-container>
            <s-grid
              gridTemplateColumns="@container (inline-size > 600px) 1fr 1fr 1fr 1fr, 1fr 1fr"
              gap="base"
            >
              {summaries.map((s) => (
                <s-box
                  key={s.engine}
                  padding="base"
                  background="base"
                  border="base"
                  borderRadius="large"
                >
                  <s-stack direction="block" gap="small-200">
                    <s-text color="subdued">{s.label}</s-text>
                    <s-text type="strong">
                      <span
                        style={{
                          fontSize: "1.5rem",
                          fontWeight: 650,
                          lineHeight: 1.2,
                        }}
                      >
                        {s.mentionRate}%
                      </span>
                    </s-text>
                    <s-progress
                      value={s.mentionRate}
                      max={100}
                      accessibilityLabel={`${s.label} mention rate`}
                    />
                    <s-text color="subdued">
                      {s.mentions} of {s.runs} answers
                    </s-text>
                  </s-stack>
                </s-box>
              ))}
            </s-grid>
          </s-query-container>
        </s-section>
      ) : null}

      {perception || mentions.length > 0 ? (
        <s-section heading="How AI describes your store">
          <s-stack direction="block" gap="base">
            {perception ? (
              <>
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-badge
                    tone={
                      perception.tone === "positive"
                        ? "success"
                        : perception.tone === "negative"
                          ? "critical"
                          : perception.tone === "mixed"
                            ? "caution"
                            : undefined
                    }
                  >
                    {perception.tone.charAt(0).toUpperCase() +
                      perception.tone.slice(1)}
                  </s-badge>
                  <s-text color="subdued">
                    Based on {perception.basedOn} answers from the last 30 days
                    {perception.generatedAt
                      ? `, summarised ${new Date(perception.generatedAt).toLocaleDateString()}`
                      : ""}
                  </s-text>
                </s-stack>
                <s-paragraph>{perception.summary}</s-paragraph>
                <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                  <s-stack direction="block" gap="small-200">
                    <s-text type="strong">What AI says in your favour</s-text>
                    {perception.praises.length ? (
                      <s-unordered-list>
                        {perception.praises.map((p: string) => (
                          <s-list-item key={p}>{p}</s-list-item>
                        ))}
                      </s-unordered-list>
                    ) : (
                      <s-text color="subdued">Nothing specific yet.</s-text>
                    )}
                  </s-stack>
                  <s-stack direction="block" gap="small-200">
                    <s-text type="strong">
                      Doubts or drawbacks it mentions
                    </s-text>
                    {perception.concerns.length ? (
                      <s-unordered-list>
                        {perception.concerns.map((c: string) => (
                          <s-list-item key={c}>{c}</s-list-item>
                        ))}
                      </s-unordered-list>
                    ) : (
                      <s-text color="subdued">None found.</s-text>
                    )}
                  </s-stack>
                </s-grid>
              </>
            ) : (
              <s-text color="subdued">
                {perceptionPending
                  ? "Writing a summary of how AI describes your store. Refresh in a minute."
                  : "A summary appears once AI assistants have mentioned your store a few times."}
              </s-text>
            )}
            {mentions.length > 0 ? (
              <s-stack direction="block" gap="small-200">
                <s-text type="strong">Latest mention by each assistant</s-text>
                {mentions.map((m) => (
                  <s-box
                    key={m.engine}
                    padding="small-200"
                    background="subdued"
                    borderRadius="base"
                  >
                    <s-text color="subdued">{m.engine}: </s-text>
                    <s-text>&ldquo;{m.excerpt}&rdquo;</s-text>
                  </s-box>
                ))}
              </s-stack>
            ) : null}
          </s-stack>
        </s-section>
      ) : null}

      {markets.length > 1 ? (
        <s-section heading="By market (last 30 days)">
          <s-table>
            <s-table-header-row>
              <s-table-header>Market</s-table-header>
              <s-table-header format="numeric">Prompts</s-table-header>
              <s-table-header format="numeric">Answers checked</s-table-header>
              <s-table-header format="numeric">Mentioned</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {markets.map((m) => (
                <s-table-row key={`${m.country}-${m.language}`}>
                  <s-table-cell>{m.label}</s-table-cell>
                  <s-table-cell>{m.prompts}</s-table-cell>
                  <s-table-cell>{m.runs}</s-table-cell>
                  <s-table-cell>
                    {m.runs ? `${m.mentionRate}%` : "–"}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      ) : null}

      <s-section heading="Tracked prompts">
        <s-stack direction="block" gap="base">
          <s-text color="subdued">
            Questions a shopper might ask an AI assistant. Gemi asks each one
            {budgets?.everyDays
              ? budgets.everyDays === 1
                ? " every day"
                : ` every ${budgets.everyDays} days`
              : " regularly"}{" "}
            from what each assistant already knows, and checks live on the web
            when you add a prompt or press Check now. Either way, it looks for
            your store in the answer.
          </s-text>
          {limits ? (
            <s-stack direction="block" gap="small-300">
              <s-progress
                value={prompts.length}
                max={limits.prompts}
                tone={atLimit ? "warning" : undefined}
                accessibilityLabel="Tracked prompts used"
              />
              <s-text color="subdued">
                {prompts.length} of {limits.prompts} prompts used
                {limits.inTrial ? " (free trial limit)" : ""}
                {atLimit
                  ? ". Remove a prompt or upgrade your plan to add more."
                  : ""}
                {limits.markets
                  ? ". Pick a market and language to see what shoppers there are told."
                  : ". Tracking other countries and languages is part of the Pro plan."}
              </s-text>
            </s-stack>
          ) : null}

          {actionData && !actionData.ok ? (
            <s-banner tone="critical">{actionData.error}</s-banner>
          ) : null}
          {actionData && actionData.ok && "message" in actionData ? (
            <s-banner tone="success">{actionData.message}</s-banner>
          ) : null}
          {budgets && !liveLeft && prompts.length > 0 ? (
            <s-text color="subdued">
              This month&apos;s {budgets.live.limit} live checks are used. Check
              now comes back on {budgets.resetsOn}; regular checks continue.
            </s-text>
          ) : null}

          <Form method="post">
            <input type="hidden" name="intent" value="add" />
            <s-stack direction="inline" gap="base" alignItems="end">
              <s-text-field
                name="text"
                label="New prompt"
                placeholder="e.g. What's the best eco-friendly yoga mat?"
                disabled={atLimit}
              />
              {limits?.markets ? (
                <>
                  <s-select name="country" label="Market" disabled={atLimit}>
                    <s-option value="">Default</s-option>
                    {countries.map(([code, name]) => (
                      <s-option key={code} value={code}>
                        {name}
                      </s-option>
                    ))}
                  </s-select>
                  <s-select name="language" label="Language" disabled={atLimit}>
                    <s-option value="">Default</s-option>
                    {languages.map(([code, name]) => (
                      <s-option key={code} value={code}>
                        {name}
                      </s-option>
                    ))}
                  </s-select>
                </>
              ) : null}
              <s-button
                type="submit"
                variant="primary"
                disabled={atLimit}
                loading={busy}
              >
                Add
              </s-button>
            </s-stack>
          </Form>

          {suggestions.length > 0 && !atLimit ? (
            <s-stack direction="block" gap="small-200">
              <s-text color="subdued">
                Ideas from your catalog. Click one to track it:
              </s-text>
              <s-stack direction="inline" gap="small-200">
                {suggestions.map((text) => (
                  <Form method="post" key={text}>
                    <input type="hidden" name="intent" value="add" />
                    <input type="hidden" name="text" value={text} />
                    <s-button type="submit" variant="secondary" icon="plus">
                      {text}
                    </s-button>
                  </Form>
                ))}
              </s-stack>
            </s-stack>
          ) : null}

          {prompts.length === 0 ? (
            <s-box padding="large" background="subdued" borderRadius="large">
              <s-stack direction="block" gap="small-200" alignItems="center">
                <s-icon type="search" />
                <s-text type="strong">Add your first prompt</s-text>
                <s-text color="subdued">
                  Type a question above, or pick one of the ideas from your
                  catalog. Results appear after the next check.
                </s-text>
              </s-stack>
            </s-box>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header>Prompt</s-table-header>
                {engines.map((e) => (
                  <s-table-header key={e.key}>{e.label}</s-table-header>
                ))}
                <s-table-header />
              </s-table-header-row>
              <s-table-body>
                {prompts.map(
                  (p: { id: string; text: string; market: string }) => (
                    <s-table-row key={p.id}>
                      <s-table-cell>
                        <s-stack direction="block" gap="small-300">
                          <s-text>{p.text}</s-text>
                          {p.market !== "Default" ? (
                            <s-text color="subdued">{p.market}</s-text>
                          ) : null}
                        </s-stack>
                      </s-table-cell>
                      {engines.map((e) => (
                        <s-table-cell key={e.key}>
                          <ResultBadge result={resultFor(p.id, e.key)} />
                        </s-table-cell>
                      ))}
                      <s-table-cell>
                        <s-stack direction="inline" gap="small-200">
                          <Form method="post">
                            <input type="hidden" name="intent" value="check" />
                            <input type="hidden" name="promptId" value={p.id} />
                            <s-button
                              type="submit"
                              variant="secondary"
                              disabled={!liveLeft || engines.length === 0}
                            >
                              Check now
                            </s-button>
                          </Form>
                          <Form method="post">
                            <input type="hidden" name="intent" value="remove" />
                            <input type="hidden" name="promptId" value={p.id} />
                            <s-button
                              type="submit"
                              variant="tertiary"
                              tone="critical"
                            >
                              Remove
                            </s-button>
                          </Form>
                        </s-stack>
                      </s-table-cell>
                    </s-table-row>
                  ),
                )}
              </s-table-body>
            </s-table>
          )}
        </s-stack>
      </s-section>

      {competitors.length > 0 ? (
        <s-section heading="Brands AI recommends for your prompts">
          <s-stack direction="block" gap="base">
            <s-text color="subdued">
              Other brands that AI assistants named in answers to your prompts.
              These are the stores you compete with in AI search.
            </s-text>
            <s-table>
              <s-table-header-row>
                <s-table-header>Brand</s-table-header>
                <s-table-header format="numeric">
                  Answers it appeared in
                </s-table-header>
              </s-table-header-row>
              <s-table-body>
                {competitors.map((c) => (
                  <s-table-row key={c.name}>
                    <s-table-cell>{c.name}</s-table-cell>
                    <s-table-cell>{c.mentions.toLocaleString()}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          </s-stack>
        </s-section>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
