// AI Readiness rules. Pure data and maths: no database or network code here.
//
// Score = 60% catalog (average product score) + 40% store setup.
// Each product starts at 100 and loses each failed check's weight.

export interface ProductCheck {
  key: string;
  weight: number;
  title: string; // shown as the issue title when products fail it
  why: string; // why AI assistants care
  howToFix: string;
}

// Weights add up to 100.
export const PRODUCT_CHECKS: ProductCheck[] = [
  {
    key: "short-description",
    weight: 20,
    title: "Product descriptions are too short",
    why: "AI assistants answer shoppers' questions from your description. Under 150 characters rarely says enough about materials, use or size.",
    howToFix:
      "Write at least 2–3 sentences covering what it is, who it's for, materials and sizing.",
  },
  {
    key: "no-category",
    weight: 15,
    title: "Products have no Shopify category",
    why: "Shopify Catalog, which feeds ChatGPT, Copilot and Google's AI Mode, uses the standard category to match products to questions.",
    howToFix:
      "Open the product and choose a category under Product organization.",
  },
  {
    key: "no-images",
    weight: 10,
    title: "Products have no images",
    why: "AI shopping results show product images; products without one are rarely shown.",
    howToFix: "Add at least one clear product photo.",
  },
  {
    key: "missing-alt",
    weight: 10,
    title: "Images are missing alt text",
    why: "Alt text tells AI what an image shows (colour, style, use). Without it the image adds nothing to understanding the product.",
    howToFix:
      "Add a short description to each image, e.g. 'Blue ceramic mug, 350 ml, matte glaze'.",
  },
  {
    key: "no-seo-description",
    weight: 10,
    title: "Products have no meta description",
    why: "Search engines and AI crawlers read the meta description as a summary of the page.",
    howToFix:
      "Fill in the meta description under Search engine listing (about 150 characters).",
  },
  {
    key: "no-brand",
    weight: 5,
    title: "Products have no brand (vendor)",
    why: "Shoppers often ask AI for a brand by name; the vendor field is how AI knows it.",
    howToFix: "Set the Vendor field to the brand name.",
  },
  {
    key: "no-product-type",
    weight: 5,
    title: "Products have no product type",
    why: "Product type is a short label AI uses to group similar products.",
    howToFix: "Set Type under Product organization, e.g. 'Coffee mug'.",
  },
  {
    key: "no-seo-title",
    weight: 5,
    title: "Products have no custom page title",
    why: "A clear page title with the product's key detail helps AI and search match it to questions.",
    howToFix: "Set the page title under Search engine listing.",
  },
  {
    key: "missing-sku",
    weight: 5,
    title: "Variants are missing SKUs",
    why: "SKUs help AI shopping feeds tell variants apart reliably.",
    howToFix: "Add a SKU to every variant.",
  },
  {
    key: "no-price",
    weight: 5,
    title: "Products have no price",
    why: "AI shopping results need a price to recommend a product.",
    howToFix: "Set a price above zero.",
  },
  {
    key: "out-of-stock",
    weight: 5,
    title: "Products are out of stock",
    why: "AI assistants avoid recommending products that can't be bought.",
    howToFix: "Restock, or archive products you no longer sell.",
  },
  {
    key: "title-length",
    weight: 5,
    title: "Product titles are too short or too long",
    why: "Titles under 10 characters are vague; over 150 get cut off in AI answers.",
    howToFix:
      "Use a descriptive title of 10–150 characters: brand, product, key detail.",
  },
];

export const MIN_DESCRIPTION_LENGTH = 150;

/**
 * SQL condition (on the "Product" table) matching products that FAIL each
 * check. Static strings only, never user input. One place for the rules, used
 * both to count failures and to list the products behind an issue.
 */
export const FAILING_SQL: Record<string, string> = {
  "short-description": `"descriptionLength" < ${MIN_DESCRIPTION_LENGTH}`,
  "no-category": `"category" IS NULL`,
  "no-images": `"imageCount" = 0`,
  "missing-alt": `"imagesMissingAlt" > 0`,
  "no-seo-description": `"seoDescription" IS NULL`,
  "no-brand": `"vendor" IS NULL`,
  "no-product-type": `"productType" IS NULL`,
  "no-seo-title": `"seoTitle" IS NULL`,
  "missing-sku": `"variantsWithSku" < "variantCount"`,
  "no-price": `("priceMax" IS NULL OR "priceMax" <= 0)`,
  "out-of-stock": `"availableVariants" = 0`,
  "title-length": `(char_length("title") < 10 OR char_length("title") > 150)`,
};

export function checkByKey(key: string): ProductCheck | undefined {
  return PRODUCT_CHECKS.find((c) => c.key === key);
}

export interface StoreCheckResult {
  passwordProtected: boolean | null;
  blockedAiBots: string[];
  robotsReachable: boolean | null;
  llmsTxtReachable: boolean | null;
  agentsMdReachable: boolean | null;
  schemaEmbedEnabled: boolean | null;
  themeProductSchema: boolean | null;
}

export interface StoreIssue {
  key: string;
  weight: number;
  title: string;
  why: string;
  howToFix: string;
  severity: "critical" | "warning";
}

/** Store-level issues, worst first. Unknown (null) results count as passing. */
export function storeIssues(check: StoreCheckResult): StoreIssue[] {
  const issues: StoreIssue[] = [];
  if (check.passwordProtected) {
    issues.push({
      key: "password",
      weight: 20,
      severity: "critical",
      title: "Your online store is password protected",
      why: "No AI assistant or search engine can see a password-protected store, so nothing else here matters until it's open.",
      howToFix:
        "Remove the password in Online Store › Preferences when you're ready to launch.",
    });
  }
  if (check.blockedAiBots.length) {
    issues.push({
      key: "robots",
      weight: 15,
      severity: "critical",
      title: "robots.txt blocks AI crawlers",
      why: `These AI crawlers can't read your store: ${check.blockedAiBots.join(", ")}.`,
      howToFix:
        "Edit robots.txt.liquid in your theme (or remove the app that changed it) so these crawlers are allowed.",
    });
  }
  if (check.schemaEmbedEnabled === false) {
    issues.push({
      key: "schema-embed",
      weight: 10,
      severity: "warning",
      title: "Gemi structured data is turned off",
      why: "Structured data (JSON-LD) gives AI exact prices, stock, brand and barcodes in a format it reads directly.",
      howToFix:
        "Click 'Turn on structured data', then Save in the theme editor. It takes 10 seconds.",
    });
  }
  if (check.llmsTxtReachable === false) {
    issues.push({
      key: "llms-txt",
      weight: 5,
      severity: "warning",
      title: "llms.txt can't be reached",
      why: "Shopify serves an llms.txt guide for AI agents at /llms.txt. It isn't loading on your store.",
      howToFix:
        "Check whether a theme customization or another app replaced templates/llms.txt.liquid.",
    });
  }
  if (check.agentsMdReachable === false) {
    issues.push({
      key: "agents-md",
      weight: 5,
      severity: "warning",
      title: "agents.md can't be reached",
      why: "Shopify serves /agents.md to tell AI shopping agents how to search and buy from your store.",
      howToFix:
        "Check whether a theme customization or another app changed it.",
    });
  }
  return issues;
}

export const STORE_MAX_POINTS = 55; // sum of store weights above

/** Overall 0–100 score. */
export function overallScore(
  catalogScore: number | null,
  storeLostPoints: number,
): number {
  const storeScore =
    (100 * (STORE_MAX_POINTS - storeLostPoints)) / STORE_MAX_POINTS;
  if (catalogScore === null) return Math.round(storeScore);
  return Math.round(0.6 * catalogScore + 0.4 * storeScore);
}

/** Average product score from failure counts per check. */
export function catalogScore(
  failures: Record<string, number>,
  productCount: number,
): number | null {
  if (productCount === 0) return null;
  let lost = 0;
  for (const check of PRODUCT_CHECKS) {
    lost += check.weight * Math.min(failures[check.key] ?? 0, productCount);
  }
  return Math.max(0, Math.round(100 - lost / productCount));
}
