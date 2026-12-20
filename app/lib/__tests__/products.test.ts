import { describe, expect, it } from "vitest";
import {
  groupBulkLines,
  toProductRecord,
  type RawProduct,
} from "../catalog/products";

const product = (id: number, extra: Partial<RawProduct> = {}): RawProduct => ({
  id: `gid://shopify/Product/${id}`,
  handle: `p-${id}`,
  title: `Product ${id}`,
  status: "ACTIVE",
  description: "  A handmade mug.  ",
  updatedAt: "2026-12-01T00:00:00Z",
  tags: ["b", "a"],
  priceRangeV2: {
    minVariantPrice: { amount: "10.00", currencyCode: "USD" },
    maxVariantPrice: { amount: "12.00", currencyCode: "USD" },
  },
  ...extra,
});

async function collect<T>(gen: AsyncGenerator<T>) {
  const out: T[] = [];
  for await (const item of gen) out.push(item);
  return out;
}

describe("groupBulkLines", () => {
  it("attaches variants and media to the product above them", async () => {
    const lines = [
      JSON.stringify(product(1)),
      JSON.stringify({
        id: "gid://shopify/ProductVariant/11",
        sku: "A",
        availableForSale: true,
        __parentId: "gid://shopify/Product/1",
      }),
      JSON.stringify({
        id: "gid://shopify/MediaImage/12",
        mediaContentType: "IMAGE",
        alt: "",
        __parentId: "gid://shopify/Product/1",
      }),
      "",
      JSON.stringify(product(2)),
      JSON.stringify({
        id: "gid://shopify/ProductVariant/21",
        sku: null,
        availableForSale: false,
        __parentId: "gid://shopify/Product/2",
      }),
    ];
    const groups = await collect(groupBulkLines(lines));
    expect(groups).toHaveLength(2);
    expect(groups[0].variants).toHaveLength(1);
    expect(groups[0].media).toHaveLength(1);
    expect(groups[1].variants[0].id).toBe("gid://shopify/ProductVariant/21");
  });

  it("rejects a child that doesn't follow its parent", async () => {
    const lines = [
      JSON.stringify(product(1)),
      JSON.stringify({
        id: "gid://shopify/ProductVariant/99",
        __parentId: "gid://shopify/Product/2",
      }),
    ];
    await expect(collect(groupBulkLines(lines))).rejects.toThrow(
      /out of order/,
    );
  });

  it("handles an empty file", async () => {
    expect(await collect(groupBulkLines([]))).toEqual([]);
  });
});

describe("toProductRecord", () => {
  it("counts what the AI Readiness scan needs", () => {
    const record = toProductRecord({
      product: product(1),
      variants: [
        { id: "v1", sku: "SKU-1", availableForSale: true },
        { id: "v2", sku: " ", availableForSale: false },
      ],
      media: [
        { id: "m1", mediaContentType: "IMAGE", alt: "Blue mug" },
        { id: "m2", mediaContentType: "IMAGE", alt: null },
        { id: "m3", mediaContentType: "VIDEO" },
      ],
    });
    expect(record.descriptionLength).toBe(15);
    expect(record.variantCount).toBe(2);
    expect(record.variantsWithSku).toBe(1);
    expect(record.availableVariants).toBe(1);
    expect(record.imageCount).toBe(2);
    expect(record.imagesMissingAlt).toBe(1);
    expect(record.tags).toEqual(["a", "b"]);
    expect(record.priceMin).toBe("10.00");
  });

  it("prefers Shopify's exact counts over capped lists", () => {
    const record = toProductRecord({
      product: product(1, {
        variantsCount: { count: 400 },
        mediaCount: { count: 60 },
      }),
      variants: [{ id: "v1" }],
      media: [],
    });
    expect(record.variantCount).toBe(400);
    expect(record.imageCount).toBe(60);
  });

  it("ignores updatedAt-only changes in the hash", () => {
    const a = toProductRecord({ product: product(1), variants: [], media: [] });
    const b = toProductRecord({
      product: product(1, { updatedAt: "2026-12-05T00:00:00Z" }),
      variants: [],
      media: [],
    });
    const c = toProductRecord({
      product: product(1, { title: "New title" }),
      variants: [],
      media: [],
    });
    expect(a.fieldsHash).toBe(b.fieldsHash);
    expect(a.fieldsHash).not.toBe(c.fieldsHash);
  });
});
