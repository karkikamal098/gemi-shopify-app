// Store profile for the setup flow: 5 short sections the merchant reviews,
// and questions shoppers might ask, drafted from what Gemi read in the store.
// Pure: scan steps, prompt and reply parsing.

import { cleanLine, parseJsonReply } from "../fixes/fixes";
import { COUNTRIES, LANGUAGES } from "../markets";

export const PROFILE_SECTIONS = [
  {
    key: "sells",
    label: "What you sell",
    hint: "Your main products and ranges",
  },
  { key: "audience", label: "Who it's for", hint: "The shoppers you serve" },
  { key: "prices", label: "Price range", hint: "Typical prices and value" },
  {
    key: "difference",
    label: "What makes you different",
    hint: "Why shoppers pick you",
  },
  {
    key: "policies",
    label: "Shipping and returns",
    hint: "Delivery, returns and guarantees",
  },
] as const;

export type SectionKey = (typeof PROFILE_SECTIONS)[number]["key"];
export type ProfileSections = Record<SectionKey, string>;

export const SECTION_MAX = 400;
export const MAX_QUESTIONS = 10;

// --- Scan steps shown in setup step 2 --------------------------------------

export type StepState = "pending" | "running" | "done" | "unavailable";

export const SCAN_STEPS = [
  {
    key: "products",
    label: "Products",
    detail: "Catalog, categories and product details",
  },
  {
    key: "collections",
    label: "Collections",
    detail: "Your main ranges and specialties",
  },
  {
    key: "pages",
    label: "Pages",
    detail: "About, policies, FAQs and other pages",
  },
  {
    key: "homepage",
    label: "Homepage",
    detail: "Storefront content used to understand your brand",
  },
  {
    key: "profile",
    label: "Profile draft",
    detail: "Turning what we found into answers you can review",
  },
] as const;

export type ScanKey = (typeof SCAN_STEPS)[number]["key"];
export type ScanState = Record<ScanKey, StepState>;

export function initialScan(): ScanState {
  return {
    products: "running",
    collections: "pending",
    pages: "pending",
    homepage: "pending",
    profile: "pending",
  };
}

/** 0–100. A finished or unavailable step counts as done. */
export function scanPercent(scan: ScanState): number {
  const weights: Record<StepState, number> = {
    pending: 0,
    running: 0.5,
    done: 1,
    unavailable: 1,
  };
  const total = SCAN_STEPS.reduce(
    (sum, s) => sum + weights[scan[s.key] ?? "pending"],
    0,
  );
  return Math.round((total / SCAN_STEPS.length) * 100);
}

// --- AI draft ---------------------------------------------------------------

export interface ProfileEvidence {
  storeName: string;
  description: string;
  language: string | null;
  country: string | null;
  productCount: number;
  productTypes: { label: string; count: number }[];
  sampleTitles: string[];
  prices: { min: number; median: number; max: number; currency: string } | null;
  collections: string[];
  pages: { title: string; summary: string }[];
  policies: { type: string; text: string }[];
  homepage: { title: string; description: string; headings: string[] } | null;
}

function lines(label: string, items: string[]): string | null {
  return items.length
    ? `${label}:\n${items.map((i) => `- ${i}`).join("\n")}`
    : null;
}

export function buildProfilePrompt(e: ProfileEvidence) {
  const languageName = e.language
    ? (LANGUAGES[e.language] ?? e.language)
    : "English";
  const countryName = e.country ? (COUNTRIES[e.country] ?? e.country) : null;
  const evidence = [
    `Store: ${e.storeName}`,
    e.description
      ? `Store description: ${cleanLine(e.description, 500)}`
      : null,
    countryName ? `Main selling country: ${countryName}` : null,
    `Products: ${e.productCount}`,
    lines(
      "Product types",
      e.productTypes.map((t) => `${t.label} (${t.count})`),
    ),
    lines(
      "Example products",
      e.sampleTitles.map((t) => cleanLine(t, 120)),
    ),
    e.prices
      ? `Prices: from ${e.prices.min} to ${e.prices.max} ${e.prices.currency}, typically about ${e.prices.median}`
      : null,
    lines(
      "Collections",
      e.collections.map((c) => cleanLine(c, 100)),
    ),
    lines(
      "Pages",
      e.pages.map(
        (p) => `${cleanLine(p.title, 80)}: ${cleanLine(p.summary, 200)}`,
      ),
    ),
    lines(
      "Policies",
      e.policies.map((p) => `${p.type}: ${cleanLine(p.text, 400)}`),
    ),
    e.homepage
      ? `Homepage: ${cleanLine(e.homepage.title, 150)}. ${cleanLine(e.homepage.description, 300)} ${e.homepage.headings.map((h) => cleanLine(h, 80)).join(" | ")}`
      : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    system:
      "You describe an online store from the facts given, for its owner to review. " +
      "Use only these facts; if something isn't known, say so briefly instead of guessing. " +
      "Never invent prices, policies, awards or claims. Plain, factual English. Reply with JSON only.",
    user:
      `${evidence}\n\n` +
      'Reply as {"sells": "...", "audience": "...", "prices": "...", "difference": "...", "policies": "...", "questions": ["..."]}. ' +
      "Each of the five sections is 1–2 short sentences in English. " +
      `"questions" are ${MAX_QUESTIONS} questions a shopper might ask an AI assistant when looking for products like this store's, ` +
      `written in ${languageName}${countryName ? ` as asked by a shopper in ${countryName}` : ""}. ` +
      "Write them as real shopper questions about the product category (for example 'What's the best eco-friendly yoga mat?'), not about this store by name.",
  };
}

export function parseProfile(text: string): {
  sections: ProfileSections;
  questions: string[];
} {
  const json = parseJsonReply(text);
  const sections = Object.fromEntries(
    PROFILE_SECTIONS.map((s) => [
      s.key,
      cleanLine(String(json[s.key] ?? ""), SECTION_MAX),
    ]),
  ) as ProfileSections;
  if (!Object.values(sections).some(Boolean))
    throw new Error("The AI reply had no profile.");
  const seen = new Set<string>();
  const questions = (Array.isArray(json.questions) ? json.questions : [])
    .map((q) => cleanLine(String(q ?? ""), 300))
    .filter((q) => {
      const key = q.toLowerCase();
      if (q.length < 8 || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_QUESTIONS);
  return { sections, questions };
}

/** The merchant's own edits, trimmed and capped. */
export function cleanSections(input: Record<string, unknown>): ProfileSections {
  return Object.fromEntries(
    PROFILE_SECTIONS.map((s) => [
      s.key,
      String(input[s.key] ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, SECTION_MAX),
    ]),
  ) as ProfileSections;
}

/** One paragraph for other AI prompts (Content studio). */
export function profileText(sections: Partial<ProfileSections> | null): string {
  if (!sections) return "";
  return PROFILE_SECTIONS.map((s) =>
    sections[s.key] ? `${s.label}: ${sections[s.key]}` : null,
  )
    .filter(Boolean)
    .join("\n");
}

/** Title, meta description and main headings from a homepage's HTML. */
export function readHomepage(html: string) {
  const decode = (t: string) =>
    t
      .replace(/<[^>]*>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/\s+/g, " ")
      .trim();
  const title = decode(
    /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "",
  );
  const description = decode(
    /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(
      html,
    )?.[1] ??
      /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(
        html,
      )?.[1] ??
      "",
  );
  const headings: string[] = [];
  for (const m of html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)) {
    const text = decode(m[1]);
    if (text && !headings.includes(text)) headings.push(text);
    if (headings.length >= 8) break;
  }
  return { title, description, headings };
}
