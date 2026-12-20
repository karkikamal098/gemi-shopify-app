// Product data shapes, the GraphQL used to read them, and the pure functions
// that turn Shopify's answers into Gemi's Product rows. No database or network
// code here, so it can be unit tested.

import { createHash } from "node:crypto";

// Gemi tracks ACTIVE products only: they are what shoppers and AI assistants
// can see. Drafts and archived products are left out (and removed from Gemi's
// copy when a product stops being active).
export const ACTIVE_FILTER = "status:active";

// Bulk query for the first full sync. Shopify's limits: at most 5 connections
// and 2 levels of nesting (products -> variants/media is 2 levels, 3
// connections). Variant barcodes are a third level, so they are not read here.
export const BULK_PRODUCTS_QUERY = `#graphql
{
  products(query: "status:active") {
    edges {
      node {
        id
        handle
        title
        status
        vendor
        productType
        category { fullName }
        tags
        description
        seo { title description }
        onlineStoreUrl
        updatedAt
        priceRangeV2 {
          minVariantPrice { amount currencyCode }
          maxVariantPrice { amount currencyCode }
        }
        variants {
          edges { node { id sku availableForSale } }
        }
        media {
          edges { node { id mediaContentType ... on MediaImage { alt } } }
        }
      }
    }
  }
}`;

// Same fields for one product, used by webhooks and reconciliation. Variant and
// media lists are capped; counts above the caps are taken from variantsCount and
// mediaCount so they stay exact.
export const PRODUCT_FIELDS = `#graphql
  id
  handle
  title
  status
  vendor
  productType
  category { fullName }
  tags
  description
  seo { title description }
  onlineStoreUrl
  updatedAt
  priceRangeV2 {
    minVariantPrice { amount currencyCode }
    maxVariantPrice { amount currencyCode }
  }
  variantsCount { count }
  mediaCount { count }
  variants(first: 100) { nodes { id sku availableForSale } }
  media(first: 50) { nodes { id mediaContentType ... on MediaImage { alt } } }
`;

export const SINGLE_PRODUCT_QUERY = `#graphql
  query GemiProduct($id: ID!) {
    product(id: $id) { ${PRODUCT_FIELDS} }
  }`;

export const CHANGED_PRODUCTS_QUERY = `#graphql
  query GemiChangedProducts($query: String!, $after: String) {
    products(first: 50, after: $after, query: $query, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PRODUCT_FIELDS} }
    }
  }`;

export interface RawVariant {
  id: string;
  sku?: string | null;
  availableForSale?: boolean;
}

export interface RawMedia {
  id?: string;
  mediaContentType?: string;
  alt?: string | null;
}

interface Money {
  amount: string;
  currencyCode: string;
}

export interface RawProduct {
  id: string;
  handle: string;
  title: string;
  status: string;
  vendor?: string | null;
  productType?: string | null;
  category?: { fullName: string } | null;
  tags?: string[];
  description?: string | null;
  seo?: { title?: string | null; description?: string | null } | null;
  onlineStoreUrl?: string | null;
  updatedAt: string;
  priceRangeV2?: { minVariantPrice?: Money; maxVariantPrice?: Money } | null;
  variantsCount?: { count: number } | null;
  mediaCount?: { count: number } | null;
  variants?: { nodes: RawVariant[] };
  media?: { nodes: RawMedia[] };
}

/** A product with its variants and media, as read from either source. */
export interface ProductGroup {
  product: RawProduct;
  variants: RawVariant[];
  media: RawMedia[];
}

/** What Gemi stores for each product (matches the Product table). */
export interface ProductRecord {
  productGid: string;
  handle: string;
  title: string;
  status: string;
  vendor: string | null;
  productType: string | null;
  category: string | null;
  tags: string[];
  descriptionLength: number;
  seoTitle: string | null;
  seoDescription: string | null;
  onlineStoreUrl: string | null;
  priceMin: string | null;
  priceMax: string | null;
  currencyCode: string | null;
  variantCount: number;
  variantsWithSku: number;
  availableVariants: number;
  imageCount: number;
  imagesMissingAlt: number;
  shopifyUpdatedAt: Date;
  fieldsHash: string;
}

const blankToNull = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

export function toProductRecord({
  product,
  variants,
  media,
}: ProductGroup): ProductRecord {
  const images = media.filter((m) => m.mediaContentType === "IMAGE");
  const record: Omit<ProductRecord, "fieldsHash"> = {
    productGid: product.id,
    handle: product.handle,
    title: product.title,
    status: product.status,
    vendor: blankToNull(product.vendor),
    productType: blankToNull(product.productType),
    category: product.category?.fullName ?? null,
    tags: [...(product.tags ?? [])].sort(),
    descriptionLength: (product.description ?? "").trim().length,
    seoTitle: blankToNull(product.seo?.title),
    seoDescription: blankToNull(product.seo?.description),
    onlineStoreUrl: product.onlineStoreUrl ?? null,
    priceMin: product.priceRangeV2?.minVariantPrice?.amount ?? null,
    priceMax: product.priceRangeV2?.maxVariantPrice?.amount ?? null,
    currencyCode: product.priceRangeV2?.minVariantPrice?.currencyCode ?? null,
    variantCount: product.variantsCount?.count ?? variants.length,
    variantsWithSku: variants.filter((v) => blankToNull(v.sku)).length,
    availableVariants: variants.filter((v) => v.availableForSale).length,
    imageCount: product.mediaCount?.count ?? images.length,
    imagesMissingAlt: images.filter((m) => !blankToNull(m.alt)).length,
    shopifyUpdatedAt: new Date(product.updatedAt),
  };
  return { ...record, fieldsHash: fieldsHash(record) };
}

/**
 * Hash of everything Gemi cares about, except Shopify's updatedAt timestamp.
 * Shopify's background jobs bump updatedAt without real changes, and Gemi's
 * own future writes fire products/update back at Gemi; comparing this hash
 * lets both be skipped (checklist items 28 and 29).
 */
export function fieldsHash(record: Omit<ProductRecord, "fieldsHash">): string {
  const meaningful: Partial<typeof record> = { ...record };
  delete meaningful.shopifyUpdatedAt;
  return createHash("sha256").update(JSON.stringify(meaningful)).digest("hex");
}

export function groupFromNode(product: RawProduct): ProductGroup {
  return {
    product,
    variants: product.variants?.nodes ?? [],
    media: product.media?.nodes ?? [],
  };
}

/**
 * Turns a bulk operation's JSONL lines into one group per product.
 * Shopify writes each product, then its child objects (variants, media) on the
 * following lines, each with __parentId. Lines are read one at a time so a
 * 100k-product file never has to fit in memory.
 */
export async function* groupBulkLines(
  lines: AsyncIterable<string> | Iterable<string>,
): AsyncGenerator<ProductGroup> {
  let current: ProductGroup | null = null;
  for await (const line of lines) {
    if (!line.trim()) continue;
    const obj = JSON.parse(line) as Record<string, unknown> & {
      __parentId?: string;
    };
    if (!obj.__parentId) {
      if (current) yield current;
      current = {
        product: obj as unknown as RawProduct,
        variants: [],
        media: [],
      };
      continue;
    }
    if (!current || obj.__parentId !== current.product.id) {
      // A child whose parent isn't the product being built. Shopify keeps
      // children right after their parent, so this means a malformed file.
      throw new Error(`Bulk file out of order: child of ${obj.__parentId}`);
    }
    const id = typeof obj.id === "string" ? obj.id : "";
    if (id.includes("/ProductVariant/")) {
      current.variants.push(obj as unknown as RawVariant);
    } else {
      current.media.push(obj as unknown as RawMedia);
    }
  }
  if (current) yield current;
}
