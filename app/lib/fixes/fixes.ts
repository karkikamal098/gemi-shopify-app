// AI product fixes: pure rules (no database or network code here).
//
// The AI only rewrites text from facts the store already has. The merchant
// reviews every draft and nothing changes in the store until they apply it.

export type FixField =
  "DESCRIPTION" | "SEO_TITLE" | "SEO_DESCRIPTION" | "ALT_TEXT";

/** Readiness checks that AI can draft a fix for, and the field each one fills. */
export const FIXABLE_CHECKS: Record<string, FixField> = {
  "short-description": "DESCRIPTION",
  "no-seo-title": "SEO_TITLE",
  "no-seo-description": "SEO_DESCRIPTION",
  "missing-alt": "ALT_TEXT",
};

export function fieldForCheck(checkKey: string): FixField | null {
  return FIXABLE_CHECKS[checkKey] ?? null;
}

export const FIELD_LABELS: Record<FixField, string> = {
  DESCRIPTION: "Description",
  SEO_TITLE: "Page title",
  SEO_DESCRIPTION: "Meta description",
  ALT_TEXT: "Image alt text",
};

// Length limits. Search engines cut page titles near 60 characters and meta
// descriptions near 155; screen readers handle alt text best under 125.
export const MAX_LENGTH: Record<FixField, number> = {
  DESCRIPTION: 2000,
  SEO_TITLE: 70,
  SEO_DESCRIPTION: 160,
  ALT_TEXT: 125,
};

/** Most images per product that one draft job writes alt text for. */
export const MAX_ALT_IMAGES = 10;

export interface ProductFacts {
  title: string;
  descriptionText: string; // current description as plain text
  vendor: string | null;
  productType: string | null;
  category: string | null;
  tags: string[];
  options: { name: string; values: string[] }[];
  priceMin: string | null;
  priceMax: string | null;
  currencyCode: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  shopName: string;
}

export interface ImageToDescribe {
  mediaGid: string;
  url: string;
  position: number; // 1-based, for the prompt
}

function factsBlock(p: ProductFacts): string {
  const lines = [
    `Store: ${p.shopName}`,
    `Product title: ${p.title}`,
    p.vendor ? `Brand: ${p.vendor}` : null,
    p.productType ? `Product type: ${p.productType}` : null,
    p.category ? `Category: ${p.category}` : null,
    p.tags.length ? `Tags: ${p.tags.slice(0, 20).join(", ")}` : null,
    ...p.options
      .filter(
        (o) =>
          !(
            o.name === "Title" &&
            o.values.length === 1 &&
            o.values[0] === "Default Title"
          ),
      )
      .map((o) => `Option ${o.name}: ${o.values.slice(0, 20).join(", ")}`),
    p.priceMin
      ? `Price: ${p.priceMin}${p.priceMax && p.priceMax !== p.priceMin ? `–${p.priceMax}` : ""} ${p.currencyCode ?? ""}`.trim()
      : null,
    `Current description: ${p.descriptionText ? p.descriptionText.slice(0, 3000) : "(none)"}`,
  ];
  return lines.filter(Boolean).join("\n");
}

const RULES = [
  "Use only facts given below or clearly visible in the images. Never invent materials, sizes, certifications, awards, reviews, guarantees or shipping promises.",
  "Write in the same language as the product title.",
  "Plain, specific, helpful wording for shoppers. No hype words like 'ultimate', 'revolutionary' or 'must-have', and no emojis.",
  "Answer with one JSON object only, no other text.",
];

export interface DraftPrompt {
  system: string;
  user: string;
  imageUrls: string[]; // sent to models that can see images
}

/** Builds the AI request for one product and one field. */
export function buildDraftPrompt(
  field: FixField,
  facts: ProductFacts,
  images: ImageToDescribe[] = [],
): DraftPrompt {
  const system = `You write product content for a Shopify store so that shoppers and AI assistants understand the product.\n${RULES.map((r) => `- ${r}`).join("\n")}`;
  let task: string;
  switch (field) {
    case "DESCRIPTION":
      task =
        'Write a product description of 80–200 words. Start with one sentence saying what the product is and who it is for, then cover key details (materials, size, use, care) only where the facts give them. You may use a short bullet list. Allowed HTML tags: <p>, <ul>, <li>, <strong>. Return {"description": "<html>"}.';
      break;
    case "SEO_TITLE":
      task = `Write a search page title of at most 60 characters: product name plus its most useful detail, and the brand if it fits. Return {"seoTitle": "..."}.`;
      break;
    case "SEO_DESCRIPTION":
      task = `Write a meta description of 120–155 characters that summarises the product for search results. Return {"seoDescription": "..."}.`;
      break;
    case "ALT_TEXT":
      task = `Write alt text for each product image listed below (at most 125 characters each). Describe what the image shows: the product, colour, angle or use. Don't start with "Image of". If you can't see an image, describe it from the product facts. Return {"altTexts": [{"image": 1, "alt": "..."}]} with one entry per image.\nImages: ${images.map((i) => `image ${i.position}`).join(", ")}`;
      break;
  }
  return {
    system,
    user: `${task}\n\nProduct facts:\n${factsBlock(facts)}`,
    imageUrls: field === "ALT_TEXT" ? images.map((i) => i.url) : [],
  };
}

/** Pulls the first JSON object out of a model's reply. */
export function parseJsonReply(text: string): Record<string, unknown> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The AI reply had no JSON.");
  const parsed: unknown = JSON.parse(text.slice(start, end + 1));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("The AI reply was not a JSON object.");
  return parsed as Record<string, unknown>;
}

const ALLOWED_TAGS = new Set(["p", "ul", "ol", "li", "strong", "em", "br"]);

/**
 * Keeps only simple formatting tags (no attributes), so a draft can never add
 * scripts, links, styles or images to a product page.
 */
export function sanitizeDescriptionHtml(html: string): string {
  const withoutBlocks = html.replace(
    /<(script|style|iframe|object|embed)[\s\S]*?<\/\1\s*>/gi,
    "",
  );
  const cleaned = withoutBlocks.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g,
    (_match, slash: string, tag: string) => {
      const name = tag.toLowerCase();
      if (!ALLOWED_TAGS.has(name)) return "";
      if (name === "br") return "<br>";
      return `<${slash}${name}>`;
    },
  );
  return cleaned
    .replace(/<(?!\/?(?:p|ul|ol|li|strong|em|br)>)/g, "&lt;")
    .trim();
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(br|\/p|\/li)\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Plain one-line text, cut at a word boundary to fit the limit. */
export function cleanLine(value: string, max: number): string {
  const text = value
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["']|["']$/g, "");
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(
    /[\s,;:–-]+$/,
    "",
  );
}

export interface DraftValue {
  value: string;
  mediaGid?: string;
}

/** Turns the parsed AI reply into clean values ready to save as drafts. */
export function draftValues(
  field: FixField,
  reply: Record<string, unknown>,
  images: ImageToDescribe[] = [],
): DraftValue[] {
  const text = (key: string) =>
    typeof reply[key] === "string" ? (reply[key] as string) : "";
  switch (field) {
    case "DESCRIPTION": {
      const html = sanitizeDescriptionHtml(text("description"));
      if (htmlToText(html).length < 40)
        throw new Error("The AI description was too short.");
      return [
        {
          value:
            html.length > MAX_LENGTH.DESCRIPTION * 2
              ? html.slice(0, MAX_LENGTH.DESCRIPTION * 2)
              : html,
        },
      ];
    }
    case "SEO_TITLE":
    case "SEO_DESCRIPTION": {
      const value = cleanLine(
        text(field === "SEO_TITLE" ? "seoTitle" : "seoDescription"),
        MAX_LENGTH[field],
      );
      if (value.length < 10) throw new Error("The AI reply was empty.");
      return [{ value }];
    }
    case "ALT_TEXT": {
      const list = Array.isArray(reply.altTexts) ? reply.altTexts : [];
      const values: DraftValue[] = [];
      for (const entry of list) {
        if (!entry || typeof entry !== "object") continue;
        const { image, alt } = entry as { image?: unknown; alt?: unknown };
        const match = images.find((i) => i.position === Number(image));
        if (!match || typeof alt !== "string") continue;
        const value = cleanLine(
          alt.replace(/^(an?\s+)?(image|photo|picture) of\s+/i, ""),
          MAX_LENGTH.ALT_TEXT,
        );
        if (
          value.length >= 5 &&
          !values.some((v) => v.mediaGid === match.mediaGid)
        ) {
          values.push({ value, mediaGid: match.mediaGid });
        }
      }
      if (values.length === 0) throw new Error("The AI reply had no alt text.");
      return values;
    }
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function encodeEntities(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Description HTML as plain text the merchant can edit: paragraphs separated
 * by a blank line, list items as lines starting with "- ".
 */
export function htmlToEditable(html: string): string {
  const blocks: string[] = [];
  const re = /<(p|ul|ol)>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  let last = 0;
  const strip = (s: string) =>
    decodeEntities(
      s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, ""),
    ).trim();
  while ((match = re.exec(html))) {
    const between = strip(html.slice(last, match.index));
    if (between) blocks.push(between);
    if (match[1].toLowerCase() === "p") {
      const text = strip(match[2]);
      if (text) blocks.push(text);
    } else {
      const items = [...match[2].matchAll(/<li>([\s\S]*?)<\/li>/gi)].map(
        (m) => `- ${strip(m[1])}`,
      );
      if (items.length) blocks.push(items.join("\n"));
    }
    last = match.index + match[0].length;
  }
  const rest = strip(html.slice(last));
  if (rest) blocks.push(rest);
  return blocks.join("\n\n");
}

/** The reverse of htmlToEditable. Every character typed is escaped. */
export function editableToHtml(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.every((l) => /^[-•*]\s+/.test(l))) {
        return `<ul>${lines.map((l) => `<li>${encodeEntities(l.replace(/^[-•*]\s+/, ""))}</li>`).join("")}</ul>`;
      }
      return `<p>${lines.map(encodeEntities).join("<br>")}</p>`;
    })
    .join("");
}

/** Same value for undo purposes (Shopify may reformat HTML slightly). */
export function sameFieldValue(field: string, a: string, b: string): boolean {
  if (field === "DESCRIPTION") return htmlToText(a) === htmlToText(b);
  return a.trim() === b.trim();
}
