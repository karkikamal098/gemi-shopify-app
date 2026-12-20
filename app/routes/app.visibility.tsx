import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { ENGINES } from "../lib/visibility/engines";
import {
  addPrompt,
  engineSummaries,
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

  const [prompts, latest, summaries, competitors, suggestions] = await Promise.all([
    db.trackedPrompt.findMany({ where: { shop, active: true }, orderBy: { createdAt: "asc" } }),
    latestResults(shop),
    engineSummaries(shop),
    topCompetitors(shop),
    suggestPrompts(shop),
  ]);

  return {
    limits,
    engines: ENGINES.filter((e) => engineKeys.includes(e.key)).map((e) => ({ key: e.key, label: e.label })),
    prompts: prompts.map((p: { id: string; text: string }) => ({ id: p.id, text: p.text })),
    latest: latest.map((r) => ({ ...r, ranAt: new Date(r.ranAt).toISOString() })),
    summaries,
    competitors: competitors.map((c) => ({ name: c.name, mentions: Number(c.mentions) })),
    suggestions,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "add") {
    const result = await addPrompt(session.shop, String(form.get("text") ?? ""));
    return result.ok ? { ok: true as const } : { ok: false as const, error: result.error };
  }
  if (intent === "remove") {
    await removePrompt(session.shop, String(form.get("promptId") ?? ""));
    return { ok: true as const };
  }
  return { ok: false as const, error: "Unknown action." };
};

function ResultBadge({ result }: { result?: { mentioned: boolean; position: number | null; error: string | null } }) {
  if (!result) return <s-badge>Pending</s-badge>;
  if (result.error) return <s-badge tone="warning">Couldn&apos;t check</s-badge>;
  if (!result.mentioned) return <s-badge tone="critical">Not mentioned</s-badge>;
  return <s-badge tone="success">{result.position ? `Mentioned #${result.position}` : "Mentioned"}</s-badge>;
}

export default function Visibility() {
  const { limits, engines, prompts, latest, summaries, competitors, suggestions } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";
  const atLimit = limits ? prompts.length >= limits.prompts : true;

  const resultFor = (promptId: string, engine: string) =>
    latest.find((r) => r.promptId === promptId && r.engine === engine);

  return (
    <s-page heading="AI visibility">
      {engines.length === 0 ? (
        <s-banner tone="info" heading="Tracking starts soon">
          You can add prompts now. Gemi will start asking AI assistants about them as soon as tracking is
          switched on, and results will appear here.
        </s-banner>
      ) : null}

      {summaries.length > 0 ? (
        <s-section heading="How often AI mentions your store (last 30 days)">
          <s-grid gridTemplateColumns="@container (inline-size > 600px) 1fr 1fr 1fr 1fr, 1fr 1fr" gap="base">
            {summaries.map((s) => (
              <s-box key={s.engine} padding="base" border="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  <s-text color="subdued">{s.label}</s-text>
                  <s-heading>{s.mentionRate}%</s-heading>
                  <s-text color="subdued">
                    {s.mentions} of {s.runs} answers
                  </s-text>
                </s-stack>
              </s-box>
            ))}
          </s-grid>
        </s-section>
      ) : null}

      <s-section heading="Tracked prompts">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Questions a shopper might ask an AI assistant. Gemi asks each one{" "}
            {limits?.runEveryDays === 1 ? "every day" : "every week"} and checks whether your store is in
            the answer.
            {limits ? ` ${prompts.length} of ${limits.prompts} used${limits.inTrial ? " (free trial limit)" : ""}.` : ""}
          </s-paragraph>

          {actionData && !actionData.ok ? <s-banner tone="critical">{actionData.error}</s-banner> : null}

          <Form method="post">
            <input type="hidden" name="intent" value="add" />
            <s-stack direction="inline" gap="base" alignItems="end">
              <s-text-field
                name="text"
                label="New prompt"
                placeholder="e.g. What's the best eco-friendly yoga mat?"
                disabled={atLimit}
              />
              <s-button type="submit" variant="primary" disabled={atLimit} loading={busy}>
                Add
              </s-button>
            </s-stack>
          </Form>

          {suggestions.length > 0 && !atLimit ? (
            <s-stack direction="inline" gap="small-200">
              <s-text color="subdued">Ideas from your catalog:</s-text>
              {suggestions.map((text) => (
                <Form method="post" key={text}>
                  <input type="hidden" name="intent" value="add" />
                  <input type="hidden" name="text" value={text} />
                  <s-button type="submit" variant="tertiary">
                    + {text}
                  </s-button>
                </Form>
              ))}
            </s-stack>
          ) : null}

          {prompts.length === 0 ? (
            <s-paragraph>No prompts yet.</s-paragraph>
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
                {prompts.map((p: { id: string; text: string }) => (
                  <s-table-row key={p.id}>
                    <s-table-cell>{p.text}</s-table-cell>
                    {engines.map((e) => (
                      <s-table-cell key={e.key}>
                        <ResultBadge result={resultFor(p.id, e.key)} />
                      </s-table-cell>
                    ))}
                    <s-table-cell>
                      <Form method="post">
                        <input type="hidden" name="intent" value="remove" />
                        <input type="hidden" name="promptId" value={p.id} />
                        <s-button type="submit" variant="tertiary" tone="critical">
                          Remove
                        </s-button>
                      </Form>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
        </s-stack>
      </s-section>

      {competitors.length > 0 ? (
        <s-section heading="Brands AI recommends for your prompts">
          <s-unordered-list>
            {competitors.map((c) => (
              <s-list-item key={c.name}>
                {c.name} · {c.mentions} {c.mentions === 1 ? "answer" : "answers"}
              </s-list-item>
            ))}
          </s-unordered-list>
        </s-section>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
