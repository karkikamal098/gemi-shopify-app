// ChatGPT product feed: OpenAI's product feed format, one JSONL row per
// variant. Pure functions only (no database or network), so it can be tested.
//
// Spec: https://developers.openai.com/commerce/specs/file-upload/products
// Required on every row: item_id, title, description, url, brand,
// seller_name, image_url, availability, price, target_countries,
// store_country.

// Bulk export for the feed. Shopify allows two levels of nested connections,
// so variant barcodes (a third level) and variant images aren't read; every
// variant uses its product's images.
export const FEED_BULK_QUERY = `#graphql
{
  products(query: "status:active") {
    edges {
      node {
        id
        legacyResourceId
        title
        description
        vendor
        productType
        category { fullName }
        onlineStoreUrl
        featuredMedia { preview { image { url } } }
        rating: metafield(namespace: "reviews", key: "rating") { value }
        ratingCount: metafield(namespace: "reviews", key: "rating_count") { value }
        variants {
          edges {
            node {
              id
              legacyResourceId
              title
              sku
              price
              compareAtPrice
              availableForSale
              selectedOptions { name value }
            }
          }
        }
        media {
          edges {
            node { id mediaContentType ... on MediaImage { image { url } } }
          }
        }
      }
    }
  }
}`;

export interface FeedShop {
  name: string;
  url: string; // primary domain, https://...
  currencyCode: string;
  countryCode: string | null; // store's country (billing address)
  refundPolicyUrl: string | null;
}

export interface FeedProduct {
  id: string;
  legacyResourceId: string;
  title: string;
  description: string | null;
  vendor: string | null;
  productType: string | null;
  category: { fullName: string } | null;
  onlineStoreUrl: string | null;
  featuredMedia: { preview: { image: { url: string } | null } | null } | null;
  rating: { value: string } | null;
  ratingCount: { value: string } | null;
}

export interface FeedVariant {
  id: string;
  legacyResourceId: string;
  title: string;
  sku: string | null;
  price: string;
  compareAtPrice: string | null;
  availableForSale: boolean;
  selectedOptions: { name: string; value: string }[];
}

export interface FeedMedia {
  id: string;
  mediaContentType: string;
  image?: { url: string } | null;
}

export interface FeedGroup {
  product: FeedProduct;
  variants: FeedVariant[];
  media: FeedMedia[];
}

export type FeedRow = Record<
  string,
  string | number | boolean | string[] | Record<string, string>
>;

// The countries OpenAI's shared format covers today; other stores use US.
const FEED_COUNTRIES = new Set(["US", "CA", "MX"]);
const MAX_ADDITIONAL_IMAGES = 10;

/** Formats an amount the way the spec wants: "79.99 USD". */
export function formatPrice(amount: string | number, currency: string): string {
  let digits = 2;
  try {
    digits =
      new Intl.NumberFormat("en", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    // Unknown currency code: keep two decimals.
  }
  return `${Number(amount).toFixed(digits)} ${currency.toUpperCase()}`;
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max - 1);
  const space = slice.lastIndexOf(" ");
  return `${space > max * 0.6 ? slice.slice(0, space) : slice}…`;
}

function realOptions(options: { name: string; value: string }[]) {
  return options.filter(
    (o) => !(o.name === "Title" && o.value === "Default Title"),
  );
}

function optionValue(
  options: { name: string; value: string }[],
  names: string[],
): string | null {
  const match = options.find((o) =>
    names.includes(o.name.trim().toLowerCase()),
  );
  return match ? match.value : null;
}

/** Shopify's review metafields hold JSON like {"value":"4.6","scale_max":"5"}. */
export function parseRating(
  rating: string | null | undefined,
  count: string | null | undefined,
) {
  if (!rating || !count) return null;
  const reviews = Number.parseInt(count, 10);
  if (!Number.isFinite(reviews) || reviews <= 0) return null;
  try {
    const parsed = JSON.parse(rating) as {
      value?: string;
      scale_max?: string;
      scale_min?: string;
    };
    const value = Number(parsed.value);
    const max = Number(parsed.scale_max ?? 5) || 5;
    const min = Number(parsed.scale_min ?? 0) || 0;
    if (!Number.isFinite(value) || max <= min) return null;
    const stars = Math.min(5, Math.max(0, ((value - min) / (max - min)) * 5));
    return {
      star_rating: Math.round(stars * 100) / 100,
      review_count: reviews,
    };
  } catch {
    return null;
  }
}

/** Which countries the rows say they target, from the store's own country. */
export function feedCountries(countryCode: string | null) {
  const store =
    countryCode && FEED_COUNTRIES.has(countryCode) ? countryCode : "US";
  return { store_country: store, target_countries: [store] };
}

export interface RowsResult {
  rows: FeedRow[];
  skipped: string | null; // reason the whole product was left out
}

/** All feed rows for one product (one per variant). */
export function feedRows(group: FeedGroup, shop: FeedShop): RowsResult {
  const { product } = group;
  // Products not on the Online Store have no public page to link to.
  if (!product.onlineStoreUrl)
    return { rows: [], skipped: "not on the Online Store" };

  const images = [
    product.featuredMedia?.preview?.image?.url,
    ...group.media
      .filter((m) => m.mediaContentType === "IMAGE")
      .map((m) => m.image?.url),
  ].filter(
    (url, index, all): url is string =>
      Boolean(url) && all.indexOf(url) === index,
  );
  if (images.length === 0) return { rows: [], skipped: "no image" };

  const description = cut(
    (product.description ?? "").replace(/\s+/g, " ").trim() || product.title,
    5000,
  );
  const brand = (product.vendor ?? "").trim() || shop.name;
  const countries = feedCountries(shop.countryCode);
  const rating = parseRating(product.rating?.value, product.ratingCount?.value);
  const hasVariants = group.variants.length > 1;

  const rows: FeedRow[] = [];
  for (const variant of group.variants) {
    const price = Number(variant.price);
    if (!Number.isFinite(price) || price <= 0) continue; // free or broken price: not a shoppable offer
    const options = realOptions(variant.selectedOptions);
    const title = cut(
      options.length
        ? `${product.title} - ${options.map((o) => o.value).join(" / ")}`
        : product.title,
      150,
    );
    const compareAt = variant.compareAtPrice
      ? Number(variant.compareAtPrice)
      : 0;
    const onSale = compareAt > price;

    const row: FeedRow = {
      item_id: variant.legacyResourceId,
      title,
      description,
      url: `${product.onlineStoreUrl}?variant=${variant.legacyResourceId}`,
      brand,
      seller_name: shop.name,
      seller_url: shop.url,
      image_url: images[0],
      availability: variant.availableForSale ? "in_stock" : "out_of_stock",
      price: formatPrice(onSale ? compareAt : price, shop.currencyCode),
      ...countries,
      condition: "new",
      is_eligible_search: true,
      is_eligible_checkout: false,
    };
    if (onSale) row.sale_price = formatPrice(price, shop.currencyCode);
    if (images.length > 1)
      row.additional_image_urls = images.slice(1, 1 + MAX_ADDITIONAL_IMAGES);
    if (product.category?.fullName)
      row.product_category = product.category.fullName;
    if (variant.sku) row.mpn = variant.sku;
    if (hasVariants) {
      row.group_id = `product-${product.legacyResourceId}`;
      row.listing_has_variations = true;
      if (options.length)
        row.variant_dict = Object.fromEntries(
          options.map((o) => [o.name, o.value]),
        );
    }
    const color = optionValue(options, ["color", "colour"]);
    const size = optionValue(options, ["size"]);
    const material = optionValue(options, ["material"]);
    if (color) row.color = color;
    if (size) row.size = size;
    if (material) row.material = material;
    if (rating) Object.assign(row, rating);
    if (shop.refundPolicyUrl) row.return_policy = shop.refundPolicyUrl;
    rows.push(row);
  }
  return { rows, skipped: rows.length ? null : "no variant with a price" };
}

/** Groups bulk-export lines into products with their variants and images. */
export async function* groupFeedLines(
  lines: AsyncIterable<string> | Iterable<string>,
): AsyncGenerator<FeedGroup> {
  let current: FeedGroup | null = null;
  for await (const line of lines) {
    if (!line.trim()) continue;
    const obj = JSON.parse(line) as Record<string, unknown> & {
      __parentId?: string;
      id?: string;
    };
    if (!obj.__parentId) {
      if (current) yield current;
      current = {
        product: obj as unknown as FeedProduct,
        variants: [],
        media: [],
      };
      continue;
    }
    if (!current || obj.__parentId !== current.product.id) {
      throw new Error(`Bulk file out of order: child of ${obj.__parentId}`);
    }
    if (String(obj.id ?? "").includes("/ProductVariant/"))
      current.variants.push(obj as unknown as FeedVariant);
    else current.media.push(obj as unknown as FeedMedia);
  }
  if (current) yield current;
}

// ---------------------------------------------------------------------------
// Feed issue report: products left out, and products in the feed that are
// missing fields ChatGPT uses to match and show them.
// ---------------------------------------------------------------------------

export type FeedIssueCode =
  | "not_on_store"
  | "no_image"
  | "no_price"
  | "no_category"
  | "no_description"
  | "no_sku"
  | "out_of_stock";

export const FEED_ISSUES: Record<
  FeedIssueCode,
  { label: string; leftOut: boolean; fix: string }
> = {
  not_on_store: {
    label: "Not on the Online Store",
    leftOut: true,
    fix: "Make the product available on the Online Store sales channel.",
  },
  no_image: {
    label: "No image",
    leftOut: true,
    fix: "Add at least one product image.",
  },
  no_price: {
    label: "No variant with a price",
    leftOut: true,
    fix: "Give at least one variant a price above zero.",
  },
  no_category: {
    label: "No Shopify category",
    leftOut: false,
    fix: "Choose a product category, so ChatGPT knows what the product is.",
  },
  no_description: {
    label: "No description (the title is used instead)",
    leftOut: false,
    fix: "Write a description; ChatGPT matches products on it.",
  },
  no_sku: {
    label: "No SKU on any variant",
    leftOut: false,
    fix: "Add SKUs, so each variant has a stable product code.",
  },
  out_of_stock: {
    label: "Every variant out of stock",
    leftOut: false,
    fix: "Restock it, or leave it: it's listed as out of stock.",
  },
};

const SKIP_CODES: Record<string, FeedIssueCode> = {
  "not on the Online Store": "not_on_store",
  "no image": "no_image",
  "no variant with a price": "no_price",
};

export function feedIssues(
  group: FeedGroup,
  result: RowsResult,
): FeedIssueCode[] {
  if (result.skipped) return [SKIP_CODES[result.skipped] ?? "no_price"];
  const issues: FeedIssueCode[] = [];
  const { product } = group;
  if (!product.category?.fullName) issues.push("no_category");
  if (!(product.description ?? "").trim()) issues.push("no_description");
  if (result.rows.every((r) => !r.mpn)) issues.push("no_sku");
  if (result.rows.every((r) => r.availability === "out_of_stock"))
    issues.push("out_of_stock");
  return issues;
}

export interface FeedIssueReport {
  counts: Partial<Record<FeedIssueCode, number>>;
  // A few products per issue, to link to in Shopify admin.
  examples: { code: FeedIssueCode; productId: string; title: string }[];
}

const EXAMPLES_PER_ISSUE = 10;

export function emptyIssueReport(): FeedIssueReport {
  return { counts: {}, examples: [] };
}

export function addFeedIssues(
  report: FeedIssueReport,
  group: FeedGroup,
  codes: FeedIssueCode[],
) {
  for (const code of codes) {
    const count = (report.counts[code] ?? 0) + 1;
    report.counts[code] = count;
    if (count <= EXAMPLES_PER_ISSUE) {
      report.examples.push({
        code,
        productId: group.product.legacyResourceId,
        title: cut(group.product.title, 120),
      });
    }
  }
}

// ---------------------------------------------------------------------------
// CSV export of the feed, for spreadsheets and tools that don't read JSONL.
// ---------------------------------------------------------------------------

const CSV_COLUMNS = [
  "item_id",
  "title",
  "description",
  "url",
  "brand",
  "seller_name",
  "seller_url",
  "image_url",
  "additional_image_urls",
  "availability",
  "price",
  "sale_price",
  "store_country",
  "target_countries",
  "condition",
  "product_category",
  "mpn",
  "group_id",
  "listing_has_variations",
  "variant_dict",
  "color",
  "size",
  "material",
  "star_rating",
  "review_count",
  "return_policy",
  "is_eligible_search",
  "is_eligible_checkout",
];

function csvCell(value: unknown): string {
  if (value === undefined || value === null) return "";
  let text = Array.isArray(value)
    ? value.join(",")
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
  // Spreadsheets run cells starting with these as formulas.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function feedCsv(jsonl: string): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    lines.push(CSV_COLUMNS.map((c) => csvCell(row[c])).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
