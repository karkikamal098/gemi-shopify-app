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

import { PageHeader, SectionTitle } from "../components/page";
import { authenticate } from "../shopify.server";
import { cheapestPlanWith } from "../lib/plans";
import { aiDraftsAvailable } from "../lib/ai/text.server";
import {
  KIND_LABEL,
  STORE_TOPIC,
  contentAdminUrl,
  contentToEditable,
  type ContentKind,
} from "../lib/content/content";
import {
  contentAllowance,
  contentTopics,
  dismissContent,
  listContent,
  publishContent,
  requestContentDraft,
} from "../lib/content/content.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const allowance = await contentAllowance(shop);
  if (!allowance)
    return {
      allowed: false as const,
      requiredPlan: cheapestPlanWith("content"),
    };
  const [topics, drafts] = await Promise.all([
    contentTopics(shop),
    listContent(shop),
  ]);
  return {
    allowed: true as const,
    aiAvailable: aiDraftsAvailable(),
    allowance,
    topics,
    drafts: drafts.map((d) => ({
      ...d,
      editable: contentToEditable(d.bodyHtml),
    })),
  };
};

type ActionResult = { ok: boolean; message: string } | null;

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<ActionResult> => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = String(form.get("intent"));

  if (intent === "create") {
    const kind = form.get("kind") === "GUIDE" ? "GUIDE" : "FAQ";
    const result = await requestContentDraft(
      shop,
      kind,
      String(form.get("topic") ?? ""),
      String(form.get("notes") ?? ""),
    );
    return result.ok
      ? {
          ok: true,
          message: "Writing your draft. It appears below in a minute or two.",
        }
      : { ok: false, message: result.error };
  }
  if (intent === "publish" || intent === "save-hidden") {
    const visible = intent === "publish";
    const result = await publishContent(
      admin,
      shop,
      String(form.get("id")),
      {
        title: String(form.get("title") ?? ""),
        body: String(form.get("body") ?? ""),
        metaDescription: String(form.get("metaDescription") ?? ""),
      },
      visible,
    );
    if (!result.ok) return { ok: false, message: result.error };
    return {
      ok: true,
      message: visible
        ? "Published to your store."
        : "Saved to your store as hidden. Check it in Shopify, then make it visible there.",
    };
  }
  if (intent === "dismiss") {
    await dismissContent(shop, String(form.get("id")));
    return null;
  }
  return { ok: false, message: "Unknown action." };
};

type Draft = Extract<
  ReturnType<typeof useLoaderData<typeof loader>>,
  { allowed: true }
>["drafts"][number];

function DraftCard({ draft, busy }: { draft: Draft; busy: boolean }) {
  const submit = useSubmit();
  const label = KIND_LABEL[draft.kind as ContentKind] ?? draft.kind;
  const topic =
    draft.topic === STORE_TOPIC ? "your store" : draft.topic.split(" > ").pop();

  if (draft.status === "DRAFTING") {
    return (
      <s-stack direction="inline" gap="small-200" alignItems="center">
        <s-spinner accessibilityLabel="Writing draft" />
        <s-text>
          Writing a {label.toLowerCase()} about {topic}…
        </s-text>
      </s-stack>
    );
  }
  if (draft.status === "FAILED") {
    return (
      <s-stack
        direction="inline"
        gap="base"
        alignItems="center"
        justifyContent="space-between"
      >
        <s-text color="subdued">
          {label} about {topic}: {draft.error}
        </s-text>
        <s-button
          variant="tertiary"
          disabled={busy}
          onClick={() =>
            submit({ intent: "dismiss", id: draft.id }, { method: "post" })
          }
        >
          Remove
        </s-button>
      </s-stack>
    );
  }
  if (draft.status === "PUBLISHED") {
    return (
      <s-stack
        direction="inline"
        gap="base"
        alignItems="center"
        justifyContent="space-between"
      >
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-badge tone={draft.visible ? "success" : "info"}>
            {draft.visible ? "Published" : "Hidden"}
          </s-badge>
          <s-text type="strong">{draft.title}</s-text>
          <s-text color="subdued">{label}</s-text>
        </s-stack>
        {draft.resourceGid ? (
          <s-button href={contentAdminUrl(draft.resourceGid)} target="_blank">
            Open in Shopify
          </s-button>
        ) : null}
      </s-stack>
    );
  }

  // READY: review, edit, publish. Both buttons send the edited fields.
  const send = (event: Event, intent: string) => {
    const form = (event.currentTarget as HTMLElement).closest("form");
    if (!form) return;
    const data = new FormData(form);
    data.set("intent", intent);
    submit(data, { method: "post" });
  };
  return (
    <Form method="post">
      <input type="hidden" name="id" value={draft.id} />
      <s-stack direction="block" gap="base">
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-badge tone="caution">Draft</s-badge>
          <s-text color="subdued">
            {label} about {topic}
          </s-text>
        </s-stack>
        <s-text-field name="title" label="Title" defaultValue={draft.title} />
        <s-text-area
          name="body"
          label="Text"
          defaultValue={draft.editable}
          rows={16}
          details="“## ” starts a heading, “- ” a bullet point, **text** is bold. Leave a blank line between paragraphs."
        />
        <s-text-field
          name="metaDescription"
          label="Search description"
          defaultValue={draft.metaDescription}
          details="Shown in search results. About 150 characters."
        />
        <s-stack direction="inline" gap="small-200">
          <s-button
            variant="primary"
            disabled={busy}
            onClick={(e) => send(e, "publish")}
          >
            Publish
          </s-button>
          <s-button disabled={busy} onClick={(e) => send(e, "save-hidden")}>
            Save hidden
          </s-button>
          <s-button
            variant="tertiary"
            disabled={busy}
            onClick={() =>
              submit({ intent: "dismiss", id: draft.id }, { method: "post" })
            }
          >
            Dismiss
          </s-button>
        </s-stack>
      </s-stack>
    </Form>
  );
}

export default function Content() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const revalidator = useRevalidator();
  const drafting =
    data.allowed && data.drafts.some((d) => d.status === "DRAFTING");

  useEffect(() => {
    if (!drafting) return;
    const timer = setInterval(() => {
      if (revalidator.state === "idle") revalidator.revalidate();
    }, 5000);
    return () => clearInterval(timer);
  }, [drafting, revalidator]);

  if (!data.allowed) {
    return (
      <s-page heading="Content studio">
        <PageHeader
          title="Content studio"
          lead={
            "FAQ pages and buying guides drafted from your own products, ready to review and publish."
          }
        />
        <s-section>
          <s-stack direction="block" gap="base">
            <s-paragraph>
              AI assistants quote FAQ pages and buying guides when shoppers ask
              questions. Content studio drafts them from your own products and
              policies; you review and publish.
            </s-paragraph>
            <s-paragraph>
              It&apos;s part of the {data.requiredPlan} plan.
            </s-paragraph>
            <s-button variant="primary" href="/app/plans">
              See plans
            </s-button>
          </s-stack>
        </s-section>
      </s-page>
    );
  }

  const { aiAvailable, allowance, topics, drafts } = data;
  return (
    <s-page heading="Content studio">
      <PageHeader
        title="Content studio"
        lead={
          "FAQ pages and buying guides drafted from your own products, ready to review and publish."
        }
      />
      {result ? (
        <s-banner tone={result.ok ? "success" : "critical"} dismissible>
          {result.message}
        </s-banner>
      ) : null}

      <s-section>
        <SectionTitle>New draft</SectionTitle>
        {!aiAvailable ? (
          <s-text color="subdued">
            Content studio isn&apos;t available yet.
          </s-text>
        ) : (
          <Form method="post">
            <input type="hidden" name="intent" value="create" />
            <s-stack direction="block" gap="base">
              <s-text color="subdued">
                Gemi writes from your own products and policies and never
                invents prices or promises. Nothing goes live until you publish
                it. {allowance.remaining} of {allowance.limit} drafts left
                {allowance.inTrial ? " in your free trial" : " this month"}.
              </s-text>
              <s-query-container>
                <s-grid
                  gridTemplateColumns="@container (inline-size > 600px) 1fr 2fr, 1fr"
                  gap="base"
                >
                  <s-select name="kind" label="Type">
                    <s-option value="FAQ">FAQ page</s-option>
                    <s-option value="GUIDE">Buying guide (blog post)</s-option>
                  </s-select>
                  <s-select name="topic" label="Topic">
                    {topics.map((t) => (
                      <s-option key={t.value} value={t.value}>
                        {t.products
                          ? `${t.label} (${t.products} products)`
                          : t.label}
                      </s-option>
                    ))}
                  </s-select>
                </s-grid>
              </s-query-container>
              <s-text-area
                name="notes"
                label="Anything Gemi should include (optional)"
                rows={2}
                details="For example: “We hand-glaze every piece” or “Mention gift wrapping”."
              />
              <s-button
                type="submit"
                variant="primary"
                icon="wand"
                disabled={busy || allowance.remaining === 0}
              >
                Write draft
              </s-button>
            </s-stack>
          </Form>
        )}
      </s-section>

      <s-section>
        <SectionTitle>Drafts and published</SectionTitle>
        {drafts.length === 0 ? (
          <s-text color="subdued">
            Nothing yet. Start with a store FAQ: it answers the questions AI
            assistants get about you.
          </s-text>
        ) : (
          <s-stack direction="block" gap="base">
            {drafts.map((draft, index) => (
              <s-stack key={draft.id} direction="block" gap="base">
                {index > 0 ? <s-divider /> : null}
                <DraftCard draft={draft} busy={busy} />
              </s-stack>
            ))}
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
