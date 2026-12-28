// Content studio: AI drafts of FAQ pages and buying guides from the store's
// own catalog and policies. Pure functions only (unit tested).

export type ContentKind = "FAQ" | "GUIDE";

// The store-wide FAQ ("Shopping at <store>") rather than one product type.
export const STORE_TOPIC = "__store__";

/** Admin link to the page or post Gemi created. */
export function contentAdminUrl(resourceGid: string): string {
  const id = resourceGid.split("/").pop();
  return resourceGid.includes("/Page/")
    ? `shopify://admin/pages/${id}`
    : `shopify://admin/articles/${id}`;
}

export const KIND_LABEL: Record<ContentKind, string> = {
  FAQ: "FAQ page",
  GUIDE: "Buying guide",
};

export interface ContentFacts {
  shopName: string;
  shopUrl: string;
  currencyCode: string;
  topic: string; // e.g. "Coffee drippers", or the store itself for a store FAQ
  notes: string; // merchant's own notes for the draft
  products: {
    title: string;
    priceMin: string | null;
    priceMax: string | null;
    description: string; // plain text, shortened
    url: string | null;
  }[];
  policies: { refund: string; shipping: string }; // plain text, shortened
  profile?: string; // the store profile the merchant reviewed in setup
}

export interface ContentPrompt {
  system: string;
  user: string;
}

const RULES = [
  "Use only the facts given below. Never invent prices, products, materials, certifications, awards, reviews, statistics, guarantees, discounts or shipping times.",
  "If the facts don't answer something a shopper would ask, leave that question out rather than guessing.",
  "Write in the same language as the product titles. Plain, specific and helpful; no hype words and no emojis.",
  "Answer with one JSON object only, no other text.",
];

function factsBlock(f: ContentFacts): string {
  const products = f.products
    .map((p) => {
      const price = p.priceMin
        ? ` (${p.priceMin}${p.priceMax && p.priceMax !== p.priceMin ? `–${p.priceMax}` : ""} ${f.currencyCode})`
        : "";
      return `- ${p.title}${price}${p.description ? `: ${p.description}` : ""}`;
    })
    .join("\n");
  return [
    `Store: ${f.shopName} (${f.shopUrl})`,
    `Topic: ${f.topic}`,
    f.profile ? `About the store (reviewed by the owner):\n${f.profile}` : null,
    f.notes ? `Notes from the store owner: ${f.notes}` : null,
    products ? `Products:\n${products}` : null,
    f.policies.refund ? `Refund policy: ${f.policies.refund}` : null,
    f.policies.shipping ? `Shipping policy: ${f.policies.shipping}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildContentPrompt(
  kind: ContentKind,
  facts: ContentFacts,
): ContentPrompt {
  const system = `You write helpful store content for a Shopify store, so that shoppers and AI assistants get clear, correct answers.\n${RULES.map((r) => `- ${r}`).join("\n")}`;
  const task =
    kind === "FAQ"
      ? `Write an FAQ page about "${facts.topic}" with 6–10 questions shoppers really ask, each with a short, direct answer of 1–3 sentences. Put each question in an <h2> and its answer in <p>. Allowed tags: <h2>, <p>, <ul>, <li>, <strong>.`
      : `Write a buying guide about "${facts.topic}" of 500–900 words that helps a shopper choose. Start with a short intro, then sections with <h2> headings (for example: what to look for, how the products differ, which to pick for which need), mentioning the store's products by name where they fit. Allowed tags: <h2>, <h3>, <p>, <ul>, <li>, <strong>.`;
  return {
    system,
    user: `${task}\nReturn {"title": "...", "bodyHtml": "...", "metaDescription": "120–155 characters"}.\n\nFacts:\n${factsBlock(facts)}`,
  };
}

const ALLOWED = new Set([
  "h2",
  "h3",
  "p",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "br",
]);

/** Keeps only simple structure tags with no attributes. */
export function sanitizeContentHtml(html: string): string {
  return html
    .replace(/<(script|style|iframe|object|embed|form)[\s\S]*?<\/\1\s*>/gi, "")
    .replace(
      /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g,
      (_m, slash: string, tag: string) => {
        const name = tag.toLowerCase();
        if (name === "h1") return `<${slash}h2>`;
        if (name === "h4" || name === "h5" || name === "h6")
          return `<${slash}h3>`;
        if (!ALLOWED.has(name)) return "";
        return name === "br" ? "<br>" : `<${slash}${name}>`;
      },
    )
    .replace(/<(?!\/?(?:h2|h3|p|ul|ol|li|strong|em|br)>)/g, "&lt;")
    .trim();
}

function decode(text: string) {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
function encode(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * HTML as text the merchant can edit: "## " and "### " for headings, "- " for
 * bullets, blank lines between paragraphs. Bold is kept as **text**.
 */
export function contentToEditable(html: string): string {
  const strip = (s: string) =>
    decode(
      s
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/?strong>/gi, "**")
        .replace(/<[^>]*>/g, ""),
    ).trim();
  const blocks: string[] = [];
  const re = /<(h2|h3|p|ul|ol)>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tag = m[1].toLowerCase();
    if (tag === "h2") blocks.push(`## ${strip(m[2])}`);
    else if (tag === "h3") blocks.push(`### ${strip(m[2])}`);
    else if (tag === "p") {
      const text = strip(m[2]);
      if (text) blocks.push(text);
    } else {
      const items = [...m[2].matchAll(/<li>([\s\S]*?)<\/li>/gi)].map(
        (i) => `- ${strip(i[1])}`,
      );
      if (items.length) blocks.push(items.join("\n"));
    }
  }
  return blocks.join("\n\n");
}

/** The reverse of contentToEditable. Everything typed is escaped. */
export function editableToContent(text: string): string {
  const inline = (s: string) =>
    encode(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 1 && /^###\s+/.test(lines[0]))
        return `<h3>${inline(lines[0].replace(/^###\s+/, ""))}</h3>`;
      if (lines.length === 1 && /^##?\s+/.test(lines[0]))
        return `<h2>${inline(lines[0].replace(/^##?\s+/, ""))}</h2>`;
      if (lines.every((l) => /^[-•*]\s+/.test(l))) {
        return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^[-•*]\s+/, ""))}</li>`).join("")}</ul>`;
      }
      // A heading line followed by text in the same block.
      if (/^##?#?\s+/.test(lines[0])) {
        const level = lines[0].startsWith("###") ? "h3" : "h2";
        return `<${level}>${inline(lines[0].replace(/^#+\s+/, ""))}</${level}><p>${lines.slice(1).map(inline).join("<br>")}</p>`;
      }
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    })
    .join("");
}

export interface ContentDraftValue {
  title: string;
  bodyHtml: string;
  metaDescription: string;
}

export function plainText(html: string): string {
  return decode(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function oneLine(value: unknown, max: number): string {
  const text =
    typeof value === "string"
      ? plainText(value).replace(/^["']|["']$/g, "")
      : "";
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return space > max * 0.6 ? cut.slice(0, space) : cut;
}

/** Cleans the AI reply. Throws when it isn't usable. */
export function contentDraftValue(
  kind: ContentKind,
  reply: Record<string, unknown>,
): ContentDraftValue {
  const title = oneLine(reply.title, 120);
  const bodyHtml = sanitizeContentHtml(
    typeof reply.bodyHtml === "string" ? reply.bodyHtml : "",
  );
  const words = plainText(bodyHtml).split(" ").filter(Boolean).length;
  if (title.length < 5) throw new Error("The draft had no title.");
  if (words < (kind === "FAQ" ? 80 : 250))
    throw new Error("The draft was too short.");
  return {
    title,
    bodyHtml,
    metaDescription: oneLine(reply.metaDescription, 160),
  };
}

/** URL handle from a title: "Coffee Dripper FAQ" -> "coffee-dripper-faq". */
export function handleFrom(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "gemi-page"
  );
}
